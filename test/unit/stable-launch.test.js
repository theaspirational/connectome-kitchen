// The engine option `stable_launch` and its fixed launcher (src/stable-launch.ts, src/deploy.ts).
//   - off (the default): the oracle's build-bound unit, byte for byte;
//   - on: a unit written once (ExecCondition=<root>/launch check, ExecStart=<root>/launch run), no drop-in; an update
//     changes only current and restarts;
//   - one start takes launch.env, secrets.env, check and run.sh from one release even if current switches mid-run;
//   - the check is a content-addressed, immutable revision (checks/<sha256>, named by check.sha256); the launcher runs
//     exactly that file and records exactly that digest;
//   - a refused check exits 78 and nothing runs; the engine then restores and restarts nothing (CHECK_REFUSED); it rolls
//     back by pointer only when the start failed with no check verdict. Races are covered in
//     test/unit/stable-launch-races.test.js and test/unit/stable-launch-check-refusal.test.js.
// Fixture and fake service manager: test/unit/stable-launch-fixture.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {ActivationFailed, CHECK_REFUSED, ROLLBACK_REFUSED} from '../../dist/deploy.js';
import {checkText, formerUnitText, launcherText, launchEnvText, LAUNCH_REFUSED, unitText} from '../../dist/stable-launch.js';
import {fixture as makeFixture, revision, secrets, short, UNIT} from './stable-launch-fixture.js';

const ROOT = path.resolve('.');
const scratch = path.join(ROOT, '.cache', 'stable-launch-' + process.pid);
test.before(() => { fs.mkdirSync(scratch, {recursive: true}); fs.chmodSync(scratch, 0o755); });
test.after(() => fs.rmSync(scratch, {recursive: true, force: true}));
const fixture = label => makeFixture(scratch, label);
const ID = /^[0-9a-f]{64}$/u;
/** The activation nonce of the launcher-only roots (the engine writes a fresh one before each restart it issues). */
const NONCE = '0123456789abcdef'.repeat(2);
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
/** The digest of the check revision a release names (checked against its bytes): with the release, the record admitted. */
const digest = build => {
  const named = revision(build);
  assert.equal(sha(fs.readFileSync(path.join(build, 'checks', named))), named);
  return named;
};
/** The fields of a log line the launch decides: who, and its direct and connector secrets. */
const who = lines => lines.map(line => line.split(' ').slice(0, line.startsWith('run') ? 4 : 3).join(' '));
const tree = dir => fs.readdirSync(dir, {recursive: true}).sort().map(leaf => {
  const file = path.join(dir, leaf), info = fs.lstatSync(file);
  return [leaf, info.isSymbolicLink() ? 'link ' + fs.readlinkSync(file) : info.isFile() ? 'file ' + (info.mode & 0o777).toString(8) + ' ' + fs.readFileSync(file, 'utf8') : 'dir', info.ino];
});

test('stable_launch off (the default): the build-bound unit, drop-in and manifest are the base\'s, and nothing of the launcher exists', () => {
  const {root, units, deployment, prepare} = fixture('off');
  const dep = prepare(deployment({on: false}));
  dep.activate(secrets('alpha'));
  const build = dep.build;
  assert.equal(fs.readlinkSync(path.join(units, UNIT)), path.join(build, UNIT));
  assert.equal(fs.readFileSync(path.join(build, UNIT), 'utf8'), '[Unit]\nDescription=Connectome agent\n[Service]\nType=simple\nWorkingDirectory='
    + path.join(path.dirname(root), 'runtime-state') + '\nExecStart=' + path.join(build, 'run.sh') + '\nRestart=on-failure\n[Install]\nWantedBy=default.target\n');
  assert.equal(fs.readFileSync(path.join(units, UNIT + '.d', '90-connectome-env.conf'), 'utf8'),
    '[Service]\nEnvironment=DATA_DIR=' + path.join(path.dirname(root), 'runtime-state') + '\nEnvironmentFile=' + path.join(build, 'secrets.env') + '\n');
  assert.equal(fs.existsSync(path.join(root, 'launch')), false);
  for (const leaf of ['check', 'check.sha256', 'checks', 'launch.env', '.refused']) assert.equal(fs.existsSync(path.join(build, leaf)), false, leaf);
  assert.equal(fs.existsSync(path.join(build, 'secret-files')), false, 'secret files stay in the shared directory');
  assert.ok(fs.existsSync(path.join(root, 'state', 'secret-files', 'EXAMPLE_FILE')));
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'state', 'ownership.json'), 'utf8'));
  assert.deepEqual(manifest.entries.map(entry => entry.path).filter(file => !file.startsWith(units)).sort(),
    [path.join(build, UNIT), build, path.join(root, 'current')].sort());
});

