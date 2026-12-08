// Shared fixture of the stable_launch tests: the oracle's example configuration and cook stub (as
// test/unit/deploy-activation.test.js), with two test secrets (one direct, one connector-secret file), and a fake user
// service manager. Not a test file itself (the suite runs test/unit/*.test.js).
//
// The fake is systemd's Type=simple as far as these tests rely on it (checked against systemd 255 with throwaway
// transient units):
//   - start/restart run ExecStartPre= and ExecCondition= synchronously, in order, before the job returns. ExecCondition
//     1-254 skips the unit (inactive, the job succeeds, no restart); 255 or ExecStartPre non-zero fails the job (exit 1).
//   - ExecStart= is forked and the job returns at once: the unit is active while it runs. As with RemainAfterExit, an
//     ExecStart that exited 0 still counts as active; a non-zero exit is failed (no automatic restart is modelled).
//   - every Exec line gets the unit's WorkingDirectory= (else $HOME), Environment= and EnvironmentFile= (drop-ins too).
//   - stop kills the running ExecStart's process group; restart is stop + start; start of an active unit does nothing.
//   - with <tmp>/fail-start present, a start or restart fails (exit 1, unit failed) before any Exec line runs.
//   - with <tmp>/start-timeout-s present, ExecCondition runs under that bound, as TimeoutStartSec=
//     does: on expiry its whole process group is killed (GNU timeout, as systemd kills the cgroup) and the start fails
//     (exit 1, unit failed); no restart is modelled.
//   - `show -p <properties> --all` (or `--value`) answers the unit's state and its running ExecStart's process (0 once it exited, or
//     when none runs), and its definition: LoadState, FragmentPath (the unit file; not-found and empty without one),
//     DropInPaths (none), EnvironmentFiles (systemd 255: no line without one) and NeedDaemonReload (no). With
//     <tmp>/foreign-fragment-when naming a path that exists, the manager shows the unit loaded from another fragment
//     (<tmp>/elsewhere/<unit>), as a same-name unit of higher priority would be. Every other `show` answers only the
//     EnvironmentFile= lines, as before.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {Deployment} from '../../dist/deploy.js';
import {realHost} from '../../dist/io/host.js';
import {loads} from '../../dist/pylike/pyjson.js';

const ROOT = path.resolve('.');
const ORACLE = path.join(ROOT, 'oracle');
export const UNIT = 'connectome-example.service';

const asked = spawnSync('python3', ['-c', `import json,sys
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
print(json.dumps({'config':config,'versions':read('versions.yml'),'python':sys.executable}))`, ORACLE], {encoding: 'utf8'});
assert.equal(asked.status, 0, asked.stderr);
export const example = JSON.parse(asked.stdout);

