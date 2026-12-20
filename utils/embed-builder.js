// Validate a small, safe subset of Discord embed JSON without fetching URLs.
const { EmbedBuilder } = require('discord.js');
const ALLOWED = new Set(['title', 'description', 'color', 'image', 'thumbnail', 'footer', 'fields']);
function object(value) { return value && typeof value === 'object' && !Array.isArray(value); }
function text(value, max, label) {
  if (typeof value !== 'string' || value.length > max) throw new Error(`${label} must be text of at most ${max} characters.`);
  return value;
}
function url(value, label) {
  if (typeof value !== 'string' || value.length > 500) throw new Error(`${label} must be an HTTPS link.`);
  let parsed; try { parsed = new URL(value); } catch { throw new Error(`${label} must be an HTTPS link.`); }
  if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) throw new Error(`${label} must be an HTTPS link.`);
  return value;
}
function validate(input, allowEmpty = false) {
  if (!object(input) || Object.keys(input).some(key => !ALLOWED.has(key))) throw new Error('JSON must be one embed with supported fields only.');
  const out = {};
  if (input.title != null && input.title !== '') out.title = text(input.title, 256, 'Title');
  if (input.description != null && input.description !== '') out.description = text(input.description, 4096, 'Description');
  if (input.color != null && input.color !== '') {
    if (typeof input.color === 'string' && /^#?[0-9a-f]{6}$/i.test(input.color)) out.color = parseInt(input.color.replace('#', ''), 16);
    else if (Number.isInteger(input.color) && input.color >= 0 && input.color <= 0xffffff) out.color = input.color;
    else throw new Error('Color must be a 6-digit hex color, e.g. #5865F2.');
  }
  for (const key of ['image', 'thumbnail']) if (input[key] != null && input[key] !== '') {
    if (!object(input[key]) || Object.keys(input[key]).some(k => k !== 'url')) throw new Error(`${key} must contain only a URL.`);
    out[key] = { url: url(input[key].url, key) };
  }
  if (input.footer != null) {
    if (!object(input.footer) || Object.keys(input.footer).some(k => k !== 'text')) throw new Error('Footer must contain only text.');
    const t = text(input.footer.text, 2048, 'Footer'); if (t) out.footer = { text: t };
  }
  if (input.fields != null) {
    if (!Array.isArray(input.fields) || input.fields.length > 25) throw new Error('Fields must be an array of at most 25 entries.');
    out.fields = input.fields.map(f => {
      if (!object(f) || Object.keys(f).some(k => !['name','value','inline'].includes(k)) || (f.inline != null && typeof f.inline !== 'boolean')) throw new Error('Each field needs a name, value and optional inline boolean.');
      const name = text(f.name, 256, 'Field name'), value = text(f.value, 1024, 'Field value');
      if (!name.trim() || !value.trim()) throw new Error('Field name and value cannot be empty.');
      return { name, value, inline: f.inline ?? false };
    });
  }
  const size = (out.title?.length ?? 0) + (out.description?.length ?? 0) + (out.footer?.text.length ?? 0) + (out.fields ?? []).reduce((sum, f) => sum + f.name.length + f.value.length, 0);
  if (size > 6000) throw new Error('Total embed text cannot exceed 6000 characters.');
  if (!allowEmpty && !out.title && !out.description && !out.image && !out.thumbnail && !out.fields?.length) throw new Error('Add a title, description, image, thumbnail or field before saving.');
  return out;
}
function parseJSON(value) {
  let data; try { data = JSON.parse(value); } catch { throw new Error('Invalid JSON. Paste one valid embed object.'); }
  if (object(data) && 'embeds' in data) {
    if (Object.keys(data).length !== 1 || !Array.isArray(data.embeds) || data.embeds.length !== 1) throw new Error('Use exactly one embed, without message content or other properties.');
    data = data.embeds[0];
  }
  return validate(data, true);
}
function build(value, allowEmpty = false) { return new EmbedBuilder(validate(value, allowEmpty)); }
module.exports = { validate, parseJSON, build };
