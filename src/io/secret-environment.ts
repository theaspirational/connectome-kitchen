import fs from 'node:fs';
import path from 'node:path';
import { openSecretFile, SecretReadError } from './secret-files.js';

export const SECRET_LIMIT = 64 << 10;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export class SecretValueError extends Error {
  constructor(readonly reason: 'names' | 'value' | 'not_json' | 'size' | 'route') { super(reason); }
}

/**
 * Kitchen policy, per name: whether a usable value is one its consumer on the declared route would use as bound
 * (kitchen/decl.ts `secretValueRules`). A value it would not is refused as `route`, which names no value.
 */
export type ValueRules = ReadonlyMap<string, (value: string) => boolean>;

/** Opt-in kitchen policy. The engine's unopted callers keep their existing value semantics. */
export interface KitchenSecretsPolicy {
  register(value: string): void;
}

/**
 * Exactly `names`, each a usable value. A name in `multiline` (one the engine writes to a private file, never to the
 * unit environment) may also hold line feeds. A name in `rules` must pass its rule.
 */
export function usableValues(values: ReadonlyMap<string, unknown>, names: readonly string[], policy: KitchenSecretsPolicy,
  multiline: readonly string[] = [], rules: ValueRules = new Map()): Map<string, string> {
  for (const value of values.values()) if (typeof value === 'string') policy.register(value);
  if (values.size !== names.length || names.some(name => !values.has(name))) throw new SecretValueError('names');
  for (const [name, value] of values) {
    if (typeof value !== 'string' || !value.isWellFormed() || (multiline.includes(name) ? /[\u0000\r]/u : /[\u0000\r\n]/u).test(value) ||
        Buffer.byteLength(value) < 8 || Buffer.byteLength(value) > 8192) throw new SecretValueError('value');
  }
  for (const [name, value] of values) if (rules.get(name)?.(value as string) === false) throw new SecretValueError('route');
  return new Map(values as ReadonlyMap<string, string>);
}

/**
 * Parse only the engine's emitted NAME="value" format; not a shell or general systemd parser. `names` hold secret
 * values; `paths` maps each of the engine's secret-file names to the exact path of its file, the only value it may hold
 * (not secret, and so not registered).
 */
export function checkSecretEnvironment(bytes: Buffer, names: readonly string[], policy: KitchenSecretsPolicy,
  paths: ReadonlyMap<string, string> = new Map(), rules: ValueRules = new Map()): void {
  if (bytes.length > SECRET_LIMIT) throw new SecretValueError('size');
  const lines = utf8.decode(bytes).split('\n'), values = new Map<string, string>(), files = new Map<string, string>();
  if (lines.pop() !== '') throw new SecretValueError('not_json');
  let valid = true;
  for (const line of lines) {
    const match = /^([A-Z_][A-Z0-9_]*)="((?:[^"\\\u0000\r]|\\["\\])*)"$/u.exec(line);
    if (!match) { valid = false; continue; }
    const value = match[2]!.replace(/\\(["\\])/gu, '$1');
    if (values.has(match[1]!) || files.has(match[1]!)) valid = false;
    if (paths.has(match[1]!)) { files.set(match[1]!, value); continue; }
    policy.register(value);
    values.set(match[1]!, value);
  }
  if (!valid) throw new SecretValueError('not_json');
  if (files.size !== paths.size || [...files].some(([name, value]) => paths.get(name) !== value)) throw new SecretValueError('names');
  usableValues(values, names, policy, [], rules);
}

/** The direct values in the engine's own environment file, for a caller that checks each of them. */
export const environmentValues = (bytes: Buffer): Map<string, string> => new Map([...utf8.decode(bytes).matchAll(/^([A-Z_][A-Z0-9_]*)="((?:[^"\\\u0000\r\n]|\\["\\])*)"$/gmu)]
  .map(([, name, value]) => [name!, value!.replace(/\\(["\\])/gu, '$1')]));

/** The strict installed environment reader for both activation and local checking. */
export function readSecretEnvironment(file: string, uid: number, names: readonly string[], policy: KitchenSecretsPolicy,
  paths: ReadonlyMap<string, string> = new Map(), rules: ValueRules = new Map()) {
  const dir = fs.lstatSync(path.dirname(file));
  if (!dir.isDirectory() || dir.uid !== uid || (dir.mode & 0o7777) !== 0o700)
    throw new SecretReadError('mode');
  const opened = openSecretFile(file, uid, 0o600, SECRET_LIMIT);
  if (opened !== null) checkSecretEnvironment(opened.bytes, names, policy, paths, rules);
  return opened;
}
