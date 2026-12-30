// An agent whose Host keeps ending is, most of the time, between two runs: its service manager waits before the next one (launchd ten
// seconds each time, without a limit) and runs the launch check. That is when somebody updates it, starts it or stops it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { connectorFixtures, expect } from '../kitchen/connector-fixture.mjs';
import { privateScratch } from '../kitchen/world.mjs';

const root = privateScratch('between-runs');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const { launch, fixture } = connectorFixtures(root);
const fake = (w, leaf) => path.join(w.tools, 'fake-systemd', leaf);
const finds = (w, ...moments) => fs.writeFileSync(fake(w, w.unit + '.moments'), moments.map(line => line + '\n').join(''));
const current = w => fs.readlinkSync(path.join(w.root, 'current'));
const verbs = (w, from) => fs.readFileSync(fake(w, 'calls.log'), 'utf8').split('\n').filter(Boolean).slice(from).map(line => line.split(' ')[1]).filter(verb => ['start', 'restart', 'stop'].includes(verb));
const count = w => fs.readFileSync(fake(w, 'calls.log'), 'utf8').split('\n').filter(Boolean).length;
const WAITS = 'activating auto-restart', CHECKS = 'activating condition', RUNS = 'active running', STOPS = 'deactivating stop-sigterm';
/** An agent of the stable launcher that was started. */
const agent = name => {
  const w = fixture(name, { stable: {} });
  fs.writeFileSync(path.join(w.tools, 'host-executions'), '');
  expect(launch(w, ['prepare']));
  fs.writeFileSync(w.paths.secrets_file, JSON.stringify(w.values) + '\n');
  expect(launch(w, ['start']));
  return w;
};
const next = w => {
  fs.appendFileSync(w.decl, 'settings: {greeting: next}\n');
  return expect(launch(w, ['prepare'])).build_dir;
};

for (const [name, moments] of Object.entries({ 'waits for its next run': [WAITS], 'runs its check': [CHECKS], 'goes from one to the next meanwhile': [WAITS, CHECKS, RUNS, WAITS], 'ends meanwhile': [RUNS, RUNS, RUNS, WAITS] }))
  test('an update goes through while the agent ' + name, () => {
    const w = agent('update-' + name.replaceAll(' ', '-')), B = next(w), before = count(w);
    finds(w, ...moments);
    const core = expect(launch(w, ['start']));
    assert.equal(core.activation, 'upgrade');
    assert.equal(current(w), B);
    assert.equal(verbs(w, before).at(-1), 'restart');
  });

test('the run that the manager brings by itself cannot take the start of the new release', () => {
  const w = agent('update-raced'), B = next(w), before = count(w);
  finds(w, WAITS);
  // If the unit still waits when the restart is asked for, its own run comes first and runs the check once.
  fs.writeFileSync(fake(w, w.unit + '.comes'), '');
  expect(launch(w, ['start']));
  assert.equal(current(w), B);
  assert.deepEqual(verbs(w, before), ['stop', 'restart']);
});

test('an update that fails before its start leaves the agent as it was, coming up by itself', () => {
  const w = agent('update-fails-early'), A = current(w); next(w);
  const before = count(w);
  finds(w, WAITS);
  // The first thing the activation writes fails: a marker of the new release cannot be cleared.
  const B = fs.readdirSync(path.join(w.root, 'builds')).map(leaf => path.join(w.root, 'builds', leaf)).find(each => each !== A && fs.existsSync(path.join(each, '.prepared')));
  fs.mkdirSync(path.join(B, '.launched'));
  fs.writeFileSync(path.join(B, '.launched', 'taken'), '');
  assert.equal(launch(w, ['start']).status, 1);
  assert.equal(current(w), A);
  assert.deepEqual(verbs(w, before), [], 'nothing stopped it');
});

test('a stop that failed between two runs gives no right to stop a later run', () => {
  const w = agent('stop-resumed'), before = count(w);
  finds(w, WAITS);
  fs.writeFileSync(fake(w, 'fail-stop'), '');
  assert.equal(launch(w, ['remove']).status, 1);
  finds(w, RUNS);
  expect(launch(w, ['remove']), 1, 'E_UNIT_CONFLICT');
  finds(w, WAITS);
  expect(launch(w, ['remove']));
  assert.deepEqual(verbs(w, before), ['stop', 'stop']);
});

test('an update still refuses an agent that is being stopped, and changes nothing', () => {
  const w = agent('update-stopping'), A = current(w); next(w);
  const before = count(w);
  finds(w, STOPS);
  expect(launch(w, ['start']), 1, 'E_UNIT');
  assert.equal(current(w), A);
  assert.deepEqual(verbs(w, before), []);
});

test('a start of the release that is there waits for the run that is coming', () => {
  const w = agent('start-again'), before = count(w);
  finds(w, WAITS, WAITS, CHECKS, RUNS);
  assert.equal(expect(launch(w, ['start'])).activation, 'same_release');
  assert.deepEqual(verbs(w, before), [], 'nothing is started twice');
});

for (const [name, moments] of Object.entries({ 'waits for its next run': [WAITS], 'runs its check': [CHECKS], 'comes up meanwhile': [WAITS, RUNS], 'ends meanwhile': [RUNS, WAITS] }))
  test('a stop goes through while the agent ' + name, () => {
    const w = agent('stop-' + name.replaceAll(' ', '-')), before = count(w);
    finds(w, ...moments);
    expect(launch(w, ['remove']));
    assert.deepEqual(verbs(w, before), ['stop']);
    assert.equal(fs.existsSync(path.join(w.root, 'current')), false);
  });

test('another run than the one that was seen is still not stopped', () => {
  const w = agent('another-run'), before = count(w);
  // The manager gives each run a number of its own; here somebody starts the unit again after the first look.
  fs.writeFileSync(fake(w, w.unit + '.renew'), '');
  expect(launch(w, ['remove']), 1, 'E_UNIT_CONFLICT');
  assert.deepEqual(verbs(w, before), []);
});
