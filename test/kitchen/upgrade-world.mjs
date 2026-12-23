// Two real local template commits. The packaged E2E uses a pinned Cook bundle,
// and the unit tests can also use the synthetic adapter seam.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { treeInventory } from '../../dist/kitchen/state.js';
import { parseDeclaration } from '../../dist/kitchen/yaml.js';
import { assertBundleDropin, bindRecipe, git, kitchen, npmArchive, OKFY, putObject, sha256, world } from './world.mjs';
import { commit, templateRepository, write } from './fetch-world.mjs';

/**
 * `admission`: the template's plugin also names a Host admission preflight (`host_admission`, as
 * test/plugins/admission.mjs), and the instance opts in to the stable launcher (`launch: stable`).
 */
export function releaseWorld({ scratch, cookRepo, chronicle, liveDigest, objectFormat, name, holdHost, admission = false, packInit = null }) {
  const node = process.execPath;
  const w = world({ scratch, node, account: os.userInfo().username, plain: true, chronicle, cookRepo, liveDigest, name, holdHost });
  bindRecipe(w, true);
  const declaration = parseDeclaration(fs.readFileSync(w.decl, 'utf8'));
  const input = 'compatibility.mjs';
  const source = `export function check(r) {
    const result = { protocol: r.protocol, hook: r.hook, checks: [] };
    if (r.phase === 'upgrade') {
      const {from, to} = r.transition;
      result.compatibility = {from: from.sha256, to: to.sha256, compatible: from.id === 'fixture'
        && to.id === 'fixture' && Math.abs(from.version - to.version) === 1, basis: 'fixture_state_format'};
    }
    return result;
  }\n` + (admission ? fs.readFileSync(path.resolve('test/plugins/admission.mjs'), 'utf8') : '');
  const seedInput = 'memory-seed.bundle', seed = fs.readFileSync(path.join(w.work, 'inputs', seedInput));
  putObject(w.inputs, seedInput, seed);
  putObject(w.inputs, input, source);
  write(w.decl, { ...declaration, profile: { id: 'fixture', version: 1 },
    // OKFy's state init runs in a venv of the machine's Python (src/kitchen/python-venv.ts).
    ...(packInit ? { pins: { ...declaration.pins, python: { min_version: '3.12.0', tags: ['cp312'] } } } : {}),
    git: { name: 'Fixture Agent', email: 'fixture@example.invalid' },
    state: { cache: { kind: 'empty' }, pack: { kind: 'git', seed: { input: seedInput, sha256: sha256(seed), commit: w.seedCommit },
      ...(packInit ? { init: { okfy: packInit } } : {}) } },
    plugin: { input, sha256: sha256(source), capabilities: admission ? ['check', 'host_admission'] : ['check'], ...(admission ? { config: {} } : {}) },
    ...(admission ? { launch: 'stable' } : {}) });
  const a = templateRepository(w, undefined, objectFormat);

  const t2 = structuredClone(a.template);
  t2.profile.version = 2;
  t2.agent.model = 'new-template-default';
  const bun = Buffer.concat([a.files.bun, Buffer.from('\n# second fixture stack\n')]);
  fs.writeFileSync(path.join(a.directory, 'bun'), bun);
  t2.pins.bun.sha256 = sha256(bun);
  const hostRepo = path.join(w.work, 'host'), hostBundle = path.join(a.directory, t2.pins.host.input);
  fs.appendFileSync(path.join(hostRepo, 'README.md'), 'Second fixture Host commit.\n');
  t2.pins.host.commit = commit(hostRepo);
  git(['bundle', 'create', '--quiet', hostBundle, 'main'], hostRepo);
  t2.pins.host.sha256 = sha256(fs.readFileSync(hostBundle));
  const pkg = t2.pins.packages.membrane;
  const archive = path.join(a.directory, pkg.input);
  pkg.version = '0.10.5';
  pkg.commit = 'd'.repeat(39) + '4';
  npmArchive(path.join(w.work, 'package-b'), archive, { name: pkg.name, version: pkg.version, gitHead: pkg.commit });
  pkg.sha256 = sha256(fs.readFileSync(archive));
  const plugin = source + '// Target plugin pin\n';
  fs.writeFileSync(path.join(a.directory, input), plugin);
  t2.plugin.sha256 = sha256(plugin);
  const scriptDigest = sha256(fs.readFileSync(OKFY.script));
  t2.externals = { connector: { ...OKFY, sha256: scriptDigest, commit: 'e'.repeat(40) } };
  const recipe = JSON.parse(a.files['recipe.json']);
  const recipeEnv = 'fixture literal connector environment';
  recipe.mcpServers = { connector: { command: OKFY.command, args: [OKFY.script],
    source: { external: true }, env: { CONNECTOR_HINT: recipeEnv } } };
  const recipeBytes = JSON.stringify(recipe) + '\n';
  fs.writeFileSync(path.join(a.directory, 'recipe.json'), recipeBytes);
  t2.agent.recipe.sha256 = sha256(recipeBytes);
  const commitTemplate = t => {
    const manifest = JSON.stringify(t, null, 2) + '\n';
    fs.writeFileSync(path.join(a.directory, 'template.yaml'), manifest);
    return { source: a.ref.source, commit: commit(a.directory), sha256: sha256(manifest) };
  };
  const b = commitTemplate(t2);
  assert.notEqual(a.ref.commit, b.commit);
  assert.notEqual(a.ref.sha256, b.sha256);
  return { w, a, b, t2, commitTemplate, recipeEnv };
}

