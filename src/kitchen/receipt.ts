import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { VERSION } from '../contract.js';
import { chosenBinding } from './decl.js';
import { KitchenError } from './errors.js';
import type { FetchFacts } from './fetch.js';
import { observationView } from './observation.js';
import { cliSkipReceipt, externalsReceipt, gitUsage, keepReceipt, privateLog, type Caller, type Context, type Outcome } from './ops.js';
import { profileOf } from './release.js';

export const CLI_CONTRACT = 'connectome.kitchen-cli/v1';

/** Failure shaping shared by standalone operations and the install lifecycle. */
export function operationFailure(error: unknown, op?: string, ctx?: Context, changes?: readonly string[]): Outcome {
  const known = error instanceof KitchenError;
  const externals = ctx && !(known && error.extra['externals'] !== undefined) ? { externals: externalsReceipt(ctx) } : {};
  if (!known && ctx && (op === 'prepare' || op === 'start'))
    privateLog(ctx)({ unexpected: String((error as Error)?.stack ?? error) });
  const effects = changes === undefined ? {} :
    { changed: changes.length > 0, ...(changes.length || op === 'fetch' ? { changes: [...changes] } : {}) };
  const skips = ctx && (op === 'plan' || op === 'prepare') ? cliSkipReceipt(ctx) : {};
  return known
    ? { core: { ...externals, ...error.extra, ...effects, ...skips, error_code: error.code, msg: error.detail }, status: error.status }
    : { core: { ...externals, ...effects, ...skips, error_code: 'E_FAILED', msg: 'kitchen failed unexpectedly' }, status: 1 };
}

export function receiptLine(op: string | null, declSha256: string | null, outcome: Outcome): string {
  return JSON.stringify({ contract: CLI_CONTRACT, op, core: outcome.core,
    meta: { kitchen: VERSION, node: process.version, ...(process.versions['bun'] !== undefined && { bun: process.versions['bun'] }), decl_sha256: declSha256, exit: outcome.status } }) + '\n';
}

export function annotateContext(ctx: Context, outcome: Outcome): void {
  Object.assign(outcome.core, gitUsage(ctx.decl), {
    binding: chosenBinding(ctx.decl.agent),
    profile: ctx.release?.policy.profile ?? profileOf(ctx.decl),
    template: ctx.template ? observationView(ctx.keep, ctx.template.pin, ctx.uid) : null,
    ...(ctx.release && { policy_sha256: ctx.release.sha256 }),
  });
}

export function writeAtomic(file: string, content: string): void {
  const temporary = path.join(path.dirname(file), '.' + path.basename(file) + '.' + randomBytes(16).toString('hex'));
  const fd = fs.openSync(temporary, 'wx', 0o600);
  try {
    try { fs.writeFileSync(fd, content); } finally { fs.closeSync(fd); }
    fs.renameSync(temporary, file);
  } finally {
    try { fs.rmSync(temporary, { force: true }); } catch { /* gone */ }
  }
}

export function fetchCheckpoint(caller: Caller, facts: FetchFacts): string {
  // A valid checkpoint at this number survives even a crash between publication and final confirmation.
  const line = receiptLine('fetch', caller.declSha256, { status: 1, core: { template: facts.template,
    changed: caller.changes.length > 0, changes: caller.changes,
    error_code: 'E_FETCH', msg: 'Git observation checkpoint; fetch confirmation not recorded' } });
  if (caller.scrubber.unsafe(line)) throw new KitchenError('E_RECEIPT', 'the observation checkpoint cannot be kept');
  try { return keepReceipt(caller, 'fetch', line); }
  catch { throw new KitchenError('E_RECEIPT', 'the observation checkpoint cannot be kept'); }
}
