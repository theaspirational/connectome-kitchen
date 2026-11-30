/** Bridge Cook's build metadata and Host's closed standalone stdio runtime config. */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { atomicWrite, readFile } from './io/fs-safe.js';
import { verify_bytes } from './inputs.js';
import { dictGet, eq, Int, isDict, isList, item, subscript } from './pylike/py.js';
import type { PyDict, PyValue } from './pylike/py.js';
import { dict, indented } from './pylike/pydump.js';
import { loads } from './pylike/pyjson.js';

const LIMIT = 8 << 20;
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export function standaloneNames(config: PyValue): string[] {
  const records = dictGet(config, 'external_data_args');
  return isList(records) ? records.filter(record => isDict(record) && record.has('launcher_sha256'))
    .map(record => dictGet(record, 'server')).filter(name => typeof name === 'string') : [];
}

function runtime(build: string) {
  const file = path.join(path.dirname(path.dirname(build)), 'cook-config', path.basename(build), 'recipes', 'cook-recipe.json');
  const bytes = readFile(file, { mode: 0o600, maxBytes: LIMIT });
  const digest = sha(bytes);
  verify_bytes(bytes, dict({ sha256: digest }));
  return { file, digest, recipe: loads(bytes) };
}

function output(lock: PyDict, build: string, file: string, digest: string): PyDict {
  const rows = item(lock, 'outputs') as PyDict[];
  const matches = rows.filter(row => item(row, 'path') === path.relative(build, file));
  if (matches.length !== 1 || dictGet(matches[0]!, 'sha256') !== digest || !eq(item(matches[0]!, 'mode'), new Int(0o600n)))
    throw new Error('invalid standalone runtime recipe output');
  return matches[0]!;
}

function compareServers(input: PyValue, cooked: PyValue, names: string[], demoted: boolean) {
  for (const name of names) {
    const before = subscript(subscript(input, 'mcpServers'), name);
    const after = subscript(subscript(cooked, 'mcpServers'), name);
    if (!isDict(before) || !isDict(after) || before.has('sourceMeta') ||
        !eq(dictGet(before, 'source'), dict({ external: true })))
      throw new Error('invalid standalone external server');
    const expected = new Map(before);
    expected.delete('source');
    if (demoted) expected.set('sourceMeta', item(before, 'source'));
    if (!eq(after, expected)) throw new Error('standalone runtime server differs from reviewed invocation');
    if (demoted) after.delete('sourceMeta');
  }
}

/** Cook 33ca463 demotes source to sourceMeta, which Host's closed stdio guard
 * does not accept. Remove precisely that redundant field after validating the
 * Cook output and confirming the connector is otherwise unchanged. */
export function lowerStandaloneRuntime(build: string, input: PyValue, names: string[], lock: PyDict): void {
  const { file, recipe, digest } = runtime(build);
  const row = output(lock, build, file, digest);
  compareServers(input, recipe, names, true);
  const bytes = Buffer.from(indented(recipe) + '\n');
  atomicWrite(file, bytes, { maxBytes: LIMIT });
  row.set('sha256', sha(bytes));
}

export function verifyStandaloneRuntime(build: string, input: PyValue, names: string[], lock?: PyDict): void {
  if (names.length === 0) return;
  const { file, recipe, digest } = runtime(build);
  if (lock) output(lock, build, file, digest);
  compareServers(input, recipe, names, false);
}
