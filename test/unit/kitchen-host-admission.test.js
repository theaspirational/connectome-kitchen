// The Host-admission runner (src/kitchen/host-admission.ts).
//
// Part 1, always run: the runner's contract against a stand-in Bun (argv, working directory, environment, the path to
// the script, and every way the output or exit can fail to be exactly one green verdict). One part-1 test needs a real
// Bun (KITCHEN_HOST_ADMISSION_BUN): DATA_DIR's .env files and bunfig.toml reach neither the check nor its Bun child.
//
// Part 2, test 1, run only when the real inputs are named; otherwise it is reported as skipped with a "NOT RUN" reason
// (and on stderr). Default CI names none of them, so default CI does not run test 1. Nothing is fetched:
//   KITCHEN_HOST_ADMISSION_HOST_REPO          a connectome-host clone holding the commit below (read with git only)
//   KITCHEN_HOST_ADMISSION_HOST_COMMIT        default a7e82f562e0ae68e7e43766d29ae53e6abdde195 (the first with --admission-only)
//   KITCHEN_HOST_ADMISSION_NODE_MODULES       an installed node_modules of that Host commit (copied, never written)
//   KITCHEN_HOST_ADMISSION_BUN                the Bun executable (1.4.4)
//   KITCHEN_HOST_ADMISSION_SHELL_FRONTEND     a root-maintained term-sessions-mcp 1.7.3 dist/src/mcp/mcp-stdio-server.js
// Real: Kitchen's own `prepare` and runtime recipe <root>/cook-config/<id>/recipes/cook-recipe.json, the Host CLI and
// extension of that commit, and Bun. Synthetic, and why the verdict still holds:
//   - Cook is the world's stand-in, plus the extension half of Cook 33ca463: a local `git clone` of the extension's
//     source into app/extensions/<name> and the entry path resolved against the clone. The source is a code-only
//     repository whose tree is exactly the Host commit's extensions/bundle-memory (as the Host's detached-kitchen
//     compose.py builds it), so `index.ts` is at its root, as a real agent's extension source has it.
//   - app/ is the Host commit by `git archive` plus a copied installed node_modules, in place of Cook's checkout and
//     `bun install`; the Host tree's own extensions/bundle-memory is removed and the clone put in its place, as Cook
//     does. The Host checks the recipe's extension path against <app>/extensions/bundle-memory/index.ts, so the green
//     verdict needs the clone's entry: the Host tree does not supply it.
//   - Connectors are pinned but never started: --admission-only starts none.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { hostAdmissionArgv, parseHostAdmission, refusalWords, runHostAdmission, runtimeRecipePath } from '../../dist/kitchen/host-admission.js';
import { host_admission } from '../../dist/plugins/bundle-memory.mjs';
import { OKFY, git, kitchen, privateScratch, putObject, repinRecipe, sha256, sha256File, world } from '../kitchen/world.mjs';

const root = privateScratch('host-admission');
// The core names no strategy; the bundle-memory plugin names this Host CLI.
const HOST_ADMISSION_SCRIPT = 'scripts/pilot/preflight-bundle-memory.ts';
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

// The verdict schema of that CLI (the plugin names it, with the script; the plugin's own is compared below): the fixed codes each
// admission-only check can report (scripts/pilot/preflight-bundle-memory-report.ts CODE_TEXT, by the check in
// preflight-bundle-memory-check.ts runPreflight that raises them), the facts each carries, the fact order and types
// (FACT_TYPES) and the CLI's own refusals (RUN_FAILURE_TEXT).
const none = [[], []];
const codes = (list, facts = {}) => Object.fromEntries(list.map(code => [code, facts[code] ?? none]));
const SCHEMA = {
  facts: [['extensions', 'count'], ['migrationPending', 'boolean'], ['sessionIds', 'count'], ['notOptedIn', 'count'],
    ['memoryConnectors', 'count'], ['connectors', 'count'], ['reselects', 'boolean']],
  codes: {
    recipe: codes(['ok', 'recipe-url', 'recipe-not-found', 'recipe-not-regular', 'recipe-unreadable', 'recipe-invalid-json',
      'recipe-env-unset', 'recipe-guidance-env-reference', 'recipe-invalid', 'recipe-strategy', 'recipe-system-prompt',
      'recipe-context-unfit', 'recipe-extensions', 'recipe-extension-kind', 'recipe-extension-path', 'build-extension-missing'],
    { 'recipe-extensions': [['extensions'], []] }),
    'host-isolation': codes(['ok', 'bundle-memory-config-invalid', 'legacy-store', 'session-layout-refused', 'session-not-reselectable', 'facts-not-turned-on',
      'session-index-not-regular',
      'session-index-unreadable', 'session-id-not-plain', 'sessions-symlink', 'sessions-not-directory', 'sessions-outside',
      'sessions-symlink-inside', 'sessions-special-file', 'sessions-mount-point', 'sessions-changed', 'server-file-not-regular',
      'overlay-not-regular', 'server-files-invalid', 'extension-no-tool-isolation', 'layout-changed', 'recipe-changed',
      'server-files-changed', 'build-changed', 'admission-refused', 'admission-error', 'companion-extensions',
      'workspace-module-enabled', 'workspace-reaches-memory', 'tool-presentation', 'module-not-supported', 'incompatible-features', 'connector-set',
      'connector-embedded-id', 'duplicate-connector-id', 'memory-launcher', 'memory-bundle-mismatch', 'bundle-not-standalone',
      'store-bundle-overlap', 'memory-enabled-tools', 'duplicate-tool-prefix', 'connector-refused', 'connector-unsupported-fields',
      'connector-tool-prefix', 'connector-launcher', 'connector-enabled-tools', 'connector-protected-path', 'shell-frontend-args',
      'shell-frontend-package', 'shell-env', 'shell-daemon-address', 'zulip-upload-roots', 'zulip-relative-state-path',
      'zulip-session-id'],
    { ok: [['connectors'], ['reselects']], 'legacy-store': [['migrationPending'], []], 'session-id-not-plain': [['sessionIds'], []],
      'connector-set': [['notOptedIn'], ['memoryConnectors']] }),
  },
  errors: ['preflight-timeout', 'preflight-child-exit', 'preflight-child-signal', 'preflight-child-failed', 'preflight-no-report', 'preflight-report-too-large',
    'preflight-report-invalid', 'preflight-error'],
};

