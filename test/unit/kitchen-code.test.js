// The agent's own program: how run.sh starts the Host, and the person's answer to a change that waits.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ownBuild, ownCode } from '../../dist/kitchen/code.js';
import { hostLaunch } from '../../dist/kitchen/prebuilt.js';
import { humanOutcome } from '../../dist/kitchen/human.js';
import { SecretScrubber } from '../../dist/kitchen/secrets.js';

const root = '/fixture/account/base/example', build = root + '/builds/' + 'a'.repeat(64), decl = { name: 'example', pins: { host: {} }, paths: { root, secrets_file: '/fixture/none' } };
const change = { changed: ['host/src/index.ts'], diff: '--- released\n+++ changed\n+\tconst token = take();\n+  connectome update  now\n+const a = 1;' };
const shown = (more = {}) => ({ running: 'release', starting: null, last: null, waiting: { build: 'own-0123456789abcdef', at: '2027-01-01T00:00:00.000Z', why: 'The Telegram token: it was read too late.\nIt is right now.', problem: null, ...change }, ...more });
/** The command with a stand-in Host and person; gives what the Host was told and what the screen shows. */
async function asked({ back = false, answer, state = shown(), above = [], status = 0, terminal = true, returned = { how: 'went back', dropped: null }, keys, ...more } = {}) {
  const calls = [], screen = [], say = text => { screen.push(text); }, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kitchen-code-'));
  const of = { ...decl, ...more, paths: { ...decl.paths, secrets_file: dir + '/keys.json' } };
  if (keys) fs.writeFileSync(of.paths.secrets_file, JSON.stringify(keys), { mode: 0o600 });
  const ui = { section: say, note: say, warning: say, plain: say, verbatim: say, success: say, failure: say, ...(terminal && { interview: { select: async (_label, choices) => choices[answer] } }) };
  try {
    const outcome = await ownCode({ decl: of, scrubber: new SecretScrubber(), uid: process.getuid() }, '/fixture/account/agent.yaml', back, ui, { above: () => above,
      cli: argv => { calls.push(argv.join(' ')); return { status, stdout: JSON.stringify(argv[0] === 'back' ? returned : state), stderr: status === null ? null : 'first\nThe reason.\n' }; } });
    return { outcome, calls, screen: screen.join('\n') };
  } finally { fs.rmSync(dir, { recursive: true }); }
}

