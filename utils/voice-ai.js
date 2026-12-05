// Opt-in voice conversation, one owner per server. Audio is kept in memory only.
const { spawn, spawnSync } = require('node:child_process');
const { Readable } = require('node:stream');
const prism = require('prism-media');
const { joinVoiceChannel, getVoiceConnection, createAudioPlayer, createAudioResource, entersState, EndBehaviorType, AudioPlayerStatus, VoiceConnectionStatus, NoSubscriberBehavior, StreamType } = require('@discordjs/voice');
const api = require('./voice-ai-api');
const ui = require('./voice-ai-ui');
const diagnostic = require('./voice-ai-diagnostics');
const { randomUUID } = require('node:crypto');
const sessions = new Map();
const MAX_MS = 30 * 60_000, MAX_TURNS = 30, MAX_PCM = 48000 * 2 * 2 * 15;
const active = guildId => sessions.has(guildId);
function hasSpeech(pcm) {
  let sum = 0, samples = 0;
  for (let i = 0; i + 1 < pcm.length; i += 16) { sum += Math.abs(pcm.readInt16LE(i)); samples++; }
  return samples > 0 && sum / samples >= 40;
}
function ffmpegPath() {
  try { const path = require('ffmpeg-static'); if (path && require('node:fs').existsSync(path)) return path; } catch {}
  return spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0 ? 'ffmpeg' : null;
}
function notify(s, msg) { if (s.channel?.send) s.channel.send({ content: msg, allowedMentions: { parse: [] } }).catch(() => {}); }
function notifyError(s, details) { if (s.channel?.send) s.channel.send({ embeds: [ui.errorPanel(details)], allowedMentions: { parse: [] } }).catch(() => {}); }
function stop(guildId, reason = 'Voice AI stopped. No more audio will be captured.') {
  const s = sessions.get(guildId); if (!s) return false;
  sessions.delete(guildId); s.stopped = true; s.abort.abort(); clearTimeout(s.expiry); clearTimeout(s.captureTimer);
  s.receiver?.speaking?.off('start', s.onSpeaking);
  s.stream?.destroy(); s.decoder?.destroy(); s.player?.stop(true); s.child?.kill('SIGKILL');
  if (s.connection && s.connection.state.status !== VoiceConnectionStatus.Destroyed) s.connection.destroy();
  s.history.length = 0;
  if (s.statusMessage?.edit) {
    s.statusMessage.edit({ content: `🔇 ${reason}`, embeds: [ui.panel({ ownerId: s.ownerId, state: 'ended' })], components: [], attachments: [], allowedMentions: { parse: [] } }).catch(() => notify(s, `🔇 ${reason}`));
  } else notify(s, `🔇 ${reason}`);
  return true;
}
function isOwnerPresent(s) { return s.guild.voiceStates.cache.get(s.ownerId)?.channelId === s.voiceId && s.guild.members.me?.voice?.channelId === s.voiceId; }
function allowed(s) { return !s.stopped && sessions.get(s.guildId) === s && isOwnerPresent(s); }
async function play(s, mp3) {
  if (!allowed(s)) return;
  const child = spawn(s.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-vn', '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1'], { stdio: ['pipe','pipe','ignore'], windowsHide: true });
  s.child = child; child.stdin.on('error', () => {}); child.stdout.on('error', () => {});
  let rejectFailure; const failure = new Promise((_, reject) => { rejectFailure = reject; });
  const onError = () => rejectFailure(new Error('Voice playback failed.'));
  child.once('error', onError); child.once('exit', code => { if (code !== 0 && !s.stopped) onError(); });
  s.player.once('error', onError);
  Readable.from([mp3]).pipe(child.stdin);
  s.connection.subscribe(s.player);
  s.player.play(createAudioResource(child.stdout, { inputType: StreamType.Raw }));
  let onAbort;
  const aborted = new Promise((_, reject) => { onAbort = () => reject(new Error('Stopped')); if (s.abort.signal.aborted) onAbort(); else s.abort.signal.addEventListener('abort', onAbort, { once: true }); });
  try {
    await Promise.race([entersState(s.player, AudioPlayerStatus.Playing, 15000), failure, aborted]);
    await Promise.race([entersState(s.player, AudioPlayerStatus.Idle, 60000), failure, aborted]);
  } finally { s.abort.signal.removeEventListener('abort', onAbort); s.player.removeListener('error', onError); if (s.child === child) s.child = null; child.kill('SIGKILL'); }
}
async function processAudio(s, pcm) {
  let stage = 'transcription';
  try {
    if (!allowed(s) || pcm.length < 19200 || !hasSpeech(pcm)) return;
    const text = await api.transcribe(s.cfg, api.wav(pcm), s.abort.signal);
    if (!allowed(s) || !text) return;
    stage = 'chat';
    const answer = await api.respond(s.cfg, text, s.history, s.abort.signal);
    if (!allowed(s)) return;
    stage = 'speech';
    const mp3 = await api.speak(s.cfg, answer, s.abort.signal);
    if (!allowed(s)) return;
    stage = 'playback';
    await play(s, mp3);
    if (allowed(s)) { s.history.push({ role: 'user', content: text }, { role: 'assistant', content: answer }); s.history = s.history.slice(-6); s.turns++; }
  } catch (err) {
    if (!s.stopped) {
      const details = diagnostic.explain(stage, err), errorKey = `${stage}:${details.code}`;
      if (s.lastErrorKey !== errorKey || Date.now() - (s.lastErrorAt ?? 0) >= 30_000) {
        s.lastErrorKey = errorKey; s.lastErrorAt = Date.now(); notifyError(s, details);
        console.warn(`[Voice AI] ${details.label}: ${details.code}.`);
      }
    }
  } finally {
    s.busy = false; s.lastDone = Date.now();
    if (!s.stopped && s.turns >= MAX_TURNS) stop(s.guildId, 'Voice AI stopped after 30 responses. Start a new session to continue.');
  }
}
function capture(s, userId) {
  if (userId !== s.ownerId || s.busy || !allowed(s) || Date.now() - s.lastDone < 1200) return;
  s.busy = true; let finished = false, size = 0, chunks = [];
  let stream, decoder;
  function finish(valid) {
    if (finished) return; finished = true; clearTimeout(s.captureTimer);
    stream?.destroy(); decoder?.destroy(); s.stream = null; s.decoder = null;
    if (valid && allowed(s)) { const pcm = Buffer.concat(chunks, size); chunks = []; void processAudio(s, pcm); }
    else { chunks = []; s.busy = false; s.lastDone = Date.now(); }
  }
  try {
    stream = s.receiver.subscribe(userId, { end: { behavior: EndBehaviorType.AfterSilence, duration: 1000 } });
    decoder = new prism.opus.Decoder({ frameSize: 960, channels: 2, rate: 48000 });
    s.stream = stream; s.decoder = decoder;
    stream.on('error', () => finish(false)); decoder.on('error', () => finish(false));
    decoder.on('data', chunk => { if (size + chunk.length > MAX_PCM) return finish(true); size += chunk.length; chunks.push(Buffer.from(chunk)); });
    decoder.on('end', () => finish(true));
    stream.pipe(decoder);
    s.captureTimer = setTimeout(() => finish(true), 16000);
  } catch { finish(false); }
}
async function start({ guild, voice, channel, ownerId, cfg, statusMessage }) {
  if (active(guild.id) || getVoiceConnection(guild.id)) throw new Error('Voice is already in use. Stop music and 24/7 mode first.');
  if (sessions.size >= 3) throw new Error('Voice AI session limit reached.');
  if (guild.voiceStates.cache.get(ownerId)?.channelId !== voice.id) throw new Error('The speaker left the voice channel.');
  const ffmpeg = ffmpegPath(); if (!ffmpeg) throw new Error('FFmpeg is missing. Install it and restart the bot.');
  const s = { guild, guildId: guild.id, voiceId: voice.id, ownerId, channel, cfg, ffmpeg, statusMessage, id: randomUUID(), stopped: false, busy: false, turns: 0, history: [], lastDone: 0, abort: new AbortController() };
  sessions.set(guild.id, s);
  try {
    s.connection = joinVoiceChannel({ channelId: voice.id, guildId: guild.id, adapterCreator: guild.voiceAdapterCreator, selfDeaf: false, selfMute: false });
    s.connection.on('error', () => stop(guild.id, 'Voice AI disconnected because of a voice connection error.'));
    s.connection.on(VoiceConnectionStatus.Disconnected, () => stop(guild.id, 'Voice AI disconnected; start it again if needed.'));
    s.connection.on(VoiceConnectionStatus.Destroyed, () => stop(guild.id, 'Voice AI disconnected.'));
    await entersState(s.connection, VoiceConnectionStatus.Ready, 20000);
    if (s.stopped || sessions.get(guild.id) !== s) throw new Error('Session was stopped.');
    s.player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Stop } });
    s.player.on('error', () => { if (s.child) s.child.kill('SIGKILL'); });
    s.receiver = s.connection.receiver; s.onSpeaking = id => capture(s, id); s.receiver.speaking.on('start', s.onSpeaking);
    s.expiry = setTimeout(() => stop(guild.id, 'Voice AI session expired after 30 minutes.'), MAX_MS);
    return s;
  } catch (err) { stop(guild.id, 'Voice AI could not start.'); throw err; }
}
function voiceState(oldState, newState) {
  const s = sessions.get(newState.guild.id); if (!s) return;
  if (newState.id === s.ownerId && newState.channelId !== s.voiceId) stop(s.guildId, 'Voice AI stopped because its owner left the channel.');
  if (newState.id === newState.client.user.id && (newState.channelId !== s.voiceId || newState.serverDeaf || newState.serverMute)) stop(s.guildId, 'Voice AI stopped because the bot was moved, disconnected, muted or deafened.');
}
const isCurrent = (guildId, id) => sessions.get(guildId)?.id === id;
module.exports = { active, start, stop, voiceState, isOwnerPresent, isCurrent, ffmpegPath };