// ---------------------------------------------------------------------------------------------------------------------
// Part 1: the runner against a stand-in Bun.

// The Host CLI prints its verdict as `JSON.stringify(document, null, 2)` and a newline (a7e82f56
// scripts/pilot/preflight-bundle-memory.ts formatOutcome); only that exact encoding is read.
const encode = document => JSON.stringify(document, null, 2) + '\n';
const GREEN = { ok: true, checks: [{ name: 'recipe', ok: true, code: 'ok' },
  { name: 'host-isolation', ok: true, code: 'ok', facts: { connectors: 5 } }] };
const REFUSED = { ok: false, checks: [{ name: 'recipe', ok: true, code: 'ok' },
  { name: 'host-isolation', ok: false, code: 'connector-tool-prefix' }] };
const FLAGS = ['--no-env-file', '--config=/dev/null'];

function standIn(label) {
  const dir = path.join(root, label);
  const app = path.join(dir, 'app'), data = path.join(dir, 'data'), record = path.join(dir, 'record.json');
  fs.mkdirSync(path.join(app, path.dirname(HOST_ADMISSION_SCRIPT)), { recursive: true });
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(app, HOST_ADMISSION_SCRIPT), '// stand-in: the fake Bun below never reads it\n');
  const fake = path.join(dir, 'fake-bun.mjs');
  fs.writeFileSync(fake, [
    "import fs from 'node:fs';",
    'fs.writeFileSync(' + JSON.stringify(record) + ', JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), env: process.env }));',
    'const mode = process.env.FAKE_MODE, out = process.env.FAKE_OUT ?? "";',
    "if (mode === 'hang') setTimeout(() => {}, 60_000);",
    "else { process.stderr.write('diagnostics Kitchen does not read\\n'); process.stdout.write(out, () => process.exit(Number(process.env.FAKE_EXIT ?? 0))); }",
  ].join('\n') + '\n');
  const bun = path.join(dir, 'bun');
  fs.writeFileSync(bun, '#!/bin/sh\nexec ' + process.execPath + ' ' + fake + ' "$@"\n', { mode: 0o755 });
  const recipe = path.join(dir, 'cook-config', 'b1', 'recipes', 'cook-recipe.json');
  fs.mkdirSync(path.dirname(recipe), { recursive: true });
  fs.writeFileSync(recipe, '{}\n');
  const script = HOST_ADMISSION_SCRIPT;
  const run = (out, exit = 0, extra = {}) => runHostAdmission({ bun, app, script, dataDir: data, recipe, schema: SCHEMA,
    env: { FAKE_OUT: typeof out === 'string' ? out : encode(out), FAKE_EXIT: String(exit), ...extra.env },
    ...(extra.timeoutMs ? { timeoutMs: extra.timeoutMs } : {}) });
  const ran = () => fs.existsSync(record);
  return { dir, app, script, data, dataDir: data, bun, recipe, schema: SCHEMA, run, ran, record: () => JSON.parse(fs.readFileSync(record, 'utf8')) };
}

test('runner: the contract argv, run in DATA_DIR with only the given service environment and no Bun env file or config', () => {
  const s = standIn('argv');
  assert.equal(runtimeRecipePath('/r', 'abc'), '/r/cook-config/abc/recipes/cook-recipe.json');
  const verdict = s.run(GREEN, 0, { env: { DATA_DIR: '/elsewhere', CONNECTOME_UPDATE_CHECK: '1', AGENT_TIMEZONE: 'UTC' } });
  assert.deepEqual(verdict, { ok: true, status: 0, checks: GREEN.checks });
  const seen = s.record();
  // Bun reads DATA_DIR/.env* and DATA_DIR/bunfig.toml by default; both are off, so only the given environment counts.
  assert.deepEqual(seen.argv, [...FLAGS, path.join(s.app, HOST_ADMISSION_SCRIPT), '--admission-only', '--json', s.recipe]);
  assert.deepEqual(hostAdmissionArgv(s).slice(1), seen.argv);
  assert.equal(seen.cwd, s.data);
  assert.equal(seen.env.DATA_DIR, s.data, 'DATA_DIR is always the working directory');
  assert.equal(seen.env.CONNECTOME_UPDATE_CHECK, '0');
  assert.equal(seen.env.AGENT_TIMEZONE, 'UTC');
  // The same for every Bun the check starts (the Host CLI starts its check child with process.execPath).
  assert.equal(seen.env.BUN_OPTIONS, FLAGS.join(' '));
  s.run(GREEN, 0, { env: { BUN_OPTIONS: '--env-file=.env' } });
  assert.equal(s.record().env.BUN_OPTIONS, FLAGS.join(' '), 'a given BUN_OPTIONS is replaced');
  for (const name of Object.keys(process.env)) if (!['PATH', 'HOME'].includes(name)) assert.ok(!(name in seen.env) || name === 'PWD' || name === 'SHLVL' || name === '_', name + ' leaked into the check');
});

test('runner: a missing script is refused before anything starts', () => {
  const s = standIn('missing');
  fs.rmSync(path.join(s.app, HOST_ADMISSION_SCRIPT));
  assert.deepEqual(s.run(GREEN), { ok: false, reason: 'script-missing', status: null, codes: [], checks: [] });
  assert.equal(s.ran(), false);
  // A symlink in its place is not the build's script either.
  fs.symlinkSync(path.join(s.dir, 'fake-bun.mjs'), path.join(s.app, HOST_ADMISSION_SCRIPT));
  assert.equal(s.run(GREEN).reason, 'script-missing');
  fs.rmSync(path.join(s.app, HOST_ADMISSION_SCRIPT));
  fs.writeFileSync(path.join(s.app, HOST_ADMISSION_SCRIPT), '// stand-in\n');
  assert.equal(runHostAdmission({ ...s, app: 'relative/app' }).reason, 'script-missing');
  // The script is a plain relative path inside the app: not absolute, no `..`, no empty or `.` component.
  fs.writeFileSync(path.join(s.dir, 'outside.ts'), '// outside the app\n');
  for (const script of [path.join(s.dir, 'outside.ts'), '../outside.ts', 'scripts/../../outside.ts', './' + HOST_ADMISSION_SCRIPT, 'scripts//pilot', ''])
    assert.equal(runHostAdmission({ ...s, script }).reason, 'script-missing', script);
  assert.equal(s.ran(), false);
});