export function acrossCommits({ scratch, evidence, driver, cookRepo, chronicle, viaUpdate = false }) {
  const { w, a, b } = releaseWorld({ scratch, cookRepo, chronicle });
  const run = (label, op, extra = []) => {
    const done = kitchen(w, process.execPath, [op, '--decl', w.decl, ...extra], { driver });
    assert.equal(done.status, 0, label + ': ' + done.stdout + done.stderr);
    assert.equal(done.lines, 1);
    if (evidence) write(path.join(evidence, label + '.json'), done.receipt);
    return done.receipt.core;
  };
  const commands = ['fetch', 'plan', 'prepare', 'verify', 'start'];
  const lifecycle = (label, ref, explicit = false) => {
    let fetch, plan, prepared, verify, start;
    if (label !== 'a' && viaUpdate) {
      const update = run(label + '-update', 'update', explicit ? ['--to', ref.commit, '--human'] : ['--human']);
      assert.deepEqual(update.target_extends, ref);
      assert.equal(update.declaration, 'target');
      for (const op of commands) assert.equal(update.steps[op].status, 0);
      [fetch, plan, prepared, verify, start] = commands.map(op => update.steps[op].core);
      assert.deepEqual(parseDeclaration(fs.readFileSync(w.decl, 'utf8')).extends, ref);
    } else {
      write(w.decl, { ...a.instance, extends: ref });
      [fetch, plan, prepared, verify, start] = commands.map(op => run(label + '-' + op, op));
      for (const step of [plan, prepared, verify, start]) assert.equal(step.template.commit, ref.commit);
    }
    assert.equal(fetch.template.commit, ref.commit);
    assert.equal(fetch.template.sha256, ref.sha256);
    assert.match(fetch.template.commit_observed, /^fetch receipt /u);
    for (const step of [prepared, verify, start]) assert.equal(step.request_id, plan.request_id);
    assertBundleDropin(start.local_check.file);
    assert.equal(run(label + '-local', 'verify', ['--local']).request_id, start.request_id);
    return { prepared, start };
  };
  const first = lifecycle('a', a.ref);
  const cache = path.join(w.paths.state, 'cache');
  fs.writeFileSync(path.join(cache, 'operator-note'), 'preserve me, do not reseed\n', { mode: 0o600 });
  fs.writeFileSync(path.join(w.paths.pack, 'notes', '.keep'), 'memory after first launch\n');
  fs.writeFileSync(path.join(w.paths.store, 'session-data'), 'runtime state after first launch\n', { mode: 0o600 });
  const inventory = () => [treeInventory(cache), treeInventory(w.paths.store), treeInventory(w.paths.pack)];
  const state = inventory();
  const dropin = path.join(w.paths.unit_dir, w.unit + '.d', '50-kitchen-local-check.conf');
  const before = fs.readFileSync(dropin);
  const second = lifecycle('b', b);
  assert.equal(second.start.activation, 'upgrade');
  assert.notEqual(second.start.request_id, first.start.request_id);
  assert.equal(fs.readlinkSync(path.join(w.root, 'current')), second.start.build_dir);
  assert.ok(fs.existsSync(path.join(first.start.build_dir, '.prepared')), 'keep A for rollback');
  assert.deepEqual(second.start.compatibility, {
    from: first.start.profile.sha256, to: second.start.profile.sha256, compatible: true, basis: 'fixture_state_format',
  });
  assert.deepEqual(inventory(), state);
  assert.deepEqual(fs.readFileSync(dropin), before);

  // Documentation-only commit, same effective stack and no transition check.
  if (driver && !viaUpdate) {
    fs.writeFileSync(path.join(a.directory, 'CHANGELOG'), 'fixture documentation only\n');
    const same = lifecycle('b-docs-only', { ...b, commit: commit(a.directory) });
    assert.notEqual(same.start.request_id, second.start.request_id);
    assert.deepEqual(same.start.profile, second.start.profile);
    assert.equal(same.start.compatibility, 'not_required');
  }
  const back = lifecycle('back', a.ref, true);
  assert.equal(back.prepared.changed, false, 'prepare reuses A');
  assert.equal(back.start.request_id, first.start.request_id);
  assert.equal(back.start.compatibility.from, second.start.profile.sha256);
  assert.equal(back.start.compatibility.to, first.start.profile.sha256);
  assert.deepEqual(inventory(), state);
  assert.deepEqual(fs.readFileSync(dropin), before);
  assert.deepEqual(parseDeclaration(fs.readFileSync(w.decl, 'utf8')).extends, a.ref);
  assert.equal(fs.readlinkSync(path.join(w.root, 'current')), first.start.build_dir);
  assert.ok(fs.existsSync(path.join(first.start.build_dir, 'secrets.env')));
  assert.equal(fs.existsSync(path.join(second.start.build_dir, 'secrets.env')), false);
  return { a: a.ref, b, sequence: viaUpdate ? [...commands, 'update (HEAD)', 'update --to A'] : commands,
    request_ids: [first.start.request_id, second.start.request_id, back.start.request_id],
    reused: back.start.request_id === first.start.request_id, state_unchanged: true, pack_unchanged: true, dropin_unchanged: true };
}
