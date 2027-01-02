import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { replaceDeclaration, snapshotDeclaration } from '../../dist/kitchen/decl-edit.js';
import { treeInventory } from '../../dist/kitchen/state.js';
import { parseDeclaration } from '../../dist/kitchen/yaml.js';
import { releaseWorld } from '../kitchen/upgrade-world.mjs';
import { pin } from '../kitchen/fetch-world.mjs';
import { git, kitchen, privateScratch, ROOT, sha256 } from '../kitchen/world.mjs';

const node = process.execPath, driver = path.join(ROOT, 'test/kitchen/driver.mjs');
const read = file => fs.readFileSync(file, 'utf8');
const current = w => fs.readlinkSync(path.join(w.root, 'current'));
const fake = (w, file) => path.join(w.tools, 'fake-systemd', file);
const starts = w => read(fake(w, 'calls.log')).split('\n').filter(call => /^--user (restart|start|stop|daemon-reload)\b/u.test(call));
const secret = 'fixture secret value for the descriptor';
const inherited = 'fixture inherited env value';
const secretJSON = JSON.stringify({ ANTHROPIC_API_KEY: secret });
const invoke = (w, op, args = [], options = {}) => kitchen(w, node, [op, '--decl', w.decl, ...args], { driver, ...options });
const descriptor = { stdin: secretJSON };
const metadata = file => {
  const { mode, uid, gid } = fs.lstatSync(file);
  return { mode, uid, gid };
};
function result(done, op, status = 0, code) {
  assert.equal(done.status, status, JSON.stringify({
    op: done.receipt?.op, code: done.receipt?.core.error_code, step: done.receipt?.core.failed_step,
    message: done.receipt?.core.msg, stderr: done.stderr,
  }));
  assert.equal(done.lines, 1);
  assert.equal(done.receipt.op, op);
  assert.equal(done.receipt.meta.exit, status);
  assert.equal(done.receipt.core.error_code, code, done.receipt.core.msg);
  return done.receipt.core;
}
function fixture(t, options = {}) {
  const scratch = privateScratch('update');
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const scenario = releaseWorld({ scratch, ...options });
  const { w } = scenario;
  for (const op of ['fetch', 'plan', 'prepare', 'verify', 'start']) {
    const desc = op === 'start' && options.liveDigest;
    result(invoke(w, op, desc ? ['--secrets-fd', '0'] : [], { driver, ...(desc ? descriptor : {}) }), op);
  }
  return scenario;
}
function snapshotTree(root, except = null) {
  return Object.fromEntries(fs.readdirSync(root, { recursive: true }).sort().flatMap(key => {
    const file = path.join(root, key);
    if (file === except) return [];
    const info = fs.lstatSync(file);
    return [[key, { inode: info.ino, ...metadata(file),
      content: info.isSymbolicLink() ? fs.readlinkSync(file) : info.isFile() ? sha256(fs.readFileSync(file)) : null }]];
  }));
}