test('runner: a relative DATA_DIR, Bun or recipe is refused before anything starts; absolute ones are passed on once', () => {
  const s = standIn('relative');
  const env = { FAKE_OUT: encode(GREEN) };
  const relative = to => path.relative(process.cwd(), to) || '.';
  // A relative DATA_DIR would be resolved twice: once as the working directory, again by the Host against it.
  for (const extra of [{ dataDir: relative(s.data) }, { dataDir: path.basename(s.data) }, { dataDir: '.' },
    { bun: relative(s.bun) }, { recipe: relative(s.recipe) }, { recipe: path.basename(s.recipe) }]) {
    assert.deepEqual(runHostAdmission({ ...s, ...extra, env }), { ok: false, reason: 'path-relative', status: null, codes: [], checks: [] }, JSON.stringify(extra));
    assert.equal(s.ran(), false, JSON.stringify(extra));
  }
  assert.equal(runHostAdmission({ ...s, env }).ok, true);
  assert.equal(s.record().cwd, s.data);
  assert.equal(s.record().env.DATA_DIR, s.data, 'the same value as the working directory');
});

test('runner: a path not in canonical absolute form is refused as given, never normalized, before anything starts', () => {
  const s = standIn('canonical');
  const env = { FAKE_OUT: encode(GREEN) };
  const invalid = { ok: false, reason: 'path-invalid', status: null, codes: [], checks: [] };
  // Normalizing would drop the failing component: `bun/` and `recipe/` are ENOTDIR, `data/missing/..` is ENOENT.
  const cases = [
    { bun: s.bun + '/' }, { recipe: s.recipe + '/' }, { dataDir: s.data + '/' },
    { dataDir: path.join(s.data, 'missing') + '/..' }, { dataDir: s.data + '/.' }, { dataDir: path.dirname(s.data) + '//data' },
    { bun: path.dirname(s.bun) + '/./bun' }, { recipe: path.dirname(s.recipe) + '/../recipes/cook-recipe.json' },
    { bun: s.bun + '\0' }, { dataDir: s.data + '\0' }, { recipe: s.recipe + '\0' }, { dataDir: s.data + '\0/x' },
    { bun: s.bun + '\n' }, { recipe: s.recipe + '\u007f' },
  ];
  for (const extra of cases) {
    let verdict;
    assert.doesNotThrow(() => { verdict = runHostAdmission({ ...s, ...extra, env }); }, JSON.stringify(extra));
    assert.deepEqual(verdict, invalid, JSON.stringify(extra));
    assert.equal(s.ran(), false, JSON.stringify(extra));
  }
  // A NUL or control character in the app or script is a missing script, not an exception.
  for (const extra of [{ app: s.app + '\0' }, { app: s.app + '\n' }, { script: HOST_ADMISSION_SCRIPT + '\0' }, { script: 'scripts/\0/x.ts' }]) {
    let verdict;
    assert.doesNotThrow(() => { verdict = runHostAdmission({ ...s, ...extra, env }); }, JSON.stringify(extra));
    assert.equal(verdict.reason, 'script-missing', JSON.stringify(extra));
  }
  // A NUL in a service variable is a refusal, not an exception.
  let verdict;
  assert.doesNotThrow(() => { verdict = runHostAdmission({ ...s, env: { ...env, X: 'a\0b' } }); });
  assert.deepEqual(verdict, { ok: false, reason: 'start-failed', status: null, codes: [], checks: [] });
  assert.equal(s.ran(), false);
  assert.equal(s.run(GREEN).ok, true, 'the canonical paths still run');
});

test('runner: by lstat Bun and the recipe are regular files and DATA_DIR a directory; the realpath is passed on', () => {
  const s = standIn('types');
  const env = { FAKE_OUT: encode(GREEN) };
  const invalid = { ok: false, reason: 'path-invalid', status: null, codes: [], checks: [] };
  const linked = (name, to) => { const at = path.join(s.dir, name); fs.symlinkSync(to, at); return at; };
  for (const extra of [{ bun: s.data }, { recipe: path.dirname(s.recipe) }, { dataDir: s.recipe },
    { bun: path.join(s.dir, 'no-bun') }, { recipe: path.join(s.dir, 'no-recipe.json') }, { dataDir: path.join(s.dir, 'no-data') },
    { bun: linked('bun-link', s.bun) }, { recipe: linked('recipe-link', s.recipe) }, { dataDir: linked('data-link', s.data) }]) {
    assert.deepEqual(runHostAdmission({ ...s, ...extra, env }), invalid, JSON.stringify(extra));
    assert.equal(s.ran(), false, JSON.stringify(extra));
  }
  // Through a symlinked parent the leaf is still the right type; what runs is its realpath, once for cwd and DATA_DIR.
  const via = linked('via', s.dir);
  const verdict = runHostAdmission({ ...s, bun: path.join(via, 'bun'), dataDir: path.join(via, 'data'), recipe: path.join(via, path.relative(s.dir, s.recipe)), env });
  assert.equal(verdict.ok, true);
  const seen = s.record();
  assert.equal(seen.cwd, s.data);
  assert.equal(seen.env.DATA_DIR, s.data);
  assert.equal(seen.argv.at(-1), s.recipe);
});

test('runner: a symlink anywhere on the path from the app to the script is refused before anything starts', () => {
  const s = standIn('symlinks');
  // An outside tree with the same layout: through a symlinked `scripts`, `scripts/pilot` or app, the leaf is a regular file.
  const outside = path.join(s.dir, 'outside');
  fs.mkdirSync(path.join(outside, 'scripts', 'pilot'), { recursive: true });
  fs.writeFileSync(path.join(outside, HOST_ADMISSION_SCRIPT), '// not the build\'s script\n');
  const swap = (relative, run) => {
    const at = path.join(s.app, relative), aside = at + '.aside';
    fs.renameSync(at, aside);
    fs.symlinkSync(path.join(outside, relative), at);
    try { return run(); } finally { fs.rmSync(at); fs.renameSync(aside, at); }
  };
  for (const relative of ['scripts', 'scripts/pilot']) {
    assert.equal(fs.statSync(path.join(s.app, relative)).isDirectory(), true);
    assert.deepEqual(swap(relative, () => s.run(GREEN)), { ok: false, reason: 'script-missing', status: null, codes: [], checks: [] }, relative);
  }
  const linkedApp = path.join(s.dir, 'linked-app');
  fs.symlinkSync(s.app, linkedApp);
  assert.equal(runHostAdmission({ ...s, app: linkedApp, env: { FAKE_OUT: encode(GREEN) } }).reason, 'script-missing', 'a symlinked app');
  assert.equal(runHostAdmission({ ...s, app: s.app + '/', env: { FAKE_OUT: encode(GREEN) } }).reason, 'script-missing', 'an app path not in normal form');
  assert.equal(s.ran(), false);
  assert.equal(s.run(GREEN).ok, true, 'the plain layout still runs');
});