test('stable_launch on: the unit is written once and names no build; an update only switches current and restarts', () => {
  const {root, units, stable, stateDir, deployment, prepare, verbs, logged} = fixture('on');
  const a = prepare(deployment({version: 1}));
  const named = sha(checkText(stable, a.build)), held = path.join(a.build, 'checks', named);
  assert.equal(fs.readFileSync(path.join(a.build, 'check.sha256'), 'utf8'), named + '\n');
  assert.equal(fs.statSync(path.join(a.build, 'check.sha256')).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(held, 'utf8'), checkText(stable, a.build));
  assert.equal(fs.statSync(held).mode & 0o777, 0o500, 'a revision is read-only');
  assert.deepEqual(fs.readdirSync(path.join(a.build, 'checks')), [named]);
  assert.match(checkText(stable, a.build), new RegExp('\\nexec ' + stable.check.map(word => "'" + word + "'").join(' ') + " '" + a.build + "'\\n$", 'u'));
  assert.equal(fs.readFileSync(path.join(a.build, 'launch.env'), 'utf8'), "DATA_DIR='" + stateDir() + "'\n");
  assert.equal(fs.statSync(path.join(a.build, 'launch.env')).mode & 0o777, 0o600);
  a.activate(secrets('alpha'));
  const launch = path.join(root, 'launch');
  assert.equal(fs.lstatSync(path.join(units, UNIT)).isFile(), true, 'the unit is a file of its own, not a link into a build');
  assert.equal(fs.readFileSync(path.join(units, UNIT), 'utf8'), unitText(launch));
  assert.equal(unitText(launch), '[Unit]\nDescription=Connectome agent\n[Service]\nType=simple\nUnsetEnvironment=MCPL_AGENT_OVERLAY_FILE BASH_ENV SHELLOPTS BASHOPTS PS4\nExecCondition=' + launch + ' check\nExecStart='
    + launch + ' run\nTimeoutStartSec=90s\nRestart=on-failure\n[Install]\nWantedBy=default.target\n');
  assert.equal(fs.existsSync(path.join(units, UNIT + '.d')), false, 'no drop-in: nothing of a release in the unit');
  assert.equal(fs.readFileSync(launch, 'utf8'), launcherText(root));
  assert.equal(fs.statSync(launch).mode & 0o777, 0o700);
  for (const file of [path.join(units, UNIT), launch])
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /[0-9a-f]{64}|EnvironmentFile|WorkingDirectory|DATA_DIR=|runtime-state/u, file + ' names no build');
  assert.deepEqual(who(logged()), ['check ' + short(a) + ' alpha', 'run ' + short(a) + ' alpha alpha-token']);
  assert.ok(fs.existsSync(path.join(a.build, '.launched')));
  assert.match(a.launch_nonce, /^[0-9a-f]{32}$/u);
  assert.equal(fs.readFileSync(path.join(root, 'admitted'), 'utf8'), a.build + '\n' + digest(a.build) + '\n' + a.launch_nonce + '\n');
  assert.ok(fs.existsSync(path.join(a.build, 'secret-files', 'EXAMPLE_FILE')), 'connector secret files are the release\'s own');

  const unitsBefore = tree(units), launcherBefore = tree(root).find(([leaf]) => leaf === 'launch');
  const before = verbs().length;
  const b = prepare(deployment({version: 2}));
  assert.notEqual(b.build, a.build);
  assert.equal(b.activate(secrets('beta')).get('changed'), true);
  assert.equal(fs.readlinkSync(path.join(root, 'current')), b.build);
  assert.deepEqual(tree(units), unitsBefore, 'no unit or link was rewritten');
  assert.deepEqual(tree(root).find(([leaf]) => leaf === 'launch'), launcherBefore);
  const update = verbs().slice(before);
  assert.ok(update.includes('restart'));
  assert.ok(!update.includes('daemon-reload'), 'nothing to reload: ' + update);
  assert.deepEqual(who(logged()).slice(2), ['check ' + short(b) + ' beta', 'run ' + short(b) + ' beta beta-token']);
  assert.equal(fs.readFileSync(path.join(a.build, 'secret-files', 'EXAMPLE_FILE'), 'utf8'), 'alpha-token', 'A\'s file is A\'s');
});

