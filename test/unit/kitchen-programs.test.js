// Programs of other makers that a connector drives (externals.<id>.programs; src/kitchen/programs.ts): what a template may say of one,
// where a machine gets it, when it is needed at all, and what the installer asks and shows for it. Nothing is downloaded or installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DECL_SCHEMA, resolveDeclarations, validateInstanceDeclaration, validateTemplateDeclaration } from '../../dist/kitchen/decl.js';
import { absentChoices, boundProgram, missingOf, profileText, programCommands, programNeeds, programPath, programSystem, runsHere, sourceHere } from '../../dist/kitchen/programs.js';
import { checkPrerequisites, connectorProgramNeed, ensurePrerequisites, installCommands, planFor } from '../../dist/kitchen/prerequisites.js';
import { interviewPrompts } from '../../dist/kitchen/install.js';
import { renderRecipe } from '../../dist/kitchen/recipe.js';
import { addConnectors, releaseRecipe } from '../../scripts/release-template.mjs';

const hash = 'a'.repeat(64), commit = 'b'.repeat(40), pin = { input: 'example', sha256: hash };
const pinned = { url: 'https://example.org/files/browser.zip', sha256: 'c'.repeat(64), size: 5_000_000, version: '1.2.3', path: 'browser-dir/The Browser' };
const everywhere = source => ({ 'macos-arm64': source, 'linux-x64': source });
const own = { at: '/nowhere/here/Google Chrome', from: 'https://www.example.org/chrome/' };
const programs = {
  separate: { title: 'Separate', when: { setting: 'which', is: ['separate'] }, systems: everywhere(pinned) },
  yours: { title: 'Chrome', when: { setting: 'which', is: ['yours', 'mine'] }, systems: everywhere(own) } };
const manifest = change => {
  const it = { schema: DECL_SCHEMA,
    pins: { node: { version: '24.14.0', sha256: hash }, bun: { ...pin, version: '1.5.0' }, cook: { ...pin, commit }, host: { ...pin, commit },
      packages: { 'agent-framework': { ...pin, commit, name: '@animalabs/agent-framework', version: '0.1.0' } } },
    agent: { provider: 'mock', model: 'mock-1', secrets: [], recipe: { input: 'recipe.json', sha256: hash },
      bindings: [{ at: '/mcpServers/browser/args/1', value: 'externals.browser.programs.separate' }, { at: '/mcpServers/browser/args/2', value: 'parameters.which' }] },
    parameters: { browser: { kind: 'toggle', connector: 'browser', default: 'off' }, which: { kind: 'word', needs: 'browser', default: 'separate' }, size: { kind: 'integer', default: '7' } },
    externals: { browser: { commit, command: '/opt/x/launch', script: '/opt/x/x.mjs', sha256: hash, programs: structuredClone(programs) } },
    install: { prompts: { name: { label: 'Name', required: true },
      'settings.browser': { label: 'Browser: pages', default: 'off', choices: ['off', 'on'] },
      'settings.which': { label: 'Which?', default: 'separate', choices: ['separate', 'yours', 'mine'], labels: ['A separate one', 'Yours', 'Yours, with your profile'] },
      'settings.size': { label: 'Size', default: '7' } } } };
  change?.(it);
  return it;
};
const home = '/fixture/account';
const resolve = (settings, change) => resolveDeclarations(validateInstanceDeclaration({ schema: DECL_SCHEMA, name: 'example', user: 'example', home,
  extends: { source: 'example.invalid/example', commit, sha256: hash }, inputs: { dir: home + '/inputs' }, ...(settings && { settings }),
  paths: { base: home + '/base', root: home + '/base/example', unit_dir: home + '/unit', secrets_file: home + '/secret/values' } }), validateTemplateDeclaration(manifest(change)));

