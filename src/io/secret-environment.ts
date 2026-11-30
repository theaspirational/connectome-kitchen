import fs from 'node:fs';
import path from 'node:path';
import { openSecretFile, SecretReadError } from './secret-files.js';

export const SECRET_LIMIT = 64 << 10;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export class SecretValueError extends Error {
  constructor(readonly reason: 'names' | 'value' | 'not_json' | 'size') { super(reason); }
}

/** Opt-in kitchen policy. The engine's unopted callers keep their existing value semantics. */
export interface KitchenSecretsPolicy {
  register(value: string): void;
}

export function usableValues(values: ReadonlyMap<string, unknown>, names: readonly string[], policy: KitchenSecretsPolicy): Map<string, string> {
  for (const value of values.values()) if (typeof value === 'string') policy.register(value);
  if (values.size !== names.length || names.some(name => !values.has(name))) throw new SecretValueError('names');
  for (const value of values.values()) {
    if (typeof value !== 'string' || !value.isWellFormed() || /[\u0000\r\n]/u.test(value) ||
        Buffer.byteLength(value) < 8 || Buffer.byteLength(value) > 8192) throw new SecretValueError('value');
  }
  return new Map(values as ReadonlyMap<string, string>);
}

/** Parse only the engine's emitted NAME="value" format; not a shell or general systemd parser. */
export function checkSecretEnvironment(bytes: Buffer, names: readonly string[], policy: KitchenSecretsPolicy): void {
  if (bytes.length > SECRET_LIMIT) throw new SecretValueError('size');
  const lines = utf8.decode(bytes).split('\n'), values = new Map<string, string>();
  if (lines.pop() !== '') throw new SecretValueError('not_json');
  let valid = true;
  for (const line of lines) {
    const match = /^([A-Z_][A-Z0-9_]*)="((?:[^"\\\u0000\r]|\\["\\])*)"$/u.exec(line);
    if (!match) { valid = false; continue; }
    const value = match[2]!.replace(/\\(["\\])/gu, '$1');
    policy.register(value);
    if (values.has(match[1]!)) valid = false;
    values.set(match[1]!, value);
  }
  if (!valid) throw new SecretValueError('not_json');
  usableValues(values, names, policy);
}

/** The strict installed environment reader for both activation and local checking. */
export function readSecretEnvironment(file: string, uid: number, names: readonly string[], policy: KitchenSecretsPolicy) {
  const dir = fs.lstatSync(path.dirname(file));
  if (!dir.isDirectory() || dir.uid !== uid || (dir.mode & 0o7777) !== 0o700)
    throw new SecretReadError('mode');
  const opened = openSecretFile(file, uid, 0o600, SECRET_LIMIT);
  if (opened !== null) checkSecretEnvironment(opened.bytes, names, policy);
  return opened;
}
