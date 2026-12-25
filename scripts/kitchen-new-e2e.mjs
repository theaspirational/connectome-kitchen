#!/usr/bin/env node
// Run the public local-source CLI under test/kitchen/no-ip.mjs, with a local
// pinned --cook-repo for activation. The HTTPS-form companion (C22) runs
// against the loopback mirror in kitchen-fetch-e2e.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readTemplateDeclaration } from '../dist/kitchen/decl.js';
import { load as loadResolved } from '../dist/kitchen/ops.js';
import { parseDeclaration } from '../dist/kitchen/yaml.js';
import { assertBundleDropin, bindRecipe, kitchen, world } from '../test/kitchen/world.mjs';
import { mkdir, templateRepository, write } from '../test/kitchen/fetch-world.mjs';

const args = Object.fromEntries(process.argv.slice(2).flatMap((value, i, all) =>
  i % 2 === 0 ? [[value.slice(2), all[i + 1]]] : []));
for (const key of ['scratch', 'evidence', 'cook-repo']) assert.ok(args[key] && path.isAbsolute(args[key]), 'need --' + key + ' <absolute dir>');
assert.equal(fs.existsSync(args.scratch), false);
mkdir(args.evidence);
const account = os.userInfo(), node = process.execPath;
const w = world({ scratch: args.scratch, node, account: account.username, cookRepo: args['cook-repo'], chronicle: args.chronicle ?? null });
bindRecipe(w, false);
const t = templateRepository(w);
const starter = path.join(w.home, 'agent.yaml');
const run = (label, argv, status = 0, code) => {
  const p = kitchen(w, node, argv);
  assert.equal(p.lines, 1, p.stderr);
  assert.equal(p.status, status, p.stdout + p.stderr);
  assert.equal(p.receipt.meta.exit, status);
  assert.equal(p.receipt.core.error_code, code);
  write(path.join(args.evidence, label + '.json'), p.receipt);
  return p;
};
assert.deepEqual(fs.readdirSync(w.home), []);
const created = run('new', ['new', 'my-agent', '--from', t.directory, '--out', starter, '--human']);
fs.writeFileSync(path.join(args.evidence, 'new-human.txt'), created.stderr);
assert.match(created.stderr, /before running fetch or plan; plan runs the template's plugin/u);
assert.deepEqual(created.receipt.core.template, { ...t.ref, bytes_verified: true, commit_observed: 'not observed' });
const raw = parseDeclaration(fs.readFileSync(starter, 'utf8'));
assert.deepEqual(raw.extends, t.ref);
assert.equal(raw.home, account.homedir);
assert.equal(raw.user, account.username);
assert.equal(raw.inputs.dir, path.join(w.home, 'system/downloads'));
assert.equal('pins' in raw, false);
assert.deepEqual(fs.readdirSync(w.home), ['agent.yaml']);
const invalid = run('plan-before-edit', ['plan', '--decl', starter], 2, 'E_DECL');
assert.match(invalid.receipt.core.msg, /git.email:/u);

// Edit the README's instance values. The account stays the effective user;
// its deployment home and path defaults are moved into this test's private subtree.
const name = 'edited-agent';
const edited = { ...raw, name, user: account.username, home: w.home,
  paths: { base: t.instance.paths.base, root: t.instance.paths.base + '/' + name, unit_dir: t.instance.paths.unit_dir,
    secrets_file: path.join(w.home, 'private-credentials', 'agent-secrets.json') },
  inputs: t.instance.inputs, tools: t.instance.tools, agent: { model: 'operator-model' },
  git: { name: 'Edited Agent', email: 'edited@example.invalid' },
};
mkdir(path.dirname(edited.paths.secrets_file));
fs.writeFileSync(edited.paths.secrets_file, '{}\n', { mode: 0o600 });
write(starter, edited);
assert.equal(fs.existsSync(w.inputs), false);
const fetched = run('fetch', ['fetch', '--decl', starter]).receipt;
assert.match(fetched.core.template.commit_observed, /^fetch receipt 1$/u);
fs.renameSync(t.directory, t.directory + '.offline'); // plan cannot go back to the source.
const planned = run('plan', ['plan', '--decl', starter]).receipt;
assert.equal(planned.core.template.commit_observed, fetched.core.template.commit_observed);
const resolved = loadResolved(starter).decl, template = readTemplateDeclaration(t.bytes.toString());
for (const key of ['pins', 'state', 'plugin', 'externals']) assert.deepEqual(resolved[key], template[key]);
assert.deepEqual(resolved.agent.recipe, template.agent.recipe);
assert.equal(resolved.agent.model, edited.agent.model);
assert.equal(resolved.paths.secrets_file, edited.paths.secrets_file);
assert.deepEqual(resolved.git, edited.git);
for (const op of ['prepare', 'verify', 'start']) {
  const { core } = run(op, [op, '--decl', starter]).receipt;
  assert.equal(core.request_id, planned.core.request_id);
  if (op === 'start') assertBundleDropin(core.local_check.file);
}
const summary = { ok: true, starter_has_no_pins: true, only_new_path: 'agent.yaml', git_email_before_edit: 'E_DECL',
  inherited_template_pins: Object.keys(resolved.pins), template: planned.core.template };
write(path.join(args.evidence, 'summary.json'), summary);
console.log(JSON.stringify(summary));
