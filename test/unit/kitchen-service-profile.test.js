import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { backupChecks, backupUnits, offerBackup } from '../../dist/kitchen/backup.js';
import { askAnswer } from '../../dist/kitchen/install-answers.js';
import { renderRecipe } from '../../dist/kitchen/recipe.js';
import { validatePinnedRecipe } from '../../dist/kitchen/ops.js';

test('a disabled connector has no secret or launcher, maps and integer slots are typed', () => {
  const recipe = { agent: { limit: null }, mcpServers: { bot: {env:{BOT_TOKEN_FILE:'${BOT_TOKEN_FILE}'}} },
    extensions: { memory: { config: { ordinaryConnectors:{bot:{}}, delay:null } } } };
  const decl = { paths:{data_dir:'/tmp/data'}, agent: { provider:'mock', model:'mock', bindings:[
    {at:'/agent/limit',value:'parameters.limit'},
    {at:'/extensions/memory/config/delay',value:'parameters.ttl',map:{'5m':300000}},
  ] }, parameters:{bot:{kind:'optional_id',connector:'bot',default:'off'},limit:{kind:'integer',default:'160000'},ttl:{kind:'word',default:'5m'}} };
  validatePinnedRecipe(Buffer.from(JSON.stringify(recipe)),decl);
  assert.throws(()=>validatePinnedRecipe(Buffer.from(JSON.stringify(recipe)),{...decl,settings:{bot:'123'}}));
  renderRecipe(recipe,decl);
  assert.deepEqual(recipe.mcpServers,{});
  assert.equal(recipe.agent.limit,160000);
  assert.deepEqual(recipe.extensions.memory.config,{ordinaryConnectors:{},delay:300000});
});

test('a binding can name a folder of the data directory, and not a file and a folder at once', () => {
  const recipe = { agent: {}, uploads: null };
  renderRecipe(recipe, { paths: { data_dir: '/tmp/data' }, agent: { provider: 'mock', model: 'mock', bindings: [{ at: '/uploads', value: 'paths.data_dir', folder: 'sent' }] } });
  assert.equal(recipe.uploads, '/tmp/data/sent');
});

test('an optional owner ID prompts only on opt-in and rejects invalid IDs',async()=>{
  const answers=['-3','0','123456789012345678901','12345'];
  const prompt={key:'settings.owner',label:'Owner',required:false};
  const template={parameters:{owner:{kind:'optional_id',connector:'bot'}}};
  const interview={confirm:async()=>false,text:async()=>answers.shift()};
  const ui={note(){}};
  assert.equal(await askAnswer(interview,prompt,template,ui,'off'),'off');
  assert.equal(answers.length,4);
  interview.confirm=async()=>true;
  assert.equal(await askAnswer(interview,prompt,template,ui,'off'),'12345');
  assert.equal(answers.length,0);
});

test('backup requires opt-in, pins origin, pushes only committed main, can be removed',async t=>{
  const dir=fs.mkdtempSync(path.join(os.homedir(),'.kitchen-backup-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const repo=path.join(dir,'state'),url=path.join(dir,'private.git'),unit_dir=path.join(dir,'units');
  const git=(...args)=>execFileSync('/usr/bin/git',args,{encoding:'utf8'}).trim();
  git('init','-q','-b','main',repo);
  git('init','-q','--bare','-b','main',url);
  git('-C',repo,'remote','add','origin',url);
  git('-C',repo,'-c','user.name=Demo','-c','user.email=demo@example.invalid','commit','-qm','demo','--allow-empty');
  const ctx={uid:process.getuid(),changes:[],decl:{paths:{unit_dir},tools:{git:'/usr/bin/git',systemctl:'/bin/true'}}};
  const ui={interview:{confirm:async()=>false},note(){},success(){}};
  assert.equal(await offerBackup(ctx,ui,repo,url),'manual');
  assert(!fs.existsSync(unit_dir));
  ui.interview.confirm=async()=>true;
  assert.equal(await offerBackup(ctx,ui,repo,url),'scheduled');
  const {name,service,timer}=backupUnits(repo,url,ctx.decl.tools.git);
  const files=['service','timer'].map(s=>path.join(unit_dir,name+'.'+s));
  assert.deepEqual(files.map(f=>fs.readFileSync(f,'utf8')),[service,timer]);
  const run=key=>spawnSync('/bin/sh',['-ec',service.split('\n').find(l=>l.startsWith(key+'=')).slice(key.length+1)]).status;
  assert.equal(run('ExecCondition'),0);
  assert.equal(run('ExecStart'),0);
  assert.equal(git('-C',repo,'rev-parse','main'),git('-C',url,'rev-parse','main'));
  // How the last push ended, for readback: the manager's own words, faked here.
  const systemctl=path.join(dir,'systemctl');
  const said=(schedule,...lines)=>{
    fs.writeFileSync(systemctl,'#!/bin/sh\n[ "$*" = "--user show --property=Result,ExecMainExitTimestamp '+name+'.service" ] || exit 1\nprintf "%s\\n" '+lines.map(l=>"'"+l+"'").join(' ')+'\n',{mode:0o700});
    return backupChecks({state:{memory:{kind:'git'}},paths:{state:dir,data_dir:dir,unit_dir:schedule?unit_dir:dir,resources:{memory:repo}},tools:{git:'/usr/bin/git',systemctl}});
  };
  const at='ExecMainExitTimestamp=Sat 2026-12-26 03.00 UTC';
  assert.deepEqual(said(true,'Result=success',at),[{name:'backup.memory',ok:true,detail:'the last push of the memory backup went through at Sat 2026-12-26 03.00 UTC'}]);
  const [failed]=said(true,'Result=exit-code',at);
  assert.equal(failed.ok,false);
  assert.match(failed.detail,/^the last push of the memory backup failed at Sat 2026-12-26 03.00 UTC \(exit-code\)\. .*systemctl --user status kitchen-backup-/u);
  assert.match(said(true,'Result=exec-condition','ExecMainExitTimestamp=')[0].detail,/not backed up: origin is no longer the destination/u);
  assert.deepEqual([said(true,'Result=success','ExecMainExitTimestamp='),said(false,'Result=exit-code',at)],[[],[]]);
  git('-C',repo,'remote','set-url','origin',url+'-changed');
  assert.notEqual(run('ExecCondition'),0);
  assert.equal(await offerBackup(ctx,ui,repo),'disabled');
  assert(files.every(file=>!fs.existsSync(file)));
});
