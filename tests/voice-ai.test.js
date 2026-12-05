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
      if (url.endsWith('/audio/transcriptions')) { assert.equal(options.body.get('model'), cfg.sttModel); assert.equal(options.body.get('language'), 'hi'); assert.equal(options.body.get('file').type, 'audio/wav'); return Response.json({ text: 'नमस्ते कैसे हो' }); }
      if (url.endsWith('/chat/completions')) { const data = JSON.parse(options.body); assert.equal(data.messages.length,8); assert.match(data.messages[0].content,/Always reply in conversational Hindi written in Devanagari/); return Response.json({ choices:[{ message:{ content:'**मैं ठीक हूँ!**' } }] }); }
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
    await assert.rejects(api.transcribe(cfg,Buffer.from('test')), e => e instanceof api.ProviderError && e.status === 401 && !e.message.includes('secret'));
    global.fetch=async()=>new Response(Buffer.alloc(4_000_001));
    await assert.rejects(api.speak(cfg,'hello'), e => e instanceof api.ProviderError && e.kind === 'too_large');
    global.fetch=async()=>Response.json({choices:[]}); await assert.rejects(api.respond(cfg,'hello',[]), e => e instanceof api.ProviderError && e.kind === 'invalid');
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
  const channel={id:voiceId,type:ChannelType.GuildVoice,permissionsFor:()=>({has:()=>!opts.missingPerms}),send:async p=>{if(opts.noticeError)throw Error('missing');published.push(p);return { edit:async edit=>{published.push(edit);if(opts.rejectImage && edit.files?.length) throw Error('attachments denied');} };} };
  const guild={id:guildId,members:{me:{voice:{channelId:voiceId}}}};
  const i={client:{user:{username:'Bot',displayAvatarURL:()=>null}},guild,guildId,user:{id:userId},isPrefix:!!opts.prefix, member:{voice:{channel:opts.noVoice?null:channel,channelId:opts.noVoice?null:voiceId}}, memberPermissions:{has:()=>!opts.denied},options:{getSubcommand:()=>opts.sub??'start'}, reply:async p=>{result=p;replied++;},editReply:async p=>{result=p;}};
  return {i,published,getResult:()=>result,getReplied:()=>replied,setStarted:()=>started++,getStarted:()=>started,setStopped:()=>stopped++,getStopped:()=>stopped};
}
async function mockCommand(fn, opts={}) {
  const old={start:voice.start,stop:voice.stop,active:voice.active,isCurrent:voice.isCurrent,config:api.configuration,get:db.get,guild:db.guild};
  const f=fixture(opts);
  try {
    db.get=()=>opts.saved247?{[guildId]:{}}:{}; db.guild=()=>({}); voice.active=()=>!!opts.active; api.configuration=()=>{if(opts.noKeys)throw Error('Configure API keys');return cfg;};
    voice.start=async x=>{assert.equal(f.published.length,1,'disclosure before voice subscription');assert.equal(x.ownerId,userId);f.setStarted();return {id:'session123'};}; voice.isCurrent=()=>true; voice.stop=()=>f.setStopped();
    await fn(f);
  } finally {voice.start=old.start;voice.stop=old.stop;voice.active=old.active;voice.isCurrent=old.isCurrent;api.configuration=old.config;db.get=old.get;db.guild=old.guild;}
}

