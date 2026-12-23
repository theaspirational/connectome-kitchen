import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { serviceChat } from '../../dist/kitchen/service-chat.js';

const runtime = {version:'1.5.0', sha256:'323303f7f3d43ff465f76d452a6a3a4a95c1493f76a4441b3f819f9a4e197f63'};
const tcg = {model:'QEMU TCG CPU version 2.5+'};

test('service chat runs only the native client with the selected PID and no provider environment', t => {
  const root = fs.mkdtempSync(path.join(os.homedir(), '.native-chat-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const app = path.join(root, 'app');
  const pin = {sha256:'c'.repeat(64),input:'bun'};
  const bin = path.join(root,'objects',pin.sha256);
  const decl = {home:root, user:'demo', paths:{data_dir:root}, inputs:{dir:root}, pins:{bun:pin}};
  t.mock.method(os, 'cpus', () => [tcg]);
  const run = () => serviceChat(decl,app,'123',0,'xterm',process.getuid(),runtime);
  fs.mkdirSync(path.join(app,'src'),{recursive:true});
  fs.mkdirSync(bin,{recursive:true});
  fs.writeFileSync(path.join(bin,'bun'),`#!/bin/sh
set -e
[ "$1" = --no-env-file ]
[ "$2" = "$PWD/src/attach.ts" ]
[ "$3" = 123 ]
[ "$DATA_DIR" = "$HOME" ]
[ -z "$FAKE_PROVIDER_KEY" ]
[ -z "$BUN_JSC_useBaselineJIT" ]
[ -z "$CODEX_HOME" ]
`,{mode:0o700});
  assert.throws(run,/native TUI/);
  const script=path.join(app,'src','attach.ts');
  fs.writeFileSync(script,'',{mode:0o600});
  const previous = process.env;
  try {
    process.env = {...previous, FAKE_PROVIDER_KEY:'test', BUN_JSC_useBaselineJIT:'true'};
    assert.equal(run().core.attached,true);
  } finally { process.env = previous; }
  fs.chmodSync(script,0o666);
  assert.throws(run,/native TUI/);
});

for (const [label, cpus, pin, reduced] of [
  ['observed TCG and Bun', () => [tcg, tcg], runtime, process.platform === 'linux' && process.arch === 'x64'],
  ['ordinary CPU', () => [{model:'Intel Xeon'}], runtime, false],
  ['different QEMU CPU', () => [{model:'QEMU Virtual CPU version 2.5+'}], runtime, false],
  ['mixed brand', () => [tcg, {model:'other'}], runtime, false],
  ['no brand', () => [], runtime, false],
  ['unavailable CPU data', () => { throw Error('unavailable'); }, runtime, false],
  ['no lock entry', () => [tcg], undefined, false],
  ['newer Bun', () => [tcg], {...runtime,version:'1.5.1'}, false],
  ['other bytes', () => [tcg], {...runtime,sha256:'f'.repeat(64)}, false],
]) test('prebuilt chat Bun control: ' + label, t => {
  t.mock.method(os, 'cpus', cpus);
  const root = fs.mkdtempSync(path.join(os.homedir(), '.chat-control-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const app = path.join(root, 'app');
  fs.mkdirSync(path.join(app, 'src'), {recursive:true});
  fs.writeFileSync(path.join(app, 'src', 'attach.ts'), '', {mode:0o600});
  fs.writeFileSync(path.join(root, 'bun'), `#!/bin/sh
set -e
[ "$1" = --no-install ]
[ "$2" = --config=/dev/null ]
[ "$3" = --no-env-file ]
[ "$4" = "$PWD/src/attach.ts" ]
[ "$5" = 123 ]
[ "$BUN_JSC_useBaselineJIT" = "${reduced ? 'false' : ''}" ]
[ -z "$BUN_JSC_useJIT" ]
[ -z "$BUN_OPTIONS" ]
[ -z "$FAKE_PROVIDER_KEY" ]
`, {mode:0o700});
  const decl = {home:root, user:'demo', paths:{data_dir:root}, pins:{host:{tree_sha256:'a'.repeat(64)}}};
  const prior = process.env;
  try {
    process.env = {...prior, BUN_OPTIONS:'not forwarded', BUN_JSC_useJIT:'false',
      BUN_JSC_useBaselineJIT:'true', FAKE_PROVIDER_KEY:'synthetic'};
    assert.equal(serviceChat(decl,app,'123',0,'xterm',process.getuid(),pin).core.attached,true);
    assert.equal(process.env.BUN_JSC_useBaselineJIT,'true');
  } finally { process.env = prior; }
});

test('chat distinguishes child status from signal and never resends', t => {
  const root = fs.mkdtempSync(path.join(os.homedir(), '.chat-exit-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const app = path.join(root,'app');
  fs.mkdirSync(path.join(app,'src'), {recursive:true});
  fs.writeFileSync(path.join(app,'src','attach.ts'), '', {mode:0o600});
  const decl = {home:root, user:'demo', paths:{data_dir:root}, pins:{host:{tree_sha256:'a'.repeat(64)}}};
  const run = () => serviceChat(decl,app,'123',0,'xterm',process.getuid());
  const bin = path.join(root,'bun');
  for (const [action, expected] of [['exit 139','exit 139'],['kill -TERM $$','SIGTERM'],['kill -INT $$',null]]) {
    fs.writeFileSync(bin,`#!/bin/sh\necho once >> calls\n${action}\n`, {mode:0o700});
    if (expected) assert.throws(run, e => e.code==='E_FAILED' && e.status===1 && e.detail.includes(expected) && e.detail.includes('before resending'));
    else assert.equal(run().status,0);
    assert.equal(fs.readFileSync(path.join(app,'calls'),'utf8'),'once\n');
    fs.unlinkSync(path.join(app,'calls'));
  }
});
