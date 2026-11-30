// Keep this unit fixture’s Git scratch in its private test directory.
// The loopback and local CLI e2e use real OS temp and account defaults, without these observations.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../../dist/kitchen-0.1.0.mjs';

const [accountHome, temp, gitLog, ...args] = process.argv.slice(2);
const info = os.userInfo();
os.userInfo = () => ({ ...info, homedir: accountHome });
const mkdtemp = fs.mkdtempSync;
fs.mkdtempSync = (prefix, ...args) => prefix === path.join(os.tmpdir(), 'kitchen-template-')
  ? mkdtemp(path.join(temp, path.basename(prefix)), ...args) : mkdtemp(prefix, ...args);
process.umask(0o022);
process.exitCode = await main(args, { newSeams: {
  git(argv) { fs.appendFileSync(gitLog, JSON.stringify(argv) + '\n'); return argv; },
} });
