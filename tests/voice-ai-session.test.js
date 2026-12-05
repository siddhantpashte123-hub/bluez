const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough, Transform } = require('node:stream');
const api = require('../utils/voice-ai-api');
const voiceModule = require.resolve('@discordjs/voice'), prismModule = require.resolve('prism-media'), serviceModule = require.resolve('../utils/voice-ai');
const child = require('node:child_process');
const guildId='123456789012345678', ownerId='223456789012345678', otherId='423456789012345678', voiceId='323456789012345678';

async function withSession(fn) {
  const original={voice:require.cache[voiceModule],prism:require.cache[prismModule],service:require.cache[serviceModule],spawn:child.spawn,sync:child.spawnSync,transcribe:api.transcribe,respond:api.respond,speak:api.speak};
  let lastConnection, lastStream, subscriptions=[], player;
  const pcm=Buffer.alloc(24000); for(let i=0;i<pcm.length;i+=2)pcm.writeInt16LE(800,i);
  const fakeVoice={
    getVoiceConnection:()=>null,
    joinVoiceChannel:()=>{const c=new EventEmitter();c.state={status:'ready'};c.receiver={speaking:new EventEmitter(),subscribe:(id)=>{subscriptions.push(id);lastStream=new PassThrough({objectMode:true});return lastStream;}};c.subscribe=()=>{};c.destroy=()=>{c.state.status='destroyed';c.emit('destroyed');};lastConnection=c;return c;},
    createAudioPlayer:()=>{player=new EventEmitter();player.state={status:'idle'};player.play=()=>{player.state={status:'playing'};player.emit('playing');setImmediate(()=>{player.state={status:'idle'};player.emit('idle');});};player.stop=()=>{player.state={status:'idle'};};return player;},
    createAudioResource:stream=>stream,
    entersState:async (obj,state)=>{if(obj.state.status===state)return obj;await new Promise(resolve=>obj.once(state,resolve));return obj;},
    AudioPlayerStatus:{Playing:'playing',Idle:'idle'}, VoiceConnectionStatus:{Ready:'ready',Disconnected:'disconnected',Destroyed:'destroyed'}, EndBehaviorType:{AfterSilence:'silence'},NoSubscriberBehavior:{Stop:'stop'},StreamType:{OggOpus:'ogg'},
  };
  const fakePrism={opus:{Decoder:class extends Transform {constructor(){super({writableObjectMode:true});} _transform(_data,_enc,cb){this.push(pcm);cb();}}}};
  require.cache[voiceModule]={id:voiceModule,filename:voiceModule,loaded:true,exports:fakeVoice};
  require.cache[prismModule]={id:prismModule,filename:prismModule,loaded:true,exports:fakePrism};
  child.spawnSync=()=>({status:0});
  child.spawn=()=>{const c=new EventEmitter();c.stdin=new PassThrough();c.stdout=new PassThrough();c.kill=()=>{};return c;};
  delete require.cache[serviceModule]; const service=require('../utils/voice-ai');
  const messages=[], voiceStates=new Map([[ownerId,{channelId:voiceId}]]);
  const guild={id:guildId,voiceAdapterCreator:()=>{},voiceStates:{cache:voiceStates},members:{me:{voice:{channelId:voiceId}}}};
  const channel={send:async data=>{messages.push(data);}};
  try {await fn({service,guild,channel,voiceStates,messages,getConnection:()=>lastConnection,getStream:()=>lastStream,subscriptions,ownerId,otherId,voiceId});}
  finally {service.stop(guildId); child.spawn=original.spawn;child.spawnSync=original.sync;api.transcribe=original.transcribe;api.respond=original.respond;api.speak=original.speak;require.cache[voiceModule]=original.voice;require.cache[prismModule]=original.prism;if(original.service)require.cache[serviceModule]=original.service;else delete require.cache[serviceModule];}
}