test('update preview is write-free; HEAD upgrades and --to restores A without rebuilding, reseeding, or leaking values', t => {
  const { w, a, b, t2, recipeEnv } = fixture(t, { liveDigest: sha256(secret) });
  const A = current(w);
  fs.writeFileSync(path.join(w.paths.pack, 'notes', '.keep'), 'operator memory\n');
  fs.writeFileSync(path.join(w.paths.store, 'live-state'), 'operator runtime data\n', { mode: 0o600 });
  const state = () => [w.paths.pack, w.paths.store, w.paths.state].map(dir => treeInventory(dir));
  const stateBefore = state(), drop = path.join(w.paths.unit_dir, w.unit + '.d', '50-kitchen-local-check.conf');
  const dropBefore = fs.readFileSync(drop);
  // Real YAML source bytes: CRLF, Unicode and both plain and quoted scalars,
  // including old pin spellings that are not part of extends.
  const scalarLines = Object.entries(a.instance).filter(([key, value]) => key !== 'extends' && value !== undefined)
    .flatMap(([key, value]) => typeof value === 'string' ? [key + ': ' + JSON.stringify(value)] :
      [key + ':', ...Object.entries(value).map(([field, content]) => '    ' + field + ': ' + JSON.stringify(content))]);
  const declaration = ref => [
    '# Operator note: café ' + a.ref.commit + ' ' + a.ref.sha256,
    'extends:   {source: ' + a.ref.source + ', sha256: "' + ref.sha256 + '", commit: \'' + ref.commit + '\'}  # retain',
    ...scalarLines, '', '# no final newline',
  ].join('\r\n');
  fs.writeFileSync(w.decl, declaration(a.ref));
  fs.chmodSync(w.decl, 0o640);
  const mode = metadata(w.decl);
  const receiptPath = path.join(w.scratch, 'preview-receipt.json'), before = snapshotTree(w.scratch);
  const logged = [];
  const perform = (args, extra = {}) => {
    const p = invoke(w, 'update', [...args, '--human'], { extraEnv: { UNRELATED_VALUE: inherited }, ...extra });
    logged.push(p.stdout, p.stderr);
    return p;
  };
  const preview = perform(['--plan-only', '--receipt', receiptPath]);
  const plan = result(preview, 'update');
  assert.equal(read(receiptPath), preview.stdout);
  assert.equal(fs.statSync(receiptPath).mode & 0o777, 0o600);
  assert.deepEqual(snapshotTree(w.scratch, receiptPath), before);
  assert.deepEqual(Object.keys(plan.steps).sort(), ['deployed', 'fetch', 'plan', 'transition']);
  assert.equal(plan.changed, false);
  assert.equal(plan.declaration, 'original');

  const updatePath = path.join(w.scratch, 'upgrade-receipt.json');
  const upgraded = perform(['--secrets-fd', '0', '--receipt', updatePath], descriptor);
  const upgrade = result(upgraded, 'update');
  assert.equal(read(updatePath), upgraded.stdout);
  const receipts = path.join(w.root, 'kitchen', 'receipts');
  const kept = fs.readdirSync(receipts).filter(file => /^\d+-update\.json$/u.test(file));
  assert.equal(kept.length, 1);
  assert.equal(read(path.join(receipts, kept[0])), upgraded.stdout);
  assert.deepEqual(upgrade.previous_extends, a.ref);
  assert.deepEqual(upgrade.target_extends, b);
  assert.equal(upgrade.activation, 'active');
  assert.equal(upgrade.declaration, 'target');
  assert.equal(upgrade.changed, true);
  assert.deepEqual(upgrade.summary.host.to, t2.pins.host);
  assert.deepEqual(upgrade.summary.host_packages.to.membrane, t2.pins.packages.membrane);
  assert.equal(upgrade.summary.runtime.to.bun.sha256, t2.pins.bun.sha256);
  assert.equal(upgrade.summary.connectors.to.connector.commit, t2.externals.connector.commit);
  assert.equal(upgrade.summary.connectors.to.connector.source, 'external');
  assert.equal(upgrade.summary.plugin.to.sha256, t2.plugin.sha256);
  assert.equal(upgrade.summary.profile.to.version, 2);
  assert.deepEqual(upgrade.summary.model.to, { default: 'new-template-default', effective: 'mock-model' });
  for (const op of ['fetch', 'plan', 'prepare', 'verify', 'start']) assert.equal(upgrade.steps[op].status, 0);
  const B = current(w);
  assert.notEqual(A, B);
  assert.equal(upgrade.steps.start.core.build_dir, B);
  assert.equal(plan.steps.plan.core.request_id, upgrade.steps.start.core.request_id);
  assert.equal(read(w.decl), declaration(b));
  assert.deepEqual(metadata(w.decl), mode);
  assert.deepEqual(state(), stateBefore);
  assert.deepEqual(fs.readFileSync(drop), dropBefore);
  assert.ok(fs.existsSync(path.join(A, '.prepared')));
  assert.ok(read(path.join(B, 'secrets.env')).includes(secret), 'the descriptor actually reached the new build');

  const atHead = snapshotTree(w.scratch);
  const noOp = result(perform([]), 'update');
  assert.equal(noOp.changed, false);
  assert.equal(noOp.steps.fetch.core.no_op, true);
  assert.equal(noOp.steps.start, undefined);
  assert.deepEqual(snapshotTree(w.scratch), atHead);
  const reverted = result(perform(['--to', a.ref.commit, '--secrets-fd', '0'], descriptor), 'update');
  assert.equal(reverted.steps.prepare.core.changed, false);
  assert.equal(current(w), A);
  assert.equal(read(w.decl), declaration(a.ref));
  assert.deepEqual(metadata(w.decl), mode);
  assert.deepEqual(state(), stateBefore);
  assert.deepEqual(fs.readFileSync(drop), dropBefore);

  for (const name of fs.readdirSync(w.scratch, { recursive: true })) {
    const file = path.join(w.scratch, name);
    if (/\b(?:receipts|logs)\/|\.(?:jsonl|log|journal)$/u.test(name) && fs.lstatSync(file).isFile())
      logged.push(read(file));
  }
  for (const value of [secret, inherited, recipeEnv])
    assert.ok(logged.every(text => !text.includes(value)), 'a log, receipt, or stream leaked a value');
});

