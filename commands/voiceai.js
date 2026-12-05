const { SlashCommandBuilder, PermissionFlagsBits, InteractionContextType, ChannelType } = require('discord.js');
const embeds = require('../utils/embeds');
const api = require('../utils/voice-ai-api');
const voice = require('../utils/voice-ai');
const db = require('../utils/db');
module.exports = {
  data: new SlashCommandBuilder().setName('voiceai').setDescription('🎙️ Start or stop an opt-in AI voice conversation.')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand(s => s.setName('start').setDescription('Join your VC and listen only to you (Manage Server).'))
    .addSubcommand(s => s.setName('stop').setDescription('Stop your voice conversation.')),
  async execute(i) {
    if (i.isPrefix) return i.reply({ embeds: [embeds.warn(i, 'Use Slash Command', 'Use `/voiceai start` or `/voiceai stop` for voice privacy controls.')] });
    const sub = i.options.getSubcommand();
    if (sub === 'stop') {
      const s = voice.active(i.guildId);
      if (!s) return i.reply(embeds.ephemeral(embeds.warn(i, 'Not Active', 'No voice AI session is active.')));
      // Admins can always stop; users in the same VC may stop for privacy.
      const same = i.member?.voice?.channelId && i.member.voice.channelId === i.guild.members.me?.voice?.channelId;
      if (!same && !i.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return i.reply(embeds.ephemeral(embeds.error(i, 'Cannot Stop', 'Join the active voice channel or ask an administrator.')));
      voice.stop(i.guildId); return i.reply(embeds.ephemeral(embeds.success(i, 'Stopped', 'Voice AI listening is off.')));
    }
    if (!i.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return i.reply(embeds.ephemeral(embeds.error(i, 'Missing Permission', 'Manage Server is required to start.')));
    const vc = i.member?.voice?.channel;
    if (!vc || vc.type !== ChannelType.GuildVoice) return i.reply(embeds.ephemeral(embeds.error(i, 'Join Voice', 'Join a normal voice channel first. Stage channels are not supported.')));
    if (voice.active(i.guildId) || db.get('247vc')[i.guildId]) return i.reply(embeds.ephemeral(embeds.warn(i, 'Voice In Use', 'Stop voice AI and 24/7 mode first; music and voice AI cannot run together.')));
    const perms = vc.permissionsFor(i.guild.members.me);
    if (!perms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak])) return i.reply(embeds.ephemeral(embeds.error(i, 'Missing Voice Permissions', 'I need View Channel, Connect and Speak.')));
    let cfg;
    try { cfg = api.configuration(); } catch (err) { return i.reply(embeds.ephemeral(embeds.error(i, 'Voice AI Not Configured', err.message))); }
    await i.reply({ content: `🎙️ **Voice AI starting in <#${vc.id}>.** Only the person who started it is listened to. Their speech goes to Groq for transcription and answers, and answer text goes to ElevenLabs for speech. Others in VC can hear the reply. Use \`/voiceai stop\` to stop.`, allowedMentions: { parse: [] } });
    try {
      await vc.send({ content: `🎙️ **Voice AI starting.** Only <@${i.user.id}>, the starter, is listened to. Their speech is sent to Groq and answer text to ElevenLabs. Everyone here can hear the replies. Stop it with \`/voiceai stop\`.`, allowedMentions: { parse: [] } });
      if (i.member.voice.channelId !== vc.id || db.get('247vc')[i.guildId]) throw new Error('Voice state changed');
      await voice.start({ guild: i.guild, voice: vc, channel: vc, ownerId: i.user.id, cfg });
      return i.editReply({ content: `🎙️ **Voice AI is active in <#${vc.id}>.** Only the starter is listened to; speech is sent to Groq and reply text to ElevenLabs. Everyone in VC can hear replies. Stop: \`/voiceai stop\`. Session ends when the starter leaves, after 30 minutes, or after 30 responses.`, allowedMentions: { parse: [] } });
    } catch (err) { return i.editReply({ content: '⚠️ Voice AI could not start. Check that I can post in the voice channel, stop music / 24/7 mode, and check FFmpeg and voice permissions.', allowedMentions: { parse: [] } }); }
  },
};