test('runner: refusals, non-zero exits and anything but one verdict document are not green', () => {
  const s = standIn('refusals');
  assert.deepEqual(s.run(REFUSED, 1), { ok: false, reason: 'refused', status: 1, codes: ['connector-tool-prefix'], checks: REFUSED.checks });
  assert.deepEqual(s.run({ ok: false, error: 'preflight-timeout' }, 1),
    { ok: false, reason: 'refused', status: 1, codes: ['preflight-timeout'], checks: [] });
  const connectorSet = { ok: false, checks: [GREEN.checks[0],
    { name: 'host-isolation', ok: false, code: 'connector-set', facts: { notOptedIn: 1, memoryConnectors: 2 } }] };
  assert.deepEqual(s.run(connectorSet, 1), { ok: false, reason: 'refused', status: 1, codes: ['connector-set'], checks: connectorSet.checks });
  const recipeRefused = { ok: false, checks: [{ name: 'recipe', ok: false, code: 'recipe-extensions', facts: { extensions: 2 } }] };
  assert.deepEqual(s.run(recipeRefused, 1), { ok: false, reason: 'refused', status: 1, codes: ['recipe-extensions'], checks: recipeRefused.checks });
  // A green document with a non-zero exit, a red document with exit 0, a green verdict missing a check.
  assert.equal(s.run(GREEN, 1).reason, 'inconsistent');
  assert.equal(s.run(REFUSED, 0).reason, 'inconsistent');
  assert.equal(s.run({ ok: true, checks: [GREEN.checks[0]] }, 0).reason, 'unparsable');
  assert.equal(s.run('x'.repeat(70 * 1024), 0).reason, 'unparsable');
  assert.equal(s.run(GREEN, 0, { env: { FAKE_MODE: 'hang' }, timeoutMs: 500 }).reason, 'timeout');
  assert.equal(runHostAdmission({ ...s, bun: path.join(s.dir, 'no-bun') }).reason, 'path-invalid');
  assert.equal(runHostAdmission({ ...s, dataDir: path.join(s.dir, 'no-data') }).reason, 'path-invalid');
  const inert = path.join(s.dir, 'inert-bun');
  fs.writeFileSync(inert, '#!/bin/sh\n', { mode: 0o644 });
  assert.equal(runHostAdmission({ ...s, bun: inert }).reason, 'start-failed', 'a Bun that cannot be started');
});

test('runner: only the exact admission-only verdict is read; duplicates, contradictions and unknown codes or facts are refused', () => {
  const s = standIn('strict');
  const green = encode(GREEN);
  const host = GREEN.checks[1];
  const withHost = change => ({ ok: true, checks: [GREEN.checks[0], { ...host, ...change }] });
  const unparsable = [
    // Not exactly one document in the Host's encoding.
    '', 'Admission passed\n', green + green, '[]', JSON.stringify(GREEN), JSON.stringify(GREEN) + '\n', green.trimEnd(), ' ' + green,
    green.replace('"ok": true,\n  "checks"', '"checks"').replace('\n  ]\n}', '\n  ],\n  "ok": true\n}'),
    // Duplicate keys: the last would win in JSON.parse; any duplicate is a refusal.
    green.replace('{\n  "ok": true,', '{\n  "ok": false,\n  "ok": true,'),
    green.replace('"name": "host-isolation",\n      "ok": true,', '"name": "host-isolation",\n      "ok": false,\n      "ok": true,'),
    green.replace('"connectors": 5', '"connectors": 0,\n        "connectors": 5'),
    green.replace('"code": "ok"\n    },', '"code": "recipe-invalid",\n      "code": "ok"\n    },'),
    // Contradictions and types.
    { ok: 'true', checks: GREEN.checks }, { ...GREEN, ok: false }, { ...REFUSED, ok: true },
    withHost({ facts: { connectors: false } }), withHost({ facts: { connectors: -1 } }), withHost({ facts: { connectors: 1.5 } }),
    withHost({ facts: { connectors: '5' } }), withHost({ facts: {} }), withHost({ facts: undefined }),
    withHost({ facts: { connectors: 5, notOptedIn: 0 } }), withHost({ facts: { anything: 1 } }), withHost({ facts: { tools: 3 } }),
    withHost({ code: 'connector-set' }), withHost({ ok: false }), withHost({ path: '/x' }),
    { ok: true, checks: [{ ...GREEN.checks[0], facts: { extensions: 1 } }, host] },
    { ...GREEN, detail: 'free text' }, { ok: true, checks: [...GREEN.checks].reverse() }, { ok: true, checks: [GREEN.checks[0]] },
    { ok: true, checks: [...GREEN.checks, { name: 'dna-manifest', ok: true, code: 'ok' }] },
    { ok: false, checks: [{ name: 'recipe', ok: false, code: 'recipe-invalid' }, host] },
    { ok: false, checks: [GREEN.checks[0], { name: 'host-isolation', ok: false, code: 'connector-made-up' }] },
    { ok: false, checks: [GREEN.checks[0], { name: 'host-isolation', ok: false, code: 'recipe-invalid' }] },
    { ok: false, checks: [GREEN.checks[0], { name: 'host-isolation', ok: false, code: 'dna-mismatch' }] },
    { ok: false, checks: [GREEN.checks[0], { name: 'host-isolation', ok: false, code: 'connector-set' }] },
    { ok: false, checks: [GREEN.checks[0], { name: 'host-isolation', ok: false, code: 'connector-set', facts: { notOptedIn: true } }] },
    { ok: false, checks: [GREEN.checks[0], { name: 'host-isolation', ok: false, code: 'legacy-store', facts: { migrationPending: 1 } }] },
    { ok: false, checks: [GREEN.checks[0], { name: 'host-isolation', ok: false, code: 'connector-refused', facts: { connectors: 5 } }] },
    { ok: false, checks: [{ name: 'recipe', ok: false, code: 'recipe-extensions' }] },
    { ok: false, checks: [] }, { ok: false },
    // The Host CLI's own refusal: only its fixed preflight-* codes.
    { ok: false, error: 'free text' }, { ok: false, error: 'preflight-made-up' }, { ok: false, error: 'preflight-timeout', checks: [] },
    { ok: true, error: 'preflight-timeout' }, { error: 'preflight-timeout', ok: false },
    encode({ ok: false, error: 'preflight-timeout' }).replace('"ok": false,', '"ok": false,\n  "error": "preflight-error",'),
  ];
  for (const out of unparsable) {
    const text = typeof out === 'string' ? out : encode(out);
    assert.equal(parseHostAdmission(text, SCHEMA), undefined, text);
    assert.deepEqual(s.run(text, 0), { ok: false, reason: 'unparsable', status: 0, codes: [], checks: [] }, text);
    assert.deepEqual(s.run(text, 1), { ok: false, reason: 'unparsable', status: 1, codes: [], checks: [] }, text);
  }
  // Only the caller's schema: a code or fact it does not list is refused.
  const narrow = { ...SCHEMA, codes: { ...SCHEMA.codes, 'host-isolation': { ok: SCHEMA.codes['host-isolation'].ok } } };
  assert.equal(parseHostAdmission(encode(REFUSED), narrow), undefined);
  assert.equal(parseHostAdmission(green, { ...SCHEMA, facts: SCHEMA.facts.filter(([name]) => name !== 'connectors') }), undefined);
  assert.equal(parseHostAdmission(encode({ ok: false, error: 'preflight-error' }), { ...SCHEMA, errors: [] }), undefined);
  // What is read is exactly the known codes and counts: a fresh document, never the parsed input.
  const parsed = parseHostAdmission(green, SCHEMA);
  assert.deepEqual(parsed, { ok: true, checks: GREEN.checks });
  assert.equal(encode(parsed), green);
  for (const error of SCHEMA.errors)
    assert.deepEqual(parseHostAdmission(encode({ ok: false, error }), SCHEMA), { ok: false, error }, error);
});

