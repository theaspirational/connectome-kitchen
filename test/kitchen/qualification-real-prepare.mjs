// Opt-in real Cook Prepare and offline Host isolation/MCP smoke. No service manager.
import fs from 'node:fs';
import os from 'node:os';
import { join, resolve, basename, isAbsolute } from 'node:path';
import { spawn } from 'node:child_process';
import { createConnection } from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs, isDeepStrictEqual } from 'node:util';
import { Run, load, need } from '../../qualification/qual-steps.mjs';
import { offline } from './offline.mjs';
const isolate = String.raw`
import assert from 'node:assert/strict';
const [app, recipePath, store] = process.argv.slice(1);
const {loadRecipe} = await import(app + '/src/recipe.ts');
const {loadExtensions} = await import(app + '/src/extensions.ts');
const {mergeRecipeServers, composeMcplChildEnv} = await import(app + '/src/mcpl-config.ts');
const recipe = await loadRecipe(recipePath);
const {toolIsolation} = await loadExtensions(recipe);
const servers = mergeRecipeServers(recipe.mcpServers, []).map(server => ({
  ...server, env: composeMcplChildEnv(server.env, 'UTC'),
}));
const isolated = toolIsolation(recipe, servers, store);
assert.equal(isolated.servers.length, 1);
const {command, args, toolPrefix} = isolated.servers[0];
assert.equal(toolPrefix, 'memory');
assert.equal(command, process.execPath);
assert.match(args[1], /\\/read-only-stdio\\.ts$/);
assert.deepEqual(args.slice(2), [servers[0].command, servers[0].args[1]]);
assert.ok(isolated.denyToolsAtDispatch.includes('memory--okfy_write'));
assert.throws(() => toolIsolation(recipe, [{...servers[0], args: ['/unused/stdio.py', ...servers[0].args]}], store),
              /operator-pinned legacy stdio launcher/);
`;
const hostPin = '760d382d176c5f9b369e9e443e1fd1a4058bd5e9';
class PrepareProbe extends Run {
  constructor(kit, scratch) {
    super(kit, { step: 'prepare', target: 'memory' }, join(scratch, 'home'), join(scratch, 'runtime'));
    this.scratch = scratch;
    this.results = this.attempt = join(scratch, 'results');
    for (const dir of [this.home, this.runtime, this.results]) fs.mkdirSync(dir, { mode: 0o700 });
    delete this.env.DBUS_SESSION_BUS_ADDRESS;
    Object.assign(this.env, {
      XDG_CONFIG_HOME: join(this.home, '.config'),
      XDG_DATA_HOME: join(this.home, '.local/share'),
      XDG_STATE_HOME: join(this.home, '.local/state'),
      XDG_CACHE_HOME: join(this.home, '.cache'),
    });
    this.inputs = load(join(kit, 'inputs.json'));
    this.secrets = { memory: 'inert-qualification-prepare-canary' };
    this.lingerStub = join(scratch, 'linger');
    fs.writeFileSync(this.lingerStub, '#!/bin/sh\n[ "$1" = show-user ] || exit 99\necho yes\n', { mode: 0o700 });
  }
  get decl() {
    return join(this.scratch, 'instances', this.name + '.yaml');
  }
  editDoc(doc) {
    return { ...doc, tools: { loginctl: this.lingerStub, systemctl: '/usr/bin/false', sudo: '/usr/bin/false' } };
  }
  async probe(start) {
    need(
      !this.command('bootstrap', ['/usr/bin/env', 'KITCHEN_NODE=' + join(this.kit, 'node'), '/bin/sh', join(this.kit, 'kitchen-bootstrap.sh'), this.base]).status,
      'bootstrap failed',
    );
    this.new();
    this.edit();
    this.secretsFileStep();
    this.fetch();
    const planned = this.declared('plan'),
      build = join(this.root, 'builds', planned.request_id);
    need(!fs.existsSync(build), 'plan unexpectedly built runtime');
    const prepared = this.declared('prepare');
    this.proof(prepared);
    need(
      prepared.request_id === basename(build) && fs.statSync(join(build, '.prepared')).isFile(),
      'missing prepared build',
    );
    const designed = load(join(build, 'cook-recipe.json')).extensions['bundle-memory'];
    const lock = load(join(build, 'connectome.lock')),
      component = lock.components.find((r) => r.key === 'ext:bundle-memory');
    need(component?.role === 'extension' && component.commit === designed.source.ref, 'memory extension not pinned');
    const app = join(build, 'app'),
      extension = join(app, 'extensions/bundle-memory'),
      entry = join(extension, designed.path);
    const file = join(lock.layout.config, 'recipes/cook-recipe.json'),
      recipe = load(file),
      ext = recipe.extensions['bundle-memory'];
    need(
      component.path === extension && ext.path === entry && fs.statSync(entry).isFile(),
      'missing installed memory module',
    );
    const rev = (label, dir, ref) => {
      const p = this.command(label, ['/usr/bin/git', '-C', dir, 'rev-parse', ref]);
      need(!p.status, 'Git object not found');
      return p.stdout.toString().trim();
    };
    need(
      rev('host-head', app, 'HEAD') === hostPin &&
        rev('host-tree', app, 'HEAD:extensions/bundle-memory') === rev('extension-tree', extension, 'HEAD^{tree}'),
      'installed Host or extension differs',
    );
    const server = recipe.mcpServers.memory,
      pack = ext.config.bundlePath;
    need(
      server.command === this.inputs.okfy.command &&
        isAbsolute(pack) &&
        isDeepStrictEqual(server.args, ['serve', pack]),
      'wrong standalone launcher',
    );
    const pin = this.inputs.bun[0],
      bun = join(this.store, 'objects', pin.sha256, pin.input);
    const args = [...offline, bun, '--no-install', '--no-env-file'];
    const p = this.command('isolation', [...args, '-e', isolate, app, file, join(this.scratch, 'store')], { cwd: app });
    need(!p.status, 'Host tool isolation failed');
    console.log('real Cook Prepare and offline Host isolation passed');
    if (start) await this.startHost(args, app, recipe);
  }
  async startHost(args, app, recipe) {
    Object.assign(recipe.agent, { provider: 'mock', model: 'mock-model' });
    const file = join(this.scratch, 'mock-provider-recipe.json'),
      data = join(this.scratch, 'host-data'),
      ipc = join(data, 'ipc.sock');
    fs.writeFileSync(file, JSON.stringify(recipe));
    const fd = fs.openSync(join(this.attempt, 'host.private.log'), 'wx', 0o600);
    const child = spawn(args[0], [...args.slice(1), join(app, 'src/index.ts'), file, '--headless'], {
      cwd: app,
      env: { ...this.env, DATA_DIR: data },
      stdio: ['ignore', fd, fd],
      detached: true,
    });
    fs.closeSync(fd);
    const closed = once(child, 'close');
    try {
      const deadline = Date.now() + 35000;
      while (!fs.existsSync(ipc) && child.exitCode === null && Date.now() < deadline) await delay(50);
      need(fs.statSync(ipc).isSocket() && child.exitCode === null, 'Host did not finish MCP startup');
      const socket = createConnection(ipc);
      try {
        socket.setTimeout(5000, () => socket.destroy(Error()));
        await once(socket, 'connect');
        socket.write('{"type":"command","command":"/tools"}\n');
        let pending = '',
          count = 0,
          found = false;
        for await (const chunk of socket.setEncoding('utf8')) {
          pending += chunk;
          while (pending.includes('\n')) {
            const n = pending.indexOf('\n');
            need(++count <= 256 && n <= 8192, 'tool inventory limit');
            const row = JSON.parse(pending.slice(0, n));
            pending = pending.slice(n + 1);
            if (row.type === 'command-output' && /memory--(?:read|okfy_show)\b/.test(row.text ?? '')) {
              found = true;
              break;
            }
          }
          if (found) break;
          need(pending.length <= 8192, 'tool inventory limit');
        }
        need(found, 'Host did not discover memory tools');
      } finally {
        socket.destroy();
      }
      child.kill('SIGTERM');
      const result = await Promise.race([closed, delay(15000, [], { ref: false })]);
      need(result[0] === 0, 'Host did not shut down cleanly');
    } finally {
      if (child.pid)
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {}
    }
    console.log('offline Host/OKFy discovery passed with mock provider');
  }
}
process.umask(0o077);
const { values, positionals } = parseArgs({ allowPositionals: true, options: { 'start-host': { type: 'boolean' } } });
if (positionals.length !== 1) throw Error('supply the sealed kit path');
const scratch = fs.mkdtempSync(join(os.userInfo().homedir, '.kitchen-qual-prepare-'));
try {
  await new PrepareProbe(resolve(positionals[0]), scratch).probe(values['start-host']);
} catch {
  console.error('real Prepare or offline Host probe failed');
  process.exitCode = 1;
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}
