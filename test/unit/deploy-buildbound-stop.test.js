import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {Deployment} from '../../dist/deploy.js';
import {realHost} from '../../dist/io/host.js';
import {loads} from '../../dist/pylike/pyjson.js';
// The build-bound unit's stop of a unit _install retires (src/deploy.ts, Deployment._install), on the TS engine's class
// and the oracle's fixtures (its example configuration, cook stub, fake service manager and verifier double, as
// test/unit/deploy-activation.test.js). A declared divergence from the oracle (deploy.py:1158-1186 stops such a unit with
// no proof; docs/port-notes.md, "Where the port deliberately differs from the oracle"): the stop goes through
// Deployment._recovery_stop, which sends it only once the manager shows, right before it, the unit loaded from the
// release's own link, drop-in and environment file. The release is the one the retired unit was installed from: the
// previous release when an activation renames the unit (another configured `name`), the candidate when a failed
// activation's rollback retires the candidate's renamed unit. The oracle's fake manager answers no multi-property `show`,
// so a thin wrapper answers that one from the unit files on disk (a unit is loaded as installed), or, once a file
// `foreign` exists beside it, from another fragment of the same name (made by a restart of the unit a file
// `foreign-after-restart-of` names); every other call is the oracle's fake's (a restart of the unit a file
// `fail-restart-of` names is then answered as failed).
const ROOT=path.resolve('.');
const ORACLE=path.join(ROOT,'oracle');
const scratch=path.join(ROOT,'.cache','unit-buildbound-stop-'+process.pid);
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

const WRAPPER=`import json, runpy, sys
from pathlib import Path
units = Path(sys.argv[1]); root = Path(sys.argv[2]); args = sys.argv[3:]
words = args[1:] if args and args[0] in ('--user', '--system') else args
if words and words[0] == 'show' and '-p' in words and ',' in words[words.index('-p') + 1]:
    with (root.parent / 'wrapper-calls').open('a') as stream: stream.write(json.dumps(args) + '\\n')
    name = words[-1]; link = units / name; dropins = units / (name + '.d')
    states = json.loads((root.parent / 'unit-states.json').read_text()) if (root.parent / 'unit-states.json').exists() else {}
    state = states.get('user:' + name, 'inactive'); foreign = (root.parent / 'foreign').exists()
    envs = [line[len('EnvironmentFile='):] for conf in sorted(dropins.glob('*.conf')) for line in conf.read_text().splitlines()
            if line.startswith('EnvironmentFile=')] if dropins.is_dir() and not foreign else []
    values = {'ActiveState': state, 'SubState': 'running' if state == 'active' else 'dead', 'MainPID': '4242' if state == 'active' else '0',
              'LoadState': 'loaded' if foreign or link.exists() else 'not-found',
              'FragmentPath': str(root.parent / 'elsewhere' / name) if foreign else str(link) if link.exists() else '',
              'DropInPaths': '' if foreign or not dropins.is_dir() else ' '.join(str(conf) for conf in sorted(dropins.glob('*.conf'))),
              'NeedDaemonReload': 'no'}
    for prop in words[words.index('-p') + 1].split(','):
        if prop == 'EnvironmentFiles':
            for env in envs: print('EnvironmentFiles=' + env + ' (ignore_errors=no)')
        else: print(prop + '=' + values[prop])
    sys.exit(0)
named = lambda leaf: words and words[0] == 'restart' and (root.parent / leaf).exists() and (root.parent / leaf).read_text() == words[-1]
if named('foreign-after-restart-of'): (root.parent / 'foreign').write_text('')
failing = named('fail-restart-of')
sys.argv = [sys.argv[0], str(root)] + args
try: runpy.run_path(${JSON.stringify(path.join(ORACLE,'tests/fixtures/systemctl.py'))}, run_name='__main__')
except SystemExit as exit: code = exit.code
else: code = 0
sys.exit(1 if failing else code)
`;

