// The interview at a real terminal, on the runtime that runs this suite (Node with `node --test`, Bun with `bun test`):
// after an answer no read stays pending on the terminal, so a child that reads it (sudo's password, the Host's chat)
// gets the keys, the next question still works, and the process ends by itself once the interview is closed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { privateScratch } from '../kitchen/world.mjs';

const scratch = privateScratch('prompt-terminal');
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
const python = ['/usr/bin/python3', '/usr/local/bin/python3'].find(file => fs.existsSync(file));

test('a terminal question leaves the terminal to a child, asks again, hides a password and lets the process end', { skip: !python && 'needs python3 for the pseudo-terminal' }, () => {
  const script = path.join(scratch, 'interview.mjs'), log = path.join(scratch, 'interview.log');
  fs.writeFileSync(script, [
    "import { spawnSync } from 'node:child_process';",
    'import { openKitchenUI } from ' + JSON.stringify(path.resolve('dist/kitchen/prompt.js')) + ';',
    "const ui = openKitchenUI({ unsafe: () => false, register() {} }, false), it = ui.interview;",
    "console.log('first [' + await it.text('Name') + ']');",
    'const restore = it.release();',
    "spawnSync('/bin/sh', ['-c', 'printf \"child prompt: \" >&2; read x; echo \"child got [$x]\"'], { stdio: 'inherit' });",
    'restore();',
    "console.log('second [' + await it.text('Again') + ']');",
    "console.log('picked [' + await it.select('Pick', ['a', 'b', 'c'], 'c') + ']');",
    "console.log('ticked ' + JSON.stringify(await it.checklist('Which', [{ label: 'x', checked: false }, { label: 'y', checked: true, detail: 'about y' }])));",
    "console.log('sure ' + await it.confirm('Sure?', true));",
    "console.log('password length ' + (await it.password('Secret')).length);",
    "it.close();",
    "console.log('closed');",
  ].join('\n'));
  const done = spawnSync(python, ['-I', path.resolve('test/kitchen/pty-drive.py'), log, '20', 'Name: ', 'alpha', 'child prompt: ', 'from-the-child',
    'Again: ', 'beta', 'then Enter', '2', 'Enter goes on', ' ', 'Sure? [Y/n] ', '', 'Secret (hidden): ', 'not-echoed-value', '--', process.execPath, script], { encoding: 'utf8' });
  const out = fs.readFileSync(log, 'utf8');
  assert.equal(done.status, 0, 'the process ended by itself (124: still running)\n' + out);
  for (const line of ['first [alpha]', 'child got [from-the-child]', 'second [beta]', 'picked [b]', 'ticked [true,true]', 'sure true', 'password length 16', 'closed'])
    assert.ok(out.includes(line), line + '\n' + out);
  assert.ok(!out.includes('not-echoed-value'), 'the password is not echoed');
});