test('the bundle-memory plugin names this schema, and each way the check can end is said in words', () => {
  assert.deepEqual(host_admission({ config: {}, host: { commit: 'a'.repeat(40) } }).preflight.schema, SCHEMA);
  const s = standIn('ends');
  const words = error => {
    const verdict = s.run({ ok: false, error }, 1);
    assert.deepEqual(verdict, { ok: false, reason: 'refused', status: 1, codes: [error], checks: [] });
    return refusalWords(verdict);
  };
  assert.equal(words('preflight-timeout'), '(refused: preflight-timeout, the check took too long and was stopped)');
  assert.equal(words('preflight-child-exit'), '(refused: preflight-child-exit, the check ended with an error of its own)');
  assert.equal(words('preflight-child-signal'), '(refused: preflight-child-signal, the system ended the check, as it does when memory runs out)');
  assert.equal(words('preflight-report-invalid'), '(refused: preflight-report-invalid)');
  // An older Kitchen, whose schema has no such code, still refuses.
  const older = { ...SCHEMA, errors: SCHEMA.errors.filter(code => !/child-(?:exit|signal)/u.test(code)) };
  for (const error of ['preflight-child-exit', 'preflight-child-signal'])
    assert.equal(parseHostAdmission(encode({ ok: false, error }), older), undefined);
});

test('a start that selects the one conversation again is admitted, and a missing conversation is a named refusal', () => {
  const s = standIn('reselects');
  const again = { ok: true, checks: [GREEN.checks[0], { name: 'host-isolation', ok: true, code: 'ok', facts: { connectors: 5, reselects: true } }] };
  assert.deepEqual(s.run(again), { ok: true, status: 0, checks: again.checks });
  for (const code of ['session-layout-refused', 'session-not-reselectable']) {
    const verdict = s.run({ ok: false, checks: [GREEN.checks[0], { name: 'host-isolation', ok: false, code }] }, 1);
    assert.deepEqual([verdict.ok, verdict.reason, verdict.codes], [false, 'refused', [code]]);
    assert.match(refusalWords(verdict), new RegExp('^\\(refused: ' + code + ', .* ', 'u'));
  }
});

// With a real Bun (KITCHEN_HOST_ADMISSION_BUN): DATA_DIR's .env files and bunfig.toml do not reach the check.
const realBun = process.env.KITCHEN_HOST_ADMISSION_BUN;
const NOT_RUN = what => 'NOT RUN: ' + what + ' (default CI does not run it; see the header)';
const skipBun = realBun ? false : NOT_RUN('needs a real Bun 1.4.4 in KITCHEN_HOST_ADMISSION_BUN');
if (skipBun) process.stderr.write('kitchen-host-admission: ' + skipBun + '\n');

test('runner, real Bun: a .env or .env.* file or bunfig.toml in DATA_DIR reaches neither the check nor its Bun child', { skip: skipBun }, () => {
  const s = standIn('real-bun');
  // Like the Host CLI, the stand-in admission script starts its check as a child Bun (process.execPath, same working
  // directory and environment). It admits only if a DATA_DIR file reached the script or the child.
  const leaked = '(process.env.ADMIT_FROM_ENV_FILE === "yes" || process.env.ADMIT_FROM_LOCAL === "yes" || (globalThis as any).ADMIT_FROM_BUNFIG === true)';
  fs.writeFileSync(path.join(s.app, 'scripts/pilot/child.ts'), 'process.exit(' + leaked + ' ? 0 : 3);\n');
  fs.writeFileSync(path.join(s.app, HOST_ADMISSION_SCRIPT), [
    'import { spawnSync } from "node:child_process";',
    'const child = spawnSync(process.execPath, ["--no-install", new URL("./child.ts", import.meta.url).pathname], { stdio: "ignore" });',
    'const admit = ' + leaked + ' || child.status === 0;',
    'const out = admit ? ' + JSON.stringify(GREEN) + ' : ' + JSON.stringify(REFUSED) + ';',
    'process.stdout.write(JSON.stringify(out, null, 2) + "\\n", () => process.exit(admit ? 0 : 1));',
  ].join('\n') + '\n');
  const real = extra => runHostAdmission({ bun: realBun, app: s.app, script: s.script, dataDir: s.data, recipe: s.recipe, schema: SCHEMA, env: { AGENT_TIMEZONE: 'UTC' }, ...extra });
  const refusedVerdict = { ok: false, reason: 'refused', status: 1, codes: ['connector-tool-prefix'], checks: REFUSED.checks };
  assert.deepEqual(real(), refusedVerdict);
  fs.writeFileSync(path.join(s.data, '.env'), 'ADMIT_FROM_ENV_FILE=yes\n');
  fs.writeFileSync(path.join(s.data, '.env' + '.local'), 'ADMIT_FROM_LOCAL=yes\n');
  fs.writeFileSync(path.join(s.data, 'admit.ts'), '(globalThis as any).ADMIT_FROM_BUNFIG = true;\n');
  fs.writeFileSync(path.join(s.data, 'bunfig.toml'), 'preload = ["./admit.ts"]\n');
  assert.deepEqual(real(), refusedVerdict);
  // A caller's BUN_OPTIONS does not turn them back on.
  assert.deepEqual(real({ env: { BUN_OPTIONS: '--env-file=.env' } }), refusedVerdict);
  // The stand-in itself is sound: given in the environment, the same name admits.
  assert.equal(real({ env: { ADMIT_FROM_ENV_FILE: 'yes' } }).ok, true);
});

