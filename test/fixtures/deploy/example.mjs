// The merged public example formerly read by four suites from the migration reference.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
export const fixtures = fileURLToPath(new URL('.', import.meta.url));
export const example = JSON.parse(fs.readFileSync(new URL('example.json', import.meta.url), 'utf8'));
example.python = execFileSync('python3', ['-I', '-S', '-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).trim();
