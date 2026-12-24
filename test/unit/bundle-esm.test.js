import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { privateScratch, ROOT } from '../kitchen/world.mjs';

const scratch = privateScratch('bundler');
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
// The build runs the linker on Bun, whichever runtime runs this suite.
const BUN = process.versions.bun ? process.execPath : 'bun';
const link = (label, code, extra = {}) => {
  const dir = fs.mkdtempSync(path.join(scratch, label + '-'));
  for (const [file, content] of Object.entries({ 'entry.js': code, ...extra })) fs.writeFileSync(path.join(dir, file), content);
  const out = path.join(dir, 'only.mjs');
  const result = spawnSync(BUN, [path.join(ROOT, 'scripts/bundle-esm.mjs'), dir, 'entry.js', out], { encoding: 'utf8' });
  return { ...result, out, dir };
};

test('restricted bundler links aliases, namespace imports, re-exports and isolated module names deterministically', () => {
  const code = "import * as left from './left.js';\nimport { x as other } from './right.js';\n" +
    "export { x as reexport } from './right.js';\nexport const answer = left.x + other;\n" +
    "console.log(answer);\n";
  const files = { 'left.js': "import { basename } from 'node:path';\nexport const x = basename('/three').length;\n",
    'right.js': 'export const x = 37;\n' };
  const a = link('a', code, files), b = link('b', code, files);
  assert.equal(a.status, 0, a.stderr);
  assert.equal(b.status, 0, b.stderr);
  assert.equal(fs.readFileSync(a.out, 'utf8'), fs.readFileSync(b.out, 'utf8'));
  for (const name of ['entry.js', ...Object.keys(files)]) fs.unlinkSync(path.join(a.dir, name));
  const ran = spawnSync(process.execPath, [a.out], { encoding: 'utf8' });
  assert.deepEqual([ran.status, ran.stdout, ran.stderr], [0, '42\n', '']);
});

for (const [label, [code, extra]] of Object.entries({
  dependency: ["import x from 'external';\n"],
  unqualifiedBuiltin: ["import fs from 'fs';\n"],
  nonexistentBuiltin: ["import x from 'node:absent';\n"],
  nonJsRelative: ["import x from './other.mjs';\n"],
  absolute: ["import x from '/other.js';\n"],
  escape: ["import * as x from '../escape.js';\n"],
  dynamic: ["const x = import /* comment */ ('./other.js');\n"],
  masquerade: ["import fs from 'node:fs';\nconst text = `\nimport fake from 'node:fs';\n`;"],
  sideEffect: ["import './other.js';\n"],
  stringsAsNames: ["import { 'else' as x } from './other.js';\n"],
  combined: ["import x, { y } from './other.js';\n"],
  attributes: ["import x from './other.js' with { type: 'json' };\n"],
  star: ["export * from './other.js';\n"],
  namespaceExport: ["export * as x from './other.js';\n"],
  defaultExport: ['export default 1;\n'],
  mutableExport: ['export let v = 1;\n'],
  mutableAlias: ['let v = 1;\nexport { v };\n'],
  destructuring: ['export const { v } = { v: 1 };\n'],
  multiple: ['export const x = 1, y = 2;\n'],
  missingExport: ["import { typo } from './other.js';\n", { 'other.js': 'export const x = 1;\n' }],
  asyncDependency: ["import { x } from './other.js';\n", { 'other.js': 'export const x = await Promise.resolve(1);\n' }],
  cyclic: ["import { x } from './other.js';\nexport const y = x;\n",
    { 'other.js': "import { y } from './entry.js';\nexport const x = y;\n" }],
  reserved: ['const __kitchen_link_name = 1;\n'],
  crlf: ['export const a = 1;\r\n'],
})) test('restricted bundler refuses ' + label + ' without publishing', () => {
  const r = link(label, code, extra);
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /^bundle-esm:/u);
  assert.equal(fs.existsSync(r.out), false);
});