/** Two fake releases in a temp root, without the engine: what the launcher alone does, started as systemd would. */
function releases(label) {
  const root = path.join(scratch, label);
  const log = path.join(root, 'log'), data = path.join(root, 'data');
  const make = (letter, check, extraEnv = '') => {
    const build = path.join(root, 'builds', letter.repeat(64));
    fs.mkdirSync(build, {recursive: true, mode: 0o700});
    fs.writeFileSync(path.join(build, 'launch.env'), launchEnvText(new Map([['DATA_DIR', data + '-' + letter]])), {mode: 0o600});
    fs.mkdirSync(data + '-' + letter, {recursive: true});
    fs.writeFileSync(path.join(build, 'secrets.env'), 'RELEASE="' + letter + '"\n' + extraEnv, {mode: 0o600});
    const text = '#!/bin/sh\necho "check ' + letter + ' $RELEASE $(basename "$PWD")" >>' + log + '\n' + check;
    fs.mkdirSync(path.join(build, 'checks'), {mode: 0o700});
    fs.writeFileSync(path.join(build, 'checks', sha(text)), text, {mode: 0o500});
    fs.writeFileSync(path.join(build, 'check.sha256'), sha(text) + '\n', {mode: 0o600});
    fs.writeFileSync(path.join(build, 'run.sh'), '#!/bin/sh\necho "run ' + letter + ' $RELEASE $(basename "$PWD") $(basename "$DATA_DIR")" >>' + log + '\n', {mode: 0o700});
    return build;
  };
  fs.mkdirSync(root, {mode: 0o700});
  fs.writeFileSync(path.join(root, 'launch.nonce'), NONCE + '\n', {mode: 0o600});
  const launch = path.join(root, 'launch');
  fs.writeFileSync(launch, launcherText(root), {mode: 0o700});
  const point = build => { fs.symlinkSync(build, path.join(root, 'current.next')); fs.renameSync(path.join(root, 'current.next'), path.join(root, 'current')); };
  const mode = word => spawnSync(launch, [word], {env: {PATH: '/usr/bin:/bin'}, cwd: '/', encoding: 'utf8'});
  /** One start: ExecCondition, then (admitted) ExecStart; the status of the step that ended it. */
  const run = () => { const check = mode('check'); return check.status === 0 ? mode('run') : check; };
  const logged = () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
  return {root, make, point, run, mode, logged};
}
/** A shell line that switches current to `build` (rename over the link, as the engine does). */
const switchTo = (root, build) => 'ln -s ' + build + ' ' + root + '/current.next && mv -T ' + root + '/current.next ' + root + '/current\n';