for (const handEdit of [false, true]) {
  test(handEdit ? 'update realigns hand-edited extends when HEAD is already deployed' :
    'update --to the deployed release realigns extends after interrupted publication', t => {
    const { w, a, b } = fixture(t);
    const A = current(w), original = read(w.decl), calls = starts(w);
    if (handEdit) git(['update-ref', 'HEAD', a.ref.commit], a.directory);
    // Model the complete on-disk file after publishing B, before activating it.
    const drifted = original.replace(a.ref.commit, b.commit).replace(a.ref.sha256, b.sha256);
    fs.writeFileSync(w.decl, drifted);
    assert.deepEqual(parseDeclaration(read(w.decl)).extends, b);
    const mode = metadata(w.decl);
    const args = handEdit ? [] : ['--to', a.ref.commit];
    const before = snapshotTree(w.scratch);
    const preview = result(invoke(w, 'update', [...args, '--plan-only']), 'update');
    assert.equal(preview.changed, false);
    assert.deepEqual(snapshotTree(w.scratch), before);

    const repaired = invoke(w, 'update', [...args, '--human']);
    const repair = result(repaired, 'update');
    assert.deepEqual(parseDeclaration(read(w.decl)).extends, a.ref);
    assert.equal(read(w.decl), original);
    assert.deepEqual(metadata(w.decl), mode);
    assert.equal(repair.changed, true);
    assert.equal(repair.declaration, 'target');
    assert.equal(repair.steps.fetch.core.no_op, false);
    assert.deepEqual(repair.original_extends, b);
    assert.deepEqual(repair.target_extends, a.ref);
    assert.deepEqual(Object.keys(repair.steps).sort(), ['declaration', 'deployed', 'fetch']);
    assert.equal(repair.activation, 'not_started');
    assert.match(repaired.stderr, /declaration realigned to the deployed release/u);
    assert.equal(current(w), A);
    assert.equal(read(fake(w, w.unit + '.state')).trim(), 'active');
    assert.deepEqual(starts(w), calls);
    const receipts = path.join(w.root, 'kitchen', 'receipts');
    const kept = fs.readdirSync(receipts).filter(file => /^\d+-update\.json$/u.test(file));
    assert.equal(kept.length, 1);
    assert.equal(read(path.join(receipts, kept[0])), repaired.stdout);

    const aligned = snapshotTree(w.scratch);
    const noop = result(invoke(w, 'update', args), 'update');
    assert.equal(noop.changed, false);
    assert.equal(noop.steps.fetch.core.no_op, true);
    assert.deepEqual(snapshotTree(w.scratch), aligned);
  });
}

test('each lifecycle refusal restores the original file and identifies the real failed step', t => {
  const { w, a, b, t2, commitTemplate } = fixture(t);
  const A = current(w), before = fs.readFileSync(w.decl), mode = metadata(w.decl), calls = starts(w);
  function failed(ref, step, status, code) {
    const outcome = result(invoke(w, 'update', ['--to', ref.commit]), 'update', status, code);
    assert.equal(outcome.failed_step, step);
    assert.equal(outcome.steps[step].status, status);
    assert.equal(outcome.steps.declaration.status, 0, 'the candidate actually was published first');
    assert.equal(outcome.steps.restore.status, 0);
    assert.equal(outcome.declaration, 'original');
    assert.deepEqual(fs.readFileSync(w.decl), before);
    assert.deepEqual(metadata(w.decl), mode);
    assert.equal(current(w), A);
    assert.deepEqual(starts(w), calls);
  }
  // Transition preflight reads just the recipe and plugin. Fetch discovers
  // that Bun's blob is wrong only during the write-phase fetch.
  const broken = structuredClone(t2);
  broken.pins.bun.sha256 = sha256('fixture digest absent from the template');
  failed(commitTemplate(broken), 'fetch', 1, 'E_INPUT_DIGEST');

  for (const step of ['plan', 'prepare', 'verify']) {
    const release = structuredClone(t2);
    const source = `export function check(r) {
      const reply = { protocol: r.protocol, hook: r.hook,
        checks: [{name: 'fixture_check', ok: r.phase !== ${JSON.stringify(step)}, detail: 'fixture check'}] };
      if (r.phase === 'upgrade') reply.compatibility =
        { from: r.transition.from.sha256, to: r.transition.to.sha256, compatible: true, basis: 'fixture' };
      return reply;
    }\n`;
    const name = step + '-check.mjs';
    fs.writeFileSync(path.join(a.directory, name), source);
    release.plugin = { ...pin(name, source), capabilities: ['check'] };
    const expected = { plan: [3, 'E_CHECK'], prepare: [1, 'E_STATE_CHECK'], verify: [3, 'E_CHECK'] };
    failed(commitTemplate(release), step, ...expected[step]);
  }

  // A manager that still reports the right fragment but an intermediate state
  // can be verified; start refuses before calling the engine's activation.
  fs.writeFileSync(fake(w, w.unit + '.state'), 'activating\n');
  failed(b, 'start', 1, 'E_UNIT');
});

