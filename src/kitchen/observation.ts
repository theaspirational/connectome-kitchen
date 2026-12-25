import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { TemplateReference } from './decl.js';
import { KitchenError } from './errors.js';
import { sha256 } from './recipe.js';
import { openedBytes } from './release.js';
import { renameNoReplace, requireAncestors } from './state.js';
import { realHost } from '../io/host.js';
import { parseJson } from './yaml.js';
import type { Blob } from './template-git.js';

const LIMIT = 2 << 20;
type RecordBody = TemplateReference & { blobs: Pick<Blob, 'path' | 'oid'>[] };
export interface Observation extends RecordBody { receipt: number; }
const recordPath = (keep: string, pin: TemplateReference) =>
  path.join(keep, 'observed', sha256(pin.source) + '-' + pin.commit + '-' + pin.sha256 + '.json');
const conflict = () => new KitchenError('E_INPUT_STORE', 'the existing template observation is not usable or differs');
const equalPin = (a: TemplateReference, b: TemplateReference) => a.source === b.source && a.commit === b.commit && a.sha256 === b.sha256;

function read(keep: string, pin: TemplateReference, uid: number): Observation | null {
  const file = recordPath(keep, pin);
  requireAncestors(file, uid, realHost);
  try {
    for (const dir of [keep, path.dirname(file)]) {
      const info = fs.lstatSync(dir);
      if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o7777) !== 0o700) throw conflict();
    }
    const value = parseJson(new TextDecoder('utf-8', { fatal: true }).decode(openedBytes(file, uid, 0o400, LIMIT))) as unknown as Observation;
    if (!value || Object.keys(value).length !== 5 || !equalPin(value, pin) || !Number.isSafeInteger(value.receipt) || value.receipt < 1 ||
      !Array.isArray(value.blobs) || !value.blobs.some(blob => blob?.path === 'template.yaml') ||
      !value.blobs.every((blob, i) => blob && Object.keys(blob).length === 2 &&
        /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}(?:\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}){0,7}$/u.test(blob.path) &&
        typeof blob.path === 'string' && typeof blob.oid === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(blob.oid) && blob.oid.length === pin.commit.length &&
        (i === 0 || value.blobs[i - 1]!.path < blob.path))) throw conflict();
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw conflict();
  }
}

export function observationView(keep: string, pin: TemplateReference, uid: number, bytes_verified = true) {
  let observed: Observation | null = null;
  try { observed = read(keep, pin, uid); } catch { /* provenance is not a gate for an offline op */ }
  return { ...pin, bytes_verified, commit_observed: observed ? 'fetch receipt ' + observed.receipt : 'not observed' };
}

export function observationBody(pin: TemplateReference, blobs: Iterable<Blob>): RecordBody {
  return { ...pin, blobs: [...blobs].map(({ path, oid }) => ({ path, oid })).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0) };
}

export function existingObservation(keep: string, body: RecordBody, uid: number): Observation | null {
  try {
    const found = read(keep, body, uid);
    if (!found) return null;
    // The answers decide which files of the template are read (a connector's, once it is on), so a later fetch may read
    // others. The same file at the same commit is the same; the fetch receipts name each one read.
    const oids = new Map(found.blobs.map(blob => [blob.path, blob.oid]));
    if (body.blobs.some(blob => oids.has(blob.path) && oids.get(blob.path) !== blob.oid)) throw conflict();
    return found;
  } catch { throw conflict(); }
}

export function publishObservation(keep: string, body: RecordBody, receipt: number, uid: number, bun: string, note: (file: string) => void) {
  const file = recordPath(keep, body), directory = path.dirname(file);
  try { fs.mkdirSync(directory, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  const found = existingObservation(keep, body, uid);
  if (found) return { receipt: found.receipt, reobserved: true };
  const temporary = path.join(directory, '.' + randomBytes(16).toString('hex'));
  // Exclusive creation, then atomic no-replace publication: a crash cannot leave a truncated record at its final name.
  const fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o400);
  try {
    fs.writeFileSync(fd, JSON.stringify({ ...body, receipt }) + '\n');
    fs.fsyncSync(fd);
    if (renameNoReplace(bun, temporary, file) === 'renamed') {
      note(file);
      const dir = fs.openSync(directory, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
      try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
      return { receipt, reobserved: false };
    }
    const winner = existingObservation(keep, body, uid);
    if (!winner) throw conflict();
    return { receipt: winner.receipt, reobserved: true };
  } finally {
    fs.closeSync(fd);
    try { fs.unlinkSync(temporary); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
}