test('launcher: one start reads current once; when it switches mid-start, launch.env, env, check and run.sh come from one release', () => {
  const {root, make, point, run, logged} = releases('launcher-switch');
  const b = path.join(root, 'builds', 'b'.repeat(64));
  // Release a switches current to b twice: while its environment is loaded, and again in its check.
  const a = make('a', switchTo(root, b), ': "$(' + switchTo(root, b).trim() + ')"\n');
  make('b', '');
  point(a);
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(fs.readlinkSync(path.join(root, 'current')), b, 'current did switch during the start');
  assert.deepEqual(logged(), ['check a a data-a', 'run a a data-a data-a']);
  assert.equal(fs.readFileSync(path.join(root, 'admitted'), 'utf8'), a + '\n' + digest(a) + '\n' + NONCE + '\n');
  assert.ok(fs.existsSync(path.join(a, '.launched')) && !fs.existsSync(path.join(b, '.launched')));
  // The next start takes the release current names then, all of it.
  assert.equal(run().status, 0);
  assert.deepEqual(logged().slice(2), ['check b b data-b', 'run b b data-b data-b']);
});

test('launcher: a refused check exits 78 before run.sh, with no marker and nothing admitted; run alone then refuses', () => {
  const {root, make, point, run, mode, logged} = releases('launcher-refused');
  const a = make('a', 'exit 1\n');
  point(a);
  const done = run();
  assert.equal(done.status, LAUNCH_REFUSED);
  assert.deepEqual(logged(), ['check a a data-a']);
  assert.equal(fs.existsSync(path.join(a, '.launched')), false);
  assert.equal(fs.existsSync(path.join(a, '.refused')), true, 'the refusal is marked in the release');
  assert.equal(fs.existsSync(path.join(root, 'admitted')), false);
  assert.equal(mode('run').status, LAUNCH_REFUSED);
  assert.deepEqual(logged(), ['check a a data-a']);
});

test('launcher: refuses, and starts nothing, without a complete release or when its environment would rebind the release', () => {
  const cases = {
    'no check pointer': build => fs.rmSync(path.join(build, 'check.sha256')),
    'no check revision': build => fs.rmSync(path.join(build, 'checks', revision(build))),
    'a revision altered': build => { const file = path.join(build, 'checks', revision(build)); fs.chmodSync(file, 0o700); fs.appendFileSync(file, 'true\n'); fs.chmodSync(file, 0o500); },
    'a writable revision': build => fs.chmodSync(path.join(build, 'checks', revision(build)), 0o700),
    'a pointer that is no digest': build => fs.writeFileSync(path.join(build, 'check.sha256'), '../../x\n'),
    'no secrets.env': build => fs.rmSync(path.join(build, 'secrets.env')),
    'secrets.env is a link': build => { fs.renameSync(path.join(build, 'secrets.env'), path.join(build, 'env')); fs.symlinkSync(path.join(build, 'env'), path.join(build, 'secrets.env')); },
    'secrets.env rebinds the release': build => fs.appendFileSync(path.join(build, 'secrets.env'), 'b="' + build.replace(/a+$/u, 'b'.repeat(64)) + '"\n'),
    'no launch.env': build => fs.rmSync(path.join(build, 'launch.env')),
    'secrets.env rebinds DATA_DIR': build => fs.appendFileSync(path.join(build, 'secrets.env'), 'DATA_DIR="' + path.dirname(build) + '"\n'),
    'a hold': build => fs.writeFileSync(path.join(path.dirname(path.dirname(build)), 'launch.hold'), ''),
    'no activation nonce': build => fs.rmSync(path.join(path.dirname(path.dirname(build)), 'launch.nonce')),
    'a nonce that is no nonce': build => fs.writeFileSync(path.join(path.dirname(path.dirname(build)), 'launch.nonce'), 'x\n'),
  };
  for (const [label, damage] of Object.entries(cases)) {
    const {root, make, point, run, logged} = releases('launcher-' + label.replaceAll(' ', '-').replaceAll('.', ''));
    const a = make('a', ''); make('b', '');
    damage(a);
    point(a);
    const done = run();
    assert.notEqual(done.status, 0, label);
    assert.deepEqual(logged().filter(line => line.startsWith('run')), [], label + ': nothing ran');
  }
  const {root, make, run, logged} = releases('launcher-outside');
  const a = make('a', '');
  fs.mkdirSync(path.join(root, 'elsewhere'));
  fs.symlinkSync(path.join(root, 'elsewhere'), path.join(root, 'current'));
  assert.equal(run().status, LAUNCH_REFUSED);
  assert.deepEqual(logged(), []);
  assert.ok(a);
});

