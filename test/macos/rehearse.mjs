/**
 * A release's Host and OKFy on this machine without root and outside every real location: Bun and Python from the same
 * verified downloads the installer uses, the release's own wheels, seed and recipe, one conversation turn with a local
 * stand-in for the model. It does not replace Kitchen's install (its root-owned store); it shows that what Kitchen
 * installs runs here.
 *   bun test/macos/rehearse.mjs <unpacked release> <new work directory>          (after bun run build)
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { unpack } from '../../dist/kitchen/store.js';
import { planFor, readPlatform, fetchVerified } from '../../dist/kitchen/prerequisites.js';
import { systemTransport } from '../../dist/kitchen/download.js';
import { renderRecipe } from '../../dist/kitchen/recipe.js';
import { validateInstanceDeclaration, validateTemplateDeclaration, resolveDeclarations } from '../../dist/kitchen/decl.js';

const [release, given] = process.argv.slice(2).map(p => path.resolve(p));
fs.mkdirSync(given, { mode: 0o700 });
const work = fs.realpathSync(given), at = (...p) => path.join(work, ...p);
const here = path.dirname(fileURLToPath(import.meta.url));
const run = (file, args, options = {}) => execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...options });
const step = text => console.log('== ' + text);

step('media');
run('git', ['clone', '-q', '-b', 'main', path.join(release, 'agent.bundle'), at('media')]);
const template = JSON.parse(fs.readFileSync(at('media/template.yaml'), 'utf8'));
for (const name of ['host', 'okfy']) { fs.mkdirSync(at(name)); await unpack(at('media', name + '.gz'), at(name)); }

step('Bun and Python');
let bun = '/usr/local/bin/bun', python = '/usr/bin/python3.12';
if (process.platform === 'darwin') {
  const platform = readPlatform(), plan = (tool, extra) => planFor({ tool, title: tool, minimum: template.pins[tool].min_version, ...extra }, platform, work, { root: false });
  bun = await fetchVerified(plan('bun').fetch, systemTransport);
  run('/usr/bin/tar', ['-xzf', await fetchVerified(plan('python', { tags: template.pins.python.tags }).fetch, systemTransport), '-C', work]);
  python = at('python/bin/python3.12');
}
console.log('Bun ' + run(bun, ['--version']).trim() + ', ' + run(python, ['--version']).trim());

step('OKFy from the release\'s wheels, offline');
run(python, ['-I', '-m', 'venv', at('venv')]);
const vpy = at('venv/bin/python');
run(vpy, ['-I', '-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', '--no-index', '--find-links', at('okfy/python/wheels'), '--only-binary', ':all:', '--no-deps',
  '--require-hashes', '-r', at('okfy/python/requirements.txt')]);

step('seed');
const pack = at('state/pack');
fs.mkdirSync(at('state'), { mode: 0o700 }); fs.mkdirSync(at('data'), { mode: 0o700 });
run('git', ['clone', '-q', '-b', 'main', at('media', template.state.pack.seed.input), pack]);
run('git', ['-C', pack, 'remote', 'remove', 'origin']);
for (const [k, v] of [['user.name', 'Rehearsal'], ['user.email', 'rehearsal@users.noreply.example']]) run('git', ['-C', pack, 'config', k, v]);
const okfy = [vpy, '-IB', '-c', 'from okfy.cli import main; import sys; sys.exit(main())'];
console.log(run(okfy[0], [...okfy.slice(1), 'migrate', 'seed-uid', pack]).trim());

step('recipe');
const user = 'rehearsal';
const instance = { schema: template.schema, extends: { source: 'bundle:main', commit: 'a'.repeat(40), sha256: 'a'.repeat(64) }, name: 'rehearsal', user, home: work,
  paths: { base: at('base'), root: at('base/rehearsal'), unit_dir: at('units'), secrets_file: at('secrets/x.json'), data_dir: at('data'), state: at('state') },
  inputs: { dir: at('inputs') }, git: { name: 'Rehearsal', email: 'rehearsal@users.noreply.example' }, agent: { model: 'gpt-6.3-astra', binding: 'gate' } };
const decl = resolveDeclarations(validateInstanceDeclaration(instance), validateTemplateDeclaration(template));
const recipe = JSON.parse(fs.readFileSync(at('media', template.agent.recipe.input), 'utf8'));
renderRecipe(recipe, decl);
delete recipe.requirements;
for (const extension of Object.values(recipe.extensions)) extension.path = at('host', extension.path);
for (const server of Object.values(recipe.mcpServers)) delete server.source;
fs.writeFileSync(at('okfy-mcp'), '#!/bin/sh\nexec "' + vpy + '" -IB -m okfy_mcp "$@"\n', { mode: 0o755 });
recipe.mcpServers.memory.command = at('okfy-mcp');
fs.writeFileSync(at('recipe.json'), JSON.stringify(recipe, null, 1), { mode: 0o600 });

const gate = spawn(process.execPath, [path.join(here, 'mock-gate.mjs'), at('gate.log')], { stdio: ['ignore', 'pipe', 'inherit'] });
const port = await new Promise((ok, no) => { gate.stdout.once('data', d => ok(String(d).trim())); gate.once('exit', () => no(new Error('the stand-in gate ended'))); });
try {
  const env = { PATH: '/usr/bin:/bin', HOME: work, USER: user, LOGNAME: user, LANG: 'C.UTF-8', TMPDIR: fs.realpathSync('/tmp'), DATA_DIR: at('data'), CONNECTOME_UPDATE_CHECK: '0',
    NO_UPDATE_NOTIFIER: '1', CODEX_GATE_TOKEN: 'placeholder-not-a-real-token', CODEX_BASE_URL: 'http://localhost:' + port + '/codex' };
  const flags = ['--no-install', '--no-env-file', '--config=/dev/null'];
  step('Host preflight');
  const preflight = at('host/extensions/bundle-memory/scripts/preflight-bundle-memory.ts');
  for (const args of [['--admission-only', '--json'], ['--json']]) {
    const done = spawnSync(bun, [...flags, preflight, ...args, at('recipe.json')], { cwd: at('data'), env: { ...env, BUN_OPTIONS: flags.join(' ') }, encoding: 'utf8', timeout: 150_000 });
    console.log(args[0] + ': exit ' + done.status + '\n' + done.stdout.trim() + (done.status ? '\n' + done.stderr.slice(-3000) : ''));
    if (done.status !== 0) process.exitCode = 1;
  }
  step('one turn');
  const done = spawnSync(bun, [...flags, at('host/src/index.ts'), at('recipe.json')], { cwd: at('data'), env, input: 'hello\n', encoding: 'utf8', timeout: 120_000 });
  console.log(done.stdout.slice(-3000) + done.stderr.slice(-3000));
  if (done.status !== 0 || !done.stdout.includes('MOCK-REPLY-OK')) { console.log('FAILED: exit ' + done.status); process.exitCode = 1; }
} finally { gate.kill(); }
step('memory');
console.log(run('git', ['-C', pack, 'log', '--oneline']) + run('git', ['-C', pack, 'status', '--short']));
console.log(process.exitCode ? 'REHEARSAL FAILED' : 'REHEARSAL OK');
