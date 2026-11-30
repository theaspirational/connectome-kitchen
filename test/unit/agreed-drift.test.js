import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {Deployment} from '../../dist/deploy.js';
import {agreed_drift} from '../../dist/drift.js';
import * as inputs from '../../dist/inputs.js';
import {realHost} from '../../dist/io/host.js';
import {dumps} from '../../dist/pylike/pydump.js';
import {loads} from '../../dist/pylike/pyjson.js';
// An agreed drift of the running build (src/drift.ts), on the TS engine's class with the oracle's fixtures (its example
// configuration, its cook stub, its fake service manager), as test/unit/deploy-activation.test.js uses them.
// The case is the one of the incident: a deployment with an operator recipe runs build A; the installed recipe of A was
// edited by hand, so its bytes are no longer what A's lock and deployment.json recorded; a new request (another recipe)
// is to be prepared beside it. Without the input that prepare is refused as it is today. With it, exactly the agreed
// bytes are accepted, what was agreed is in the answer before anything is prepared, and every other difference refuses.
const ROOT=path.resolve('.');
const ORACLE=path.join(ROOT,'oracle');
const scratch=path.join(ROOT,'.cache','unit-agreed-drift-'+process.pid);
test.before(()=>{fs.mkdirSync(scratch,{recursive:true});fs.chmodSync(scratch,0o755);});
test.after(()=>fs.rmSync(scratch,{recursive:true,force:true}));

const asked=spawnSync('python3',['-c',`import json,sys
sys.dont_write_bytecode=True
from pathlib import Path
import yaml
root=Path(sys.argv[1])
sys.path.insert(0,str(root/'module_utils'))
from connectome_config import merge_layers,public_catalog
read=lambda name:yaml.safe_load((root/name).read_text())
catalog={}
for file in (root/'connectors').glob('*.yml'):catalog.update(yaml.safe_load(file.read_text()))
config=merge_layers([public_catalog(read('defaults/agent.yml'),catalog),read('examples/private-skeleton/overrides/agent.yml'),{},read('examples/private-skeleton/agents/example/agent.yml')])
print(json.dumps({'config':config,'versions':read('versions.yml'),'python':sys.executable}))`,ORACLE],{encoding:'utf8'});
assert.equal(asked.status,0,asked.stderr);
const example=JSON.parse(asked.stdout);
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const ORIGINAL=Buffer.from('{ "name": "example", "agent": {"systemPrompt": "Verbatim"} }\n');
const EDITED=Buffer.from('{ "name": "example", "agent": {} }\n');
const NEXT=Buffer.from('{ "name": "example", "agent": {"systemPrompt": "Next"} }\n');

