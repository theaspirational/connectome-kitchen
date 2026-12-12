import assert from 'node:assert/strict';
import fs from 'node:fs';
assert.deepEqual(process.argv.slice(2, 4), ['--user', 'verify']);
assert.ok(process.argv.length > 4);
for (const file of process.argv.slice(4)) assert.ok(fs.readFileSync(file, 'utf8').includes('[Service]'));
