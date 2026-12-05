// Never echo raw provider errors: they may contain secrets or user speech.
const { ProviderError } = require('./voice-ai-api');
const STAGES = {
  transcription: 'Groq transcription',
  chat: 'Groq answer',
  speech: 'ElevenLabs speech',
  playback: 'Audio playback',
};
function explain(stage, error) {
  const label = STAGES[stage] ?? 'Voice AI';
  const status = error instanceof ProviderError && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : null;
  let hint;
  if (status === 401) hint = 'API key was rejected. Recheck this provider’s key and restart the bot.';
  else if (status === 403) hint = 'Provider denied access. Check key permissions, account access and billing.';
  else if (status === 404 && stage === 'chat') hint = 'Groq chat model was not found or is unavailable for this account. Check the GROQ_CHAT_MODEL override and Groq model access.';
  else if (status === 404 && stage === 'speech') hint = 'ElevenLabs voice or model was not found. Check the voice ID and account access.';
  else if (status === 404) hint = 'Provider endpoint or model was not found. Check the provider model configuration.';
  else if (status === 429) hint = 'Rate limit or quota reached. Check your provider account and try again later.';
  else if (status === 400 || status === 422) hint = 'Provider rejected the request. Check model/voice availability and account settings.';
  else if (status && status >= 500) hint = 'Provider service error. Try again later.';
  else if (error instanceof ProviderError && error.kind === 'network') hint = 'Network request failed or timed out. Check VPS outbound HTTPS and provider availability.';
  else if (error instanceof ProviderError && (error.kind === 'invalid' || error.kind === 'too_large')) hint = 'Provider returned an unusable response. Check account/model availability and try again.';
  else if (stage === 'playback') hint = 'FFmpeg or Discord audio playback failed. Check FFmpeg and voice permissions.';
  else hint = 'This step failed. Check service availability and try again.';
  return { label, code: status ? `HTTP ${status}` : 'Unavailable', hint };
}
module.exports = { explain };
