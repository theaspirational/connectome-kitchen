// Run exactly one reader operation in a fresh process for an independent peak RSS.
import fs from 'node:fs';
import v8 from 'node:v8';
import {createHash} from 'node:crypto';
import {archive_manifest, ArchiveError} from '../../dist/archive.js';
import * as tar from '../../dist/pylike/tarfile.js';

const [operation, file, raised] = process.argv.slice(2);
const result = {heap: v8.getHeapStatistics().heap_size_limit / 2**20};
if (file) {
  const data = fs.readFileSync(file);
  try {
    if (operation === 'manifest') {
      const entry = new Map(Object.entries({
        name: 'example-package', archive: file, version: '1.0.0', kind: 'artifact',
        sha256: createHash('sha256').update(data).digest('hex'),
      }));
      result.manifest = Object.fromEntries(archive_manifest(entry));
    } else {
      const options = raised ? {budgets: {metadataBytes: Number(raised)}} : {};
      result.members = tar.gzipMembers(data, options).length;
    }
  } catch (error) {
    if (!(error instanceof ArchiveError || error instanceof tar.MetadataBudget || error.pyName === 'OSError')) throw error;
    result.error = error.message;
    if (error instanceof tar.MetadataBudget) result.budget = error.budget;
  }
}
result.rss = process.resourceUsage().maxRSS / 1024;
console.log(JSON.stringify(result));