test('a real start rollback restores the declaration only when confirmed', t => {
  const { w, b } = fixture(t);
  const A = current(w), before = fs.readFileSync(w.decl), live = path.join(w.tools, 'systemctl');
  const manager = read(live);
  fs.writeFileSync(live, manager.replace('    if [ -e "$state_dir/fail-start" ];', `    if [ -e "$state_dir/fail-next" ]; then
      rm "$state_dir/fail-next"; echo failed >"$state_dir/$unit.state"; exit 1
    fi
    if [ -e "$state_dir/fail-start" ];`));
  fs.writeFileSync(fake(w, 'fail-next'), '');
  const failed = result(invoke(w, 'update'), 'update', 1, 'E_ENGINE');
  assert.equal(failed.failed_step, 'start');
  assert.equal(failed.steps.start.core.rollback.confirmed, true);
  assert.equal(failed.activation, 'rolled_back');
  assert.equal(failed.steps.restore.status, 0);
  assert.equal(failed.declaration, 'original');
  assert.equal(current(w), A);
  assert.deepEqual(fs.readFileSync(w.decl), before);

  fs.writeFileSync(fake(w, 'fail-start'), '');
  const uncertain = result(invoke(w, 'update'), 'update', 1, 'E_ENGINE');
  assert.equal(uncertain.failed_step, 'start');
  assert.equal(uncertain.steps.start.core.rollback.confirmed, false);
  assert.equal(uncertain.activation, 'uncertain');
  assert.equal(uncertain.declaration, 'target');
  assert.equal(uncertain.steps.restore, undefined);
  assert.deepEqual(parseDeclaration(read(w.decl)).extends, b);
});

test('refused stack transition, unreachable source and racing declaration edit do not clobber anything', t => {
  const { w, a, b, t2, commitTemplate } = fixture(t);
  const orig = read(w.decl);
  const refused = structuredClone(t2);
  delete refused.plugin;
  const target = commitTemplate(refused);
  const before = snapshotTree(w.scratch);
  const red = invoke(w, 'update', ['--to', target.commit, '--human']);
  const refusal = result(red, 'update', 3, 'E_CHECK');
  assert.equal(refusal.failed_step, 'transition');
  assert.equal(refusal.changed, false);
  assert.equal(refusal.declaration, 'original');
  assert.match(red.stderr, /target has no compatibility check/u);
  assert.deepEqual(snapshotTree(w.scratch), before);

  const reseed = structuredClone(t2);
  reseed.state.fresh = { kind: 'empty' };
  const missing = commitTemplate(reseed);
  const beforeMissing = snapshotTree(w.scratch);
  const state = result(invoke(w, 'update', ['--to', missing.commit]), 'update', 1, 'E_STATE_CHECK');
  assert.equal(state.failed_step, 'transition');
  assert.equal(state.declaration, 'original');
  assert.deepEqual(snapshotTree(w.scratch), beforeMissing);

  fs.renameSync(a.directory, a.directory + '.offline');
  const offline = snapshotTree(w.scratch);
  const fetch = result(invoke(w, 'update'), 'update', 1, 'E_FETCH');
  assert.equal(fetch.failed_step, 'fetch');
  assert.equal(fetch.declaration, 'original');
  assert.deepEqual(snapshotTree(w.scratch), offline);
  fs.renameSync(a.directory + '.offline', a.directory);

  const racing = snapshotTree(w.scratch, w.decl);
  const edit = result(invoke(w, 'update', ['--to', b.commit], {
    driver, extraEnv: { KITCHEN_TEST_UPDATE_EDIT: w.decl },
  }), 'update', 2, 'E_DECL');
  assert.equal(edit.failed_step, 'declaration');
  assert.equal(edit.declaration, 'other');
  assert.equal(edit.changed, false);
  assert.match(edit.msg, /changed since it was read/u);
  assert.equal(read(w.decl), orig + '\n# concurrent operator edit\n');
  assert.deepEqual(snapshotTree(w.scratch, w.decl), racing);
});

