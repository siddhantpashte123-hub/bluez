const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../utils/db');
const embeds = require('../utils/embeds');
const help = require('../commands/help');

db.guild = () => ({});
const client = {
  user: { username: 'Cutie', displayAvatarURL: () => 'https://example.com/avatar.png' },
  commands: { size: 43 }, guilds: { cache: { size: 2 } }, ws: { ping: 69 },
};
const interaction = { client, guildId: '123', user: { id: '456', toString: () => '<@456>' } };
function component(page, disabled = false) { return help.card(interaction, page, disabled).components[0].toJSON(); }
function body(page, disabled = false) { return JSON.stringify(component(page, disabled)); }

test('home includes emoji on all four stats, and all 13 categories', () => {
  const json = body(0);
  for (const text of ['💎 **Commands**', '💖 **Categories**', '🚀 **Servers**', '📶 **Ping**']) assert.ok(json.includes(text), text);
  const text = component(0).components.find((entry) => entry.content?.includes('Explore your toolkit')).content;
  for (const name of ['🛡️ **Moderation**', '🚨 **Protection**', '👋 **Welcome & Roles**', '⭐ **Levels & Economy**', '🎲 **Community**', '🛒 **Shop**', '🧰 **Utility**', '🔊 **Voice**', '🤖 **Automation**', '📊 **Info**', '🎵 **Music**', '🎁 **Giveaways**', '🎫 **Tickets**']) assert.ok(text.includes(name), name);
  assert.match(json, /🎁 Explore your toolkit/);
  assert.match(json, /`43`/); assert.match(json, /`69 ms`/);
  assert.deepEqual(help.card(interaction, 0).allowedMentions, { parse: [] });
});

test('all pages build with emoji labels, menu options and navigation', () => {
  for (let page = 0; page <= 13; page++) {
    const json = component(page);
    const rows = json.components.filter((entry) => entry.type === 1);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].components[0].options.length, 14);
    assert.equal(rows[0].components[0].options.filter((option) => option.default).length, 1);
    assert.equal(rows[1].components.length, 5);
    assert.equal(rows[1].components[4].url, 'https://dsc.gg/bluehost');
    if (page) assert.match(body(page), /✅ \*\*`\//);
    const disabled = component(page, true).components.filter((entry) => entry.type === 1);
    assert.equal(disabled[0].components[0].disabled, true);
    for (const button of disabled[1].components.slice(0, 4)) assert.equal(button.disabled, true);
  }
});

test('custom application emoji resolve dynamically and missing ones fall back', async () => {
  const found = new Map(Object.values(embeds.EMOJIS).map((emoji, i) => { const id = emoji.id ?? String(1580000000000000000n + BigInt(i)); return [id, { id, name: emoji.name, animated: emoji.id === embeds.EMOJIS.boostShine.id }]; }));
  await embeds.loadEmojis({ application: { emojis: { fetch: async () => found } }, emojis: { cache: new Map() } });
  const json = body(0);
  for (const key of ['boostGem15', 'boostGem24', 'nitro', 'gift', 'boostShine', 'bow']) assert.ok(json.includes(embeds.EMOJIS[key].id), key);
  assert.ok(body(1).includes(embeds.EMOJIS.tick.id));
  assert.ok(json.includes(`<a:${embeds.EMOJIS.boostShine.name}:${embeds.EMOJIS.boostShine.id}>`));

  const oldWarn = console.warn;
  try {
    console.warn = () => {};
    await embeds.loadEmojis({ application: { emojis: { fetch: async () => new Map() } }, emojis: { cache: new Map() } });
  } finally { console.warn = oldWarn; }
  assert.match(body(0), /💎 \*\*Commands\*\*/);
  assert.match(body(1), /✅ \*\*`\//);
});