// ---------------------------------------------------------------------------------------------------------------------
// Part 2, test 1: a Kitchen-generated six-connector runtime recipe on the real Host.

const REAL = {
  repo: process.env.KITCHEN_HOST_ADMISSION_HOST_REPO,
  commit: process.env.KITCHEN_HOST_ADMISSION_HOST_COMMIT || 'a7e82f562e0ae68e7e43766d29ae53e6abdde195',
  modules: process.env.KITCHEN_HOST_ADMISSION_NODE_MODULES,
  bun: process.env.KITCHEN_HOST_ADMISSION_BUN,
  frontend: process.env.KITCHEN_HOST_ADMISSION_SHELL_FRONTEND,
};
const missing = Object.entries(REAL).filter(([, value]) => !value).map(([key]) => key);
const skipReal = missing.length ? NOT_RUN('test 1 needs the real Host inputs ' + missing.join(', ')) : false;
if (skipReal) process.stderr.write('kitchen-host-admission: ' + skipReal + '\n');

const node = process.execPath, driver = path.resolve('test/kitchen/driver.mjs');
const SESSION = '01HOSTADMISSIONSESSION';
const ref = name => '${' + name + '}';
const DUMMY_TOKEN = 'fixture-only mcpl dummy whisk 3141';
const EXTENSION_DIR = 'extensions/bundle-memory';

/**
 * The code-only bundle-memory extension repository a real agent names as the extension's `source` (as connectome-host
 * a7e82f56 recipes/pilots/bundle-memory/detached-kitchen/compose.py builds memory-extension.git): one commit whose root
 * tree is exactly the Host commit's extensions/bundle-memory tree, so `index.ts` is at its root.
 */
function extensionRepository(directory) {
  fs.mkdirSync(directory, { recursive: true });
  git(['init', '--quiet', '--initial-branch=main', directory]);
  const archive = spawnSync('git', ['-C', REAL.repo, 'archive', '--format=tar', REAL.commit + ':' + EXTENSION_DIR], { maxBuffer: 1 << 28 });
  assert.equal(archive.status, 0, String(archive.stderr));
  assert.equal(spawnSync('tar', ['-xf', '-', '-C', directory], { input: archive.stdout }).status, 0);
  git(['-C', directory, 'add', '--all']);
  git(['-C', directory, 'commit', '--quiet', '-m', 'bundle-memory extension of the Host commit']);
  const commit = git(['-C', directory, 'rev-parse', 'HEAD']);
  const want = spawnSync('git', ['-C', REAL.repo, 'rev-parse', REAL.commit + ':' + EXTENSION_DIR], { encoding: 'utf8' }).stdout.trim();
  assert.equal(git(['-C', directory, 'rev-parse', 'HEAD^{tree}']), want, 'the extension tree is the Host commit\'s');
  assert.ok(fs.existsSync(path.join(directory, 'index.ts')));
  return { url: directory, ref: commit };
}

/**
 * Cook 33ca463 clones a Git-sourced extension into app/extensions/<name> (removing what was there), resolves its `path`
 * against the clone's root, and ships that path with `source` demoted to `sourceMeta` (src/extension-detector.ts,
 * src/backends/host.ts hostOverlays, src/configuration.ts demoteMcpSource). The world's stand-in Cook demotes server
 * sources only; this adds the extension half to it: a local `git clone` of the source at its ref (nothing is fetched).
 */
function standInCookWithExtensions(w) {
  const old = w.objects.bun, text = fs.readFileSync(old, 'utf8');
  const anchor = 'const lowered = { ...recipeJson, ';
  assert.equal(text.split(anchor).length, 2, 'the stand-in cook changed: update this fixture');
  const clone = "for (const [name, { source }] of Object.entries(recipeJson.extensions ?? {})) if (source !== undefined) {" +
    " const target = path.join(build, 'app', 'extensions', name); fs.rmSync(target, { recursive: true, force: true });" +
    " const env = { PATH: '/usr/bin:/bin', HOME: '/nonexistent', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };" +
    " for (const args of [['clone', '--quiet', '--no-checkout', '--no-hardlinks', source.url, target], ['-C', target, 'checkout', '--quiet', '--detach', source.ref]])" +
    " if (spawnSync('/usr/bin/git', args, { env, stdio: 'ignore' }).status !== 0) { console.error('stand-in cook: extension clone failed'); process.exit(1); } }\n";
  const lower = "extensions: Object.fromEntries(Object.entries(recipeJson.extensions ?? {}).map(([name, { source, ...entry }]) => [name, source === undefined ? entry : { ...entry, path: path.join(build, 'app', 'extensions', name, entry.path), sourceMeta: source }])), ";
  const bytes = Buffer.from(text.replace(anchor, clone + anchor + lower));
  const file = putObject(w.inputs, 'bun', bytes);
  fs.writeFileSync(w.decl, fs.readFileSync(w.decl, 'utf8').replace(path.basename(path.dirname(old)), sha256(bytes)));
  w.objects.bun = file;
}

