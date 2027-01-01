import fs from 'node:fs';
import path from 'node:path';
import { isatty } from 'node:tty';
import { boundedSecretBytes, openSecretFile, SecretReadError } from '../io/secret-files.js';
import { confidential, environmentValues, SECRET_LIMIT, SecretValueError, usableValues } from '../io/secret-environment.js';
import type { KitchenSecretsPolicy, ValueRules } from '../io/secret-environment.js';
import { MAC } from '../io/platform.js';
import { credential_shaped } from '../lock.js';
import { parseJson } from './yaml.js';
import { KitchenError } from './errors.js';

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
type Reason = 'mode' | 'not_json' | 'names' | 'value' | 'size' | 'terminal' | 'descriptor' | 'route';

class SecretError extends Error {
  constructor(readonly reason: Reason) { super(reason); }
}

const reasonOf = (error: unknown, fallback: Reason) =>
  error instanceof SecretError || error instanceof SecretReadError || error instanceof SecretValueError ? error.reason : fallback;

/** One scrubber per invocation; stores raw and serialized spellings, not field names. */
export class SecretScrubber {
  private readonly spellings = new Set<string>();
  register = (value: string): void => {
    if (Buffer.byteLength(value) < 8) return; // shorter strings cannot be bound as secrets
    this.spellings.add(value);
    this.spellings.add(JSON.stringify(value).slice(1, -1));
  };
  unsafe(text: string): boolean {
    return credential_shaped(text) || [...this.spellings].some(value => text.includes(value));
  }
}

function jsonMap(bytes: Buffer, policy: KitchenSecretsPolicy): Map<string, unknown> {
  try {
    const value = parseJson(utf8.decode(bytes));
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    const values = new Map(Object.entries(value));
    for (const [name, entry] of values) if (typeof entry === 'string' && confidential(name, entry)) policy.register(entry);
    return values;
  } catch { throw new SecretError('not_json'); }
}

export function readSecretDescriptor(fd: number, policy: KitchenSecretsPolicy): Map<string, unknown> {
  // Stdout and stderr are receipt sinks, not input descriptors.
  if (!Number.isSafeInteger(fd) || fd < 0 || fd === 1 || fd === 2 || fd > 0x7fffffff)
    throw new KitchenError('E_SECRETS', 'descriptor');
  let accepted = false;
  try {
    if (isatty(fd)) throw new SecretError('terminal');
    const info = fs.fstatSync(fd, { bigint: true });
    if (!info.isFIFO() && !info.isSocket() && !info.isFile()) throw new SecretError('descriptor');
    // libuv can allocate its own read/write pipe at an otherwise closed fd number
    // and marks inherited descriptors CLOEXEC too. A pipe with a writer in this
    // process (including libuv's) cannot reach EOF while we wait synchronously.
    // macOS names no descriptor's access mode, so a pipe there cannot be shown to have an outside writer.
    if (info.isFIFO() && MAC) throw new SecretError('descriptor');
    if (info.isFIFO()) {
      for (const peer of fs.readdirSync('/proc/self/fd')) {
        try {
          // A named FIFO can be opened through different hard links.
          const other = fs.fstatSync(Number(peer), { bigint: true });
          if (info.dev !== other.dev || info.ino !== other.ino) continue;
          const flags = /^flags:\s*([0-7]+)$/mu.exec(fs.readFileSync('/proc/self/fdinfo/' + peer, 'utf8'));
          if (!flags || (Number.parseInt(flags[1]!, 8) & 3) !== 0) throw new SecretError('descriptor');
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          // The directory scan can see its own descriptor, closed by the time we stat it.
          if (code !== 'ENOENT' && code !== 'EBADF') throw error;
        }
      }
    }
    accepted = true;
    return jsonMap(boundedSecretBytes(fd, SECRET_LIMIT), policy);
  } catch (error) {
    throw new KitchenError('E_SECRETS', reasonOf(error, 'descriptor'));
  } finally {
    if (accepted) try { fs.closeSync(fd); } catch { /* already closed */ }
  }
}

export type ValidSecretFile = { values: 'file' | 'descriptor_required' | 'none'; map: Map<string, string> };
export type SecretFile = ValidSecretFile | { values: 'invalid'; reason: Reason };

function openKitchenSecrets(file: string, uid: number, policy: KitchenSecretsPolicy): Map<string, unknown> {
  const parent = fs.lstatSync(path.dirname(file));
  if (!parent.isDirectory() || parent.uid !== uid || (parent.mode & 0o7777) !== 0o700 ||
      fs.realpathSync(path.dirname(file)) !== path.dirname(file)) throw new SecretError('mode');
  const opened = openSecretFile(file, uid, 0o600, SECRET_LIMIT);
  if (!opened) throw new SecretError('mode');
  return jsonMap(opened.bytes, policy);
}

export function readKitchenSecrets(file: string, uid: number, names: readonly string[], policy: KitchenSecretsPolicy,
  multiline: readonly string[] = [], rules: ValueRules = new Map()): SecretFile {
  try {
    const values = openKitchenSecrets(file, uid, policy);
    if (values.size === 0) return { values: names.length ? 'descriptor_required' : 'none', map: new Map() };
    return { values: 'file', map: usableValues(values, names, policy, multiline, rules) };
  } catch (error) { return { values: 'invalid', reason: reasonOf(error, 'mode') }; }
}

/** What a private file holds under any names: what a change of the settings can keep of it, and what it leaves out. */
export function storedSecrets(file: string, uid: number, policy: KitchenSecretsPolicy): Map<string, unknown> {
  try { return openKitchenSecrets(file, uid, policy); }
  catch (error) { throw new KitchenError('E_SECRETS', reasonOf(error, 'mode')); }
}

/** What the build that runs was given under the names of `files` (each secret with its file) and `direct`; empty where it cannot be read. */
export function deployedSecrets(root: string, uid: number, direct: readonly string[], files: readonly { secret: string; env: string }[]): Map<string, unknown> {
  const found = new Map<string, unknown>();
  const read = (...rest: string[]) => {
    try { return openSecretFile(path.join(fs.realpathSync(path.join(root, 'current')), ...rest), uid, 0o600, SECRET_LIMIT)?.bytes ?? null; } catch { return null; }
  };
  for (const { secret, env } of files) { const bytes = read('secret-files', env); if (bytes) found.set(secret, bytes.toString('utf8')); }
  try { for (const [name, value] of environmentValues(read('secrets.env') ?? Buffer.alloc(0))) if (direct.includes(name)) found.set(name, value); } catch { /* not UTF-8 */ }
  return found;
}

export function activationSecrets(file: SecretFile, descriptor: ReadonlyMap<string, unknown> | undefined,
  names: readonly string[], policy: KitchenSecretsPolicy, multiline: readonly string[] = [], rules: ValueRules = new Map()): ValidSecretFile {
  if (file.values === 'invalid') throw new KitchenError('E_SECRETS', file.reason);
  if (descriptor === undefined && file.values !== 'descriptor_required') return file;
  if (descriptor === undefined || file.values !== 'descriptor_required') throw new KitchenError('E_SECRETS', 'names');
  try { return { ...file, map: usableValues(descriptor, names, policy, multiline, rules) }; }
  catch (error) { throw new KitchenError('E_SECRETS', reasonOf(error, 'value')); }
}
