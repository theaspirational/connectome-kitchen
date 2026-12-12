import test from 'node:test';
import assert from 'node:assert/strict';
import {checkManifest, fixtures, probe} from './archives.mjs';

const {file} = fixtures('large');
const limit = 2**28;
test('4 GiB archive is read within 256 MiB and a damaged CRC is refused', () => {
  checkManifest(file('large.valid'), true, {rss: 256});
  checkManifest(file('large.crc-trailer'), false, {rss: 256});
});
for (const kind of ['longname', 'pax']) {
  test(kind + ' at the block limit requires a larger metadata budget', () => {
    const input = file('metadata.' + kind + '.at-limit');
    checkManifest(input, false, {rss: 256});
    assert.equal(probe('list', input, {rss: 256}).budget, 'metadataBytes');
    assert.equal(probe('list', input, {raised: limit, rss: 2048}).members, 2);
  });
  test(kind + ' one byte over the block limit is refused before allocation', () => {
    const input = file('metadata.' + kind + '.above-limit');
    checkManifest(input, false, {rss: 256});
    for (const raised of [undefined, limit]) {
      assert.equal(probe('list', input, {raised, rss: 256}).error, 'tar metadata block above ' + limit + ' bytes');
    }
  });
}
test('truncated oversized metadata is rejected', () => {
  checkManifest(file('metadata.longname.above-limit.cut'), false, {rss: 256});
});