/** A deployment with an operator recipe that runs build A, the recipe of A edited by hand, and a request for build B. */
function world(label,{edit=true,operator=true,deployed=true}={}){
 const tmp=path.join(scratch,label);
 fs.mkdirSync(tmp);fs.chmodSync(tmp,0o755);
 const root=path.join(tmp,'agent'),units=path.join(tmp,'units');
 const settings={...example.config,state_dir:path.join(tmp,'runtime-state'),secrets_file:path.join(tmp,'connectome-secrets','example.json')};
 fs.mkdirSync(path.dirname(settings.secrets_file),{mode:0o700});fs.chmodSync(path.dirname(settings.secrets_file),0o700);
 fs.writeFileSync(settings.secrets_file,'{}',{mode:0o600});fs.chmodSync(settings.secrets_file,0o600);
 const cook=[example.python,path.join(ORACLE,'tests/fixtures/cook.py'),'{recipe}','{build_dir}','{state_dir}'];
 const systemctl=[example.python,path.join(ORACLE,'tests/fixtures/systemctl.py'),root];
 const analyze=[example.python,path.join(ORACLE,'tests/fixtures/analyze.py')];
 const above=new Set();for(let current=path.dirname(tmp);;current=path.dirname(current)){above.add(current);if(current==='/')break;}
 const host={...realHost,lstat:target=>above.has(target)?{mode:fs.constants.S_IFDIR|0o755,uid:0,gid:0}:realHost.lstat(target)};
 const provider={EXAMPLE_SECRET:'synthetic-value',UNUSED_SECRET:'never-requested'};
 fs.writeFileSync(path.join(tmp,'track-unit-state'),'');fs.writeFileSync(path.join(tmp,'unit-states.json'),'{}');
 const deployment=(content,{drift,check=false}={})=>{
  let config=loads(JSON.stringify(settings));
  if(content!==null){
   const file=path.join(tmp,'operator-'+sha(content).slice(0,8)+'.json');
   fs.writeFileSync(file,content);
   config=loads(JSON.stringify({...settings,recipe_file:{path:file,sha256:sha(content)}}));
  }
  return new Deployment({root,unit_dir:units,config,versions:loads(JSON.stringify(example.versions)),cook_command:cook,systemctl,check,analyze_command:analyze,host,
   operator_files:inputs.collect(config),...(drift===undefined?{}:{agreed_drift:loads(JSON.stringify(drift))})});
 };
 const secrets=dep=>new Map(dep.names.map(name=>[name,provider[name]]));
 const running=deployment(operator?ORIGINAL:null);
 // Not deployed (a first install): nothing runs, there is no `current` and no build.
 if(deployed){running.prepare();running.activate(secrets(running));}
 const recipe=path.join(running.build,'cook-recipe.json');
 if(deployed&&edit&&operator)fs.writeFileSync(recipe,EDITED);
 const cookCalls=()=>fs.existsSync(path.join(root,'cook-calls'))?fs.readFileSync(path.join(root,'cook-calls'),'utf8').split('\n').filter(Boolean).length:0;
 const live=path.basename(running.build);
 const drift=(files,build=live)=>({build,files});
 return {tmp,root,running,recipe,live,deployment,secrets,cookCalls,drift};
}
const refusal=(word,code='E_LOCK_INVALID')=>error=>{
 assert.equal(error.public?.().error_code,code,String(error?.stack??error));
 assert.match(error.message,word);
 return true;
};
const plain=value=>JSON.parse(dumps(value));

test('no agreed drift: a hand-edited recipe of the running build is refused as today, and nothing new is answered',()=>{
 const w=world('today');
 assert.throws(()=>w.deployment(NEXT).prepare(),refusal(/^invalid operator recipe provenance$/));
 // The refusal of today comes after cook, at the reading of the running build (`_activation_plan`).
 assert.equal(w.cookCalls(),2);
 // An unchanged running build: the answer has no agreed drift in it.
 const clean=world('today-clean',{edit:false});
 const result=clean.deployment(NEXT).prepare();
 assert.equal(result.get('changed'),true);
 assert.equal(result.has('agreed_drift'),false);
 assert.deepEqual([...result.keys()].sort(),['build_dir','changed','plan','secret_names']);
});

test('the exact agreed drift is accepted, recorded before anything is prepared, and carries into the start',()=>{
 const w=world('agreed');
 const drift=w.drift([{path:'cook-recipe.json',sha256:sha(EDITED)}]);
 const evidence={build:w.live,files:[{path:'cook-recipe.json',locked_sha256:sha(ORIGINAL),actual_sha256:sha(EDITED)}]};
 // `plan` (check mode) holds the running build to the drift and says what was agreed, and writes nothing.
 const planned=w.deployment(NEXT,{drift,check:true}).prepare();
 assert.deepEqual(plain(planned.get('agreed_drift')),evidence);
 assert.equal(w.cookCalls(),1);
 const next=w.deployment(NEXT,{drift});
 const prepared=next.prepare();
 assert.equal(prepared.get('changed'),true);
 assert.deepEqual(plain(prepared.get('agreed_drift')),evidence);
 assert.equal(w.cookCalls(),2);
 // The new build's own recipe is the new one, held strictly as before: the drift is of the running build only.
 assert.deepEqual(fs.readFileSync(path.join(next.build,'cook-recipe.json')),NEXT);
 assert.equal(fs.readFileSync(path.join(next.build,'.prepared'),'utf8'),next.request_id);
 // The running build was not written: its edited bytes stay, nothing is restored.
 assert.deepEqual(fs.readFileSync(w.recipe),EDITED);
 // The start with the same drift: the running build is read once more against it, then the new one is activated.
 const again=w.deployment(NEXT,{drift});
 assert.equal(again.prepare().get('changed'),false);
 assert.equal(again.activate(w.secrets(again)).get('changed'),true);
 assert.equal(fs.readlinkSync(path.join(w.root,'current')),next.build);
});

