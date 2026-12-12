import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join, basename } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { Run, parseShow, sessions, hits, load, read } from '../../qualification/qual-steps.mjs';
import { snapshot } from '../../qualification/reboot-witness.mjs';
const tmp = process.argv[2],
  run = new Run(tmp, { step: 'canary-scan' });
run.results = run.attempt = tmp;
run.secrets = { test: 'fixture-audit-marker' };
const fixture = (code) => read(join(import.meta.dirname, 'qualification-fixtures', 'show-' + code + '.txt'));
const ok = parseShow(fixture(0)),
  red = parseShow(fixture(3));
run.active(ok);
assert.equal(red.MainPID, '0');
for (const [f, status] of [
  [ok, 0],
  [red, 3],
]) {
  assert.ok(run.ranPre(f, status));
  assert.ok(!run.ranPre(f, 3 - status));
  assert.ok(
    !run.ranPre({ ...f, ExecStartPre: f.ExecStartPre.replace('ignore_errors=no', 'ignore_errors=yes') }, status),
  );
}
assert.ok(
  !run.ranPre(
    {
      ExecStartPre:
        '{ path=/usr/sbin/sshd ; argv[]=/usr/sbin/sshd -t ; ignore_errors=no ; pid=0 ; code=(null) ; status=0/0 }',
    },
    0,
  ),
);
for (const raw of [fixture(3) + 'MainPID=123\n', fixture(3).replace('MainPID=0\n', '')])
  assert.throws(() => parseShow(raw));
const journal = Buffer.from('_SELINUX_CONTEXT\n\x0b\0\0\0\0\0\0\0unconfined\n\n');
assert.equal((await hits([journal], run.secrets)).size, 0);
assert.deepEqual(await hits([journal], { test: 'unconfined' }), new Set(['test']));
assert.deepEqual(
  await hits([journal, Buffer.from('fixture-'), Buffer.from('audit-marker')], run.secrets),
  new Set(['test']),
);
assert.deepEqual(sessions('  1 0 root - pts/0\n c2 1000 qual - -\n'), ['c2']);
assert.deepEqual(sessions('c1 1000 qual - -\nc2 1000 qual - -\n'), ['c1', 'c2']);
assert.throws(() => sessions('c2 1001 qual - -\n'));
const boot = 'a'.repeat(32),
  event = { _BOOT_ID: boot, MESSAGE_ID: '8d45620c1a4348dbb17410da57c60c66', __MONOTONIC_TIMESTAMP: '123' };
const admin = JSON.stringify({ ...event, USER_ID: 'root', SESSION_ID: 'c3' }),
  ended = JSON.stringify({ ...event, USER_ID: 'qual', SESSION_ID: 'c2' });
assert.equal(snapshot(admin, boot, 'c3', 234).qual_session_starts, 0);
assert.equal(snapshot(ended + '\n' + admin, boot, 'c3', 234).qual_session_starts, 1);
for (const [row, id, time] of [
  [ended, 'c3', 234],
  [admin, 'c3', 123],
  [admin, 'c9', 234],
])
  assert.throws(() => snapshot(row, boot, id, time));
run.target = 'memory';
const invocation = 'b'.repeat(32),
  row = { _BOOT_ID: boot, USER_INVOCATION_ID: invocation, USER_UNIT: run.unit };
const model = new Run(tmp, { step: 'pre-reboot', target: 'memory' });
model.results = model.attempt = tmp;
model.command = (_, args) => {
  for (const field of ['--boot=' + boot, '_SYSTEMD_INVOCATION_ID=' + invocation, 'USER_INVOCATION_ID=' + invocation])
    assert.ok(args.includes(field));
  return { status: 0, stdout: JSON.stringify(row) };
};
model.journalBootWitness(boot, invocation);
row.USER_UNIT = 'unrelated.service';
assert.throws(() => model.journalBootWitness(boot, invocation));
model.command = () => ({ status: 0, stdout: 'yes\n' });
assert.throws(() => model.linger('no'));
assert.deepEqual(load(join(tmp, 'linger.json')), { linger: 'yes', expected: 'no' });
model.command = () => ({ status: 0, stdout: 'no\n' });
model.linger('no');
assert.notEqual(process.getuid(), 0);
const runtime = run.runtime;
run.scanRoots = () => [[run.runtime, true]];
const scan = () => run.scanFiles(new Map()),
  report = () => load(join(tmp, 'files.json'));
const root = fs.mkdtempSync('/dev/shm/kitchen-qual-'),
  base = join(root, 'systemd/inaccessible');
fs.mkdirSync(base, { recursive: true });
const empty = join(base, 'dir'),
  reg = join(base, 'reg'),
  sock = join(base, 'sock');
fs.mkdirSync(empty);
fs.writeFileSync(reg, '', { mode: 0 });
execFileSync('mkfifo', ['-m', '0', join(base, 'fifo')]);
const server = createServer();
server.listen(sock);
await once(server, 'listening');
try {
  run.runtime = root;
  fs.chmodSync(sock, 0);
  fs.chmodSync(empty, 0);
  await scan();
  assert.deepEqual(
    report()
      .skipped.map((e) => basename(e.path))
      .sort(),
    ['dir', 'fifo', 'reg', 'sock'],
  );
  fs.chmodSync(empty, 0o700);
  fs.writeFileSync(join(empty, 'hidden'), '');
  fs.chmodSync(empty, 0);
  fs.chmodSync(reg, 0o600);
  fs.writeFileSync(reg, 'nonempty');
  fs.chmodSync(reg, 0);
  const unreadable = [join(root, 'reg'), join(base, 'other'), join(base, 'chr')];
  for (const file of unreadable) fs.writeFileSync(file, '', { mode: 0 });
  await assert.rejects(scan());
  assert.deepEqual(report().unreadable_or_raced, [...unreadable, empty, reg].sort());
  assert.deepEqual(
    report()
      .skipped.map((e) => basename(e.path))
      .sort(),
    ['fifo', 'sock'],
  );
} finally {
  server.close();
  fs.chmodSync(empty, 0o700);
  fs.rmSync(root, { recursive: true, force: true });
}
if (fs.existsSync(runtime)) {
  run.runtime = runtime;
  await scan();
  for (const name of ['dir', 'reg']) {
    const file = join(runtime, 'systemd/inaccessible', name);
    if (fs.existsSync(file)) assert.ok(report().skipped.some((row) => row.path === file));
  }
}
console.log('systemd observations and permission checks passed');