test('a setting that the target needs is asked for at a terminal; without one the update ends with the way on, and A runs as it was', t => {
  const { w, t2, commitTemplate } = fixture(t);
  const A = current(w), before = fs.readFileSync(w.decl), calls = starts(w);
  t2.parameters = { ...t2.parameters, room: { kind: 'integer', default: '160000' } };
  t2.install = { prompts: { 'settings.room': { label: 'How much room', required: true, validation: { min: 82000 } } } };
  const next = commitTemplate(t2);
  // No terminal, asked for or not: nothing waits for an answer.
  for (const args of [[], ['--plan-only'], ['--interactive'], ['--plan-only', '--interactive']]) {
    const refused = result(invoke(w, 'update', ['--to', next.commit, ...args]), 'update', 2, 'E_DECL');
    assert.match(refused.msg, /settings\.room.*--interactive/u);
    assert.deepEqual(refused.required_prompts, ['settings.room']);
    assert.deepEqual([current(w), fs.readFileSync(w.decl), starts(w)], [A, before, calls]);
  }
  const log = path.join(w.scratch, 'terminal.log');
  const terminal = (...args) => kitchen(w, node, ['update', '--decl', w.decl, '--to', next.commit, '--interactive', ...args], { driver,
    shell: 'exec /usr/bin/python3 -I "' + path.join(ROOT, 'test/kitchen/pty-drive.py') + '" "' + log + '" 60 "How much room" "90000" -- "$@"' });
  assert.equal(terminal('--plan-only').status, 0, read(log));
  assert.deepEqual([current(w), fs.readFileSync(w.decl)], [A, before]);
  // --answers: what the preview was told goes on to the update, which then asks nothing, also without a terminal.
  const answers = path.join(w.scratch, 'answers.json');
  assert.equal(terminal('--plan-only', '--answers', answers).status, 0, read(log));
  assert.deepEqual([JSON.parse(read(answers)), fs.statSync(answers).mode & 0o777, current(w)], [{ 'settings.room': '90000' }, 0o600, A]);
  const other = path.join(w.scratch, 'other.json');
  for (const [content, says] of [['{"settings.room":"1"}', /settings\.room/u], ['{"agent.model":"x"}', /does not ask for/u], ['[]', /--answers needs/u]]) {
    fs.writeFileSync(other, content);
    assert.match(result(invoke(w, 'update', ['--to', next.commit, '--answers', other]), 'update', 2, 'E_DECL').msg, says);
    assert.equal(read(other), content);
  }
  assert.deepEqual([current(w), fs.readFileSync(w.decl)], [A, before]);
  result(invoke(w, 'update', ['--to', next.commit, '--answers', answers]), 'update', 0);
  assert.notEqual(current(w), A);
  const decl = parseDeclaration(read(w.decl));
  assert.deepEqual([decl.settings, decl.extends], [{ room: '90000' }, next]);
});

test('SHA-256 Git repositories use the same HEAD resolution and take exact 64-hex --to', t => {
  const { w, a, b } = fixture(t, { objectFormat: 'sha256' });
  assert.equal(a.ref.commit.length, 64);
  const preview = result(invoke(w, 'update', ['--plan-only']), 'update');
  assert.deepEqual(preview.target_extends, b);
  const exact = result(invoke(w, 'update', ['--to', b.commit]), 'update');
  assert.equal(exact.steps.fetch.core.template.commit, b.commit);
  assert.match(exact.steps.fetch.core.template.commit_observed, /^fetch receipt [0-9]+$/u);
});

test('declaration exchange swaps back when the displaced file changed after preflight', t => {
  const scratch = privateScratch('declaration-exchange');
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const declaration = path.join(scratch, 'agent.yaml');
  const wrapper = path.join(scratch, 'bun'), log = path.join(scratch, 'exchanges');
  const bun = execFileSync('which', ['bun'], {encoding: 'utf8'}).trim();
  fs.writeFileSync(declaration, 'original\n', {mode: 0o640});
  // Insert an edit after the last preflight but before the first kernel exchange.
  fs.writeFileSync(wrapper, `#!/bin/sh
set -eu
if ! test -e "${log}"; then
  printf 'operator\\n' > "${declaration}"
fi
"${bun}" "$@"
cat "${declaration}" >> "${log}"
`, {mode: 0o700});
  const before = snapshotDeclaration(declaration);
  assert.throws(() => replaceDeclaration(before, Buffer.from('candidate\n'), wrapper),
    { code: 'E_DECL', detail: 'the declaration changed since it was read; it was not replaced' });
  assert.equal(read(log), 'candidate\noperator\n', 'both real exchanges ran');
  assert.equal(read(declaration), 'operator\n');
  assert.equal(snapshotDeclaration(declaration).info.ino, before.info.ino);
  assert.deepEqual(fs.readdirSync(scratch).sort(), ['agent.yaml', 'bun', 'exchanges']);
});

