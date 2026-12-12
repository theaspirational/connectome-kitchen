import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { header, pad } from '../tar-fixtures.mjs';
import { canonical } from '../../dist/pylike/pydump.js';
import { loads } from '../../dist/pylike/pyjson.js';
import { ADAPTER_CONTRACT } from '../../dist/cook.js';
export const here = import.meta.dirname,
  root = path.resolve(here, '../..');
export const names = ['example', 'example-replay', 'example-trial'];
export const read = (file) => fs.readFileSync(file, 'utf8');
export const hash = (data) => createHash('sha256').update(data).digest('hex');
export const lines = (f) =>
  fs.existsSync(f)
    ? read(f)
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((s) => JSON.parse(s))
    : [];
export const encode = (value) => canonical(loads(JSON.stringify(value)));
export function write(file, data, mode = 0o644) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, data, { mode });
}
export function archive({ name, version }) {
  const manifest = Buffer.from('{"name": ' + JSON.stringify(name) + ', "version": ' + JSON.stringify(version) + '}');
  const tar = Buffer.concat([
    header('package/package.json', manifest.length, '0', [[329, '0000000\0' + '0000000\0']]),
    manifest,
    pad(manifest.length),
    Buffer.alloc(1024),
  ]);
  const prefix = Buffer.from([31, 139, 8, 0, 0, 0, 0, 0, 0, 255, 1, 0, 0, 0, 0]),
    tail = Buffer.alloc(8);
  prefix.writeUInt16LE(tar.length, 11);
  prefix.writeUInt16LE(tar.length ^ 65535, 13);
  tail.writeUInt32LE(crc32(tar), 0);
  tail.writeUInt32LE(tar.length, 4);
  return Buffer.concat([prefix, tar, tail]);
}
export function snapshot(dir) {
  const rows = {};
  for (const name of fs.readdirSync(dir, { recursive: true }).sort()) {
    const file = path.join(dir, name),
      st = fs.lstatSync(file),
      mode = (st.mode & 0o7777).toString(8).padStart(4, '0');
    if (st.isSymbolicLink()) rows[file] = { link: fs.readlinkSync(file) };
    else if (st.isDirectory()) rows[file] = { kind: 'directory', mode };
    else {
      const bytes = fs.readFileSync(file);
      rows[file] = { mode, sha256: hash(bytes) };
      if (bytes.length <= 2 ** 18 && Buffer.from(bytes.toString()).equals(bytes)) rows[file].text = bytes.toString();
    }
  }
  return rows;
}
export function world(name, sandbox, node) {
  const replay = name === 'example-replay';
  const data = JSON.parse(
    read(path.join(here, (replay ? 'example' : name) + '.json')).replaceAll(/\{ROOT:(\w+)\}/g, sandbox + '/$1'),
  );
  const { account, root: target, base, unit_dir, layers, cook_command: cmd } = data;
  const home = path.join(sandbox, 'home', account);
  fs.mkdirSync(home, { recursive: true, mode: 0o755 });
  const fixtures = path.join(here, '../fixtures/deploy');
  Object.assign(layers, JSON.parse(read(path.join(fixtures, 'catalog.json'))));
  const { runtime } = JSON.parse(read(path.join(fixtures, 'example.json'))).versions;
  const versions = { runtime },
    agent = layers.agent;
  if (data.recipe) {
    const text = JSON.stringify(data.recipe, null, 2) + '\n';
    write(agent.recipe_file.path, text, 0o600);
    agent.recipe_file.sha256 = hash(text);
    agent.secret_files = agent.secret_files.map(({ secretName, env }) => ({ secret: secretName, env }));
  }
  for (const row of agent.cook.host_dependencies ?? [agent.cook.framework_archive]) {
    const file = row.archive ?? row.path,
      bytes = archive(data.archives[file].package);
    row.sha256 = hash(bytes);
    write(file, bytes);
  }
  const model = JSON.parse(
    execFileSync(node, [path.join(here, 'model.mjs')], { input: JSON.stringify({ layers, versions, fixture: true }) }),
  );
  const { effective, files } = model;
  const secrets = Object.fromEntries(model.names.map((k) => [k, 'corpus-placeholder-for-' + k]));
  write(effective.secrets_file, JSON.stringify(secrets), 0o600);
  const arg = (key) => cmd[cmd.indexOf('--' + key) + 1];
  const tools = {
    runtime: arg('runtime'),
    entrypoint: arg('entrypoint'),
    bun: arg('bun-path'),
    node: arg('node-path'),
  };
  const stub = '#!/bin/sh\nexit 64\n';
  const wrapper = (script, ...args) =>
    '#!' +
    node +
    '\nprocess.argv.splice(1,1,...' +
    JSON.stringify([script, ...args]) +
    ');\nimport(' +
    JSON.stringify(script) +
    ');\n';
  for (const file of new Set(Object.values(tools)))
    write(
      file,
      file === tools.runtime ? wrapper(path.join(here, 'cook.mjs'), sandbox, replay ? 'replay' : 'basic') : stub,
      0o755,
    );
  for (const server of Object.values(data.recipe?.mcpServers ?? {})) {
    if (!server.source?.external) continue;
    if (!fs.existsSync(server.command)) write(server.command, stub, 0o755);
    for (const raw of server.args ?? []) {
      const file = model.paths[raw];
      if (!file?.startsWith(sandbox + '/') || fs.existsSync(file)) continue;
      if (path.extname(file)) write(file, '');
      else fs.mkdirSync(file, { recursive: true, mode: 0o700 });
    }
  }
  write(path.join(path.dirname(target), 'track-unit-state'), '');
  for (const name of fs.readdirSync(sandbox, { recursive: true })) {
    const dir = path.join(sandbox, name);
    if (!dir.startsWith(home + '/') && fs.statSync(dir).isDirectory()) fs.chmodSync(dir, 0o755);
  }
  const systemctl = [node, path.join(fixtures, 'systemctl.mjs'), target];
  write(path.join(sandbox, 'bin/systemd-analyze'), wrapper(path.join(fixtures, 'analyze.mjs')), 0o755);
  const naming = [
    ADAPTER_CONTRACT,
    '--spec',
    '{recipe}',
    '--out',
    '{build_dir}',
    '--state',
    '{state_dir}',
    ...cmd.slice(cmd.indexOf('--runtime'), cmd.indexOf('--node-path') + 2),
  ];
  const id = hash(encode({ spec: model.spec, cook: naming }));
  const request = { root: target, base, unit_dir, layers: model.layers, versions, engines: { cook: tools }, systemctl };
  const role = { root: target, base, unit_dir, effective, versions, cook_command: cmd, systemctl };
  return {
    home,
    root: target,
    sandbox,
    node,
    account,
    tools,
    model,
    request,
    secrets,
    files,
    role,
    id,
    build: path.join(target, 'builds', id),
  };
}
