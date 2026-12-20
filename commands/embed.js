/** /embed: private button-based builder, or direct options for the existing workflow. */
const { SlashCommandBuilder, PermissionFlagsBits, InteractionContextType, ChannelType, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, ComponentType } = require('discord.js');
const { randomUUID } = require('node:crypto');
const embeds = require('../utils/embeds');
const builder = require('../utils/embed-builder');
const { build, validate, parseJSON } = builder;
const DURATION = 10 * 60_000;
const labels = { title: 'Title', description: 'Description', color: 'Color', image: 'Image', thumbnail: 'Thumbnail', json: 'JSON' };
const limits = { title: 256, description: 4000, color: 7, image: 500, thumbnail: 500, json: 4000 };
const fail = (i, message) => i.reply({ content: message, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
function rows(id) {
  const button = (action, label, style) => new ButtonBuilder().setCustomId(`embedbuilder_${id}_${action}`).setLabel(label).setStyle(style);
  return [
    new ActionRowBuilder().addComponents(button('title','Title',ButtonStyle.Primary),button('description','Description',ButtonStyle.Primary),button('color','Color',ButtonStyle.Primary)),
    new ActionRowBuilder().addComponents(button('image','Image',ButtonStyle.Secondary),button('thumbnail','Thumbnail',ButtonStyle.Secondary),button('json','JSON',ButtonStyle.Success)),
    new ActionRowBuilder().addComponents(button('save','Save',ButtonStyle.Success),button('exit','Exit',ButtonStyle.Danger)),
  ];
}
function view(state, id) {
  const data = validate(state, true);
  const hasPreview = data.title || data.description || data.image || data.thumbnail || data.fields?.length;
  return { content: '**Embed Builder** • Use the buttons below. Your preview is private until you press Save.\nJSON accepts one embed: title, description, color, image, thumbnail, footer and fields.', embeds: hasPreview ? [build(data)] : [], components: rows(id), allowedMentions: { parse: [] } };
}
async function canPost(interaction, channel) {
  if (!interaction.guild || !channel?.send || channel.guild?.id !== interaction.guild.id) return false;
  const member = await interaction.guild.members.fetch({ user: interaction.user.id, force: true }).catch(() => null);
  const userPerms = member && channel.permissionsFor(member);
  const botPerms = channel.permissionsFor(interaction.guild.members.me);
  return !!(userPerms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ManageMessages]) && botPerms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks]));
}
function modal(id, action, state) {
  const value = action === 'json' ? '' : action === 'image' || action === 'thumbnail' ? (state[action]?.url ?? '') : action === 'color' ? (state.color != null ? `#${Number(state.color).toString(16).padStart(6,'0')}` : '') : (state[action] ?? '');
  const input = new TextInputBuilder().setCustomId('value').setLabel(action === 'json' ? 'Paste one embed JSON object' : `${labels[action]} (leave blank to clear)`)
    .setStyle(action === 'description' || action === 'json' ? TextInputStyle.Paragraph : TextInputStyle.Short).setRequired(action === 'json').setMaxLength(limits[action]);
  if (value) input.setValue(value);
  if (action === 'json') input.setPlaceholder('{"title":"Hello","description":"Welcome!","color":5793266}');
  return new ModalBuilder().setCustomId(`embedmodal_${id}_${action}_${randomUUID()}`).setTitle(`Edit ${labels[action]}`).addComponents(new ActionRowBuilder().addComponents(input));
}
function change(state, action, value) {
  if (action === 'json') return parseJSON(value);
  const next = { ...state };
  if (!value.trim()) delete next[action];
  else if (action === 'image' || action === 'thumbnail') next[action] = { url: value.trim() };
  else if (action === 'color') next.color = value.trim();
  else next[action] = value;
  return validate(next, true);
}
async function openBuilder(i, channel, initial = {}) {
  const id = randomUUID(); let state = validate(initial, true), closed = false, busy = false;
  await i.reply({ ...view(state,id), flags: MessageFlags.Ephemeral });
  const message = await i.fetchReply();
  const collector = message.createMessageComponentCollector({ componentType: ComponentType.Button, time: DURATION, idle: 5 * 60_000 });
  collector.on('collect', async click => {
    if (click.user.id !== i.user.id || click.guildId !== i.guildId) return fail(click, 'Only the person who opened this builder can use it.');
    if (!click.memberPermissions?.has(PermissionFlagsBits.ManageMessages)) return fail(click, 'Manage Messages permission is required.');
    const prefix = `embedbuilder_${id}_`;
    if (!click.customId.startsWith(prefix) || closed) return fail(click, 'This builder is no longer active.');
    if (busy) return fail(click, 'Finish the current action first.');
    const action = click.customId.slice(prefix.length);
    if (action === 'exit') { closed = true; collector.stop('exit'); return click.update({ content: 'Embed builder closed. Nothing was sent.', embeds: [], components: [], allowedMentions: { parse: [] } }); }
    if (action === 'save') {
      try { validate(state); } catch (err) { return fail(click, err.message); }
      busy = true;
      try {
        await click.deferUpdate();
        const allowed = await canPost(click,channel);
        if (closed) return; // Session may have expired during the permission check.
        if (!allowed) return await i.editReply({ ...view(state,id), content: 'Cannot post: you need View Channel, Send Messages and Manage Messages in the destination; the bot needs View Channel, Send Messages and Embed Links.' });
        await channel.send({ embeds: [build(state)], allowedMentions: { parse: [] } });
        closed = true; collector.stop('saved');
        await i.editReply({ content: `Embed sent to ${channel}.`, embeds: [], components: [], allowedMentions: { parse: [] } });
      } catch { closed = true; collector.stop('error'); await i.editReply({ content: 'Could not confirm delivery. Check the destination before trying again.', embeds: [], components: [], allowedMentions: { parse: [] } }).catch(() => {}); }
      finally { busy = false; }
      return;
    }
    if (!labels[action]) return fail(click, 'Unknown builder action.');
    busy = true;
    try {
      const m = modal(id,action,state); await click.showModal(m);
      let submission;
      try { submission = await click.awaitModalSubmit({ time: 120_000, filter: s => s.customId === m.data.custom_id && s.user.id === i.user.id }); } catch { return; }
      if (closed || !submission.memberPermissions?.has(PermissionFlagsBits.ManageMessages)) return fail(submission, 'Builder expired or your permission changed. Nothing was sent.');
      try { state = change(state,action,submission.fields.getTextInputValue('value')); }
      catch (err) { return fail(submission, err.message); }
      await submission.update(view(state,id));
    } catch { /* Discord may have expired the interaction; no data is posted. */ }
    finally { busy = false; }
  });
  collector.on('end', (_collected, reason) => { if (reason === 'saved' || reason === 'exit' || reason === 'error') return; closed = true; i.editReply({ content: 'Embed builder expired. Nothing was sent.', embeds: [], components: [], allowedMentions: { parse: [] } }).catch(() => {}); });
}
module.exports = {
  rows, view, change, canPost, openBuilder,
  data: new SlashCommandBuilder().setName('embed').setDescription('📝 Open the embed builder or send an embed using options.')
    .setContexts(InteractionContextType.Guild).setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addStringOption(o => o.setName('title').setDescription('Embed title').setMaxLength(256))
    .addStringOption(o => o.setName('description').setDescription('Embed text (use \\n for a new line)').setMaxLength(3500))
    .addStringOption(o => o.setName('color').setDescription('Hex colour, e.g. #5865F2').setMaxLength(7))
    .addStringOption(o => o.setName('image').setDescription('Image link (https://...)').setMaxLength(500))
    .addStringOption(o => o.setName('thumbnail').setDescription('Small image link (https://...)').setMaxLength(500))
    .addStringOption(o => o.setName('footer').setDescription('Footer text').setMaxLength(200))
    .addChannelOption(o => o.setName('channel').setDescription('Where to send it (default: this channel)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)),
  async execute(i) {
    if (!i.memberPermissions?.has(PermissionFlagsBits.ManageMessages)) return fail(i, 'You need Manage Messages to use this command.');
    const channel = i.options.getChannel('channel') ?? i.channel;
    const title = i.options.getString('title'), description = i.options.getString('description');
    const color = i.options.getString('color'), image = i.options.getString('image'), thumbnail = i.options.getString('thumbnail'), footer = i.options.getString('footer');
    const data = { ...(title ? { title } : {}), ...(description ? { description: description.replace(/\\n/g, '\n') } : {}), ...(color ? { color } : {}), ...(image ? { image: {url:image} } : {}), ...(thumbnail ? { thumbnail: {url:thumbnail} } : {}), ...(footer ? { footer:{text:footer} } : {}) };
    if (!title && !description) {
      if (i.isPrefix) return i.reply({ content: 'Use `/embed` for the private button builder, or provide title and description with `!embed`.' });
      try { return await openBuilder(i, channel, data); } catch { if (!i.replied && !i.deferred) return fail(i, 'Could not open the builder. Please try again.'); return i.editReply({ content: 'Could not open the builder. Please try again.', embeds: [], components: [], allowedMentions: { parse: [] } }).catch(() => {}); }
    }
    try { validate(data); } catch (err) { return fail(i, err.message); }
    // A fresh membership check and send can take longer than Discord's initial deadline.
    if (!i.isPrefix) await i.deferReply({ flags: MessageFlags.Ephemeral });
    const finish = payload => i.isPrefix ? i.reply(payload) : i.editReply(payload);
    let allowed = false;
    try { allowed = await canPost(i,channel); } catch { /* fail closed */ }
    if (!allowed) return finish({ content: 'You and the bot need permission to view and send embeds in the destination channel.', allowedMentions: { parse: [] } });
    try {
      const direct = build(data).setFooter({ text: footer ?? i.guild.name, iconURL: i.guild.iconURL?.() ?? undefined }).setTimestamp();
      await channel.send({ embeds: [direct], allowedMentions: { parse: [] } });
    }
    catch { return finish({ content: 'Could not confirm delivery. Check the destination before trying again.', allowedMentions: { parse: [] } }); }
    return finish({ embeds: [embeds.success(i, 'Embed Sent', `Your embed was posted in ${channel}.`)], allowedMentions: { parse: [] } });
  },
};