const FAKE_SYSTEMCTL = `import fs from 'node:fs';
import path from 'node:path';
import {spawn, spawnSync} from 'node:child_process';
const [tmp, units, ...args] = process.argv.slice(2);
fs.appendFileSync(path.join(tmp, 'calls'), JSON.stringify(args) + '\\n');
const words = args[0] === '--user' ? args.slice(1) : args;
const verb = words[0], name = words.at(-1), file = path.join(tmp, 'states.json');
const states = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {runs: []};
const save = () => fs.writeFileSync(file, JSON.stringify(states));
const unit = () => {
  const texts = [fs.readFileSync(path.join(units, name), 'utf8')];
  const dir = path.join(units, name + '.d');
  if (fs.existsSync(dir)) for (const leaf of fs.readdirSync(dir).sort()) texts.push(fs.readFileSync(path.join(dir, leaf), 'utf8'));
  const keys = {};
  for (const line of texts.join('\\n').split('\\n')) { const m = line.match(/^([A-Za-z]+)=(.*)$/u); if (m) (keys[m[1]] ??= []).push(m[2]); }
  const env = {PATH: '/usr/bin:/bin', HOME: tmp};
  for (const pair of keys.Environment ?? []) { const at = pair.indexOf('='); env[pair.slice(0, at)] = pair.slice(at + 1); }
  for (const envFile of keys.EnvironmentFile ?? []) for (const line of fs.readFileSync(envFile, 'utf8').split('\\n')) {
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)="(.*)"$/u); if (m) env[m[1]] = m[2].replace(/\\\\(.)/gu, '$1');
  }
  return {keys, env, cwd: (keys.WorkingDirectory ?? [tmp]).at(-1)};
};
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const stop = () => {
  const s = states[name];
  if (s?.pid && !fs.existsSync(s.status)) {
    try { process.kill(-s.pid, 'SIGTERM'); } catch {}
    for (let i = 0; i < 200 && alive(s.pid); i++) sleep(10);
    if (!fs.existsSync(s.status)) fs.writeFileSync(s.status, 'killed');
  }
  states[name] = {state: 'inactive'};
};
const PROPERTIES = ['ActiveState', 'SubState', 'MainPID', 'LoadState', 'FragmentPath', 'DropInPaths', 'EnvironmentFiles', 'NeedDaemonReload'];
const run = (line, u) => { const argv = line.trim().split(/\\s+/u); return spawnSync(argv[0], argv.slice(1), {cwd: u.cwd, env: u.env, stdio: 'ignore'}).status; };
if (verb === 'start' || verb === 'restart') {
  if (verb === 'start' && states[name]?.state === 'active') process.exit(0);
  stop();
  if (fs.existsSync(path.join(tmp, 'fail-start'))) { states[name] = {state: 'failed'}; save(); process.exit(1); }
  const u = unit();
  for (const line of u.keys.ExecStartPre ?? []) if (run(line, u) !== 0) { states[name] = {state: 'failed'}; save(); process.exit(1); }
  const bound = fs.existsSync(path.join(tmp, 'start-timeout-s')) ? fs.readFileSync(path.join(tmp, 'start-timeout-s'), 'utf8').trim() : null;
  for (const line of u.keys.ExecCondition ?? []) {
    const status = bound === null ? run(line, u) : run('/usr/bin/timeout -s KILL ' + bound + ' ' + line, u);
    if (bound !== null && status === 137) { states[name] = {state: 'failed'}; save(); process.exit(1); }
    if (status === 0) continue;
    states[name] = {state: status > 0 && status < 255 ? 'inactive' : 'failed'}; save();
    process.exit(status > 0 && status < 255 ? 0 : 1);
  }
  const status = path.join(tmp, 'run-' + states.runs.length + '.status'), argv = u.keys.ExecStart.at(-1).trim().split(/\\s+/u);
  const child = spawn('/bin/sh', ['-c', '"$@"; echo $? >' + JSON.stringify(status), 'sh', ...argv], {cwd: u.cwd, env: u.env, detached: true, stdio: 'ignore'});
  child.unref();
  states.runs.push(status); states[name] = {state: 'active', pid: child.pid, status}; save();
} else if (verb === 'stop') { stop(); save(); }
else if (verb === 'is-active') {
  const s = states[name], done = s?.status && fs.existsSync(s.status) ? fs.readFileSync(s.status, 'utf8').trim() : null;
  process.exit(s?.state === 'active' && (done === null || done === '0') && !fs.existsSync(path.join(tmp, 'fail-health')) ? 0 : 3);
} else if (verb === 'show' && words[words.indexOf('-p') + 1].split(',').every(p => PROPERTIES.includes(p))) {
  const s = states[name] ?? {state: 'inactive'}, running = s.state === 'active' && s.pid && !(s.status && fs.existsSync(s.status));
  const onDisk = fs.existsSync(path.join(units, name)), trigger = path.join(tmp, 'foreign-fragment-when');
  const foreign = fs.existsSync(trigger) && fs.existsSync(fs.readFileSync(trigger, 'utf8').trim());
  const values = {ActiveState: s.state, SubState: s.state === 'active' ? 'running' : s.state === 'failed' ? 'failed' : 'dead', MainPID: running ? s.pid : 0,
    LoadState: onDisk || foreign ? 'loaded' : 'not-found', FragmentPath: foreign ? path.join(tmp, 'elsewhere', name) : onDisk ? path.join(units, name) : '',
    DropInPaths: '', NeedDaemonReload: 'no'};
  const key = words.includes('--value') ? '' : null;
  for (const p of words[words.indexOf('-p') + 1].split(',')) {
    if (p !== 'EnvironmentFiles') process.stdout.write((key ?? p + '=') + values[p] + '\\n');
    else if (onDisk) for (const envFile of unit().keys.EnvironmentFile ?? []) process.stdout.write((key ?? 'EnvironmentFiles=') + envFile + ' (ignore_errors=no)\\n');
  }
} else if (verb === 'show') {
  const files = fs.existsSync(path.join(units, name)) ? unit().keys.EnvironmentFile ?? [] : [];
  process.stdout.write(files.map(envFile => envFile + ' (ignore_errors=no)\\n').join(''));
}
`;