test('starting requires admin in voice channel and visibly announces provider disclosure before listening', async () => {
  await mockCommand(async f=>{await cmd.execute(f.i);assert.equal(f.getStarted(),1);assert.match(JSON.stringify(f.published[0]),/Groq/);assert.match(JSON.stringify(f.published[0]),/ElevenLabs/);assert.deepEqual(f.published[0].allowedMentions,{parse:[]});assert.match(JSON.stringify(f.getResult()),/Voice AI Ready/); assert.match(JSON.stringify(f.published[1]),/Stop listening/);});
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

test('voice diagnostics classify stages and HTTP failures without leaking provider text or secrets', async () => {
  const { explain } = require('../utils/voice-ai-diagnostics');
  for (const [status, keyword] of [[401,'key'],[403,'permissions'],[404,'voice'],[429,'quota'],[422,'rejected'],[503,'service']]) {
    const d = explain('speech', new api.ProviderError('http', status)); assert.equal(d.label,'ElevenLabs speech'); assert.equal(d.code,`HTTP ${status}`); assert.match(d.hint,new RegExp(keyword,'i'));
  }
  const untrusted = explain('chat', new Error('Bearer top-secret microphone transcript'));
  assert.equal(untrusted.label,'Groq answer'); assert.doesNotMatch(JSON.stringify(untrusted),/top-secret|microphone transcript/);
  assert.match(explain('transcription',new api.ProviderError('network')).hint,/network|HTTPS/i);
});

test('diagnostic probe uses synthetic audio, checks each step, and fails closed with no secrets', async () => {
  const probe = require('../utils/voice-ai-probe'); const calls=[];
  const stub = { transcribe: async (_c,wav) => { calls.push('transcribe');assert.equal(wav.subarray(0,4).toString(),'RIFF');assert.equal(wav.length,96044);return ''; }, respond: async (_c,text,history) => { calls.push('chat');assert.equal(text,'नमस्ते कहिए।');assert.deepEqual(history,[]);return 'hello'; }, speak: async (_c,text) => { calls.push('speech');assert.equal(text,'नमस्ते।');return Buffer.from('mp3'); } };
  const ok = await probe.run(cfg,'ffmpeg',{client:stub,decode:async(_f,mp3)=>{calls.push('decode');assert.equal(mp3.toString(),'mp3');}});
  assert.deepEqual(ok,{ok:true});assert.deepEqual(calls,['transcribe','chat','speech','decode']);
  for (const stage of ['transcribe','respond','speak']) {
    const bad = {...stub,[stage]:async()=>{throw new api.ProviderError('http',429);}};
    const r = await probe.run(cfg,'ffmpeg',{client:bad,decode:async()=>{}});
    assert.equal(r.ok,false);assert.equal(r.details.code,'HTTP 429');
    assert.equal(r.details.label,stage==='transcribe'?'Groq transcription':stage==='respond'?'Groq answer':'ElevenLabs speech');
  }
  assert.equal((await probe.run(cfg,null,{client:stub})).details.label,'Audio playback');
  const r=await probe.run(cfg,'ffmpeg',{client:stub,decode:async()=>{throw Error('secret token');}});assert.equal(r.details.label,'Audio playback');assert.doesNotMatch(JSON.stringify(r),/secret/);
});

test('voice control button rejects stale sessions and unauthorized users, with no public reply', async () => {
  await mockCommand(async f => { f.i.customId='voiceai_stop_session123'; await cmd.handleButton(f.i); assert.equal(f.getStopped(),1); assert.equal(f.getResult().flags,64); },{active:true});
  await mockCommand(async f => { f.i.customId='voiceai_stop_session123'; await cmd.handleButton(f.i); assert.equal(f.getStopped(),0);assert.match(JSON.stringify(f.getResult()),/Cannot Stop/); },{active:true,noVoice:true,denied:true});
  await mockCommand(async f => { voice.isCurrent=()=>false; f.i.customId='voiceai_stop_old'; await cmd.handleButton(f.i); assert.equal(f.getStopped(),0);assert.match(JSON.stringify(f.getResult()),/Session Ended/); },{active:true});
});

test('voice assistant banner produces a PNG and its panel retains public privacy disclosure', async () => {
  const ui=require('../utils/voice-ai-ui'), cards=require('../utils/cards');
  const panel=ui.panel({ownerId:userId,state:'active'}).toJSON();assert.match(JSON.stringify(panel),/Groq/);assert.match(JSON.stringify(panel),/ElevenLabs/);assert.match(JSON.stringify(panel),/only/i);
  if(!cards.available())return;
  const image=await cards.voiceAiCard({accent:'#715bf4'});const png=require('pngjs').PNG.sync.read(image);assert.equal(png.width,1200);assert.equal(png.height,420);
});

test('diagnose is slash-only, admin-only, private and uses the configured provider pipeline', async () => {
  const probe=require('../utils/voice-ai-probe'), oldRun=probe.run, oldFfmpeg=voice.ffmpegPath;
  try {
    let calls=0;probe.run=async(c,ff)=>{calls++;assert.equal(c.groq,'g-test');assert.equal(ff,'ffmpeg');return {ok:true};};voice.ffmpegPath=()=> 'ffmpeg';
    await mockCommand(async f => { let deferred; f.i.deferReply=async p=>{deferred=p;}; await cmd.execute(f.i);assert.equal(deferred.flags,64);assert.match(JSON.stringify(f.getResult()),/checks passed/);assert.equal(calls,1); },{sub:'diagnose'});
    await mockCommand(async f => { f.i.deferReply=async()=>assert.fail('should not run'); await cmd.execute(f.i);assert.equal(calls,1);assert.match(JSON.stringify(f.getResult()),/Please Wait/); },{sub:'diagnose'});
    await mockCommand(async f => { f.i.deferReply=async()=>assert.fail('should not run'); await cmd.execute(f.i);assert.equal(calls,1);assert.match(JSON.stringify(f.getResult()),/Missing Permission/); },{sub:'diagnose',denied:true});
    await mockCommand(async f => { f.i.deferReply=async()=>assert.fail('should not run'); await cmd.execute(f.i);assert.equal(calls,1);assert.match(JSON.stringify(f.getResult()),/Use Slash Command/); },{sub:'diagnose',prefix:true});
  } finally {probe.run=oldRun;voice.ffmpegPath=oldFfmpeg;}
});


test('voice panel falls back to an embed and stop button when attachments are denied', async () => {
  await mockCommand(async f=>{await cmd.execute(f.i);assert.equal(f.getStarted(),1);assert.match(JSON.stringify(f.getResult()),/Voice AI Ready/);assert.equal(f.published.length,3);assert.ok(f.published[1].files);assert.equal(f.published[2].files,undefined);assert.match(JSON.stringify(f.published[2]),/Stop listening/);},{rejectImage:true});
});

test('default Groq model uses supported GPT-OSS parameters and never speaks reasoning', async () => {
  const local = api.configuration({ GROQ_API_KEY:'test', ELEVENLABS_API_KEY:'test', ELEVENLABS_VOICE_ID:'Voice123' });
  assert.equal(local.chatModel, 'openai/gpt-oss-120b');
  const original = global.fetch; let request;
  try {
    global.fetch = async (_url, opts) => { request = JSON.parse(opts.body); return Response.json({ choices:[{ message:{ reasoning:'private reasoning', content:'नमस्ते! मैं ठीक हूँ।' } }] }); };
    const result = await api.respond(local, 'कैसे हो?', []);
    assert.equal(result, 'नमस्ते! मैं ठीक हूँ।');
    assert.equal(request.model,'openai/gpt-oss-120b'); assert.equal(request.reasoning_effort,'low'); assert.equal(request.include_reasoning,false); assert.equal(request.max_completion_tokens,1024); assert.equal(request.reasoning_format,undefined);
  } finally { global.fetch = original; }
});

test('legacy override retries once after HTTP 404 and remembers successful replacement only in memory', async () => {
  const original = global.fetch;
  for (const model of ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant']) {
    const local = api.configuration({ GROQ_API_KEY:'test', ELEVENLABS_API_KEY:'test', ELEVENLABS_VOICE_ID:'Voice123', GROQ_CHAT_MODEL:model });
    const requests=[];
    try {
      global.fetch=async(_url,opts)=>{const body=JSON.parse(opts.body);requests.push(body);return body.model===model?new Response('secret provider response',{status:404}):Response.json({choices:[{message:{content:'ठीक हूँ'}}]});};
      assert.equal(await api.respond(local,'हाय',[]),'ठीक हूँ');
      assert.deepEqual(requests.map(r=>r.model),[model,'openai/gpt-oss-120b']);
      assert.equal(requests[0].reasoning_effort,undefined);assert.equal(requests[1].reasoning_effort,'low');
      assert.equal(local.chatModel,'openai/gpt-oss-120b');await api.respond(local,'फिर से',[]);assert.equal(requests.length,3);assert.equal(requests[2].model,'openai/gpt-oss-120b');
    } finally {global.fetch=original;}
  }
});

test('no fallback for other models or auth, rate limit and network failures; failed fallback retains override', async () => {
  const original=global.fetch;
  for (const [model,status,expected] of [['llama-3.3-70b-versatile',401,1],['llama-3.3-70b-versatile',403,1],['llama-3.3-70b-versatile',429,1],['llama-3.3-70b-versatile',400,1],['custom-model',404,1],['openai/gpt-oss-120b',404,1],['llama-3.3-70b-versatile',404,2]]) {
    const cfg2=api.configuration({GROQ_API_KEY:'test',ELEVENLABS_API_KEY:'test',ELEVENLABS_VOICE_ID:'Voice123',GROQ_CHAT_MODEL:model});let calls=0;
    try {global.fetch=async()=>{calls++;return new Response('PRIVATE RESPONSE', {status});};await assert.rejects(api.respond(cfg2,'hi',[]),e=>e instanceof api.ProviderError && e.status===status && !e.message.includes('PRIVATE'));assert.equal(calls,expected);assert.equal(cfg2.chatModel,model);}
    finally {global.fetch=original;}
  }
  let calls=0;const local=api.configuration({GROQ_API_KEY:'test',ELEVENLABS_API_KEY:'test',ELEVENLABS_VOICE_ID:'Voice123',GROQ_CHAT_MODEL:'llama-3.3-70b-versatile'});
  try {global.fetch=async()=>{calls++;throw Error('network-secret');};await assert.rejects(api.respond(local,'hi',[]),e=>e.kind==='network'&&!e.message.includes('network-secret'));assert.equal(calls,1);}finally{global.fetch=original;}
});

test('an aborted legacy request does not start a fallback', async () => {
  const original=global.fetch, controller=new AbortController(), local=api.configuration({GROQ_API_KEY:'test',ELEVENLABS_API_KEY:'test',ELEVENLABS_VOICE_ID:'Voice123',GROQ_CHAT_MODEL:'llama-3.3-70b-versatile'});let calls=0;
  try {global.fetch=async()=>{calls++;controller.abort();return new Response('',{status:404});};await assert.rejects(api.respond(local,'hi',[],controller.signal));assert.equal(calls,1);}finally{global.fetch=original;}
});

test('GPT-OSS 20B and custom chat model overrides use compatible request parameters', async () => {
  const original=global.fetch;
  try {
    for (const model of ['openai/gpt-oss-20b', 'custom-model']) {
      let body;global.fetch=async(_url,opts)=>{body=JSON.parse(opts.body);return Response.json({choices:[{message:{content:'hello'}}]});};
      const cfg2=api.configuration({GROQ_API_KEY:'test',ELEVENLABS_API_KEY:'test',ELEVENLABS_VOICE_ID:'Voice123',GROQ_CHAT_MODEL:model});
      await api.respond(cfg2,'hi',[]);assert.equal(body.model,model);
      if(model==='openai/gpt-oss-20b'){assert.equal(body.reasoning_effort,'low');assert.equal(body.include_reasoning,false);assert.equal(body.max_completion_tokens,1024);assert.equal(body.max_tokens,undefined);}
      else {assert.equal(body.max_tokens,160);assert.equal(body.max_completion_tokens,undefined);assert.equal(body.reasoning_effort,undefined);assert.equal(body.include_reasoning,undefined);}
    }
  } finally {global.fetch=original;}
});

test('404 diagnostic hints distinguish Groq chat from ElevenLabs speech', () => {
  const {explain}=require('../utils/voice-ai-diagnostics');
  const e=new api.ProviderError('http',404);
  const chat=JSON.stringify(explain('chat',e));const speech=JSON.stringify(explain('speech',e));
  assert.match(chat,/GROQ_CHAT_MODEL/);assert.doesNotMatch(chat,/voice ID/);
  assert.match(speech,/voice ID/);assert.doesNotMatch(speech,/GROQ_CHAT_MODEL/);
});


test('voice prompt guides a feminine Hindi greeting without forcing a canned answer for follow-ups', async () => {
  const original = global.fetch, messages = [];
  try {
    global.fetch = async (_url, options) => {
      messages.push(JSON.parse(options.body).messages);
      return Response.json({ choices: [{ message: { content: messages.length === 1 ? 'नमस्ते! मैं आपकी क्या मदद कर सकती हूँ?' : 'मुंबई महाराष्ट्र में है।' } }] });
    };
    const greeting = await api.respond(cfg, 'hello hello', []);
    const reply = await api.respond(cfg, 'Mumbai kahan hai?', [{ role: 'user', content: 'hello hello' }, { role: 'assistant', content: greeting }]);
    const instructions = messages[0][0].content;
    assert.match(instructions, /Always reply in conversational Hindi written in Devanagari/); assert.match(instructions, /regardless of the language or script of the input/); assert.match(instructions, /feminine forms/);
    assert.match(instructions, /मैं आपकी क्या मदद कर सकती हूँ/); assert.match(instructions, /not a fixed script/);
    assert.match(instructions, /Never claim to execute Discord commands or take external actions/);
    assert.equal(messages[0].at(-1).content, 'hello hello');
    assert.deepEqual(messages[1].slice(1), [{ role: 'user', content: 'hello hello' }, { role: 'assistant', content: greeting }, { role: 'user', content: 'Mumbai kahan hai?' }]);
    assert.equal(reply, 'मुंबई महाराष्ट्र में है।');
  } finally { global.fetch = original; }
});
