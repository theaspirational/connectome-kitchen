// The merged public example formerly read by four suites from the migration reference.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
export const fixtures = fileURLToPath(new URL('.', import.meta.url));
export const example = JSON.parse(fs.readFileSync(new URL('example.json', import.meta.url), 'utf8'));
