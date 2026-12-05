const test = require('node:test');
const assert = require('node:assert/strict');
const api = require('../utils/voice-ai-api');
const voice = require('../utils/voice-ai');
const cmd = require('../commands/voiceai');
const { PermissionFlagsBits, ChannelType } = require('discord.js');
const db = require('../utils/db');
const cfg = api.configuration({ GROQ_API_KEY:'g-test', ELEVENLABS_API_KEY:'e-test', ELEVENLABS_VOICE_ID:'Voice123' });
const guildId = '123456789012345678', userId = '223456789012345678', voiceId = '323456789012345678';

test('voice settings require both keys and a safe voice ID', () => {
  assert.throws(() => api.configuration({}), /Configure/);
  assert.throws(() => api.configuration({ GROQ_API_KEY:'g', ELEVENLABS_API_KEY:'e', ELEVENLABS_VOICE_ID:'../evil' }), /Configure/);
  assert.throws(() => api.configuration({ GROQ_API_KEY:'g\nx', ELEVENLABS_API_KEY:'e', ELEVENLABS_VOICE_ID:'Voice123' }), /Configure/);
  assert.equal(cfg.sttModel, 'whisper-large-v3-turbo');
});

test('WAV contains 48 kHz stereo PCM with accurate lengths', () => {
  const pcm = Buffer.alloc(1920), out = api.wav(pcm);
  assert.equal(out.subarray(0,4).toString(),'RIFF'); assert.equal(out.readUInt32LE(4), 1956); assert.equal(out.readUInt16LE(22),2); assert.equal(out.readUInt32LE(24),48000); assert.equal(out.readUInt32LE(40),1920); assert.deepEqual(out.subarray(44),pcm);
});

test('provider pipeline uses fixed URLs, bounded history and multilingual speech', async () => {
  const old = global.fetch, requests = [];
  try {
    global.fetch = async (url, options) => { requests.push({ url, options });
      if (url.endsWith('/audio/transcriptions')) { assert.equal(options.body.get('model'), cfg.sttModel); assert.equal(options.body.get('file').type, 'audio/wav'); return Response.json({ text: 'नमस्ते कैसे हो' }); }
      if (url.endsWith('/chat/completions')) { const data = JSON.parse(options.body); assert.equal(data.messages.length,8); assert.match(data.messages[0].content,/Hindi or Hinglish/); return Response.json({ choices:[{ message:{ content:'**मैं ठीक हूँ!**' } }] }); }
      return new Response(Buffer.from('mp3'));
    };
    const text = await api.transcribe(cfg, api.wav(Buffer.alloc(4)));
    const answer = await api.respond(cfg, text, Array(10).fill({ role:'user',content:'x' }));
    assert.equal(answer, 'मैं ठीक हूँ!'); assert.equal((await api.speak(cfg, answer)).toString(), 'mp3');
    assert.deepEqual(requests.map(r=>r.url), ['https://api.groq.com/openai/v1/audio/transcriptions','https://api.groq.com/openai/v1/chat/completions','https://api.elevenlabs.io/v1/text-to-speech/Voice123?output_format=mp3_44100_128']);
    assert.equal(requests[0].options.headers.Authorization, 'Bearer g-test'); assert.equal(requests[2].options.headers['xi-api-key'], 'e-test');
  } finally { global.fetch = old; }
});

test('provider failures do not expose response body or keys; audio is bounded', async () => {
  const old=global.fetch;
  try {
    global.fetch=async()=>new Response('secret g-test', {status:401});
    await assert.rejects(api.transcribe(cfg,Buffer.from('test')), e => /401/.test(e.message) && !e.message.includes('secret'));
    global.fetch=async()=>new Response(Buffer.alloc(4_000_001));
    await assert.rejects(api.speak(cfg,'hello'), /too large/);
    global.fetch=async()=>Response.json({choices:[]}); await assert.rejects(api.respond(cfg,'hello',[]), /empty/);
  } finally { global.fetch=old; }
});