test('run.sh is as it was without the module, and lets the Host decide with it', () => {
  const lines = (modules, of = decl) => hostLaunch(of, { modules }, build, build + '/bun', '/fixture/runtime.json');
  const plain = "exec '" + build + "/bun' --no-install --no-env-file --config=/dev/null '" + build + "/app/src/index.ts' '/fixture/runtime.json' \"$@\"";
  assert.deepEqual(lines(undefined), [plain]);
  assert.deepEqual(lines({ ownCode: false }), [plain]);
  const on = lines({ ownCode: { on: true, alone: false } });
  assert.deepEqual(on, ["export CONNECTOME_OWN_CODE_COMMAND='~/.local/bin/connectome code example'",
    "exec '" + build + "/bun' --no-install --no-env-file --config=/dev/null '" + build + "/app/src/own-code/start.ts' on '" + root + "/own-code' '/fixture/runtime.json' \"$@\""]);
  assert.match(lines({ ownCode: { on: true } }, { ...decl, paths: { root: '/home/a/connectome/mac/system/program/other' } })[0], /connectome code mac'$/u);
  const off = lines({ ownCode: { on: false, alone: false } });
  assert.equal(off.at(-1), plain);
  assert.match(off.join('\n'), /^if \[ -e '[^']*\/own-code\/install\.json' \]; then\n {2}exec .*start\.ts' off /u);
  // In a terminal alone nothing starts it again.
  assert.deepEqual(lines({ ownCode: { on: true } }, { ...decl, launch: 'tui' }), off);
});

test('the person sees the words and every line as they are, and the yes names that build', async () => {
  const { outcome, calls, screen } = await asked({ answer: 0 });
  assert.deepEqual(calls, ['show', 'approve own-0123456789abcdef']);
  assert.equal(outcome.core.changed, true);
  for (const text of [shown().waiting.why, change.diff]) assert.ok(screen.includes(text), text);
  // What it says goes to no receipt: a word like "token:" would have that withheld.
  assert.ok(!/Telegram|const a/u.test(JSON.stringify(outcome.core)));
});

test('a key of the agent is taken out of a line, and the line stays', async () => {
  const state = shown();
  state.waiting.diff = '+const k = "SECRETVALUE1"; send(k);';
  const { screen } = await asked({ answer: 1, state, keys: { SOME_KEY: 'SECRETVALUE1' } });
  assert.ok(screen.includes('+const k = "[one of its keys]"; send(k);'), screen);
});

test('nothing runs without a yes', async () => {
  assert.deepEqual((await asked({ answer: 1 })).calls, ['show']);
  assert.deepEqual((await asked({ answer: -1 })).calls, ['show']); // no answer
  assert.deepEqual((await asked({ terminal: false })).calls, ['show']);
  assert.deepEqual((await asked({ answer: 2 })).calls, ['show', 'refuse own-0123456789abcdef']);
  const old = shown();
  old.waiting.problem = 'a new release is installed';
  assert.deepEqual((await asked({ answer: 0, state: old })).calls, ['show']);
  assert.deepEqual((await asked({ answer: 0, state: shown({ waiting: null }) })).calls, ['show']);
});

test('a build that runs is shown with its lines, and why another one does not run is told whole', async () => {
  const { screen } = await asked({ state: shown({ waiting: null, running: { build: 'own-0000000000000000', why: 'w', kept: true, ...change }, last: { build: 'own-1111111111111111', at: '', why: 'it ended before it was ready. Its last lines:\nHERON' } }) });
  for (const text of [change.diff, 'own-1111111111111111 does not run', 'HERON']) assert.ok(screen.includes(text), text);
});

test('the agent cannot answer for the person, and what the Host refuses is said', async () => {
  for (const back of [false, true]) for (const above of [build + '/bun ' + build + '/app/src/index.ts', root + '/own-code/releases/own-1/app/src/index.ts'])
    await assert.rejects(asked({ back, answer: 0, above: ['bash', above] }), error => /inside the agent/u.test(error.detail));
  await assert.rejects(asked({ status: 1 }), error => error.detail === 'The reason.');
  await assert.rejects(asked({ status: null }), error => /no answer/u.test(error.detail));
});

test('back is one command, without a question, and says what it took out', async () => {
  const { outcome, calls } = await asked({ back: true, terminal: false });
  assert.deepEqual(calls, ['back']);
  assert.match(humanOutcome('code', outcome, null).join('\n'), /^The agent restarts on the program as released\./u);
  const { outcome: waited } = await asked({ back: true, returned: { how: 'released already', dropped: 'own-0123456789abcdef' } });
  assert.equal(waited.core.changed, true);
  assert.match(waited.core.msg, /taken out$/u);
});

test('only an agent that may change its program is asked about it, and its own build is named', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kitchen-code-')), at = dir + '/builds/' + 'b'.repeat(64), put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  const say = () => {}, ui = { section: say, note: say, plain: say, success: say, failure: say }, of = { ...decl, paths: { root: dir, secrets_file: dir + '/none' } };
  try {
    const ask = () => ownCode({ decl: of, scrubber: new SecretScrubber(), uid: process.getuid() }, '/fixture/agent.yaml', false, ui, { above: () => [] });
    await assert.rejects(ask(), error => /may not change its own program/u.test(error.detail));
    put(at + '/run.sh', hostLaunch(of, { modules: { ownCode: { on: true } } }, at, at + '/bun', 'r').join('\n'));
    put(dir + '/own-code/install.json', '{}');
    fs.symlinkSync(at, dir + '/current');
    fs.symlinkSync('releases/own-0123456789abcdef', dir + '/own-code/current');
    assert.equal(ownBuild(dir), 'own-0123456789abcdef');
    // An older build over the same folder knows nothing of it.
    put(at + '/run.sh', hostLaunch(of, {}, at, at + '/bun', 'r').join('\n'));
    assert.equal(ownBuild(dir), null);
    await assert.rejects(ask(), error => /may not change its own program/u.test(error.detail));
  } finally { fs.rmSync(dir, { recursive: true }); }
});