test('what a template says of a program, and what it may not say', () => {
  assert.deepEqual(validateTemplateDeclaration(manifest()).externals.browser.programs.separate.systems['linux-x64'], pinned);
  const refused = (change, words) => assert.throws(() => validateTemplateDeclaration(manifest(it => change(it.externals.browser.programs, it))), words);
  refused(all => { all.separate.systems['linux-x64'] = { ...pinned, url: 'http://example.org/a.zip' }; }, /https URL/u);
  refused(all => { all.separate.systems['linux-x64'] = { ...pinned, url: 'https://example.org/a.exe' }; }, /\.zip or a \.tar\.gz/u);
  refused(all => { const { sha256: _gone, ...rest } = pinned; all.separate.systems['linux-x64'] = rest; }, /sha256/u);
  for (const path of ['../up', '/abs', 'a/../b', 'a//b', '$(x)']) refused(all => { all.separate.systems['linux-x64'] = { ...pinned, path }; }, /a path in the archive/u);
  refused(all => { all.separate.systems['windows-x64'] = pinned; }, /must be macos-arm64 or linux-x64/u);
  refused(all => { all.yours.systems['linux-x64'] = { at: '/usr/bin/x' }; }, /where the person gets it/u);
  refused(all => { all.yours.systems['linux-x64'] = { at: '/usr/bin/x', apt: ['x; rm'] }; }, /package/u);
  refused(all => { all.yours.systems['linux-x64'] = { at: '/usr/../x', from: own.from }; }, /absolute path/u);
  refused(all => { all.separate.when.setting = 'size'; }, /kind word/u);
  refused((_all, it) => { const { 'settings.browser': box, ...rest } = it.install.prompts; it.install.prompts = { ...rest, 'settings.browser': box }; }, /must be asked before it/u);
});

test('a program is needed only for a connector that is on, and with the answer that it is for', () => {
  assert.equal(connectorProgramNeed(resolve()), undefined);
  assert.equal(connectorProgramNeed(resolve({ which: 'yours' })), undefined, 'the answer alone turns nothing on');
  const on = resolve({ browser: 'on' });
  assert.deepEqual(programNeeds(on).map(each => each.title), ['Separate']);
  assert.deepEqual(programNeeds(resolve({ browser: 'on', which: 'mine' })), [], "the person's own program is theirs to have: an agent starts without it");
  assert.deepEqual(programNeeds(resolve({ browser: 'on', which: 'mine' }), true).map(each => each.title), ['Chrome']);
  const recipe = () => ({ agent: {}, mcpServers: { browser: { args: [null, null, null] } } });
  const filled = decl => { const made = recipe(); renderRecipe(made, decl); return made.mcpServers.browser?.args; };
  const at = '/opt/connectome/programs/' + 'c'.repeat(64) + '/browser-dir/The Browser';
  assert.equal(programPath(pinned), at);
  assert.deepEqual(filled(on), [null, at, 'separate']);
  assert.deepEqual(filled(resolve({ browser: 'on', which: 'mine' })), [null, '', 'mine']);
  assert.equal(filled(resolve()), undefined, 'a connector that is off is not in the recipe');
});

test('another machine has none of it, and an older macOS no program that needs a newer one', () => {
  assert.deepEqual([programSystem('darwin', 'arm64'), programSystem('linux', 'x64'), programSystem('win32', 'x64'), programSystem('linux', 'arm64')], ['macos-arm64', 'linux-x64', null, null]);
  assert.equal(runsHere({ programs }, null), false);
  assert.equal(runsHere({}, null), true);
  assert.equal(runsHere({ programs: { a: { title: 'A', systems: { 'macos-arm64': pinned } } } }, 'linux-x64'), false);
  const later = { title: 'A', systems: everywhere({ ...pinned, min_system: '14' }) };
  assert.equal(sourceHere(later, 'macos-arm64', () => 13) === undefined, process.platform === 'darwin');
  assert.notEqual(sourceHere(later, 'macos-arm64', () => 14), undefined);
  assert.equal(boundProgram({ ...programs.separate, systems: {} }, { settings: { which: 'separate' } }), '');
});

