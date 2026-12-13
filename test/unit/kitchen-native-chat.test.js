import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { serviceChat } from '../../dist/kitchen/service-chat.js';

test('service chat runs only the native client with the selected PID and no provider environment', t => {
  const root = fs.mkdtempSync(path.join(os.homedir(), '.native-chat-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const app = path.join(root, 'app');
  const pin = {sha256:'c'.repeat(64),input:'bun'};
  const bin = path.join(root,'objects',pin.sha256);
  const decl = {home:root, user:'demo', paths:{data_dir:root}, inputs:{dir:root}, pins:{bun:pin}};
  const run = () => serviceChat(decl,app,'123',0,'xterm',process.getuid());
  fs.mkdirSync(path.join(app,'src'),{recursive:true});
  fs.mkdirSync(bin,{recursive:true});
  fs.writeFileSync(path.join(bin,'bun'),`#!/bin/sh
set -e
[ "$1" = --no-env-file ]
[ "$2" = "$PWD/src/attach.ts" ]
[ "$3" = 123 ]
[ "$DATA_DIR" = "$HOME" ]
[ -z "$FAKE_PROVIDER_KEY" ]
[ -z "$CODEX_HOME" ]
`,{mode:0o700});
  assert.throws(run,/native TUI/);
  const script=path.join(app,'src','attach.ts');
  fs.writeFileSync(script,'',{mode:0o600});
  process.env.FAKE_PROVIDER_KEY='test';
  try { assert.equal(run().core.attached,true); }
  finally { delete process.env.FAKE_PROVIDER_KEY; }
  fs.chmodSync(script,0o666);
  assert.throws(run,/native TUI/);
});
