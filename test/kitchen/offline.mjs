import { defaultBun } from '../../dist/kitchen/atomic.js';
import { join } from 'node:path';
export const offline = [
  defaultBun(),
  '--no-install',
  '--no-env-file',
  '--config=/dev/null',
  join(import.meta.dirname, 'no-ip.mjs'),
];
