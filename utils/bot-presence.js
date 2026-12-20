// Bot-wide presence: a single persisted setting, not a per-guild setting.
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { ActivityType } = require('discord.js');
const FILE = path.join(__dirname, '..', 'data', 'bot-presence.json');
const DEFAULT = Object.freeze({ status: 'online', activity: 'watching', text: '/help or !help • 24/7 online' });
const TYPES = Object.freeze({ playing: ActivityType.Playing, watching: ActivityType.Watching, listening: ActivityType.Listening, competing: ActivityType.Competing });
function validate(value) {
  if (!value || !['online', 'idle', 'dnd', 'invisible'].includes(value.status)) throw new Error('Choose a valid online status.');
  if (!['none', ...Object.keys(TYPES)].includes(value.activity)) throw new Error('Choose a valid activity.');
  if (typeof value.text !== 'string' || value.text.length > 128 || /[\r\n\u0000-\u001f]/.test(value.text)) throw new Error('Activity text must be a single line, up to 128 characters.');
  const text = value.text.trim();
  if (value.activity !== 'none' && !text) throw new Error('Activity text is required unless activity is None.');
  return { status: value.status, activity: value.activity, text: value.activity === 'none' ? '' : text };
}
function load(file = FILE) {
  try { return validate(JSON.parse(fs.readFileSync(file, 'utf8'))); }
  catch (err) { if (err.code !== 'ENOENT') console.warn('[Presence] Saved setting could not be read; using the default.'); return { ...DEFAULT }; }
}
function save(value, file = FILE) {
  const settings = validate(value); fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomBytes(8).toString('hex')}.tmp`;
  try { fs.writeFileSync(tmp, JSON.stringify(settings, null, 2), { flag: 'wx', mode: 0o600 }); fs.renameSync(tmp, file); }
  finally { try { fs.unlinkSync(tmp); } catch {} }
  return settings;
}
function apply(client, value) {
  const settings = validate(value);
  return client.user.setPresence({ status: settings.status, activities: settings.activity === 'none' ? [] : [{ name: settings.text, type: TYPES[settings.activity] }] });
}
async function isOwner(client, userId) {
  // Always ask Discord; a guild admin must not be able to change presence for every guild.
  try { const app = await client.application.fetch(); return (app.owner?.ownerId ?? app.owner?.id) === userId; }
  catch { return false; }
}
module.exports = { DEFAULT, TYPES, FILE, validate, load, save, apply, isOwner };
