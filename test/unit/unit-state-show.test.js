// `systemctl show -p ... --all` as systemd 255 (255.4) prints it. An empty list property (EnvironmentFiles)
// has no line at all, even under --all; a list with entries has one line per entry. Only that absence reads as empty:
// a failed or unreachable manager, an unknown property and a missing or repeated scalar stay refusals (null).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseShow, showsRelease, showUnitProperties, RELEASE_PROPERTIES } from '../../dist/io/unit-state.js';

const link = '/var/lib/a/.local/share/systemd/user/connectome-x.service';
const env = '/var/lib/a/.local/share/connectome/x/builds/' + 'b'.repeat(64) + '/secrets.env';
const P = ['ActiveState', 'SubState', 'MainPID', 'UnitFileState', ...RELEASE_PROPERTIES];

// Captured from systemd 255.4 for a loaded unit with no EnvironmentFile=: no EnvironmentFiles line.
const LOADED_NO_ENV = `MainPID=0
LoadState=loaded
ActiveState=inactive
SubState=dead
FragmentPath=${link}
DropInPaths=
UnitFileState=static
NeedDaemonReload=no
`;
// Captured from systemd 255.4 for a unit that does not exist: every scalar is printed, the list is not.
const NOT_FOUND = `MainPID=0
LoadState=not-found
ActiveState=inactive
SubState=dead
FragmentPath=
DropInPaths=
UnitFileState=
NeedDaemonReload=no
`;

test('systemd 255: an absent EnvironmentFiles line is an empty list', () => {
  const view = parseShow(LOADED_NO_ENV, P);
  assert.ok(view);
  assert.equal(view.EnvironmentFiles, '');
  assert.equal(view.LoadState, 'loaded');
  assert.equal(parseShow('EnvironmentFiles=\n', ['EnvironmentFiles']).EnvironmentFiles, '', 'an older manager\'s empty line');
  assert.deepEqual(parseShow('', ['EnvironmentFiles']), { EnvironmentFiles: '' });
});

test('systemd 255: one line per environment file; only exactly one non-optional file shows the release', () => {
  const dropins = 'DropInPaths=' + link + '.d/90-connectome-env.conf\n';
  const base = LOADED_NO_ENV.replace('DropInPaths=\n', dropins);
  const one = parseShow(base + 'EnvironmentFiles=' + env + ' (ignore_errors=no)\n', P);
  assert.equal(one.EnvironmentFiles, env + ' (ignore_errors=no)');
  assert.equal(showsRelease(one, link, '/src', env), true);
  const two = parseShow(base + 'EnvironmentFiles=' + env + ' (ignore_errors=no)\nEnvironmentFiles=/tmp/y.env (ignore_errors=yes)\n', P);
  assert.equal(two.EnvironmentFiles, env + ' (ignore_errors=no)\n/tmp/y.env (ignore_errors=yes)');
  assert.equal(showsRelease(two, link, '/src', env), false);
  assert.equal(showsRelease(parseShow(base, P), link, '/src', env), false, 'no environment file is not this release');
});

test('a unit not found reads as not loaded, never as a release or a stable unit', () => {
  const view = parseShow(NOT_FOUND, P);
  assert.equal(view.LoadState, 'not-found');
  assert.equal(view.EnvironmentFiles, '');
  assert.equal(showsRelease(view, link, '/src', env), false);
});

test('only a list property may be absent or repeated: scalars stay refusals', () => {
  assert.equal(parseShow(LOADED_NO_ENV.replace('NeedDaemonReload=no\n', ''), P), null, 'a missing scalar');
  assert.equal(parseShow(LOADED_NO_ENV + 'LoadState=loaded\n', P), null, 'a repeated scalar');
  assert.equal(parseShow(LOADED_NO_ENV + 'Other=1\n', P), null, 'an unrequested property');
  assert.equal(parseShow(LOADED_NO_ENV + 'garbage\n', P), null, 'a line without =');
  assert.equal(parseShow('', ['LoadState']), null, 'no output for a scalar');
});

test('a manager that fails or cannot be reached is a refusal, not an empty list', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unit-state-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const script = (name, body) => { const file = path.join(dir, name); fs.writeFileSync(file, '#!/bin/sh\n' + body + '\n', { mode: 0o700 }); return file; };
  const shape = path.join(dir, 'shape.txt');
  fs.writeFileSync(shape, LOADED_NO_ENV);
  assert.equal(showUnitProperties([script('ok', 'cat ' + shape)], 'x.service', P).EnvironmentFiles, '');
  assert.equal(showUnitProperties([script('fail', 'cat ' + shape + '; exit 1')], 'x.service', P), null, 'show failed');
  assert.equal(showUnitProperties([script('silent', 'exit 1')], 'x.service', ['EnvironmentFiles']), null, 'failed, no output');
  assert.equal(showUnitProperties([path.join(dir, 'absent')], 'x.service', ['EnvironmentFiles']), null, 'unreachable');
});
