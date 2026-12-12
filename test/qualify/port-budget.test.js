import test from 'node:test';
import assert from 'node:assert/strict';
import {BUDGETS, HEAP_LIMIT_REQUIRED_MIB} from '../../dist/pylike/tarfile.js';
import {checkManifest, fixtures, probe} from './archives.mjs';

const {counts, file} = fixtures('budget');
const oldSpace = 4096 - probe(null, null, {oldSpace: 2048}).heap;
test('production archive budgets and required heap', () => {
  assert.deepEqual(BUDGETS, {metadataBytes: 2**24, paxRecords: 2**21, sparseNumbers: 2**16, members: 2**17});
  assert.equal(HEAP_LIMIT_REQUIRED_MIB, 2048);
  assert.equal(probe(null, null, {oldSpace}).heap, HEAP_LIMIT_REQUIRED_MIB);
  assert.equal(Object.keys(counts).length, 22);
});
for (const [name, sizes] of Object.entries(counts)) test('archive budget ' + name, () => {
  const exceeded = Object.keys(BUDGETS).filter(key => sizes[key] > BUDGETS[key]);
  assert.equal(exceeded.length, name.endsWith('.above') ? 1 : 0);
  const options = {oldSpace, rss: exceeded.length ? 512 : 1024};
  checkManifest(file(name), !exceeded.length, options);
  const listing = probe('list', file(name), options);
  if (exceeded.length) assert.equal(listing.budget, exceeded[0]);
  else assert.equal(listing.members, sizes.members);
});
