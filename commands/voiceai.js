const { SlashCommandBuilder, PermissionFlagsBits, InteractionContextType, ChannelType, EmbedBuilder } = require('discord.js');
const embeds = require('../utils/embeds');
const api = require('../utils/voice-ai-api');
const voice = require('../utils/voice-ai');
const ui = require('../utils/voice-ai-ui');
const probe = require('../utils/voice-ai-probe');
const db = require('../utils/db');
const lastProbe = new Map();
function mayStop(i) {
  const same = i.member?.voice?.channelId && i.member.voice.channelId === i.guild.members.me?.voice?.channelId;
  return Boolean(same || i.memberPermissions?.has(PermissionFlagsBits.ManageGuild));
}
module.exports = {
  data: new SlashCommandBuilder().setName('voiceai').setDescription('🎙️ Start, stop or diagnose an opt-in AI voice conversation.')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand(s => s.setName('start').setDescription('Join your VC and listen only to you (Manage Server).'))
    .addSubcommand(s => s.setName('stop').setDescription('Stop your voice conversation.'))
    .addSubcommand(s => s.setName('diagnose').setDescription('Privately test providers and FFmpeg; may use API quota (admin).')),
  async handleButton(i) {
    const id = i.customId.slice('voiceai_stop_'.length);
    if (!i.customId.startsWith('voiceai_stop_') || !voice.isCurrent(i.guildId, id)) return i.reply(embeds.ephemeral(embeds.warn(i, 'Session Ended', 'That voice session is no longer active.')));
    if (!mayStop(i)) return i.reply(embeds.ephemeral(embeds.error(i, 'Cannot Stop', 'Join the active voice channel or ask an administrator.')));
    voice.stop(i.guildId);
    return i.reply(embeds.ephemeral(embeds.success(i, 'Stopped', 'Voice AI listening is off.')));
  },
  async execute(i) {
    if (i.isPrefix) return i.reply({ embeds: [embeds.warn(i, 'Use Slash Command', 'Use `/voiceai` slash commands for privacy controls.')] });
    const sub = i.options.getSubcommand();
    if (sub === 'stop') {
      if (!voice.active(i.guildId)) return i.reply(embeds.ephemeral(embeds.warn(i, 'Not Active', 'No voice AI session is active.')));
      if (!mayStop(i)) return i.reply(embeds.ephemeral(embeds.error(i, 'Cannot Stop', 'Join the active voice channel or ask an administrator.')));
      voice.stop(i.guildId); return i.reply(embeds.ephemeral(embeds.success(i, 'Stopped', 'Voice AI listening is off.')));
    }
    if (!i.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return i.reply(embeds.ephemeral(embeds.error(i, 'Missing Permission', 'Manage Server is required.')));
    if (sub === 'diagnose') {
      let cfg;
      try { cfg = api.configuration(); } catch { return i.reply(embeds.ephemeral(embeds.error(i, 'Not Configured', 'Set Groq, ElevenLabs and the ElevenLabs voice ID on the VPS. Never share keys in Discord.'))); }
      const now = Date.now();
      if (now - (lastProbe.get(i.guildId) ?? 0) < 60_000) return i.reply(embeds.ephemeral(embeds.warn(i, 'Please Wait', 'Diagnostics can run once per minute per server.')));
      lastProbe.set(i.guildId, now); if (lastProbe.size > 1000) { for (const [id, at] of lastProbe) if (now - at >= 60_000) lastProbe.delete(id); }
      await i.deferReply({ flags: 64 });
      const result = await probe.run(cfg, voice.ffmpegPath());
      const embed = result.ok
        ? new EmbedBuilder().setColor(0x35d5a3).setTitle('✅  Voice AI checks passed').setDescription('Groq transcription, Groq chat, ElevenLabs speech and FFmpeg decoding responded successfully.\n\nThis does **not** test Discord voice connection or playback.').setFooter({ text: 'No microphone audio used • API quota may apply' })
        : ui.errorPanel(result.details).setFooter({ text: 'No microphone audio used • Never share API keys' });
      return i.editReply({ embeds: [embed] });
    }
    if (sub !== 'start') return i.reply(embeds.ephemeral(embeds.error(i, 'Unknown Action', 'Use /voiceai start, stop or diagnose.')));
    const vc = i.member?.voice?.channel;
    if (!vc || vc.type !== ChannelType.GuildVoice) return i.reply(embeds.ephemeral(embeds.error(i, 'Join Voice', 'Join a normal voice channel first. Stage channels are not supported.')));
    if (voice.active(i.guildId) || db.get('247vc')[i.guildId]) return i.reply(embeds.ephemeral(embeds.warn(i, 'Voice In Use', 'Stop voice AI and 24/7 mode first; music and voice AI cannot run together.')));
    const perms = vc.permissionsFor(i.guild.members.me);
    if (!perms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak])) return i.reply(embeds.ephemeral(embeds.error(i, 'Missing Voice Permissions', 'I need View Channel, Connect and Speak.')));
    let cfg;
    try { cfg = api.configuration(); } catch (err) { return i.reply(embeds.ephemeral(embeds.error(i, 'Voice AI Not Configured', err.message))); }
    await i.reply(embeds.ephemeral(embeds.loading(i, 'Starting voice assistant')));
    let message, session;
    try {
      // Disclosure must be successfully posted in the voice channel before capture can begin.
      message = await vc.send({ embeds: [ui.panel({ ownerId: i.user.id, state: 'starting' })], allowedMentions: { parse: [] } });
      if (i.member.voice.channelId !== vc.id || db.get('247vc')[i.guildId]) throw new Error('Voice state changed');
      session = await voice.start({ guild: i.guild, voice: vc, channel: vc, ownerId: i.user.id, cfg, statusMessage: message });
      let payload = await ui.activePayload(i.guildId, i.user.id, session.id);
      if (!voice.isCurrent(i.guildId, session.id)) throw new Error('Session ended');
      try { await message.edit(payload); }
      catch {
        // Attachment permissions are optional: keep the readable privacy panel and stop control.
        payload = { embeds: [ui.panel({ ownerId: i.user.id, state: 'active' })], components: ui.buttons(session.id), allowedMentions: { parse: [] } };
        await message.edit(payload);
      }
      // A stop during the in-flight edit must not leave a stale active panel.
      if (!voice.isCurrent(i.guildId, session.id)) {
        await message.edit({ embeds: [ui.panel({ ownerId: i.user.id, state: 'ended' })], components: [], attachments: [], allowedMentions: { parse: [] } }).catch(() => {});
        throw new Error('Session ended');
      }
      return i.editReply({ embeds: [embeds.success(i, 'Voice AI Ready', `Join <#${vc.id}> and speak, then pause for a reply. Only your voice is processed.`)] });
    } catch {
      if (session && voice.isCurrent(i.guildId, session.id)) voice.stop(i.guildId, 'Voice AI could not start.');
      else if (message?.edit && !session) await message.edit({ embeds: [ui.panel({ ownerId: i.user.id, state: 'ended' })], components: [], attachments: [], allowedMentions: { parse: [] } }).catch(() => {});
      return i.editReply({ embeds: [embeds.error(i, 'Voice AI Could Not Start', 'Check VC text permissions, stop music / 24/7 mode, and check FFmpeg and voice permissions.')] });
    }
  },
};