function fixture(label){
 const tmp=path.join(scratch,label);
 fs.mkdirSync(tmp);fs.chmodSync(tmp,0o755);
 const root=path.join(tmp,'agent'),units=path.join(tmp,'units');
 const settings={...example.config,state_dir:path.join(tmp,'runtime-state'),secrets_file:path.join(tmp,'connectome-secrets','example.json')};
 fs.mkdirSync(path.dirname(settings.secrets_file),{mode:0o700});fs.chmodSync(path.dirname(settings.secrets_file),0o700);
 fs.writeFileSync(settings.secrets_file,'{}',{mode:0o600});fs.chmodSync(settings.secrets_file,0o600);
 const wrapper=path.join(tmp,'systemctl-wrapper.py');fs.writeFileSync(wrapper,WRAPPER);
 const cook=[example.python,path.join(ORACLE,'tests/fixtures/cook.py'),'{recipe}','{build_dir}','{state_dir}'];
 const systemctl=[example.python,wrapper,units,root];
 const analyze=[example.python,path.join(ORACLE,'tests/fixtures/analyze.py')];
 const provider={EXAMPLE_SECRET:'synthetic-value',UNUSED_SECRET:'never-requested'};
 const above=new Set();for(let current=path.dirname(tmp);;current=path.dirname(current)){above.add(current);if(current==='/')break;}
 const host={...realHost,lstat:target=>above.has(target)?{mode:fs.constants.S_IFDIR|0o755,uid:0,gid:0}:realHost.lstat(target)};
 const deployment=name=>new Deployment({root,unit_dir:units,config:loads(JSON.stringify({...settings,activation:'start',name})),versions:loads(JSON.stringify(example.versions)),
  cook_command:cook,systemctl,check:false,analyze_command:analyze,host});
 const secrets=plan=>new Map(plan.get('secret_names').map(name=>[name,provider[name]]));
 const apply=dep=>dep.activate(secrets(dep.prepare()));
 const calls=()=>{const file=path.join(root,'systemctl-calls');return fs.existsSync(file)?fs.readFileSync(file,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line)):[];};
 const stops=()=>calls().filter(call=>call.includes('stop')).map(call=>call.at(-1));
 const shown=()=>{const file=path.join(tmp,'wrapper-calls');return fs.existsSync(file)?fs.readFileSync(file,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line).at(-1)):[];};
 fs.writeFileSync(path.join(tmp,'track-unit-state'),'');fs.writeFileSync(path.join(tmp,'unit-states.json'),'{}');
 return {tmp,root,units,deployment,apply,secrets,stops,shown};
}
const A='connectome-alpha.service',B='connectome-beta.service';

test('build-bound rename: the previous release\'s unit is stopped once it is shown loaded from that release (its link, drop-in and environment file)',()=>{
 const {root,units,deployment,apply,stops,shown}=fixture('rename');
 const first=deployment('alpha');apply(first);
 assert.deepEqual(stops(),[]);
 const second=deployment('beta');
 assert.notEqual(second.build,first.build);
 assert.equal(apply(second).get('changed'),true);
 assert.deepEqual(stops(),[A],'the previous release\'s unit is stopped');
 assert.deepEqual(shown(),[A],'shown right before that stop');
 assert.equal(fs.readlinkSync(path.join(root,'current')),second.build);
 assert.equal(fs.existsSync(path.join(units,A)),false,'the previous unit is retired');
 assert.equal(fs.readlinkSync(path.join(units,B)),path.join(second.build,B));
});

test('build-bound rename: a same-name unit loaded from another fragment gets no stop; the activation fails and is rolled back',()=>{
 const {tmp,root,units,deployment,apply,stops}=fixture('rename-foreign');
 const first=deployment('alpha');apply(first);
 fs.writeFileSync(path.join(tmp,'foreign'),'');
 const second=deployment('beta');
 assert.throws(()=>apply(second),error=>error.restored===true&&error.step==='unit installation');
 assert.deepEqual(stops(),[],'no stop is sent to the other fragment');
 assert.equal(fs.readlinkSync(path.join(root,'current')),first.build);
 assert.equal(fs.readlinkSync(path.join(units,A)),path.join(first.build,A),'the previous unit is in place');
 assert.equal(fs.existsSync(path.join(units,B)),false);
});

for(const foreign of [false,true]){
 test('build-bound rename whose candidate\'s restart fails: the rollback '+(foreign
  ?'gets no proof of the candidate\'s unit (another fragment): no stop, not restored'
  :'stops the candidate\'s unit, shown loaded from the candidate, and restores the previous release'),()=>{
  const {tmp,root,units,deployment,apply,secrets,stops,shown}=fixture('rollback-'+foreign);
  const first=deployment('alpha');apply(first);
  const second=deployment('beta');
  const plan=second.prepare();
  fs.writeFileSync(path.join(tmp,'fail-restart-of'),B);
  // Another fragment under the candidate's name once its restart is issued: after the previous unit's proven stop.
  if(foreign)fs.writeFileSync(path.join(tmp,'foreign-after-restart-of'),B);
  assert.throws(()=>second.activate(secrets(plan)),error=>error.restored===!foreign&&error.step==='unit installation');
  assert.deepEqual(stops(),foreign?[A]:[A,B],foreign?'the previous unit only (shown as its own before the other fragment)':'the previous unit, then the candidate\'s');
  assert.deepEqual(shown(),[A,B],'shown right before each stop');
  if(foreign){
   assert.equal(fs.existsSync(path.join(units,B)),true,'the candidate\'s unit is not retired without its stop');
  }else{
   assert.equal(fs.readlinkSync(path.join(root,'current')),first.build);
   assert.equal(fs.readlinkSync(path.join(units,A)),path.join(first.build,A));
   assert.equal(fs.existsSync(path.join(units,B)),false);
  }
 });
}
