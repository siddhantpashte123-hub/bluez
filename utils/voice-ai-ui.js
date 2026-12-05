const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, AttachmentBuilder } = require('discord.js');
const cards = require('./cards');
const branding = require('./branding');
function panel({ ownerId, state, image = false }) {
  const isActive = state === 'active', isStarting = state === 'starting';
  const embed = new EmbedBuilder()
    .setColor(isActive ? 0x715bf4 : isStarting ? 0x5865f2 : 0x69738c)
    .setTitle(isActive ? '🎙️  VOICE ASSISTANT' : isStarting ? '🎙️  VOICE ASSISTANT • STARTING' : '🔇  VOICE ASSISTANT • ENDED')
    .setDescription(isActive ? '🟢 **Listening is on**\nSpeak naturally, then pause for a reply.' : isStarting ? 'Connecting to voice. Listening has not started yet.' : 'Listening is off. No more audio will be captured.')
    .addFields(
      { name: '✦ Speaker', value: `<@${ownerId}> only`, inline: true },
      { name: '✦ Controls', value: '`/voiceai stop`', inline: true },
      { name: '🔒 Privacy', value: 'Only the starter’s speech goes to **Groq**. Reply text goes to **ElevenLabs**; everyone in VC can hear replies.' },
    )
    .setFooter({ text: 'VOICE AI  •  Groq × ElevenLabs  •  30 min / 30 replies' });
  if (isActive && image) embed.setImage('attachment://voice-ai.png');
  return embed;
}
function buttons(id) {
  return [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`voiceai_stop_${id}`).setLabel('Stop listening').setEmoji('🔇').setStyle(ButtonStyle.Secondary))];
}
async function activePayload(guildId, ownerId, id) {
  let png = null;
  if (cards.available()) {
    try { png = await cards.voiceAiCard({ accent: branding.accent(guildId) }); } catch { /* readable embed is the fallback */ }
  }
  return { embeds: [panel({ ownerId, state: 'active', image: !!png })], components: buttons(id), ...(png ? { files: [new AttachmentBuilder(png, { name: 'voice-ai.png', description: 'Voice assistant active. Listening to the session starter only.' })] } : {}), allowedMentions: { parse: [] } };
}
function errorPanel(details) {
  return new EmbedBuilder().setColor(0xffb86b).setTitle('⚠️  Voice reply unavailable')
    .setDescription(`**${details.label}**  ·  ${details.code}\n${details.hint}`)
    .setFooter({ text: 'Try /voiceai diagnose • Never share API keys' });
}
module.exports = { panel, buttons, activePayload, errorPanel };
