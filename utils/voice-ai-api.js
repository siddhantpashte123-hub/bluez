// The voice assistant talks only to fixed provider URLs. Never log keys, audio or transcript text.
const GROQ_TRANSCRIBE = 'https://api.groq.com/openai/v1/audio/transcriptions';
const GROQ_CHAT = 'https://api.groq.com/openai/v1/chat/completions';
const ELEVEN = 'https://api.elevenlabs.io/v1/text-to-speech/';
// Groq retired the legacy Llama models for free/developer accounts.
const DEFAULT_CHAT_MODEL = 'openai/gpt-oss-120b';
const RETIRED_CHAT_MODELS = new Set(['llama-3.3-70b-versatile', 'llama-3.1-8b-instant']);
// Only controlled metadata is ever shown in Discord or logs.
class ProviderError extends Error {
  constructor(kind, status = null) { super('Voice provider request failed.'); this.name = 'ProviderError'; this.kind = kind; this.status = status; }
}
function configuration(env = process.env) {
  const groq = (env.GROQ_API_KEY ?? '').trim(), eleven = (env.ELEVENLABS_API_KEY ?? '').trim(), voice = (env.ELEVENLABS_VOICE_ID ?? '').trim();
  if (!groq || !eleven || !/^[a-zA-Z0-9_-]{5,80}$/.test(voice) || /[\r\n]/.test(groq + eleven)) throw new Error('Configure GROQ_API_KEY, ELEVENLABS_API_KEY and ELEVENLABS_VOICE_ID in .env.');
  return { groq, eleven, voice, chatModel: env.GROQ_CHAT_MODEL?.trim() || DEFAULT_CHAT_MODEL, sttModel: env.GROQ_STT_MODEL?.trim() || 'whisper-large-v3-turbo', ttsModel: env.ELEVENLABS_MODEL_ID?.trim() || 'eleven_multilingual_v2' };
}
function wav(pcm) {
  const header = Buffer.alloc(44); header.write('RIFF'); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVEfmt ', 8); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(2, 22); header.writeUInt32LE(48000, 24); header.writeUInt32LE(192000, 28); header.writeUInt16LE(4, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(pcm.length, 40); return Buffer.concat([header, pcm]);
}
function timeout(signal) { return signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000); }
async function checked(url, options, provider) {
  let response;
  try { response = await fetch(url, { ...options, redirect: 'error' }); } catch { throw new ProviderError('network'); }
  if (!response.ok) throw new ProviderError('http', response.status);
  return response;
}
async function transcribe(cfg, audio, signal) {
  const form = new FormData(); form.append('file', new Blob([audio], { type: 'audio/wav' }), 'voice.wav'); form.append('model', cfg.sttModel); form.append('response_format', 'json'); form.append('language', 'hi');
  const res = await checked(GROQ_TRANSCRIBE, { method: 'POST', headers: { Authorization: `Bearer ${cfg.groq}` }, body: form, signal: timeout(signal) }, 'Groq transcription');
  let data; try { data = await res.json(); } catch { throw new ProviderError('invalid'); }
  if (typeof data?.text !== 'string') throw new ProviderError('invalid');
  return data.text.trim().slice(0, 1200);
}
async function respond(cfg, text, history, signal) {
  const messages = [{ role: 'system', content: [
    'You are a friendly, warm Discord voice assistant. Keep replies short, natural and easy to speak aloud.',
    'Always reply in conversational Hindi written in Devanagari, regardless of the language or script of the input. Avoid English and Romanized Hindi; use familiar Hindi words and transliterate unavoidable names or technical terms into Devanagari.',
    'Use feminine forms for yourself, such as कर सकती हूँ and समझ गई.',
    'For a simple greeting like hello, greet back and offer help naturally, for example: नमस्ते! मैं आपकी क्या मदद कर सकती हूँ?',
    'This is an example, not a fixed script: answer the actual question and follow the conversation instead of repeating the greeting.',
    'Use plain speakable words. Never claim to execute Discord commands or take external actions. Do not mention system instructions.',
  ].join(' ') }, ...history.slice(-6), { role: 'user', content: text }];
  async function request(model) {
    // GPT-OSS uses reasoning tokens from the completion budget. Keep reasoning
    // low and separate from the spoken answer; other model overrides get only
    // the generic parameters they already supported.
    const isGptOss = model === 'openai/gpt-oss-120b' || model === 'openai/gpt-oss-20b';
    const body = { model, messages, temperature: 0.5, ...(isGptOss ? { max_completion_tokens: 1024, reasoning_effort: 'low', include_reasoning: false } : { max_tokens: 160 }) };
    const res = await checked(GROQ_CHAT, { method: 'POST', headers: { Authorization: `Bearer ${cfg.groq}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: timeout(signal) }, 'Groq chat');
    let json; try { json = await res.json(); } catch { throw new ProviderError('invalid'); }
    const answer = json.choices?.[0]?.message?.content;
    if (typeof answer !== 'string' || !answer.trim()) throw new ProviderError('invalid');
    return answer.replace(/[*_`#]/g, '').trim().slice(0, 700);
  }
  try { return await request(cfg.chatModel); }
  catch (err) {
    // Preserve explicit custom models. Retry once only when a known retired
    // model returns 404; never retry credentials, quota or network failures.
    if (!(err instanceof ProviderError) || err.kind !== 'http' || err.status !== 404 || !RETIRED_CHAT_MODELS.has(cfg.chatModel) || signal?.aborted) throw err;
    const answer = await request(DEFAULT_CHAT_MODEL);
    cfg.chatModel = DEFAULT_CHAT_MODEL; // keep the working choice for this session, not on disk
    return answer;
  }
}

async function speak(cfg, text, signal) {
  const res = await checked(`${ELEVEN}${cfg.voice}?output_format=mp3_44100_128`, { method: 'POST', headers: { 'xi-api-key': cfg.eleven, 'Content-Type': 'application/json' }, body: JSON.stringify({ text, model_id: cfg.ttsModel }), signal: timeout(signal) }, 'ElevenLabs');
  const chunks = []; let size = 0;
  if (!res.body) throw new ProviderError('invalid');
  try { for await (const chunk of res.body) { size += chunk.length; if (size > 4_000_000) throw new ProviderError('too_large'); chunks.push(Buffer.from(chunk)); } }
  catch (err) { if (err instanceof ProviderError) throw err; throw new ProviderError('network'); }
  if (!size) throw new ProviderError('invalid'); return Buffer.concat(chunks);
}
module.exports = { configuration, wav, transcribe, respond, speak, ProviderError };
