// The build-bound unit (no `launch: stable`): the engine's stop of a unit it retires goes through the same loaded-fragment
// guard as every stable recovery stop (Deployment._recovery_stop, src/deploy.ts). This is a declared divergence from the
// oracle, which stops such a unit with no proof (deploy.py:1158-1186; docs/port-notes.md, "Where the port deliberately
// differs from the oracle"). Proved here, through the packaged CLI on the connector fixture's agent and the fake user
// manager: a first install whose restart fails is taken back; once current is removed, a same-name unit loaded from
// another fragment and running gets no stop, and the rollback is not confirmed. Without it, the install is taken back as
// before (one stop of the candidate's unit, then a reload), confirmed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { connectorFixtures, expect } from '../kitchen/connector-fixture.mjs';
import { kitchen, privateScratch } from '../kitchen/world.mjs';

const root = privateScratch('buildbound-recovery');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const { launch, fixture } = connectorFixtures(root);

const lines = file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
const calls = w => lines(path.join(w.tools, 'fake-systemd', 'calls.log'));
const unitVerbs = list => list.map(line => line.split(' ')[1]).filter(verb => ['start', 'restart', 'stop', 'daemon-reload'].includes(verb));
const unitState = w => { try { return fs.readFileSync(path.join(w.tools, 'fake-systemd', w.unit + '.state'), 'utf8').trim(); } catch { return 'inactive'; } };

for (const foreign of [false, true]) {
  test('build-bound first start fails, taken back: ' + (foreign
    ? 'another fragment under the name once current is removed: no stop is sent to it, not confirmed'
    : 'the candidate\'s unit is stopped once (shown as the candidate\'s), confirmed'), () => {
    const label = 'first-' + (foreign ? 'foreign' : 'own');
    const w = fixture(label);
    expect(launch(w, ['prepare']));
    fs.writeFileSync(w.paths.secrets_file, JSON.stringify(w.values) + '\n');
    const state = path.join(w.tools, 'fake-systemd'), trigger = path.join(state, 'foreign-fragment-when');
    fs.mkdirSync(state, { recursive: true });
    fs.writeFileSync(path.join(state, 'fail-start'), '');
    const hook = path.join(root, label + '-hook.cjs');
    fs.writeFileSync(hook, `const fs = require('node:fs'), unlink = fs.unlinkSync;
fs.unlinkSync = target => {
  const result = unlink(target);
  if (${foreign} && String(target) === ${JSON.stringify(path.join(w.root, 'current'))}) {
    fs.writeFileSync(${JSON.stringify(trigger)}, ${JSON.stringify(hook)});
    fs.writeFileSync(${JSON.stringify(path.join(state, w.unit + '.state'))}, 'active');
  }
  return result;
};
`);
    const before = calls(w).length;
    const result = kitchen(w, process.execPath, ['start', '--decl', w.decl], { extraEnv: { NODE_OPTIONS: '--require=' + hook } });
    assert.equal(result.status, 1, result.stdout);
    assert.equal(fs.existsSync(trigger), foreign, 'the other fragment appears only in the fault case');
    assert.equal(fs.existsSync(path.join(w.root, 'current')), false, 'current removed');
    const core = result.receipt.core;
    if (foreign) {
      assert.deepEqual(unitVerbs(calls(w).slice(before)), ['daemon-reload', 'restart'], 'no stop to the other fragment');
      assert.equal(unitState(w), 'active', 'the unit under the name was left as it was');
      assert.equal(core.rollback.confirmed, false, core.msg);
    } else {
      assert.deepEqual(unitVerbs(calls(w).slice(before)), ['daemon-reload', 'restart', 'stop', 'daemon-reload'], 'as before');
      assert.equal(unitState(w), 'inactive');
      assert.equal(core.rollback.confirmed, true, core.msg);
    }
  });
}