test('env writer preserves unrelated settings, replaces token safely, and avoids plaintext stdout', () => {
  const fs=require('node:fs'), path=require('node:path'), os=require('node:os'), {parse}=require('dotenv'), {save}=require('../scripts/env-save');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'voice-env-')), file=path.join(dir,'.env');
  try {
    fs.writeFileSync(file,'# comment\nDISCORD_TOKEN=old\nOTHER=hello\nGROQ_API_KEY=old\n');
    save({DISCORD_TOKEN:'new-token', GROQ_API_KEY:'g# test', ELEVENLABS_API_KEY:'e-test',ELEVENLABS_VOICE_ID:'Voice123'}, file);
    const content=fs.readFileSync(file,'utf8'), data=parse(content);
    assert.equal(data.DISCORD_TOKEN,'new-token'); assert.equal(data.OTHER,'hello'); assert.equal(data.GROQ_API_KEY,'g# test'); assert.equal((content.match(/DISCORD_TOKEN=/g)||[]).length,1); assert.equal(fs.statSync(file).mode & 0o777,0o600);
    assert.throws(()=>save({GROQ_API_KEY:'broken\nINJECTED=bad'},file)); assert.equal(fs.readFileSync(file,'utf8'),content);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
function fixture(opts={}) {
  let result, published=[], started=0, stopped=0, replied=0;
  const channel={id:voiceId,type:ChannelType.GuildVoice,permissionsFor:()=>({has:()=>!opts.missingPerms}),send:async p=>{if(opts.noticeError)throw Error('missing');published.push(p);} };
  const guild={id:guildId,members:{me:{voice:{channelId:voiceId}}}};
  const i={client:{user:{username:'Bot',displayAvatarURL:()=>null}},guild,guildId,user:{id:userId},isPrefix:!!opts.prefix, member:{voice:{channel:opts.noVoice?null:channel,channelId:opts.noVoice?null:voiceId}}, memberPermissions:{has:()=>!opts.denied},options:{getSubcommand:()=>opts.sub??'start'}, reply:async p=>{result=p;replied++;},editReply:async p=>{result=p;}};
  return {i,published,getResult:()=>result,getReplied:()=>replied,setStarted:()=>started++,getStarted:()=>started,setStopped:()=>stopped++,getStopped:()=>stopped};
}
async function mockCommand(fn, opts={}) {
  const old={start:voice.start,stop:voice.stop,active:voice.active,config:api.configuration,get:db.get,guild:db.guild};
  const f=fixture(opts);
  try {
    db.get=()=>opts.saved247?{[guildId]:{}}:{}; db.guild=()=>({}); voice.active=()=>!!opts.active; api.configuration=()=>{if(opts.noKeys)throw Error('Configure API keys');return cfg;};
    voice.start=async x=>{assert.equal(f.published.length,1,'disclosure before voice subscription');assert.equal(x.ownerId,userId);f.setStarted();}; voice.stop=()=>f.setStopped();
    await fn(f);
  } finally {voice.start=old.start;voice.stop=old.stop;voice.active=old.active;api.configuration=old.config;db.get=old.get;db.guild=old.guild;}
}

test('starting requires admin in voice channel and visibly announces provider disclosure before listening', async () => {
  await mockCommand(async f=>{await cmd.execute(f.i);assert.equal(f.getStarted(),1);assert.match(f.published[0].content,/Groq/);assert.match(f.published[0].content,/ElevenLabs/);assert.deepEqual(f.published[0].allowedMentions,{parse:[]});assert.match(f.getResult().content,/active/);});
  for(const opts of [{prefix:true},{denied:true},{noVoice:true},{missingPerms:true},{noKeys:true},{saved247:true},{active:true},{noticeError:true}]) await mockCommand(async f=>{await cmd.execute(f.i);assert.equal(f.getStarted(),0,JSON.stringify(opts));},opts);
});

test('stop is available to VC members and admins but not outsiders', async () => {
  await mockCommand(async f=>{await cmd.execute(f.i);assert.equal(f.getStopped(),1);},{sub:'stop',active:true});
  await mockCommand(async f=>{await cmd.execute(f.i);assert.equal(f.getStopped(),0);assert.match(JSON.stringify(f.getResult()),/Cannot Stop/);},{sub:'stop',active:true,noVoice:true,denied:true});
  await mockCommand(async f=>{await cmd.execute(f.i);assert.equal(f.getStopped(),0);},{sub:'stop',active:false});
});

test('real Opus encode/decode produces PCM in the WAV format accepted by Groq', async () => {
  const prism = require('prism-media'), { once } = require('node:events');
  const encoder = new prism.opus.Encoder({frameSize:960,channels:2,rate:48000});
  const decoder = new prism.opus.Decoder({frameSize:960,channels:2,rate:48000});
  const parts=[];decoder.on('data',c=>parts.push(Buffer.from(c)));encoder.pipe(decoder);
  const pcm=Buffer.alloc(960*2*2);for(let n=0;n<960;n++){const sample=Math.round(5000*Math.sin(2*Math.PI*440*n/48000));pcm.writeInt16LE(sample,n*4);pcm.writeInt16LE(sample,n*4+2);}
  const ended=once(decoder,'end');for(let n=0;n<10;n++)encoder.write(pcm);encoder.end();await ended;
  const decoded=Buffer.concat(parts);assert.ok(decoded.length>=pcm.length*9);assert.equal(api.wav(decoded).readUInt32LE(40),decoded.length);
});

test('music and 24/7 controls reject changes while voice AI is active', async () => {
  const old=voice.active;voice.active=()=>true;
  const music=require('../commands/music'), keep=require('../commands/247vc'); let replies=[];
  const i={client:{user:{username:'Bot',displayAvatarURL:()=>null}},guild:{id:guildId},guildId,options:{getSubcommand:()=> 'play'},reply:async p=>replies.push(p)};
  try {await music.execute(i);await keep.execute(i);assert.equal(replies.length,2);for(const r of replies)assert.match(JSON.stringify(r),/Voice AI Active/);}finally{voice.active=old;}
});
