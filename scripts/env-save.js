// Updates only explicitly supplied keys; never prints secret values.
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const ENV = path.join(__dirname, '..', '.env');
function save(values, file = ENV) {
  let content = '';
  try { content = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  for (const [key, value] of Object.entries(values)) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(key) || typeof value !== 'string' || /[\r\n\0]/.test(value)) throw new Error('Invalid environment value.');
    // dotenv does not unescape JSON backslashes/quotes; use a literal quote style.
    let quoted;
    if (!value.includes("'")) quoted = `'${value}'`;
    else if (!value.includes('"') && !value.includes('\\')) quoted = `"${value}"`;
    else throw new Error('Value contains unsupported quote characters.');
    const line = `${key}=${quoted}`;
    const regex = new RegExp(`^\\s*(?:export\\s+)?${key}=.*(?:\\r?\\n|$)`, 'gm');
    content = content.replace(regex, '');
    if (content && !content.endsWith('\n')) content += '\n';
    content += `${line}\n`;
  }
  const temp = `${file}.${randomBytes(8).toString('hex')}.tmp`;
  try { fs.writeFileSync(temp, content, { mode: 0o600, flag: 'wx' }); fs.renameSync(temp, file); fs.chmodSync(file, 0o600); }
  finally { try { fs.unlinkSync(temp); } catch {} }
}
if (require.main === module) {
  try { if (!process.env.TOKEN) throw Error('No token provided'); save({ DISCORD_TOKEN: process.env.TOKEN }); }
  catch { console.error('Could not save token to .env.'); process.exitCode = 1; }
}
module.exports = { save };