test('root unpacks its own copy, checked again, beside its place; Ubuntu gets the packages and the word to AppArmor', () => {
  const source = { ...pinned, apt: ['libone', 'libtwo'], userns: true }, whole = { files: true, packages: ['libtwo'], profile: true };
  const commands = programCommands(source, whole, '/scratch/browser.zip');
  assert.deepEqual(commands.slice(0, 2).map(argv => argv.slice(1)), [['DEBIAN_FRONTEND=noninteractive', '/usr/bin/apt-get', 'update'], ['DEBIAN_FRONTEND=noninteractive', '/usr/bin/apt-get', 'install', '-y', '--no-install-recommends', 'libtwo']]);
  assert.deepEqual(commands[2].slice(3), ['connectome-program', '/scratch/browser.zip', pinned.sha256, '/opt/connectome/programs/' + pinned.sha256]);
  assert.match(commands[2][2], /cp "\$1".*sha(?:256sum|sum -a 256) "\$t\/archive".*chown -R 0:0.*go-w.*mv (?:-T )?"\$t\/tree" "\$3"/u);
  assert.match(profileText('a/b'), /profile connectome-chromium \/opt\/connectome\/programs\/\*\/a\/b flags=\(unconfined\) \{\n {2}userns,\n\}/u);
  assert.equal(programCommands(source, { files: false, packages: [], profile: false }, '').length, 0);
  assert.deepEqual(missingOf({ at: '/nowhere', apt: ['zenity'] }, () => false), { files: true, packages: ['zenity'], profile: false });
  assert.deepEqual(missingOf({ at: process.execPath, apt: ['zenity'] }, () => false), { files: false, packages: [], profile: false }, 'a program that is there needs no package');
});

test('that command, run: a wrong archive leaves nothing, two at once leave one copy, and what an old run left goes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'programs-')), store = path.join(dir, 'store'), archive = path.join(dir, 'x.tar.gz');
  fs.mkdirSync(path.join(dir, 'in/app'), { recursive: true }); fs.writeFileSync(path.join(dir, 'in/app/run'), 'x'); fs.mkdirSync(path.join(store, '.install.old'), { recursive: true });
  fs.utimesSync(path.join(store, '.install.old'), 1, 1); execFileSync('tar', ['-czf', archive, '-C', path.join(dir, 'in'), 'app']);
  const script = programCommands({ ...pinned, url: 'https://example.org/x.tar.gz' }, { files: true, packages: [], profile: false }, archive)[0][2].replace('chown -R 0:0', 'true');
  const sum = createHash('sha256').update(fs.readFileSync(archive)).digest('hex'), run = (digest, to) => new Promise(done => execFile('/bin/sh', ['-c', script, 'x', archive, digest, path.join(store, to)], error => done(error?.code ?? 0)));
  assert.equal(await run('0'.repeat(64), 'bad'), 1); assert.deepEqual(fs.readdirSync(store), []);
  assert.deepEqual(await Promise.all([run(sum, 'good'), run(sum, 'good'), run(sum, 'good')]), [0, 0, 0]);
  assert.deepEqual(fs.readdirSync(store), ['good']); assert.deepEqual(fs.readdirSync(path.join(store, 'good')), ['app']); assert.equal(await run(sum, 'good'), 0);
  fs.rmSync(dir, { recursive: true });
});