test('engine: a candidate refused by its check is neither restored nor restarted; current and its secrets are left', () => {
  const {tmp, root, deployment, prepare, verbs, logged, state} = fixture('refused-left');
  const a = prepare(deployment({version: 1}));
  a.activate(secrets('alpha'));
  const b = prepare(deployment({version: 2}));
  fs.writeFileSync(path.join(tmp, 'refuse-' + path.basename(b.build)), '');
  const before = verbs().length;
  let failure;
  assert.throws(() => b.activate(secrets('beta')), error => { failure = error; return error instanceof ActivationFailed; });
  assert.equal(failure.restored, false);
  assert.equal(failure.rollback_refused, true);
  assert.ok(failure.message.includes(CHECK_REFUSED), failure.message);
  assert.equal(fs.readlinkSync(path.join(root, 'current')), b.build);
  assert.equal(fs.existsSync(path.join(b.build, '.launched')), false);
  assert.equal(fs.existsSync(path.join(b.build, '.refused')), true);
  assert.deepEqual(who(logged()).slice(2), ['check ' + short(b) + ' beta']);
  assert.equal(fs.existsSync(path.join(root, 'launch.hold')), false);
  assert.equal(fs.readFileSync(path.join(b.build, 'secret-files', 'EXAMPLE_FILE'), 'utf8'), 'beta-token', 'the candidate\'s secret files are left');
  assert.deepEqual(verbs().slice(before).filter(verb => ['restart', 'start', 'stop', 'daemon-reload'].includes(verb)), ['restart', 'stop']);
  assert.equal(state(), 'inactive');
});

test('engine rollback: a start that fails with no check verdict is undone by pointer and restart; the previous release runs again', () => {
  const {tmp, root, deployment, prepare, verbs, logged} = fixture('rollback-safe');
  const a = prepare(deployment({version: 1}));
  a.activate(secrets('alpha'));
  const b = prepare(deployment({version: 2}));
  const failStart = path.join(tmp, 'fail-start');
  fs.writeFileSync(failStart, '');
  const install = b._install.bind(b);
  // The candidate's start job fails; the restore's start works.
  b._install = (...args) => { if (args[2] === a.build) fs.rmSync(failStart, {force: true}); return install(...args); };
  const before = verbs().length;
  assert.throws(() => b.activate(secrets('beta')), error => error instanceof ActivationFailed && error.restored === true && !error.rollback_refused);
  assert.equal(fs.readlinkSync(path.join(root, 'current')), a.build);
  assert.equal(fs.existsSync(path.join(b.build, '.launched')), false);
  assert.deepEqual(who(logged()).slice(2), ['check ' + short(a) + ' alpha', 'run ' + short(a) + ' alpha alpha-token']);
  assert.equal(fs.existsSync(path.join(root, 'launch.hold')), false, 'the hold is gone once the previous release is back');
  assert.equal(fs.existsSync(path.join(b.build, 'secret-files')), false, 'the failed candidate\'s secret files are removed');
  assert.deepEqual(verbs().slice(before).filter(verb => ['restart', 'start', 'stop', 'daemon-reload'].includes(verb)), ['restart', 'stop', 'restart']);
});