test('a wrong agreed hash, and a drift declared where there is none, are refused before cook runs',()=>{
 const w=world('wrong');
 const before=w.cookCalls();
 assert.throws(()=>w.deployment(NEXT,{drift:w.drift([{path:'cook-recipe.json',sha256:'f'.repeat(64)}])}).prepare(),refusal(/^the running build is not its agreed drift$/));
 // The recorded hash given as the agreed one: no drift is agreed by naming what was locked.
 assert.throws(()=>w.deployment(NEXT,{drift:w.drift([{path:'cook-recipe.json',sha256:sha(ORIGINAL)}])}).prepare(),refusal(/^the running build is not its agreed drift$/));
 assert.equal(w.cookCalls(),before);
 assert.equal(fs.existsSync(path.join(w.root,'builds',w.deployment(NEXT).request_id)),false);
 // Declared but absent: the running build has its recorded bytes again, and the drift still names the edited ones.
 const clean=world('absent',{edit:false});
 assert.throws(()=>clean.deployment(NEXT,{drift:clean.drift([{path:'cook-recipe.json',sha256:sha(EDITED)}])}).prepare(),refusal(/^the running build is not its agreed drift$/));
 // And the unchanged file declared with its own recorded digest: that is no drift, and no drift is agreed by it.
 assert.throws(()=>clean.deployment(NEXT,{drift:clean.drift([{path:'cook-recipe.json',sha256:sha(ORIGINAL)}])}).prepare(),refusal(/^the running build is not its agreed drift$/));
 assert.equal(clean.cookCalls(),1);
});

test('an undeclared drift beside the agreed one is refused: every other checked file still has to match',()=>{
 const drift=w=>w.drift([{path:'cook-recipe.json',sha256:sha(EDITED)}]);
 // A unit record of the lock whose file no longer has the recorded digest.
 const units=world('undeclared-unit');
 const source=path.join(units.running.build,'other.service'),lock=path.join(units.running.build,'connectome.lock');
 fs.writeFileSync(source,'[Service]\nExecStart=/bin/true\n');
 const data=loads(fs.readFileSync(lock));
 data.set('units',[new Map([['path','other.service'],['sha256',sha(fs.readFileSync(source))]])]);
 fs.writeFileSync(lock,dumps(data));
 fs.writeFileSync(source,'[Service]\nExecStart=/bin/false\n');
 assert.throws(()=>units.deployment(NEXT,{drift:drift(units)}).prepare(),refusal(/^unit output digest mismatch$/));
 // The lock's own recipe digest rewritten to the edited bytes: the lock no longer says what deployment.json says.
 const relocked=world('undeclared-lock');
 const file=path.join(relocked.running.build,'connectome.lock'),rewritten=loads(fs.readFileSync(file));
 rewritten.get('recipe').set('sha256',sha(EDITED));
 fs.writeFileSync(file,dumps(rewritten));
 assert.throws(()=>relocked.deployment(NEXT,{drift:drift(relocked)}).prepare(),refusal(/^the running build is not its agreed drift$/));
 // The installed copy with the agreed bytes but another mode: still the strict reading of the installed recipe.
 const mode=world('undeclared-mode');
 fs.chmodSync(mode.recipe,0o644);
 assert.throws(()=>mode.deployment(NEXT,{drift:drift(mode)}).prepare(),refusal(/^installed recipe mode or owner mismatch$/));
 // The agreed bytes behind a symbolic link out of the build.
 const linked=world('undeclared-link');
 const outside=path.join(linked.tmp,'outside.json');
 fs.writeFileSync(outside,EDITED,{mode:0o600});fs.rmSync(linked.recipe);fs.symlinkSync(outside,linked.recipe);
 assert.throws(()=>linked.deployment(NEXT,{drift:drift(linked)}).prepare(),refusal(/^the running build is not its agreed drift$/));
 for(const w of [units,relocked,mode,linked])assert.equal(w.cookCalls(),1);
});

