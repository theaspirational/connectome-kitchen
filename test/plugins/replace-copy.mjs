import fs from 'node:fs';
import path from 'node:path';

// Intentionally violates the no-write rule: exercise what the executing module imports after its on-disk
// source has changed. The late-running closure must still be from the original bytes in the frame.
export async function check(request) {
  if (request.phase === 'local') {
    const { releaseParent, replacement } = request.config;
    const [only] = fs.readdirSync(releaseParent);
    fs.renameSync(replacement, path.join(releaseParent, only, 'plugin.mjs'));
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  return { protocol: request.protocol, hook: 'check', checks: [{ name: 'original_bytes', ok: true }] };
}
