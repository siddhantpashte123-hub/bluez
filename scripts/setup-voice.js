// Interactive setup: never print credentials, never overwrite unrelated .env settings.
const readline = require('node:readline');
const path = require('node:path');
const { save } = require('./env-save');
const { parse } = require('dotenv');
const fs = require('node:fs');
async function prompt(label, hidden = false) {
  if (!hidden) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    return new Promise(resolve => rl.question(label, value => { rl.close(); resolve(value.trim()); }));
  }
  if (!process.stdin.isTTY) throw Error('A terminal is required to enter API keys privately.');
  return new Promise((resolve, reject) => {
    let value = '';
    process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.setEncoding('utf8');
    function done(error) { process.stdin.off('data', handle); process.stdin.setRawMode(false); process.stdin.pause(); process.stdout.write('\n'); error ? reject(error) : resolve(value.trim()); }
    function handle(data) {
      for (const c of data) {
        if (c === '\u0003') return done(new Error('Interrupted'));
        if (c === '\r' || c === '\n') return done();
        if (c === '\b' || c === '\u007f') value = value.slice(0, -1);
        else if (c >= ' ' && c !== '\u001b') value += c;
      }
    }
    process.stdin.on('data', handle);
    process.stdout.write(label);
  });
}
async function main() {
  if (!process.stdin.isTTY) { console.log('Voice AI setup skipped (interactive terminal required).'); return; }
  let env = {}; try { env = parse(fs.readFileSync(path.join(__dirname, '..', '.env'))); } catch {}
  const configured = !!(env.GROQ_API_KEY && env.ELEVENLABS_API_KEY && env.ELEVENLABS_VOICE_ID);
  const choice = await prompt(configured ? 'Voice AI already configured. Replace API settings? [y/N]: ' : 'Configure optional voice AI (Groq and ElevenLabs)? [y/N]: ');
  if (!/^y(?:es)?$/i.test(choice)) { console.log('Voice AI settings unchanged.'); return; }
  const groq = await prompt('Groq API key (hidden): ', true);
  const eleven = await prompt('ElevenLabs API key (hidden): ', true);
  const voice = await prompt('ElevenLabs voice ID: ');
  if (!groq || !eleven || !/^[a-zA-Z0-9_-]{5,80}$/.test(voice) || /[\r\n]/.test(groq + eleven)) throw Error('All values are required and the voice ID must be valid; no settings were changed.');
  save({ GROQ_API_KEY: groq, ELEVENLABS_API_KEY: eleven, ELEVENLABS_VOICE_ID: voice });
  console.log('Voice AI settings saved to .env. Do not share that file.');
}
main().catch(err => { console.error(`Voice AI setup not saved: ${err.message}`); process.exitCode = 1; });
