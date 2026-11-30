// Test-only observation of a non-secret-bearing tool's actual argv, environment and fd 0.
import fs from 'node:fs';
const [file, ...argv] = process.argv.slice(2);
let stdin = null;
try { stdin = fs.readlinkSync('/proc/self/fd/0'); } catch { /* closed */ }
fs.appendFileSync(file, JSON.stringify({ argv, env: process.env, stdin }) + '\n');