const UBUNTU = { id: 'ubuntu', versionId: '24.04', name: 'Ubuntu 24.04.5 LTS', arch: 'x64', avx2: true };
const need = { scope: 'system', programs: [{ title: 'Separate', source: pinned }] };
test('it is offered with its size and where it comes from, and a no installs nothing', async () => {
  const [found] = checkPrerequisites(need, UBUNTU);
  assert.deepEqual([found.tool, found.title, found.state, found.installable], ['program', 'Separate 1.2.3', 'missing', true]);
  const plan = planFor(found, UBUNTU, '/scratch', { root: false });
  assert.match(plan.source, /^5 MB from example\.org, checked against the SHA-256 in this release, unpacked into \/opt\/connectome\/programs\/c{64}/u);
  assert.deepEqual(plan.fetch, { url: pinned.url, sha256: pinned.sha256, file: '/scratch/browser.zip' });
  const lines = installCommands([found], UBUNTU, false);
  assert.ok(lines.includes('curl -fsSLO ' + pinned.url) && lines.at(-1).startsWith('sudo /bin/sh -c '), lines.join('\n'));
  const [theirs] = checkPrerequisites({ scope: 'system', programs: [{ title: 'Chrome', source: own }] }, UBUNTU);
  assert.deepEqual([theirs.installable, /Install it from https:\/\/www\.example\.org\/chrome\//u.test(theirs.detail)], [false, true]);
  const ran = [], ui = { section() {}, note() {}, plain() {}, success() {}, failure() {}, spinner: () => () => {}, interview: { checklist: async () => [false], close() {} } };
  await assert.rejects(ensurePrerequisites(need, ui, { platform: UBUNTU, root: true, run: argv => { ran.push(argv); return 0; }, transport: async () => { throw new Error('asked the network'); } }), /nothing was ticked/u);
  assert.deepEqual(ran, []);
});

test('a download that is not the pinned one is thrown away, and nothing runs as root', async () => {
  const ran = [], shown = [], ui = { section() {}, note: text => shown.push(text), plain() {}, success() {}, failure() {}, spinner: () => () => {} };
  const transport = async () => ({ status: 200, headers: { get: () => null }, body: (async function* () { yield Buffer.from('something else'); })(), async cancel() {} });
  await assert.rejects(ensurePrerequisites(need, ui, { platform: UBUNTU, root: true, run: argv => { ran.push(argv); return 0; }, transport }, { yes: true }), /checksum mismatch/u);
  assert.deepEqual(ran, []);
});

test('answers that stand for a program of the person are offered only where it is', () => {
  const template = validateTemplateDeclaration(manifest());
  assert.deepEqual([...absentChoices(template, 'which', () => false).keys()], ['yours', 'mine']);
  assert.deepEqual([...absentChoices(template, 'which', () => true).keys()], []);
  assert.deepEqual([...absentChoices(template, 'size', () => false).keys()], []);
  const shown = interviewPrompts(template.install.prompts, template, 'linux-x64', () => false);
  assert.deepEqual(shown.prompts.find(each => each.key === 'settings.which').choices, ['separate']);
  assert.deepEqual(shown.prompts.find(each => each.key === 'settings.which').labels, ['A separate one']);
  const elsewhere = interviewPrompts(template.install.prompts, template, null, () => true);
  assert.deepEqual([elsewhere.prompts.map(each => each.key), elsewhere.left.map(each => each.key)], [['name', 'settings.size'], ['settings.browser', 'settings.which']], 'on another machine neither the box nor its question');
});

test('the connectors that only a release has: settings, slots and a server in every recipe', () => {
  const setup = { bindings: [], connectors: { browser: { parameters: { browser: { kind: 'toggle', connector: 'browser', default: 'off' } }, server: { command: null, args: [null] }, bindings: [{ at: '/mcpServers/browser/command', value: 'externals.browser.command' }] } } };
  const next = { parameters: { a: {} }, externals: { shell: {} }, agent: { bindings: ['first'] } }, external = { command: 'x' };
  addConnectors(next, setup, { browser: external });
  assert.deepEqual([Object.keys(next.parameters), next.externals.browser, next.agent.bindings.length], [['a', 'browser'], external, 2]);
  assert.throws(() => addConnectors({ ...next, parameters: { browser: {} } }, setup, { browser: external }), /two settings/u);
  assert.throws(() => addConnectors({ parameters: {}, externals: {}, agent: { bindings: [] } }, setup, {}), /needs its package/u);
  const on = structuredClone(setup); on.connectors.browser.parameters.browser.default = 'on';
  assert.throws(() => addConnectors({ parameters: {}, externals: {}, agent: { bindings: [] } }, on, { browser: external }), /off for an agent without an answer/u);
  const recipe = releaseRecipe({ mcpServers: { shell: {} }, extensions: { 'bundle-memory': { path: 'index.ts', config: { ordinaryConnectors: { shell: { kind: 'shell' } } } } } }, setup);
  assert.deepEqual([Object.keys(recipe.mcpServers), recipe.extensions['bundle-memory'].config.ordinaryConnectors.browser], [['shell', 'browser'], { kind: 'open' }]);
  assert.deepEqual(Object.keys(releaseRecipe({ mcpServers: {} }, setup).mcpServers), ['browser']);
});

test('the pins of this repository are ones that a template takes', () => {
  for (const name of ['browser', 'computer']) {
    const own = JSON.parse(fs.readFileSync(new URL('../../connectors/' + name + '/programs.json', import.meta.url), 'utf8'));
    const template = validateTemplateDeclaration(manifest(it => { it.parameters.browser_profile = { kind: 'word', default: 'chromium' }; it.externals.browser.programs = own; it.agent.bindings = []; }));
    assert.deepEqual(JSON.parse(JSON.stringify(template.externals.browser.programs)), own);
    assert.equal(runsHere(template.externals.browser, 'macos-arm64') && runsHere(template.externals.browser, 'linux-x64'), true);
  }
});
