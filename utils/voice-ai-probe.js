// Explicitly invoked diagnostic; uses a synthetic tone, never a user's voice.
const { spawn } = require('node:child_process');
const { Readable } = require('node:stream');
const api = require('./voice-ai-api');
const { explain } = require('./voice-ai-diagnostics');
function testWav() {
  const pcm = Buffer.alloc(48000 * 2 * 2 / 2);
  for (let i = 0; i < 24000; i++) { const n = Math.round(1500 * Math.sin(2 * Math.PI * 440 * i / 48000)); pcm.writeInt16LE(n, i * 4); pcm.writeInt16LE(n, i * 4 + 2); }
  return api.wav(pcm);
}
function verifyAudio(ffmpeg, mp3) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-f', 'null', '-'], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
    let done = false;
    const finish = ok => { if (done) return; done = true; clearTimeout(timer); if (!ok) child.kill('SIGKILL'); ok ? resolve() : reject(new Error('Audio decode failed.')); };
    const timer = setTimeout(() => finish(false), 15000);
    child.on('error', () => finish(false)); child.on('close', code => finish(code === 0)); child.stdin.on('error', () => {});
    Readable.from([mp3]).pipe(child.stdin);
  });
}
async function run(cfg, ffmpeg, { client = api, decode = verifyAudio } = {}) {
  if (!ffmpeg) return { ok: false, details: explain('playback', new Error()) };
  let stage = 'transcription';
  try {
    await client.transcribe(cfg, testWav());
    stage = 'chat'; await client.respond(cfg, 'Reply with the word hello.', []);
    stage = 'speech'; const mp3 = await client.speak(cfg, 'Hello.');
    stage = 'playback'; await decode(ffmpeg, mp3);
    return { ok: true };
  } catch (err) { return { ok: false, details: explain(stage, err) }; }
}
module.exports = { run, testWav, verifyAudio };
