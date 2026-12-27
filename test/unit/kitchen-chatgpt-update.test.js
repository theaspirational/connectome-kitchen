// From a release whose Host ran the Codex CLI to one that signs in to ChatGPT itself, and back.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { releaseWorld } from '../kitchen/upgrade-world.mjs';
import { write } from '../kitchen/fetch-world.mjs';
import { kitchen, privateScratch, ROOT, git } from '../kitchen/world.mjs';

const POLICY = { codex: { source: 'system', min_version: '0.177.4' } }, SIGN_IN = JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'x', refresh_token: 'y' } });
function world(t, label) {
  const scratch = privateScratch(label);
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const { w, a, commitTemplate } = releaseWorld({ scratch }), cli = path.join(w.tools, 'codex');
  const run = (op, ...args) => { const d = kitchen(w, process.execPath, [op, '--decl', w.decl, ...args], { driver: path.join(ROOT, 'test/kitchen/driver.mjs') }); return { status: d.status, core: d.receipt?.core ?? {}, err: d.stderr }; };
  const ok = (op, ...args) => { const r = run(op, ...args); assert.equal(r.status, 0, op + ' ' + r.err + JSON.stringify(r.core)); return r.core; };
  git(['checkout', '-q', a.ref.commit, '--', '.'], a.directory);
  return { w, a, commitTemplate, run, ok, cli, version: v => fs.writeFileSync(cli, '#!/bin/sh\necho codex-cli ' + v + '\n', { mode: 0o755 }), current: () => fs.readlinkSync(path.join(w.root, 'current')),
    unit: () => fs.readFileSync(path.join(w.paths.unit_dir, w.unit + '.d', '90-connectome-env.conf'), 'utf8'),
    install(old, home, agent) {
      write(w.decl, { ...a.instance, extends: old, agent, tools: { ...a.instance.tools, codex: cli } });
      for (const op of ['fetch', 'plan', 'prepare']) ok(op);
      const auth = path.join(w.paths.state, home, 'auth.json');
      fs.writeFileSync(auth, SIGN_IN, { mode: 0o600 });
      for (const op of ['verify', 'start']) ok(op);
      return auth;
    } };
}

test('an update to a Host that signs in itself keeps the sign-in, whatever became of the Codex CLI, and there is a way back', t => {
  const s = world(t, 'chatgpt-update'), { w, a, run, ok } = s;
  const route = (clis, version) => {
    const next = structuredClone(a.template), { recipe, bindings } = next.agent, { profile, plugin } = next;
    delete next.profile; delete next.plugin;
    next.agent = { model: 'gpt-5.4', recipe, bindings, model_bindings: { codex: { provider: 'openai-codex', secrets: [], models: ['gpt-*'], ...clis, profile: { ...profile, version }, plugin } } };
    return next;
  };
  s.version('0.180.0');
  const old = s.commitTemplate(route({ agent_clis: POLICY }, a.template.profile.version));
  const auth = s.install(old, 'codex-home-codex', { model: 'gpt-5.4', binding: 'codex' }), before = s.current(), inode = fs.statSync(auth).ino;
  assert.match(s.unit(), /CODEX_BINARY=/u);
  const next = s.commitTemplate(route({}, a.template.profile.version + 1));
  s.version('0.190.0');
  ok('update', '--to', next.commit);
  assert.notEqual(s.current(), before);
  assert.match(s.unit(), /CODEX_HOME=/u); assert.doesNotMatch(s.unit(), /CODEX_BINARY/u);
  assert.deepEqual([fs.readFileSync(auth, 'utf8'), fs.statSync(auth).ino], [SIGN_IN, inode]);
  fs.unlinkSync(s.cli);
  for (const args of [['verify'], ['verify', '--local'], ['readback'], ['start']]) ok(...args);
  // The way back needs the CLI that the old release was built with.
  assert.notEqual(run('update', '--to', old.commit).status, 0);
  s.version('0.180.0');
  ok('update', '--to', old.commit);
  assert.equal(s.current(), before); assert.match(s.unit(), /CODEX_BINARY=/u);
  fs.unlinkSync(s.cli);
  ok('update', '--to', next.commit);
  assert.equal(fs.readFileSync(auth, 'utf8'), SIGN_IN);
});

test('an agent of a template without a model table goes on with its sign-in too, and there is a way back', t => {
  const s = world(t, 'chatgpt-adopt'), { a } = s, { recipe, bindings } = a.template.agent, { profile, plugin, ...rest } = a.template;
  s.version('0.180.0');
  const old = s.commitTemplate({ ...a.template, agent: { provider: 'openai-codex', secrets: [], model: 'gpt-5.4', recipe, bindings }, agent_clis: POLICY }), auth = s.install(old, 'codex-home', { model: 'gpt-5.4' }), before = s.current();
  const next = s.commitTemplate({ ...rest, agent: { recipe, bindings, model: 'gpt-5.4', model_bindings: { codex: { provider: 'openai-codex', secrets: [], models: ['gpt-*'], profile, plugin } } } });
  s.ok('update', '--to', next.commit);
  assert.notEqual(s.current(), before);
  s.ok('update', '--to', old.commit);
  assert.equal(s.current(), before);
  assert.equal(fs.readFileSync(auth, 'utf8'), SIGN_IN);
});
