#!/usr/bin/env node
// Public kitchen CLI over two local template commits, then back. Run under test/kitchen/no-ip.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { acrossCommits } from '../test/kitchen/upgrade-world.mjs';
import { write } from '../test/kitchen/fetch-world.mjs';

const args = Object.fromEntries(process.argv.slice(2).flatMap((value, i, all) =>
  i % 2 === 0 ? [[value.slice(2), all[i + 1]]] : []));
for (const key of ['scratch', 'evidence', 'cook-repo', 'chronicle'])
  assert.ok(args[key] && path.isAbsolute(args[key]), 'need --' + key + ' <absolute dir>');
assert.equal(fs.existsSync(args.scratch), false);
fs.mkdirSync(args.evidence, { recursive: true, mode: 0o700 });
try {
  const summary = acrossCommits({ scratch: args.scratch, evidence: args.evidence, cookRepo: args['cook-repo'], chronicle: args.chronicle, viaUpdate: true });
  write(path.join(args.evidence, 'summary.json'), summary);
  console.log(JSON.stringify(summary));
} finally { fs.rmSync(args.scratch, { recursive: true, force: true }); }