test('byte editor locates the two pin values in block YAML and JSON with escaped keys', async () => {
  const { rewriteTemplatePin } = await import('../../dist/kitchen/decl-spans.js');
  const old = { commit: 'a'.repeat(40), sha256: 'b'.repeat(64) };
  const target = { commit: '7'.repeat(40), sha256: 'd'.repeat(64) };
  const yaml = 'tool: {commit: ' + old.commit + '} # untouched\r\n' +
    'extends: # comment\r\n      commit:   ' + old.commit + '   # same ' + old.commit +
    '\r\n      sha256: "' + old.sha256 + '"\r\n      source: example.invalid/template';
  const yamlExpected = yaml.replace('commit:   ' + old.commit, 'commit:   "' + target.commit + '"')
    .replace('sha256: "' + old.sha256, 'sha256: "' + target.sha256);
  assert.equal(rewriteTemplatePin(yaml, target), yamlExpected, 'quote a new all-digit YAML hash, not comments');
  assert.equal(rewriteTemplatePin(yamlExpected, old), yaml.replace('commit:   ' + old.commit,
    'commit:   "' + old.commit + '"'), 'a deliberate return to the old pin can retain the added quotes');
  const json = '\t{ "nested": [{ "extends": {"commit": "' + old.commit + '"} }],\r\n' +
    '  "ext\\u0065nds" : { "comm\\u0069t" : "' + old.commit + '", "sha256": "' + old.sha256 + '", "source": "/fixture" } }';
  assert.equal(rewriteTemplatePin(json, target), json.replace('"comm\\u0069t" : "' + old.commit,
    '"comm\\u0069t" : "' + target.commit).replace('"sha256": "' + old.sha256, '"sha256": "' + target.sha256));
});

test('what a new agent has on is offered to one from before it, once; without a terminal it stays off; the way back goes without it', t => {
  const { w, a, t2, commitTemplate } = fixture(t);
  const A = current(w), before = fs.readFileSync(w.decl), prompt = { label: 'Its own settings', help: 'What it means for you.', default: 'on', askOnUpdate: true, choices: ['off', 'on'] };
  t2.parameters = { ...t2.parameters, manage: { kind: 'toggle', default: 'off' } };
  t2.install = { prompts: { 'settings.manage': prompt } };
  t2.agent.bindings = [...t2.agent.bindings ?? [], { at: '/manages', value: 'parameters.manage', map: { off: false, on: true } }, { at: '/uploads', value: 'paths.data_dir', folder: 'sent-files' }];
  const recipe = JSON.stringify({ ...JSON.parse(read(path.join(a.directory, 'recipe.json'))), manages: null, uploads: null }) + '\n';
  fs.writeFileSync(path.join(a.directory, 'recipe.json'), recipe);
  t2.agent.recipe.sha256 = sha256(recipe);
  const next = commitTemplate(t2), log = path.join(w.scratch, 'terminal.log'), answers = path.join(w.scratch, 'answers.json');
  const recipeNow = () => JSON.parse(read(path.join(current(w), 'cook-recipe.json')));
  const terminal = (cues, ...args) => kitchen(w, node, ['update', '--decl', w.decl, '--to', next.commit, '--interactive', ...args], { driver,
    shell: 'exec /usr/bin/python3 -I "' + path.join(ROOT, 'test/kitchen/pty-drive.py') + '" "' + log + '" 60 ' + cues + ' -- "$@"' });
  // Asked in the preview, with what it means; the update then takes that answer.
  assert.equal(terminal('"Turn it on for this agent?" "n"', '--plan-only', '--answers', answers).status, 0, read(log));
  assert.match(read(log), /What it means for you\./u);
  assert.deepEqual([JSON.parse(read(answers)), current(w), fs.readFileSync(w.decl)], [{ 'settings.manage': 'off' }, A, before]);
  assert.equal(terminal('"Turn it on for this agent?" ""', '--plan-only', '--answers', path.join(w.scratch, 'yes.json')).status, 0, read(log));
  // Without a terminal nothing waits, nothing is turned on, and it is said.
  assert.deepEqual(result(invoke(w, 'update', ['--to', next.commit]), 'update').left_off, ['Its own settings']);
  assert.equal(parseDeclaration(read(w.decl)).settings, undefined);
  assert.deepEqual([recipeNow().manages, recipeNow().uploads], [false, path.join(w.paths.store, 'sent-files')]);
  assert.equal(fs.statSync(path.join(w.paths.store, 'sent-files')).mode & 0o777, 0o700);
  result(invoke(w, 'update', ['--to', a.ref.commit]), 'update');
  assert.equal(result(invoke(w, 'update', ['--to', next.commit, '--answers', path.join(w.scratch, 'yes.json')]), 'update').left_off, undefined);
  assert.deepEqual([parseDeclaration(read(w.decl)).settings, recipeNow().manages], [{ manage: 'on' }, true]);
  // The template of before does not know the setting.
  const back = result(invoke(w, 'update', ['--to', a.ref.commit]), 'update');
  assert.equal(current(w), A);
  assert.equal(parseDeclaration(read(w.decl)).settings, undefined);
  assert.ok(back.changes.includes('declaration settings removed: manage'));
});

