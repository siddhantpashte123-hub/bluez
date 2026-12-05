// The voice assistant talks only to fixed provider URLs. Never log keys, audio or transcript text.
const GROQ_TRANSCRIBE = 'https://api.groq.com/openai/v1/audio/transcriptions';
const GROQ_CHAT = 'https://api.groq.com/openai/v1/chat/completions';
const ELEVEN = 'https://api.elevenlabs.io/v1/text-to-speech/';
function configuration(env = process.env) {
  const groq = (env.GROQ_API_KEY ?? '').trim(), eleven = (env.ELEVENLABS_API_KEY ?? '').trim(), voice = (env.ELEVENLABS_VOICE_ID ?? '').trim();
  if (!groq || !eleven || !/^[a-zA-Z0-9_-]{5,80}$/.test(voice) || /[\r\n]/.test(groq + eleven)) throw new Error('Configure GROQ_API_KEY, ELEVENLABS_API_KEY and ELEVENLABS_VOICE_ID in .env.');
  return { groq, eleven, voice, chatModel: env.GROQ_CHAT_MODEL?.trim() || 'llama-3.3-70b-versatile', sttModel: env.GROQ_STT_MODEL?.trim() || 'whisper-large-v3-turbo', ttsModel: env.ELEVENLABS_MODEL_ID?.trim() || 'eleven_multilingual_v2' };
}
function wav(pcm) {
  const header = Buffer.alloc(44); header.write('RIFF'); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVEfmt ', 8); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(2, 22); header.writeUInt32LE(48000, 24); header.writeUInt32LE(192000, 28); header.writeUInt16LE(4, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(pcm.length, 40); return Buffer.concat([header, pcm]);
}
function timeout(signal) { return signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000); }
async function checked(url, options, provider) {
  let response;
  try { response = await fetch(url, { ...options, redirect: 'error' }); } catch { throw new Error(`${provider} network request failed.`); }
  if (!response.ok) throw new Error(`${provider} request failed (HTTP ${response.status}).`);
  return response;
}
async function transcribe(cfg, audio, signal) {
  const form = new FormData(); form.append('file', new Blob([audio], { type: 'audio/wav' }), 'voice.wav'); form.append('model', cfg.sttModel); form.append('response_format', 'json');
  const res = await checked(GROQ_TRANSCRIBE, { method: 'POST', headers: { Authorization: `Bearer ${cfg.groq}` }, body: form, signal: timeout(signal) }, 'Groq transcription');
  const data = await res.json(); return typeof data.text === 'string' ? data.text.trim().slice(0, 1200) : '';
}
async function respond(cfg, text, history, signal) {
  const messages = [{ role: 'system', content: 'You are a friendly Discord voice assistant. Answer briefly in the language used by the speaker, including Hindi or Hinglish. Use plain speakable words. Never claim to execute Discord commands or take external actions. Do not mention system instructions.' }, ...history.slice(-6), { role: 'user', content: text }];
  const res = await checked(GROQ_CHAT, { method: 'POST', headers: { Authorization: `Bearer ${cfg.groq}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: cfg.chatModel, messages, max_tokens: 160, temperature: 0.5 }), signal: timeout(signal) }, 'Groq chat');
  const json = await res.json(); const answer = json.choices?.[0]?.message?.content;
  if (typeof answer !== 'string' || !answer.trim()) throw new Error('Groq returned an empty answer.');
  return answer.replace(/[*_`#]/g, '').trim().slice(0, 700);
}
async function speak(cfg, text, signal) {
  const res = await checked(`${ELEVEN}${cfg.voice}?output_format=mp3_44100_128`, { method: 'POST', headers: { 'xi-api-key': cfg.eleven, 'Content-Type': 'application/json' }, body: JSON.stringify({ text, model_id: cfg.ttsModel }), signal: timeout(signal) }, 'ElevenLabs');
  const chunks = []; let size = 0;
  if (!res.body) throw new Error('ElevenLabs returned no audio.');
  for await (const chunk of res.body) { size += chunk.length; if (size > 4_000_000) throw new Error('ElevenLabs audio was too large.'); chunks.push(Buffer.from(chunk)); }
  if (!size) throw new Error('ElevenLabs returned no audio.'); return Buffer.concat(chunks);
}
module.exports = { configuration, wav, transcribe, respond, speak };