test('engine rollback: refused once the candidate started run.sh; current keeps naming it and nothing is started again', () => {
  const {tmp, root, deployment, prepare, verbs, logged, state} = fixture('rollback-refused');
  const a = prepare(deployment({version: 1}));
  a.activate(secrets('alpha'));
  const b = prepare(deployment({version: 2}));
  fs.writeFileSync(path.join(tmp, 'fail-health'), '');
  const before = verbs().length;
  let failure;
  assert.throws(() => b.activate(secrets('beta')), error => { failure = error; return error instanceof ActivationFailed; });
  assert.equal(failure.restored, false);
  assert.equal(failure.rollback_refused, true);
  assert.ok(failure.message.includes(ROLLBACK_REFUSED), failure.message);
  assert.equal(failure.public().error_code, 'E_DEPLOY_FAILED');
  assert.equal(fs.readlinkSync(path.join(root, 'current')), b.build);
  assert.deepEqual(who(logged()).slice(2), ['check ' + short(b) + ' beta', 'run ' + short(b) + ' beta beta-token']);
  assert.deepEqual(verbs().slice(before).filter(verb => ['restart', 'start', 'stop'].includes(verb)), ['restart', 'stop'], 'stopped, and not started again');
  assert.equal(state(), 'inactive');
  assert.equal(fs.existsSync(path.join(root, 'launch.hold')), false, 'the operator can start it: the engine\'s decision is made');
});

test('engine: stable_launch refuses a build-bound unit (the migration is not the engine\'s) and a direct value sh reads differently', () => {
  const {deployment, prepare} = fixture('refusals');
  const old = prepare(deployment({version: 1, on: false}));
  old.activate(secrets('alpha'));
  // Preparing with stable_launch already refuses: the installed unit is a link into the old build.
  assert.throws(() => deployment({version: 2}).prepare(), /bound to a build; migrate it first/u);
  const {deployment: fresh, prepare: prepareFresh} = fixture('dollar');
  const dep = prepareFresh(fresh({version: 1}));
  assert.throws(() => dep.activate(secrets('a$(id)')), /\$ or ` is read differently by sh/u);
  assert.throws(() => dep.activate(secrets('a`id`')), /\$ or ` is read differently by sh/u);
  assert.equal(fs.existsSync(path.join(path.dirname(dep.build), '..', 'current')), false);
});

test('the launch check is the caller\'s argv and the build only: it does not start verify --local', () => {
  const build = '/var/lib/agent/builds/' + 'c'.repeat(64);
  const text = checkText({check: ['/usr/bin/node', '/opt/kitchen/cli.mjs', 'launch-check', '--locator', '/var/lib/agent/kitchen/unit-locator']}, build);
  assert.equal(text.split('\n').filter(line => line && !line.startsWith('#')).join('\n'),
    "exec '/usr/bin/node' '/opt/kitchen/cli.mjs' 'launch-check' '--locator' '/var/lib/agent/kitchen/unit-locator' '" + build + "'");
  assert.doesNotMatch(text, /verify|--local/u);
  assert.doesNotMatch(launcherText('/var/lib/agent'), /verify|--local|kitchen/u);
  assert.ok(ID.test('c'.repeat(64)));
});

// The former unit Kitchen recognises (remove retires it, verify and update name start) is exactly the stable unit an
// earlier Kitchen release wrote, without UnsetEnvironment=: the literal that release's own test asserted, and with Cook's
// run.sh arguments.
test('formerUnitText is the stable unit an earlier Kitchen release wrote, byte for byte, and differs from today\'s by the UnsetEnvironment= line only', () => {
  const launch = '/var/lib/agent/launch';
  assert.equal(formerUnitText(launch), '[Unit]\nDescription=Connectome agent\n[Service]\nType=simple\nExecCondition=' + launch + ' check\nExecStart='
    + launch + ' run\nTimeoutStartSec=90s\nRestart=on-failure\n[Install]\nWantedBy=default.target\n');
  for (const args of [[], ['--headless']]) {
    assert.equal(unitText(launch, args).replace('UnsetEnvironment=MCPL_AGENT_OVERLAY_FILE BASH_ENV SHELLOPTS BASHOPTS PS4\n', ''), formerUnitText(launch, args));
    assert.notEqual(unitText(launch, args), formerUnitText(launch, args));
  }
  assert.match(formerUnitText(launch, ['--headless']), /\nExecStart=\/var\/lib\/agent\/launch run --headless\n/u);
});
