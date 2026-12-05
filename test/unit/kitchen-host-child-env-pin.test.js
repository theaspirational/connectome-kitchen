// The child-environment model executes source slices of the pinned agent-framework (test/kitchen/pinned/). Each slice
// must be byte-identical to the pin: always against the sha256 the manifest recorded from the pin's Git object, and
// against the Git object itself where KITCHEN_PIN_AF names a checkout that holds the pinned commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PIN_MANIFEST } from '../kitchen/host-child-env.mjs';

const PINNED = path.resolve('test/kitchen/pinned');
const PINS = { 'agent-framework': 'aa134e75' };
const CHECKOUT = { 'agent-framework': process.env.KITCHEN_PIN_AF };

test('pinned slices: each is the recorded slice of its pin', () => {
  assert.deepEqual(fs.readdirSync(PINNED).filter(name => !['manifest.json', 'LICENSE.agent-framework'].includes(name)).sort(), PIN_MANIFEST.map(entry => entry.file).sort());
  for (const entry of PIN_MANIFEST) {
    assert.ok(entry.commit.startsWith(PINS[entry.repo]), entry.file + ' is from the pinned ' + entry.repo);
    const bytes = fs.readFileSync(path.join(PINNED, entry.file));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), entry.sha256, entry.file);
    assert.equal(bytes.toString('utf8').split('\n').length - 1, entry.lines[1] - entry.lines[0] + 1, entry.file + ' line count');
  }
});

test('pinned slices: byte-identical to the pinned Git objects', t => {
  if (!CHECKOUT['agent-framework']) return t.skip('set KITCHEN_PIN_AF to a checkout holding the pinned commit');
  for (const entry of PIN_MANIFEST) {
    const dir = CHECKOUT[entry.repo];
    const text = execFileSync('git', ['-C', dir, 'show', entry.commit + ':' + entry.path], { encoding: 'utf8', maxBuffer: 1 << 28 });
    const slice = text.split('\n').slice(entry.lines[0] - 1, entry.lines[1]).join('\n') + '\n';
    assert.equal(fs.readFileSync(path.join(PINNED, entry.file), 'utf8'), slice, entry.file);
  }
});