/**
 * The launch check: logs the build and the release's direct secret; refuses (after 300 ms) if told to, for the build or
 * the secret; hangs (60 s) if told to for the build (hang-<build>), as a Host check that never answers.
 */
const FAKE_CHECK = `import fs from 'node:fs';
import path from 'node:path';
const [log, build] = process.argv.slice(2);
fs.appendFileSync(log, 'check ' + path.basename(build).slice(0, 8) + ' ' + process.env.EXAMPLE_SECRET + '\\n');
if (fs.existsSync(path.join(path.dirname(log), 'hang-' + path.basename(build)))) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);
if (fs.existsSync(path.join(path.dirname(log), 'refuse-' + path.basename(build)))
  || fs.existsSync(path.join(path.dirname(log), 'refuse-secret-' + process.env.EXAMPLE_SECRET))) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
  process.exit(1);
}
`;

const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function fixture(scratch, label) {
  const tmp = path.join(scratch, label);
  fs.mkdirSync(tmp); fs.chmodSync(tmp, 0o755);
  const root = path.join(tmp, 'agent'), units = path.join(tmp, 'units'), log = path.join(tmp, 'launch-log');
  const settings = {...example.config, secrets_file: path.join(tmp, 'connectome-secrets', 'example.json'),
    required_secrets: ['EXAMPLE_SECRET'], secret_files: [{env: 'EXAMPLE_FILE', secret: 'EXAMPLE_KEY'}]};
  fs.mkdirSync(path.dirname(settings.secrets_file), {mode: 0o700}); fs.chmodSync(path.dirname(settings.secrets_file), 0o700);
  fs.writeFileSync(settings.secrets_file, '{}', {mode: 0o600}); fs.chmodSync(settings.secrets_file, 0o600);
  fs.writeFileSync(path.join(tmp, 'systemctl.mjs'), FAKE_SYSTEMCTL);
  fs.writeFileSync(path.join(tmp, 'check.mjs'), FAKE_CHECK);
  const cook = [example.python, path.join(ORACLE, 'tests/fixtures/cook.py'), '{recipe}', '{build_dir}', '{state_dir}'];
  const systemctl = [process.execPath, path.join(tmp, 'systemctl.mjs'), tmp, units];
  const above = new Set(); for (let current = path.dirname(tmp); ; current = path.dirname(current)) { above.add(current); if (current === '/') break; }
  const host = {...realHost, lstat: target => above.has(target) ? {mode: fs.constants.S_IFDIR | 0o755, uid: 0, gid: 0} : realHost.lstat(target)};
  const stable = {check: [process.execPath, path.join(tmp, 'check.mjs'), log]};
  const stateDir = (label = 'runtime-state') => path.join(tmp, label);
  /** `version` varies the configuration, so each version is its own build; `name` renames the unit; `extra` overrides settings. */
  const deployment = ({version = 1, on = true, check = stable, state = 'runtime-state', name = undefined, extra = {}} = {}) => new Deployment({root, unit_dir: units,
    config: loads(JSON.stringify({...settings, ...extra, ...(name === undefined ? {} : {name}), state_dir: stateDir(state), modules: {conversation: {enabled: true, settings: {version}}}})),
    versions: loads(JSON.stringify(example.versions)), cook_command: cook, systemctl, analyze_command: [], host, ...(on ? {stable_launch: check} : {})});
  /** prepare, then a run.sh that logs its release, its direct secret, its connector's secret, its cwd and DATA_DIR. */
  const prepare = dep => {
    dep.prepare();
    fs.writeFileSync(path.join(dep.build, 'run.sh'), '#!/bin/sh\necho "run ' + path.basename(dep.build).slice(0, 8)
      + ' $EXAMPLE_SECRET $(cat "$EXAMPLE_FILE" 2>/dev/null || echo none) $(pwd) $DATA_DIR" >>' + log + '\n', {mode: 0o700});
    return dep;
  };
  const calls = () => fs.existsSync(path.join(tmp, 'calls')) ? fs.readFileSync(path.join(tmp, 'calls'), 'utf8').split('\n').filter(Boolean).map(JSON.parse) : [];
  const verbs = () => calls().map(call => call.find(word => !word.startsWith('-')));
  /** Waits until every ExecStart the fake forked has exited or was killed. */
  const settle = () => {
    const file = path.join(tmp, 'states.json');
    for (let i = 0; i < 1000; i++) {
      const runs = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).runs : [];
      if (runs.every(status => fs.existsSync(status) && fs.readFileSync(status, 'utf8').trim() !== '')) return;
      sleep(10);
    }
    assert.fail('a started ExecStart did not finish');
  };
  const logged = () => { settle(); return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : []; };
  /** What another actor (an operator, a timer, Restart=) does: restart the unit, with the fake's own semantics. */
  const restart = () => spawnSync(systemctl[0], [...systemctl.slice(1), '--user', 'restart', UNIT], {stdio: 'ignore'}).status;
  const state = () => JSON.parse(fs.readFileSync(path.join(tmp, 'states.json'), 'utf8'))[UNIT]?.state;
  const refuse = dep => fs.writeFileSync(path.join(tmp, 'refuse-' + path.basename(dep.build)), '');
  const admit = dep => fs.rmSync(path.join(tmp, 'refuse-' + path.basename(dep.build)), {force: true});
  /** The check refuses any release whose direct secret is this value (as a Host admission refusing rotated secrets). */
  const refuseSecret = value => fs.writeFileSync(path.join(tmp, 'refuse-secret-' + value), '');
  /** The check of this release never answers; with `bound` (seconds) the manager's start bound kills it (TimeoutStartSec). */
  const hang = (dep, bound = 1) => { fs.writeFileSync(path.join(tmp, 'hang-' + path.basename(dep.build)), ''); fs.writeFileSync(path.join(tmp, 'start-timeout-s'), String(bound)); };
  const unhang = dep => { fs.rmSync(path.join(tmp, 'hang-' + path.basename(dep.build)), {force: true}); fs.rmSync(path.join(tmp, 'start-timeout-s'), {force: true}); };
  return {tmp, root, units, log, stable, stateDir, deployment, prepare, calls, verbs, settle, logged, restart, state, refuse, admit, refuseSecret, hang, unhang};
}

export const short = dep => path.basename(dep.build).slice(0, 8);
/** The digest of the check revision a release names now (`check.sha256`); the revision is `checks/<digest>`. */
export const revision = build => fs.readFileSync(path.join(build, 'check.sha256'), 'utf8').trim();
/**
 * What the operator does before rotating the secrets of a release whose files exist (the secrets model: the engine
 * never overwrites them): delete its secrets.env and secret-files; the next activation creates them.
 */
export const dropSecrets = build => { fs.rmSync(path.join(build, 'secrets.env'), {force: true}); fs.rmSync(path.join(build, 'secret-files'), {recursive: true, force: true}); };
export const secrets = (value, token = value + '-token') => new Map([['EXAMPLE_SECRET', value], ['EXAMPLE_KEY', token]]);
