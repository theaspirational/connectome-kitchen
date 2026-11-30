// Kitchen-only wrapper. Keep the corpus adapter seam byte-identical to its goldens.
import fs from 'node:fs';
import path from 'node:path';
const build = process.argv[process.argv.indexOf('--out') + 1];
const capture = path.resolve(build, '../../../../../../..', 'tools', 'capture-adapter');
if (fs.existsSync(capture)) {
  let stdin = null;
  try { stdin = fs.readlinkSync('/proc/self/fd/0'); } catch { /* closed */ }
  fs.appendFileSync(capture, JSON.stringify({ argv: process.argv, env: process.env, stdin }) + '\n');
}
await import('../corpus/adapter_seam.mjs');
