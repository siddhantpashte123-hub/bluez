const { SlashCommandBuilder, InteractionContextType, MessageFlags } = require('discord.js');
const presence = require('../utils/bot-presence');
const choices = (...values) => values.map(value => ({ name: value[0].toUpperCase() + value.slice(1), value }));
const reply = (i, content) => i.editReply({ content, allowedMentions: { parse: [] } });
module.exports = {
  data: new SlashCommandBuilder().setName('botstatus').setDescription('Bot owner: set the bot-wide activity and online status.')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand(s => s.setName('set').setDescription('Change online status, activity, and/or text.')
      .addStringOption(o => o.setName('status').setDescription('Online status').addChoices(...choices('online','idle','dnd','invisible')))
      .addStringOption(o => o.setName('activity').setDescription('Activity type').addChoices(...choices('playing','watching','listening','competing','none')))
      .addStringOption(o => o.setName('text').setDescription('Activity text (up to 128 characters)').setMaxLength(128)))
    .addSubcommand(s => s.setName('show').setDescription('Show the current saved bot status.'))
    .addSubcommand(s => s.setName('reset').setDescription('Restore the default bot status.')),
  async execute(i) {
    if (i.isPrefix) return i.reply({ content: 'Use `/botstatus` for this private, bot-owner-only command.' });
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    if (!await presence.isOwner(i.client, i.user.id)) return reply(i, 'Only the Discord application owner can change or view bot-wide status. If ownership could not be checked, try again later.');
    const action = i.options.getSubcommand();
    const previous = presence.load();
    if (action === 'show') return reply(i, `Saved bot-wide status: **${previous.status}** • Activity: **${previous.activity}**${previous.text ? `\nText: ${previous.text}` : ''}`);
    if (action !== 'set' && action !== 'reset') return reply(i, 'Unknown action.');
    let next;
    try {
      if (action === 'reset') next = { ...presence.DEFAULT };
      else {
        const status = i.options.getString('status'), activity = i.options.getString('activity'), text = i.options.getString('text');
        if (status == null && activity == null && text == null) return reply(i, 'Choose at least one setting to change.');
        if (activity === 'none' && text != null) return reply(i, 'Activity None cannot be combined with text.');
        next = presence.validate({ status: status ?? previous.status, activity: activity ?? previous.activity, text: text ?? previous.text });
      }
      // Persist first so startup and the running bot agree. Roll back on a synchronous apply failure.
      presence.save(next);
      try { await presence.apply(i.client, next); } catch (err) { try { presence.save(previous); } catch {} throw err; }
    } catch (err) { return reply(i, err.message?.startsWith('Activity') || err.message?.startsWith('Choose') ? err.message : 'Could not save or apply status. Check bot storage and try again.'); }
    return reply(i, `Bot-wide status updated: **${next.status}** • Activity: **${next.activity}**${next.text ? `\nText: ${next.text}` : ''}`);
  },
};
