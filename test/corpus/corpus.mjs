import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { here, root, names, world, read, lines, snapshot, write } from './world.mjs';
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { node: { type: 'string', default: process.execPath }, case: { type: 'string', multiple: true } },
});
assert.deepEqual(positionals, ['check']);
const node = values.node;
const selected = names.filter((name) => !values.case || values.case.includes(name));
assert.ok(selected.length);
const search = process.env.PATH ?? '/usr/bin:/bin';
const env = { HOME: process.env.HOME ?? '/', LANG: 'C.UTF-8', PATH: search };
process.umask(0o022);
fs.mkdirSync(path.join(root, '.cache'), { recursive: true });
const tmp = fs.mkdtempSync(path.join(root, '.cache/corpus-'));
function exercise(w, moved) {
  const { request, role, secrets, files, account, sandbox, build } = w;
  let install = here,
    binary = node;
  function call(op, extra = {}) {
    const job = path.join(tmp, 'job.json'),
      result = path.join(tmp, 'result.json');
    write(
      job,
      JSON.stringify({
        op,
        sandbox,
        account,
        root_owned: ['opt', 'srv', 'usr'],
        seam: path.join(install, 'adapter_seam.mjs'),
        tell_adapter: true,
        ...extra,
      }),
      0o600,
    );
    fs.rmSync(result, { force: true });
    execFileSync(binary, [path.join(install, 'ts_driver.mjs'), job, result], {
      env: { ...env, PATH: path.join(sandbox, 'bin') + ':' + search },
      timeout: 600000,
    });
    return JSON.parse(read(result));
  }
  const old = call('role_apply', { files, role, secrets });
  assert.ok(old.prepare.changed && old.activate.changed && old.request_id !== w.id);
  const started = role.effective.activation !== 'install_only';
  const unit = 'connectome-' + role.effective.name + '.service';
  const current = path.join(w.root, 'current');
  function step(command, expected, changed, versions = request.versions) {
    const calls = () => lines(path.join(w.root, 'systemctl-calls'));
    const cooks = () => lines(path.join(w.root, 'cook-calls.jsonl')).length;
    const before = snapshot(sandbox),
      count = calls().length,
      cooksBefore = cooks();
    const out = call('dispatch', {
      command,
      request: { ...request, versions, ...(command === 'apply' ? { operator_files: files } : {}) },
      secrets: command === 'apply' ? secrets : null,
    });
    assert.equal(out.status, 0, JSON.stringify(out.core));
    const { core } = out,
      ran = changed && command === 'apply';
    assert.equal(core.prepare.changed, changed);
    if (expected) assert.equal(core.prepare.build_dir, expected);
    if (command === 'apply' || !changed) assert.equal(core.changed, changed);
    assert.deepEqual(out.adapter_started, ran ? [call('where').adapter] : []);
    assert.equal(cooks() - cooksBefore, Number(ran));
    const log = calls().slice(count);
    assert.equal(log.filter(([op, name]) => op === 'restart' && name === unit).length, Number(ran && started));
    if (!started)
      assert.ok(!log.some((row) => row.some((s) => ['start', 'restart', 'enable', 'reenable'].includes(s))));
    if (!ran) {
      const after = snapshot(sandbox);
      for (const file of Object.keys(before)) assert.ok(file in after, file);
      for (const [file, row] of Object.entries(after)) {
        if (
          [
            'systemctl-calls',
            'unit-states.json',
            'cook-calls.jsonl',
            'verify-cook-calls.jsonl',
            'preflight-systemctl-calls',
          ].includes(path.basename(file))
        )
          continue;
        if (command === 'plan' || file.includes('/builds/') || file === current)
          assert.ok(isDeepStrictEqual(row, before[file]), file);
      }
    }
    return core.prepare.build_dir;
  }
  const original = call('where');
  step('plan', build, true);
  step('apply', build, true);
  assert.equal(fs.readlinkSync(current), build);
  assert.ok(fs.statSync(path.join(w.root, 'builds', old.request_id, '.prepared')).isFile());
  step('apply', build, false);
  install = moved;
  binary = path.join(tmp, 'node');
  const there = call('where');
  assert.equal(there.contract, original.contract);
  assert.deepEqual(there.adapter, [binary, path.join(tmp, 'kitchen/dist/cook-adapter.js')]);
  assert.ok(there.adapter.every((s, i) => s !== original.adapter[i]));
  step('plan', build, false);
  step('apply', build, false);
  const later = structuredClone(request.versions);
  later.runtime.cook = later.runtime.cook.replace(/.$/, (c) => (c === '0' ? '1' : '0'));
  const release = step('apply', null, true, later);
  assert.notEqual(release, build);
  install = here;
  binary = node;
  step('apply', release, false, later);
}
try {
  const moved = path.join(tmp, 'kitchen/test/corpus');
  fs.mkdirSync(moved, { recursive: true });
  try {
    fs.linkSync(fs.realpathSync(node), path.join(tmp, 'node'));
  } catch {
    fs.copyFileSync(node, path.join(tmp, 'node'));
  }
  for (const name of ['dist', 'package.json', 'test/corpus/ts_driver.mjs', 'test/corpus/adapter_seam.mjs'])
    fs.cpSync(path.join(root, name), path.join(tmp, 'kitchen', name), { recursive: true });
  for (const name of selected) {
    exercise(world(name, path.join(tmp, name), node), moved);
    console.log('PASS ' + name + ': build reuse, relocation and upgrade');
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