test('a path that is not the installed recipe is refused: traversal, absolute, outside the build, any other file',()=>{
 const w=world('paths');
 const good={path:'cook-recipe.json',sha256:sha(EDITED)};
 for(const name of ['../cook-recipe.json','./cook-recipe.json','/etc/passwd',path.join(w.running.build,'cook-recipe.json'),'sub/../cook-recipe.json',
  'cook-recipe.json/','app/host-bridge.patch','connectome.lock','deployment.json','other.service','../../state/ownership.json','','cook-recipe.json\u0000']){
  assert.throws(()=>w.deployment(NEXT,{drift:w.drift([{path:name,sha256:sha(EDITED)}])}),refusal(/^invalid agreed drift$/),JSON.stringify(name));
  assert.throws(()=>w.deployment(NEXT,{drift:w.drift([good,{path:name,sha256:sha(EDITED)}])}),refusal(/^invalid agreed drift$/),JSON.stringify(name));
 }
 assert.equal(w.cookCalls(),1);
});

test('the drift is of the build current names, and of no other',()=>{
 const w=world('builds');
 const files=[{path:'cook-recipe.json',sha256:sha(EDITED)}];
 const next=w.deployment(NEXT);
 assert.throws(()=>w.deployment(NEXT,{drift:w.drift(files,next.request_id)}).prepare(),refusal(/^an agreed drift is of the running build, never of the requested one$/));
 assert.throws(()=>w.deployment(NEXT,{drift:w.drift(files,'0'.repeat(64))}).prepare(),refusal(/^an agreed drift names a build that current does not name$/));
 assert.throws(()=>w.deployment(NEXT,{drift:w.drift(files,'0'.repeat(64))}).activate(w.secrets(next)),refusal(/^an agreed drift names a build that current does not name$/));
 assert.equal(w.cookCalls(),1);
});

test('nothing deployed (a first install): a declared drift is refused before anything is written; null is absence',()=>{
 const w=world('first-install',{deployed:false});
 assert.equal(fs.existsSync(w.root),false);
 const files=[{path:'cook-recipe.json',sha256:sha(EDITED)}];
 // Whatever build it names, a drift cannot be of a build that does not run: refused in plan and apply, before cook,
 // before the root of the deployment is made.
 for(const check of [true,false]){
  assert.throws(()=>w.deployment(NEXT,{drift:w.drift(files,'0'.repeat(64)),check}).prepare(),refusal(/^an agreed drift names a build that current does not name$/));
  assert.equal(fs.existsSync(w.root),false);
 }
 assert.equal(w.cookCalls(),0);
 // The engine option (as EngineOptions.agreed_drift, src/engine.ts) treats null as absence: it agrees nothing and the
 // first install is planned as without it. The runner's document boundary is stricter and refuses a present null.
 const asNull=w.deployment(NEXT,{drift:null,check:true});
 assert.equal(asNull.agreed_drift,null);
 assert.equal(asNull.prepare().has('agreed_drift'),false);
 assert.equal(w.cookCalls(),0);
});

test('a running build without an operator recipe has nothing to drift: a declared recipe drift is refused',()=>{
 const w=world('no-operator',{operator:false});
 assert.equal(fs.existsSync(w.recipe),false);
 // Without the input the next request (with a recipe) is prepared as today.
 const plain=w.deployment(NEXT,{check:true}).prepare();
 assert.equal(plain.has('agreed_drift'),false);
 assert.throws(()=>w.deployment(NEXT,{drift:w.drift([{path:'cook-recipe.json',sha256:sha(EDITED)}])}).prepare(),refusal(/^agreed drift names a file the build does not hold to a digest$/));
 assert.equal(w.cookCalls(),1);
});

/**
 * The second drift of the incident: the host bridge in the running build's app checkout. Four files changed (two
 * sources, the package file and the lock file of Bun) and two added that no lock names. The four are also entered in
 * the lock's `outputs` with the digests of their bytes before the patch, as if cook had recorded them: what kitchen
 * holds of a lock's outputs is their schema, never their bytes, so neither the changed nor the added files are read.
 */
