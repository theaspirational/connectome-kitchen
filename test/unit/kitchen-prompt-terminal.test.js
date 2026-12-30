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

test('a list taller than the terminal explains only its own row, and a password is shown where it is meant to be', { skip: !python && 'needs python3 for the pseudo-terminal' }, () => {
  const script = path.join(scratch, 'small.mjs'), log = path.join(scratch, 'small.log');
  fs.writeFileSync(script, [
    'import { openKitchenUI } from ' + JSON.stringify(path.resolve('dist/kitchen/prompt.js')) + ';',
    'import { SecretScrubber } from ' + JSON.stringify(path.resolve('dist/kitchen/secrets.js')) + ';',
    "const scrubber = new SecretScrubber(), ui = openKitchenUI(scrubber, false);",
    "const items = ['one', 'two', 'three'].map(label => ({ label, checked: false, detail: ('about ' + label + ' ').repeat(20).trim() }));",
    "console.log('ticked ' + JSON.stringify(await ui.interview.checklist('Which', items)));",
    "scrubber.register('a-secret-of-the-test');",
    "ui.note('note a-secret-of-the-test');",
    "ui.credentials([['Login:', 'admin'], ['Password:', 'a-secret-of-the-test']]);",
    "ui.interview.close();",
  ].join('\n'));
  const run = rows => {
    const done = spawnSync(python, ['-I', path.resolve('test/kitchen/pty-drive.py'), log, '20', 'Enter goes on', '\x1b[A ', '--',
      '/bin/sh', '-c', 'stty rows ' + rows + ' cols 80; exec "$0" "$1"', process.execPath, script], { encoding: 'utf8' });
    const out = fs.readFileSync(log, 'utf8');
    assert.equal(done.status, 0, out);
    assert.ok(out.includes('ticked [false,false,true]'), out);
    return { out, first: out.slice(0, out.indexOf('Enter goes on')), heights: [...out.matchAll(/\x1b\[(\d+)A/gu)].map(match => Number(match[1])) };
  };
  const small = run(12), large = run(40), tiny = run(8);
  // Not even the bare rows fit: the ones around the row it stands on are shown, and how many there are above and below.
  assert.ok(tiny.heights.length >= 2 && tiny.heights.every(height => height < 8), String(tiny.heights));
  assert.ok(tiny.first.includes('› [ ] one') && tiny.first.includes('↓ ') && !tiny.first.includes('three'), tiny.first);
  assert.ok(tiny.out.includes('↑ ') && tiny.out.includes('› [x] three'), tiny.out);
  assert.ok(small.heights.length >= 2 && small.heights.every(height => height < 12), String(small.heights));
  assert.ok(small.first.includes('about one') && !small.first.includes('about two'));
  assert.ok(['one', 'two', 'three'].every(each => large.first.includes('about ' + each)));
  assert.match(small.out, /Password:  a-secret-of-the-test/u);
  assert.ok(!small.out.includes('note a-secret'));
});

test('a box that needs another one cannot be ticked without it, and goes off with it', { skip: !python && 'needs python3 for the pseudo-terminal' }, () => {
  const script = path.join(scratch, 'needs.mjs'), log = path.join(scratch, 'needs.log');
  fs.writeFileSync(script, [
    'import { openKitchenUI } from ' + JSON.stringify(path.resolve('dist/kitchen/prompt.js')) + ';',
    "const ui = openKitchenUI({ unsafe: () => false, register() {} }, process.argv[3] === 'plain');",
    "const items = [{ label: process.argv[3] === 'long' ? 'A name without an end '.repeat(5) : 'Lessons: short rules', checked: process.argv[2] === 'on' }, { label: 'Recall: ' + 'brings them '.repeat(12), checked: true, detail: 'about it', needs: 0 }, { label: 'Other', checked: true }];",
    "console.log('ticked ' + JSON.stringify(await ui.interview.checklist('Which', items)));",
    "ui.interview.close();",
  ].join('\n'));
  const run = (keys, first, look = 'rich', end = 'Enter goes on') => {
    const done = spawnSync(python, ['-I', path.resolve('test/kitchen/pty-drive.py'), log, '20', end, ...[].concat(keys), '--',
      '/bin/sh', '-c', 'stty rows 40 cols 80; exec "$0" "$1" "$2" "$3"', process.execPath, script, first, look], { encoding: 'utf8' });
    const out = fs.readFileSync(log, 'utf8');
    assert.equal(done.status, 0, out);
    return { out, ticked: /ticked (\[.*\])/u.exec(out)[1] };
  };
  const down = '\x1b[B', up = '\x1b[A';
  // Off: the row is dim and names what it needs, even where it is cut; Space leaves it as it is, and says why.
  const off = run(down + ' ', 'off');
  assert.equal(off.ticked, '[false,false,true]');
  assert.match(off.out, /\x1b\[2m {2}\[ \] Recall: [^\n]*… \(needs Lessons\)/u);
  assert.match(off.out, /› \[ \] Recall/u); assert.match(off.out, /Tick Lessons first\./u);
  assert.equal(run(' ' + down + ' ', 'off').ticked, '[true,true,true]');
  // On: it goes off at once with what it needs, and does not come back by itself.
  assert.equal(run('', 'on').ticked, '[true,true,true]');
  assert.equal(run(' ', 'on').ticked, '[false,false,true]');
  assert.equal(run('  ', 'on').ticked, '[true,false,true]');
  assert.equal(run(down + down + up + ' ', 'on').ticked, '[true,false,true]');
  // The other one's name may be long as well: the row still says what it is.
  assert.match(run('', 'off', 'long').out, /\[ \] Recall: [^\n]*… \(needs [^\n)]{20,}…\)/u);
  // As plain lines, by numbers.
  const plain = run(['2', 'or Enter [', '1 2 3', 'or Enter [', ''], 'off', 'plain', 'or Enter [');
  assert.equal(plain.ticked, '[true,true,false]');
  assert.match(plain.out, /2\) \[ \] Recall.*\(needs 1\)/u); assert.match(plain.out, /Recall works only with Lessons: turn that on first, with 1\./u);
});