test('an agent that is there is not asked what kind of agent it is to be, stays what it was, and cannot be made another by hand', t => {
  const { w, a, t2, commitTemplate } = fixture(t), recipe = read(path.join(a.directory, 'recipe.json'));
  const others = { input: 'other.json', sha256: sha256(recipe) };
  fs.writeFileSync(path.join(a.directory, 'other.json'), recipe);
  t2.parameters = { ...t2.parameters, memory: { kind: 'word', default: 'notes' } };
  t2.install = { prompts: { 'settings.memory': { label: 'How is it to remember?', default: 'notes', choices: ['notes', 'other'], required: true } } };
  t2.variants = { setting: 'memory', of: { other: { recipe: others, profile: 'another' } } };
  const next = commitTemplate(t2);
  result(invoke(w, 'update', ['--to', next.commit]), 'update');
  assert.equal(parseDeclaration(read(w.decl)).settings, undefined);
  const B = current(w), decl = read(w.decl), edited = JSON.stringify({ ...parseDeclaration(decl), settings: { memory: 'other' } }, null, 2) + '\n';
  t2.profile = { ...t2.profile, version: t2.profile.version + 1 };
  const later = commitTemplate(t2);
  fs.writeFileSync(w.decl, edited);
  assert.match(invoke(w, 'update', ['--to', later.commit]).stdout, /cannot change agent type/u);
  assert.deepEqual([current(w), read(w.decl)], [B, edited]);
  fs.writeFileSync(w.decl, decl);
  result(invoke(w, 'update', ['--to', later.commit]), 'update');
  assert.notEqual(current(w), B);
});

test('where a template gives new agents other files, and so another digest, an update leaves an agent that is there with its own', t => {
  const { w, a, t2, commitTemplate } = fixture(t), recipe = JSON.stringify({ ...JSON.parse(read(path.join(a.directory, 'recipe.json'))), pinned: null }) + '\n';
  const [old, now] = ['a', 'b'].map(each => each.repeat(64));
  fs.writeFileSync(path.join(a.directory, 'recipe.json'), recipe);
  const template = value => {
    const next = structuredClone(t2);
    next.parameters = { ...t2.parameters, files: { kind: 'sha256', default: value } };
    next.agent.bindings = [...t2.agent.bindings ?? [], { at: '/pinned', value: 'parameters.files' }];
    next.agent.recipe.sha256 = sha256(recipe);
    return commitTemplate(next);
  };
  const before = template(old), after = template(now), pinned = () => JSON.parse(read(path.join(current(w), 'cook-recipe.json'))).pinned;
  result(invoke(w, 'update', ['--to', before.commit]), 'update');
  assert.deepEqual([parseDeclaration(read(w.decl)).settings, pinned()], [undefined, old]);
  result(invoke(w, 'update', ['--to', after.commit]), 'update');
  assert.deepEqual([parseDeclaration(read(w.decl)).settings, pinned()], [{ files: old }, old]);
  result(invoke(w, 'update', ['--to', before.commit]), 'update');
  assert.equal(pinned(), old);
});