function bridge(w){
 const app=path.join(w.running.build,'app'),file=name=>path.join(app,name);
 const changed=['src/headless.ts','src/modules/fleet-types.ts','package.json','bun.lock'],added=['src/provider-wait-ipc.ts','scripts/provider-wait-ipc.mjs'];
 for(const name of changed){fs.mkdirSync(path.dirname(file(name)),{recursive:true});fs.writeFileSync(file(name),'cooked '+name+'\n');}
 const lock=path.join(w.running.build,'connectome.lock'),data=loads(fs.readFileSync(lock));
 data.set('outputs',loads(JSON.stringify(changed.map(name=>({path:'app/'+name,mode:0o644,sha256:sha(fs.readFileSync(file(name)))})))));
 fs.writeFileSync(lock,dumps(data));
 for(const name of changed)fs.appendFileSync(file(name),'// host bridge (uncommitted)\n');
 for(const name of added){fs.mkdirSync(path.dirname(file(name)),{recursive:true});fs.writeFileSync(file(name),'// host bridge: new file\n');}
 return {changed,added};
}

test('both drifts of the incident: the recipe edit and the host bridge in app/; only the recipe refuses, and only it is agreed',()=>{
 const w=world('bridge');
 const {changed,added}=bridge(w);
 // No input: refused, for the recipe only (after cook, at the reading of the running build, as today).
 assert.throws(()=>w.deployment(NEXT).prepare(),refusal(/^invalid operator recipe provenance$/));
 // The files of the bridge cannot be agreed: there is no digest kitchen holds them to.
 for(const name of [...changed,...added])assert.throws(()=>w.deployment(NEXT,{drift:w.drift([{path:'cook-recipe.json',sha256:sha(EDITED)},{path:'app/'+name,sha256:'c'.repeat(64)}])}),refusal(/^invalid agreed drift$/),name);
 // The recipe agreed, the bridge as it is: prepared, and only the recipe is in what was agreed.
 const drift=w.drift([{path:'cook-recipe.json',sha256:sha(EDITED)}]);
 const next=w.deployment(NEXT,{drift});
 const prepared=next.prepare();
 assert.deepEqual(plain(prepared.get('agreed_drift')),{build:w.live,files:[{path:'cook-recipe.json',locked_sha256:sha(ORIGINAL),actual_sha256:sha(EDITED)}]});
 const again=w.deployment(NEXT,{drift});
 assert.equal(again.prepare().get('changed'),false);
 assert.equal(again.activate(w.secrets(again)).get('changed'),true);
 assert.equal(fs.readlinkSync(path.join(w.root,'current')),next.build);
 // The bridge alone, with the recipe as recorded: nothing refuses and nothing is to be agreed.
 const alone=world('bridge-alone',{edit:false});
 bridge(alone);
 const plainly=alone.deployment(NEXT).prepare();
 assert.equal(plainly.get('changed'),true);
 assert.equal(plainly.has('agreed_drift'),false);
});

test('the record is closed',()=>{
 const build='a'.repeat(64),entry={path:'cook-recipe.json',sha256:'b'.repeat(64)};
 const ok=agreed_drift(loads(JSON.stringify({build,files:[entry]})));
 assert.deepEqual([ok.build,[...ok.files]],[build,[['cook-recipe.json','b'.repeat(64)]]]);
 for(const value of [null,[],'x',{build},{files:[entry]},{build,files:[]},{build,files:{}},{build,files:[entry],extra:1},{build:'A'.repeat(64),files:[entry]},
  {build:'a'.repeat(63),files:[entry]},{build,files:[entry,entry]},{build,files:[{...entry,sha256:'B'.repeat(64)}]},{build,files:[{...entry,sha256:'b'.repeat(40)}]},
  {build,files:[{...entry,locked:'c'.repeat(64)}]},{build,files:[{path:'cook-recipe.json'}]},{build,files:[{...entry,path:1}]},{build,files:[[entry.path,entry.sha256]]}]){
  assert.throws(()=>agreed_drift(loads(JSON.stringify(value))),/^LockError: invalid agreed drift$|invalid agreed drift/,JSON.stringify(value));
 }
});
