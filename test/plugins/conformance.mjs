// Shared subprocess probe: the test exercises emitted bytes through kitchen's production loader.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { PROTOCOL, runPlugin } from '../../dist/kitchen/plugin.js';
import { treeInventory } from '../../dist/kitchen/state.js';

export const emitted = new URL('../../dist/plugins/bundle-memory.mjs', import.meta.url);
export const bytes = fs.readFileSync(emitted);
const digest = createHash('sha256').update(bytes).digest('hex');

export function call(request, scratch) {
  const answer = runPlugin(process.execPath, bytes, digest, request, scratch);
  assert.ok('result' in answer, JSON.stringify(answer));
  return answer.result;
}
export function checkRequest(pack, { phase = 'verify', home = '/nonexistent', dataDir = '/nonexistent',
  livePack = pack, dna = '0'.repeat(64), server = {} } = {}) {
  const user = os.userInfo().username;
  return { protocol: PROTOCOL, hook: 'check', phase, config: {}, agent: { name: 'fixture', model: 'mock-model', provider: 'mock', secrets: [] },
    git: { name: 'Example Agent', email: 'example@example.invalid' }, paths: { state: { pack }, data_dir: dataDir },
    recipe: { agent: { model: 'mock-model', strategy: { type: 'bundle-memory' }, systemPrompt: '' },
      extensions: { 'bundle-memory': { config: { bundlePath: livePack, dnaSha256: dna } } },
      mcpServers: { memory: { args: ['/fixture/stdio.py', 'serve', livePack], ...server } } },
    unit_env: { HOME: home, USER: user, LOGNAME: user, PATH: '/usr/bin:/bin' }, tools: { git: '/usr/bin/git' },
    externals: { memory: { data: 'pack', script: '/fixture/stdio.py', command: '/usr/bin/python3', commit: 'a'.repeat(40), sha256: 'b'.repeat(64) } },
    ...(phase === 'prepare' ? { fresh: ['pack', 'data_dir'] } : {}) };
}

export function inventory(roots) {
  return roots.map(root => {
    try { return treeInventory(root); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  });
}

/** Before/after compares paths, modes, content hashes and mutation-sensitive metadata, not access times. */
export function unchanged(request, roots, scratch) {
  const before = inventory(roots);
  const answer = call(request, scratch);
  assert.deepEqual(inventory(roots), before);
  return answer;
}