test('only opted-in starter audio is subscribed, processed, and stopped when they leave', async()=>{
  await withSession(async f=>{
    let finish, called; const completed=new Promise(r=>finish=r), received=new Promise(r=>called=r); let inputs=0;
    api.transcribe=async (_cfg,wav)=>{inputs++;assert.equal(wav.subarray(0,4).toString(),'RIFF');called();return 'कैसे हो';};
    api.respond=async (_cfg,text,history)=>{assert.equal(text,'कैसे हो');assert.deepEqual(history,[]);return 'मैं ठीक हूँ';};
    api.speak=async (_cfg,text)=>{assert.equal(text,'मैं ठीक हूँ');finish();return Buffer.from('mp3');};
    await f.service.start({guild:f.guild,voice:{id:voiceId},channel:f.channel,ownerId,cfg:{}});
    const receiver=f.getConnection().receiver;
    receiver.speaking.emit('start',otherId);assert.deepEqual(f.subscriptions,[]);
    receiver.speaking.emit('start',ownerId);assert.deepEqual(f.subscriptions,[ownerId]);f.getStream().end(Buffer.from('fake opus'));
    await received;await completed;await new Promise(resolve=>setImmediate(resolve));assert.equal(inputs,1);
    f.voiceStates.set(ownerId,{channelId:null});
    f.service.voiceState({}, {id:ownerId,guild:f.guild,channelId:null,client:{user:{id:'bot'}}});
    assert.equal(f.service.active(guildId),false);assert.match(f.messages[0].content,/owner left/);
    receiver.speaking.emit('start',ownerId);assert.equal(f.subscriptions.length,1);
  });
});

test('stopping aborts in-flight transcription and prevents answer or playback', async()=>{
  await withSession(async f=>{
    let resolveSpeech, signal, started;const seen=new Promise(r=>started=r);
    let next=0;api.transcribe=(_cfg,_wav,s)=>{signal=s;started();return new Promise(r=>resolveSpeech=r);};api.respond=async()=>{next++;return 'no';};api.speak=async()=>{next++;return Buffer.from('no');};
    await f.service.start({guild:f.guild,voice:{id:voiceId},channel:f.channel,ownerId,cfg:{}});
    f.getConnection().receiver.speaking.emit('start',ownerId);f.getStream().end(Buffer.from('fake'));
    await seen;f.service.stop(guildId);assert.equal(signal.aborted,true);resolveSpeech('hi');await new Promise(r=>setImmediate(r));assert.equal(next,0);assert.equal(f.service.active(guildId),false);
  });
});

test('silence and non-owner audio never reach provider and bot move closes session', async()=>{
  await withSession(async f=>{
    let calls=0;api.transcribe=async()=>{calls++;return 'hello';};
    await f.service.start({guild:f.guild,voice:{id:voiceId},channel:f.channel,ownerId,cfg:{}});
    f.getConnection().receiver.speaking.emit('start',otherId);assert.equal(f.subscriptions.length,0);
    f.service.voiceState({}, {id:'bot',guild:f.guild,channelId:null,client:{user:{id:'bot'}}});
    assert.equal(f.service.active(guildId),false);assert.equal(calls,0);
  });
});

test('provider errors identify the failing stage safely and do not leak raw messages', async()=>{
  await withSession(async f=>{
    let seen; const submitted=new Promise(r=>seen=r);
    api.transcribe=async()=>{seen();throw new api.ProviderError('http',429);};
    await f.service.start({guild:f.guild,voice:{id:voiceId},channel:f.channel,ownerId,cfg:{}});
    f.getConnection().receiver.speaking.emit('start',ownerId);f.getStream().end(Buffer.from('fake'));
    await submitted;await new Promise(r=>setImmediate(r));
    const result=JSON.stringify(f.messages);assert.match(result,/Groq transcription/);assert.match(result,/HTTP 429/);assert.match(result,/quota/i);assert.doesNotMatch(result,/microphone|secret/i);
  });
});

test('stopping a session updates its privacy panel and removes controls and attachments', async()=>{
  await withSession(async f=>{
    const edits=[];const statusMessage={edit:async p=>{edits.push(p);}};
    const s=await f.service.start({guild:f.guild,voice:{id:voiceId},channel:f.channel,ownerId,cfg:{},statusMessage});
    assert.ok(f.service.isCurrent(guildId,s.id));f.service.stop(guildId);
    assert.equal(f.service.isCurrent(guildId,s.id),false);assert.equal(edits.length,1);assert.match(JSON.stringify(edits[0]),/ENDED/);assert.deepEqual(edits[0].components,[]);assert.deepEqual(edits[0].attachments,[]);
  });
});