test('new bot application emojis resolve by name and flow into help and component options', async () => {
  const defs = {
    tick: ['1584159374803206305', '381213tick'],
    caution: ['1584159372737905259', '315979dealwithcaution'],
    gift: ['1584159382609068173', '999108giftingluminary'],
    giftLegend: ['1584159379916070932', '493187giftinglegend'],
    ticket: ['1584159371565203578', '148365ticketnitro'],
    boostGem15: ['1584159353705857125', '661370boostgemsmonth15'],
    boostGem24: ['1584159349197111356', '70999boostgemsmonth24'],
    boostShine: ['1584159349197111357', '70382boostshineanimation'],
  };
  const app = new Map(Object.entries(defs).map(([key,[id,name]]) => [id, {id, name, animated: key === 'boostShine'}]));
  // The new app must win even when the old bot's emoji is in a shared guild.
  const oldGift=embeds.EMOJIS.gift;
  const guild = new Map([[oldGift.id, {id:oldGift.id,name:oldGift.name,animated:false}]]);
  const previousWarn=console.warn;
  try {
    console.warn=()=>{};
    await embeds.loadEmojis({application:{emojis:{fetch:async()=>app}},emojis:{cache:guild}});
    assert.equal(embeds.e('gift'), `<:${defs.gift[1]}:${defs.gift[0]}>`);
    assert.equal(embeds.e('boostShine'), `<a:${defs.boostShine[1]}:${defs.boostShine[0]}>`);
    assert.equal(embeds.e('bow'), '🎀');
    const home=component(0), text=JSON.stringify(home);
    for(const key of ['gift','boostGem15','boostGem24','boostShine','caution','ticket']) assert.ok(text.includes(defs[key][0]),key);
    assert.ok(body(1).includes(defs.tick[0]));
    assert.ok(body(2).includes(defs.caution[0]));
    const menu=home.components.find(x=>x.type===1).components[0];
    for(const [label,key] of [['Protection','caution'],['Levels & Economy','boostGem15'],['Giveaways','gift'],['Tickets','ticket']]) {
      const option=menu.options.find(o=>o.label===label); assert.equal(option.emoji.id,defs[key][0]);assert.equal(option.emoji.name,defs[key][1]);
    }
    assert.equal(menu.options.find(o=>o.label==='Moderation').emoji.name,'🛡️');
    const {ButtonBuilder,ButtonStyle}=require('discord.js');
    const button=new ButtonBuilder().setCustomId('test').setStyle(ButtonStyle.Success).setEmoji(embeds.e('gift')).toJSON();
    assert.equal(button.emoji.id,defs.gift[0]);
  } finally { await embeds.loadEmojis({application:{emojis:{fetch:async()=>new Map()}},emojis:{cache:new Map()}}).catch(()=>{}); console.warn=previousWarn; }
});

test('legacy id fallback, exact name matching, fetch failure and duplicate names fail safely', async () => {
  const def=embeds.EMOJIS.tick, oldWarn=console.warn; console.warn=()=>{};
  try {
    const guild=new Map([[def.id,{id:def.id,name:def.name,animated:false}]]);
    await embeds.loadEmojis({application:{emojis:{fetch:async()=>{throw Error('unavailable');}}},emojis:{cache:guild}});
    assert.equal(embeds.e('tick'), `<:${def.name}:${def.id}>`);
    const app=new Map([['1580000000000000001',{id:'1580000000000000001',name:def.name.toUpperCase(),animated:false}]]);
    await embeds.loadEmojis({application:{emojis:{fetch:async()=>app}},emojis:{cache:guild}});
    assert.equal(embeds.e('tick'), `<:${def.name.toUpperCase()}:1580000000000000001>`);
    const dup=new Map([['1',{id:'1',name:def.name}],['2',{id:'2',name:def.name}]]);
    await embeds.loadEmojis({application:{emojis:{fetch:async()=>dup}},emojis:{cache:new Map()}});
    assert.equal(embeds.e('tick'),'✅');
    const wrongGuild=new Map([['3',{id:'3',name:def.name}]]);
    await embeds.loadEmojis({application:{emojis:{fetch:async()=>new Map()}},emojis:{cache:wrongGuild}});
    assert.equal(embeds.e('tick'),'✅');
    const unavailable=new Map([['4',{id:'4',name:def.name,available:false}]]);
    await embeds.loadEmojis({application:{emojis:{fetch:async()=>unavailable}},emojis:{cache:new Map()}});
    assert.equal(embeds.e('tick'),'✅');
  } finally { console.warn=oldWarn; }
});
