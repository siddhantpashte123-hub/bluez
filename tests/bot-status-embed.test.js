const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PermissionFlagsBits, MessageFlags, ActivityType } = require('discord.js');
const presence = require('../utils/bot-presence');
const status = require('../commands/botstatus');
const command = require('../commands/embed');
const builder = require('../utils/embed-builder');

test('presence settings persist, validate, apply correctly and restore defaults', () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'status-test-')), file=path.join(dir,'status.json');
  try {
    assert.deepEqual(presence.load(file),presence.DEFAULT);
    const input={status:'idle',activity:'playing',text:'Minecraft'};
    presence.save(input,file);assert.deepEqual(presence.load(file),input);assert.equal(fs.statSync(file).mode & 0o777,0o600);
    let applied;presence.apply({user:{setPresence:v=>applied=v}},presence.load(file));
    assert.deepEqual(applied,{status:'idle',activities:[{name:'Minecraft',type:ActivityType.Playing}]});
    presence.apply({user:{setPresence:v=>applied=v}},{status:'dnd',activity:'none',text:''});assert.deepEqual(applied,{status:'dnd',activities:[]});
    assert.throws(()=>presence.save({status:'evil',activity:'playing',text:'x'},file));
    assert.throws(()=>presence.save({status:'online',activity:'playing',text:''},file));
    assert.throws(()=>presence.save({status:'online',activity:'playing',text:'x\ny'},file));
    assert.deepEqual(presence.load(file),input);
    presence.save(presence.DEFAULT,file);assert.deepEqual(presence.load(file),presence.DEFAULT);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

test('owner authorization covers application owner, team owner and failure', async () => {
  for (const [owner,id,want] of [[{id:'owner'},'owner',true],[{ownerId:'boss',id:'team'},'boss',true],[{ownerId:'boss',id:'team'},'team',false],[{id:'owner'},'admin',false],[null,'admin',false]]) {
    assert.equal(await presence.isOwner({application:{fetch:async()=>({owner})}},id),want);
  }
  assert.equal(await presence.isOwner({application:{fetch:async()=>{throw Error('network');}}},'owner'),false);
});

test('botstatus is private, owner-only, slash-only and does not save invalid inputs', async () => {
  const old={...presence};let saved=[],applied=[];
  try {
    presence.isOwner=async(_c,id)=>id==='owner';presence.load=()=>({...presence.DEFAULT});presence.save=value=>saved.push(value);presence.apply=(_client,value)=>applied.push(value);
    const make=(user='owner',action='set',data={},prefix=false)=>{let out,flags;return {i:{isPrefix:prefix,user:{id:user},client:{},options:{getSubcommand:()=>action,getString:k=>data[k]??null},deferReply:async p=>{flags=p.flags;},reply:async p=>{out=p;},editReply:async p=>{out={...p,flags};}},out:()=>out};};
    let f=make('admin');await status.execute(f.i);assert.equal(saved.length,0);assert.equal(f.out().flags,MessageFlags.Ephemeral);
    f=make('owner','set',{status:'idle',activity:'listening',text:'Music'});await status.execute(f.i);assert.equal(f.out().flags,MessageFlags.Ephemeral);assert.deepEqual(saved[0],{status:'idle',activity:'listening',text:'Music'});assert.equal(applied.length,1);
    f=make('owner','set',{activity:'none',text:'bad'});await status.execute(f.i);assert.equal(saved.length,1);assert.match(f.out().content,/cannot be combined/);
    f=make('owner','set',{},true);await status.execute(f.i);assert.equal(saved.length,1);assert.match(f.out().content,/private/);
    f=make('owner','reset');await status.execute(f.i);assert.deepEqual(saved[1],presence.DEFAULT);
    f=make('owner','show');await status.execute(f.i);assert.equal(f.out().flags,MessageFlags.Ephemeral);assert.equal(saved.length,2);
    presence.save=()=>{throw Error('disk');};f=make('owner','set',{status:'idle'});await status.execute(f.i);assert.match(f.out().content,/Could not save/);assert.equal(applied.length,2);
  } finally {Object.assign(presence,old);}
});

test('embed JSON validates all supported fields and rejects unsafe malformed or oversized data', () => {
  const parsed=builder.parseJSON(JSON.stringify({embeds:[{title:'Test',description:'Hello',color:123,image:{url:'https://example.org/a.png'},thumbnail:{url:'https://example.org/b.png'},footer:{text:'Footer'},fields:[{name:'Name',value:'Value',inline:true}]}]}));
  const built=builder.build(parsed).toJSON();assert.equal(built.image.url,'https://example.org/a.png');assert.equal(built.fields[0].inline,true);
  for(const invalid of ['bad','[]','{"content":"@everyone"}','{"embeds":[{},{}]}','{"image":{"url":"http://example.org/x"}}','{"title":5}','{"fields":[{"name":"x","value":""}]}','{"color":16777216}']) assert.throws(()=>builder.parseJSON(invalid),invalid);
  assert.throws(()=>builder.validate({description:'a'.repeat(4097)}));
  assert.throws(()=>builder.validate({title:'a'.repeat(256),description:'b'.repeat(4096),footer:{text:'c'.repeat(2000)}}));
  assert.throws(()=>builder.validate({}));
  assert.equal(command.change({title:'x'},'title','').title,undefined);
  assert.equal(command.change({},'color','#ff0000').color,0xff0000);
});

function fixture() {
  const collector=new EventEmitter();collector.stop=reason=>{collector.emit('end',[],reason);};
  const sent=[], replies=[], edits=[];let allow=true, member={id:'user'}, selectedModal;
  const guild={id:'guild',name:'Test',iconURL:()=>null,members:{me:{id:'bot'},fetch:async()=>member}};
  const channel={guild,send:async payload=>{sent.push(payload);},permissionsFor:()=>({has:()=>allow}),toString:()=>'<#channel>'};
  const i={user:{id:'user'},guildId:'guild',guild,channel,memberPermissions:{has:()=>true},options:{getChannel:()=>null,getString:()=>null},reply:async p=>{replies.push(p);i.replied=true;},deferReply:async()=>{i.deferred=true;},editReply:async p=>{edits.push(p);},fetchReply:async()=>({createMessageComponentCollector:()=>collector})};
  const click=(action, overrides={})=>({user:{id:'user'},guildId:'guild',guild,memberPermissions:{has:()=>true},customId:replies[0].components[0].components[0].data.custom_id.replace(/_title$/,`_${action}`),reply:async p=>{replies.push(p);},update:async p=>{edits.push(p);},deferUpdate:async()=>{},showModal:async m=>{selectedModal=m;},awaitModalSubmit:async()=>({user:{id:'user'},guildId:'guild',memberPermissions:{has:()=>true},customId:selectedModal.data.custom_id,fields:{getTextInputValue:()=>overrides.value??''},update:async p=>{edits.push(p);},reply:async p=>{replies.push(p);}}),...overrides});
  return {collector, sent, replies, edits, i, channel, click, noPermission:()=>{allow=false;}, revoke:()=>{member=null;}};
}

test('private builder supports buttons, modal edit, preview, permission checks and one save', async () => {
  const f=fixture();await command.execute(f.i);
  assert.equal(f.replies[0].flags,MessageFlags.Ephemeral);assert.equal(f.replies[0].components.length,3);
  assert.deepEqual(f.replies[0].components.flatMap(row=>row.toJSON().components.map(b=>b.label)),['Title','Description','Color','Image','Thumbnail','JSON','Save','Exit']);
  const collect=f.collector.listeners('collect')[0];
  await collect(f.click('title',{value:'नमस्ते'}));await collect(f.click('description',{value:'Hello @everyone'}));
  assert.equal(f.edits.at(-1).embeds[0].toJSON().title,'नमस्ते');assert.equal(f.sent.length,0);
  await collect(f.click('save'));assert.equal(f.sent.length,1);assert.deepEqual(f.sent[0].allowedMentions,{parse:[]});assert.equal(f.sent[0].embeds[0].toJSON().description,'Hello @everyone');
  await collect(f.click('save'));assert.equal(f.sent.length,1);
});

test('builder rejects strangers, revoked permissions, invalid input and exits without sending', async () => {
  const f=fixture();await command.execute(f.i);const collect=f.collector.listeners('collect')[0];
  await collect(f.click('title',{user:{id:'stranger'}}));assert.match(f.replies.at(-1).content,/Only the person/);
  await collect(f.click('image',{value:'http://bad'}));assert.match(f.replies.at(-1).content,/HTTPS/);
  await collect(f.click('save'));assert.match(f.replies.at(-1).content,/Add a title/);
  await collect(f.click('title',{value:'Hi'}));f.revoke();await collect(f.click('save'));assert.equal(f.sent.length,0);assert.match(f.edits.at(-1).content,/Cannot post/);
  await collect(f.click('exit'));assert.equal(f.sent.length,0);assert.match(f.edits.at(-1).content,/closed/);
});

test('builder expires, JSON input updates preview, and prefix cannot open private builder', async () => {
  const f=fixture();await command.execute(f.i);const collect=f.collector.listeners('collect')[0];
  await collect(f.click('json',{value:'{"title":"JSON","description":"Hello"}'}));assert.equal(f.edits.at(-1).embeds[0].toJSON().title,'JSON');
  f.collector.stop('time');await collect(f.click('save'));assert.equal(f.sent.length,0);assert.match(f.replies.at(-1).content,/no longer active/);
  const p=fixture();p.i.isPrefix=true;await command.execute(p.i);assert.match(p.replies[0].content,/private button builder/);assert.equal(p.sent.length,0);
});

test('direct embed preserves prefix workflow, footer and no mentions, checks permissions', async () => {
  const f=fixture();f.i.isPrefix=true;f.i.options.getString=k=>({title:'Test',description:'One\\ntwo'})[k]??null;
  await command.execute(f.i);assert.equal(f.sent.length,1);const e=f.sent[0].embeds[0].toJSON();assert.equal(e.title,'Test');assert.equal(e.description,'One\ntwo');assert.equal(e.footer.text,'Test');assert.ok(e.timestamp);assert.deepEqual(f.sent[0].allowedMentions,{parse:[]});assert.equal(f.replies.at(-1).embeds.length,1);
  const bad=fixture();bad.i.options.getString=k=>k==='title'?'hi':null;bad.noPermission();await command.execute(bad.i);assert.equal(bad.sent.length,0);
});


test('actual prefix parser keeps existing positional embed arguments', async () => {
  const prefix=require('../utils/prefix');const f=fixture();const out=[];
  const member={permissions:{has:()=>true}};f.i.guild.members.me={id:'bot'};
  const msg={id:'123',content:'!embed "My Title" Hello there friend',guild:f.i.guild,guildId:'guild',channel:f.channel,channelId:'channel',author:{id:'prefix-test-embed'},member,createdTimestamp:Date.now(),client:{commands:new Map([['embed',command]]),user:{username:'Bot',displayAvatarURL:()=>null}},reply:async p=>{out.push(p);return {edit:async()=>{}};}};
  f.channel.send=async payload=>{f.sent.push(payload);};
  assert.equal(await prefix.handle(msg),true);assert.equal(f.sent.length,1);
  const sent=f.sent[0].embeds[0].toJSON();assert.equal(sent.title,'My Title');assert.equal(sent.description,'Hello there friend');assert.equal(out[0].embeds.length,1);
});

test('pending save is single-flight and a save after session timeout never sends', async () => {
  const f=fixture();await command.execute(f.i);const collect=f.collector.listeners('collect')[0];await collect(f.click('title',{value:'Hello'}));
  let resolveMember; f.i.guild.members.fetch=()=>new Promise(resolve=>{resolveMember=resolve;});
  const first=collect(f.click('save')); await new Promise(resolve=>setImmediate(resolve));
  await collect(f.click('save'));assert.match(f.replies.at(-1).content,/Finish the current action/);
  f.collector.stop('time');resolveMember({id:'user'});await first;assert.equal(f.sent.length,0);
});