/** The six connectors of a full agent: memory, four open (three stdio, one websocket) and the shell. */
function sixConnectorWorld(label) {
  const scratch = path.join(root, label);
  const w = world({ scratch, node, account: os.userInfo().username });
  standInCookWithExtensions(w);
  const source = extensionRepository(path.join(scratch, 'memory-extension'));
  const launcher = fs.realpathSync(OKFY.command); // a root-maintained regular executable standing in for the OKFy launcher; never run
  const secretFile = env => path.join(w.root, 'state', 'secret-files', env);
  const recipe = structuredClone(w.recipe);
  const extension = recipe.extensions['bundle-memory'];
  extension.path = 'index.ts';
  extension.source = source;
  extension.config.ordinaryConnectors = {
    zulip: { kind: 'open' }, heartbeat: { kind: 'open' }, tasks: { kind: 'open' }, telegram: { kind: 'open' }, shell: { kind: 'shell' },
  };
  recipe.mcpServers = {
    memory: { command: launcher, args: ['serve', w.paths.pack], source: { external: true }, toolPrefix: 'memory',
      enabledTools: ['okfy_show', 'okfy_overview', 'okfy_query', 'okfy_write', 'okfy_propose', 'okfy_history'] },
    zulip: { command: OKFY.command, args: [OKFY.script, '--stdio'], source: { external: true }, toolPrefix: 'zulip',
      env: { ZULIP_STATE_DIR: path.join(w.paths.state, 'zulip') }, channelSubscription: 'auto', reconnect: true },
    heartbeat: { command: OKFY.command, args: [OKFY.script], source: { external: true }, toolPrefix: 'heartbeat', requestTimeoutMs: 30000 },
    tasks: { url: 'ws://localhost:43111/mcpl', transport: 'websocket', token: ref('TASKS_MCPL_TOKEN'), tokenTransport: 'header', toolPrefix: 'tasks' },
    telegram: { command: OKFY.command, args: [OKFY.script], source: { external: true }, toolPrefix: 'telegram',
      env: { TELEGRAM_BOT_TOKEN_FILE: ref('TELEGRAM_BOT_TOKEN_FILE') } },
    shell: { command: OKFY.command, args: [REAL.frontend, '--disable-screenshot'], source: { external: true }, toolPrefix: 'shell',
      transport: 'stdio', requestTimeoutMs: 120000, enabledTools: ['runCommand', 'tailLogs', 'sendInput', 'sendSignal'],
      env: { SESSION_SERVER_TOKEN_FILE: ref('SESSION_SERVER_TOKEN_FILE'), SESSION_SERVER_HOST: 'localhost', SESSION_SERVER_PORT: '43100' } },
  };
  repinRecipe(w, JSON.stringify(recipe));
  const pin = (name, script) => '  ' + name + ': {commit: ' + 'e'.repeat(39) + '4' + ', command: ' + OKFY.command + ', script: ' + script + ', sha256: ' + sha256File(script) + '}';
  const decl = fs.readFileSync(w.decl, 'utf8').replace(/^  memory: \{commit: .*$/mu, [
    '  memory: {commit: ' + 'e'.repeat(39) + '4' + ', command: ' + launcher + ', sha256: ' + sha256File(launcher) + ', data: pack}',
    pin('zulip', OKFY.script), pin('heartbeat', OKFY.script), pin('telegram', OKFY.script), pin('shell', REAL.frontend),
  ].join('\n'));
  fs.writeFileSync(w.decl, decl + [
    'connector_secrets:',
    '  telegram: {files: [{secret: "TELEGRAM_BOT_TOKEN", env: "TELEGRAM_BOT_TOKEN_FILE"}]}',
    '  shell: {files: [{secret: "TERMINAL_SESSION_TOKEN", env: "SESSION_SERVER_TOKEN_FILE"}]}',
    '  tasks: {token: "TASKS_MCPL_TOKEN"}',
  ].join('\n') + '\n');
  // The service environment the unit gives these names (secrets.env): file paths, and the token itself.
  const env = { TELEGRAM_BOT_TOKEN_FILE: secretFile('TELEGRAM_BOT_TOKEN_FILE'), SESSION_SERVER_TOKEN_FILE: secretFile('SESSION_SERVER_TOKEN_FILE'),
    TASKS_MCPL_TOKEN: DUMMY_TOKEN, AGENT_TIMEZONE: 'UTC' };
  return { w, env, source };
}

/**
 * The pinned Host tree under the extension Cook cloned: Cook's app/ is the Host commit's checkout with `bun install`
 * run, and app/extensions/<name> is the extension clone that replaced the Host's own copy. Here the checkout is a
 * `git archive` of the commit and the install a copy of an installed node_modules of it; the Host's own
 * extensions/bundle-memory is removed, so the extension entry is only the clone's.
 */
function installHost(app) {
  const staging = app + '.host';
  fs.mkdirSync(staging, { mode: 0o755 });
  const archive = spawnSync('git', ['-C', REAL.repo, 'archive', '--format=tar', REAL.commit], { maxBuffer: 1 << 30 });
  assert.equal(archive.status, 0, String(archive.stderr));
  assert.equal(spawnSync('tar', ['-xf', '-', '-C', staging], { input: archive.stdout }).status, 0);
  assert.equal(spawnSync('cp', ['-a', REAL.modules, path.join(staging, 'node_modules')]).status, 0);
  assert.equal(fs.existsSync(path.join(staging, 'index.ts')), false, 'the Host tree has no root index.ts');
  fs.rmSync(path.join(staging, EXTENSION_DIR), { recursive: true });
  fs.renameSync(path.join(app, EXTENSION_DIR), path.join(staging, EXTENSION_DIR));
  fs.rmSync(app, { recursive: true });
  fs.renameSync(staging, app);
}

test('test 1: a Kitchen-generated six-connector runtime recipe passes the real Host admission; invalid variants are refused', { skip: skipReal, timeout: 600_000 }, () => {
  const { w, env, source } = sixConnectorWorld('six');
  const run = args => kitchen(w, node, [...args, '--decl', w.decl], { driver });
  const prepared = run(['prepare']);
  assert.equal(prepared.status, 0, JSON.stringify({ code: prepared.receipt?.core?.error_code, msg: prepared.receipt?.core?.msg,
    checks: prepared.receipt?.core?.checks?.filter(check => !check.ok) }));
  const build = prepared.receipt.core.build_dir, id = path.basename(build);
  const recipeFile = runtimeRecipePath(w.root, id);
  const generated = fs.readFileSync(recipeFile, 'utf8');
  const runtime = JSON.parse(generated);

  // What Kitchen generated: six connectors; memory lowered (no sourceMeta), the shell keeping Cook's marker.
  assert.deepEqual(Object.keys(runtime.mcpServers).sort(), ['heartbeat', 'memory', 'shell', 'tasks', 'telegram', 'zulip']);
  assert.equal('sourceMeta' in runtime.mcpServers.memory, false);
  assert.deepEqual(runtime.mcpServers.memory.args, ['serve', w.paths.pack]);
  assert.deepEqual(runtime.mcpServers.shell.sourceMeta, { external: true });
  assert.equal(runtime.mcpServers.shell.env.SESSION_SERVER_TOKEN_FILE, ref('SESSION_SERVER_TOKEN_FILE'));
  assert.equal(runtime.extensions['bundle-memory'].path, path.join(build, 'app', EXTENSION_DIR, 'index.ts'));
  assert.deepEqual(runtime.extensions['bundle-memory'].sourceMeta, source);
  assert.equal(generated.includes(DUMMY_TOKEN), false);

  const app = path.join(build, 'app');
  // The extension entry comes from the stand-in Cook's clone of the source, not from the Host tree.
  assert.equal(git(['-C', path.join(app, EXTENSION_DIR), 'rev-parse', 'HEAD']), source.ref);
  installHost(app);
  assert.equal(git(['-C', path.join(app, EXTENSION_DIR), 'rev-parse', 'HEAD']), source.ref);
  const dataDir = w.paths.store;
  fs.mkdirSync(path.join(dataDir, 'sessions', SESSION), { recursive: true, mode: 0o700 });
  const listing = () => fs.readdirSync(dataDir, { recursive: true }).sort();
  const before = listing();
  const admit = (extra = {}) => runHostAdmission({ bun: REAL.bun, app, script: HOST_ADMISSION_SCRIPT, dataDir, recipe: recipeFile, schema: SCHEMA, env, ...extra });

  const green = admit();
  assert.deepEqual(green, { ok: true, status: 0, checks: [
    { name: 'recipe', ok: true, code: 'ok' }, { name: 'host-isolation', ok: true, code: 'ok', facts: { connectors: 5 } }] });

  // Each variant is the generated recipe with one change, judged at the same path.
  const variant = edit => {
    const recipe = JSON.parse(generated);
    edit(recipe);
    fs.writeFileSync(recipeFile, JSON.stringify(recipe, null, 2) + '\n');
    try { return admit(); } finally { fs.writeFileSync(recipeFile, generated); }
  };
  const refused = (verdict, code, label) => {
    assert.equal(verdict.ok, false, label);
    assert.equal(verdict.reason, 'refused', label + ': ' + JSON.stringify(verdict));
    assert.notEqual(verdict.status, 0, label);
    assert.deepEqual(verdict.codes, [code], label + ': ' + JSON.stringify(verdict));
  };
  refused(variant(r => { delete r.mcpServers.telegram.toolPrefix; }), 'connector-tool-prefix', 'no toolPrefix');
  refused(variant(r => { r.mcpServers.shell.sourceMeta = { external: true, url: 'https://example.invalid/shell.git' }; }),
    'connector-unsupported-fields', 'shell sourceMeta not exactly {external: true}');
  refused(variant(r => { r.mcpServers.shell.sourceMeta = { external: 'yes' }; }), 'connector-unsupported-fields', 'shell sourceMeta external not true');
  refused(variant(r => { r.mcpServers.zulip.env.ZULIP_STATE_DIR = path.join(dataDir, 'sessions', SESSION, 'zulip'); }),
    'connector-protected-path', 'a path under DATA_DIR/sessions/<id>');
  refused(variant(r => { r.mcpServers.memory_b = { ...r.mcpServers.memory, id: 'memory' }; }), 'connector-set', 'a second memory connector');
  refused(variant(r => { r.extensions.companion = { kind: 'module', path: r.extensions['bundle-memory'].path }; }), 'recipe-extensions', 'an extra extension');
  // The path Cook would ship for the whole Host repository as the source (extensions/bundle-memory/index.ts in the clone).
  refused(variant(r => { r.extensions['bundle-memory'].path = path.join(app, EXTENSION_DIR, EXTENSION_DIR, 'index.ts'); }),
    'recipe-extension-path', 'the Host repository as the extension source');
  // The service environment matters: without the token the recipe does not load.
  const { TASKS_MCPL_TOKEN: _, ...withoutToken } = env;
  refused(admit({ env: withoutToken }), 'recipe-env-unset', 'unset ${VAR}');
  // Only the given environment: the token in DATA_DIR/.env or .env.* or a DATA_DIR/bunfig.toml preload does not count.
  const dataFiles = { '.env': 'TASKS_MCPL_TOKEN=' + DUMMY_TOKEN + '\n', ['.env' + '.local']: 'TASKS_MCPL_TOKEN=' + DUMMY_TOKEN + '\n',
    'token.ts': 'process.env.TASKS_MCPL_TOKEN = ' + JSON.stringify(DUMMY_TOKEN) + ';\n', 'bunfig.toml': 'preload = ["./token.ts"]\n' };
  for (const [name, text] of Object.entries(dataFiles)) fs.writeFileSync(path.join(dataDir, name), text, { mode: 0o600 });
  try {
    refused(admit({ env: withoutToken }), 'recipe-env-unset', 'the token only in DATA_DIR files');
    assert.equal(admit().ok, true, 'DATA_DIR files do not refuse a recipe the given environment admits');
  } finally { for (const name of Object.keys(dataFiles)) fs.rmSync(path.join(dataDir, name)); }
  assert.equal(admit().ok, true, 'the restored recipe passes again');

  const script = path.join(app, HOST_ADMISSION_SCRIPT);
  fs.renameSync(script, script + '.moved');
  try { assert.deepEqual(admit(), { ok: false, reason: 'script-missing', status: null, codes: [], checks: [] }); }
  finally { fs.renameSync(script + '.moved', script); }

  // Admission-only: nothing written under DATA_DIR (no Chronicle, no session file).
  assert.deepEqual(listing(), before);
  assert.ok(before.includes(path.join('sessions', SESSION)));
});