test('an agent sized by one number gets the two limits out of it, may still pass the hard one unless its person says no, and has its number again on the way back', t => {
  const { w, a, t2, commitTemplate } = fixture(t), recipe = JSON.parse(read(path.join(a.directory, 'recipe.json')));
  const template = (parameters, bindings, slots, install) => {
    const next = structuredClone(t2), text = JSON.stringify({ ...recipe, ...slots }) + '\n';
    next.parameters = { ...t2.parameters, ...parameters };
    next.agent.bindings = [...t2.agent.bindings ?? [], ...bindings];
    if (install) next.install = { prompts: install };
    fs.writeFileSync(path.join(a.directory, 'recipe.json'), text);
    next.agent.recipe.sha256 = sha256(text);
    return commitTemplate(next);
  };
  const before = template({ context_max: { kind: 'integer', default: '160000' } }, [{ at: '/size', value: 'parameters.context_max' }], { size: null });
  const from = answer => ({ setting: 'context_max', ...answer }), question = 'May it pass the hard limit?';
  const after = template({ soft: { kind: 'integer', default: '160000', from: from({ percent: 60 }) }, hard: { kind: 'integer', default: '272000', from: from({ percent: 100 }) }, pass: { kind: 'word', default: 'no', from: from({ answer: 'yes' }) } },
    [{ at: '/soft', value: 'parameters.soft' }, { at: '/hard', value: 'parameters.hard' }, { at: '/pass', value: 'parameters.pass', map: { no: false, yes: true } }, { at: '/takes', value: 'agent.model_limit' }],
    { soft: null, hard: null, pass: null, takes: null },
    { 'settings.hard': { label: 'Hard limit', default: '272000', validation: { min: 55000, model: true } }, 'settings.soft': { label: 'Soft limit', default: '160000', validation: { below: { setting: 'hard', by: 45000, start: 60 } } },
      'settings.pass': { label: question, help: 'What it means for you.', default: 'no', choices: ['no', 'yes'], alone: true } });
  const recipeNow = () => { const { soft, hard, pass, takes } = JSON.parse(read(path.join(current(w), 'cook-recipe.json'))); return [soft, hard, pass, takes]; };
  const settings = () => parseDeclaration(read(w.decl)).settings;
  result(invoke(w, 'update', ['--to', before.commit]), 'update');
  assert.equal(settings(), undefined);
  // Nobody to ask: it goes on as it was, and that is said.
  const done = result(invoke(w, 'update', ['--to', after.commit]), 'update');
  assert.deepEqual(done.kept, ['Hard limit: 160000', 'Soft limit: 96000', question + ' yes']);
  assert.deepEqual([settings(), recipeNow()], [{ soft: '96000', hard: '160000', pass: 'yes' }, [96000, 160000, true, null]]);
  result(invoke(w, 'update', ['--to', before.commit]), 'update');
  assert.equal(settings(), undefined); // The size that the older template gives by itself.
  // At a terminal it is a question, with what it means, that starts at what the agent does now.
  const log = path.join(w.scratch, 'terminal.log');
  const asked = kitchen(w, node, ['update', '--decl', w.decl, '--to', after.commit, '--interactive'], { driver,
    shell: 'exec /usr/bin/python3 -I "' + path.join(ROOT, 'test/kitchen/pty-drive.py') + '" "' + log + '" 60 "' + question + '" "1" -- "$@"' });
  assert.equal(asked.status, 0, read(log));
  assert.match(read(log), /What it means for you\./u);
  assert.deepEqual([settings(), recipeNow()], [{ soft: '96000', hard: '160000', pass: 'no' }, [96000, 160000, false, null]]);
  // Later updates ask nothing more.
  assert.equal(result(invoke(w, 'update', ['--to', after.commit]), 'update').kept, undefined);
  // An update that was cut off left agent.yaml at the target, and the agent at the old release: the person's numbers and "no" stay.
  const file = settings => { const doc = parseDeclaration(read(w.decl)); return JSON.stringify({ ...doc, settings }, null, 2) + '\n'; };
  const mine = file({ soft: '80000', hard: '200000', pass: 'no' });
  fs.writeFileSync(w.decl, mine);
  for (const op of ['plan', 'prepare', 'verify', 'start']) result(invoke(w, op), op);
  result(invoke(w, 'update', ['--to', before.commit]), 'update');
  assert.deepEqual(settings(), { context_max: '200000' });
  const old = fs.readFileSync(w.decl);
  fs.writeFileSync(w.decl, mine);
  assert.equal(result(invoke(w, 'update', ['--to', after.commit]), 'update').kept, undefined);
  assert.deepEqual([settings(), recipeNow()], [{ soft: '80000', hard: '200000', pass: 'no' }, [80000, 200000, false, null]]);
  // Cut off on the way forward, and back.
  result(invoke(w, 'update', ['--to', before.commit]), 'update');
  fs.writeFileSync(w.decl, mine);
  result(invoke(w, 'update', ['--to', before.commit]), 'update');
  assert.deepEqual(settings(), { context_max: '200000' });
  // Forward by itself, with nobody to ask: the "no" of before stands.
  const returned = result(invoke(w, 'update', ['--to', after.commit]), 'update');
  assert.deepEqual([settings().pass, returned.kept.at(-1)], ['no', question + ' no']);
  fs.writeFileSync(w.decl, mine);
  for (const op of ['plan', 'prepare', 'verify', 'start']) result(invoke(w, op), op);
  // Cut off on the way back, and forward again.
  fs.writeFileSync(w.decl, old);
  result(invoke(w, 'update', ['--to', after.commit]), 'update');
  assert.deepEqual([settings(), recipeNow()], [{ soft: '80000', hard: '200000', pass: 'no' }, [80000, 200000, false, null]]);
});
