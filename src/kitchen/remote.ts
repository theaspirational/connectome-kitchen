import { offerBackup, rejoinBackup } from './backup.js';
import fs from 'node:fs';
import { realHost } from '../io/host.js';
import { repository } from '../lock.js';
import { KitchenError } from './errors.js';
import { lockKitchen, type Context, type Outcome } from './ops.js';
import type { KitchenUI } from './prompt.js';
import { memories } from './session-memory.js';
import { git, inUse, stateChecks, stateTargets } from './state.js';

const GITHUB = 'github.com';
const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";

/** Adding origin alone is local. Scheduling a push requires separate consent. */
export function remoteAddress(text: string): string | null {
  const clean = text.trim();
  const url = /^[a-zA-Z0-9][a-zA-Z0-9-]*\/[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/u.test(clean)
    ? 'git@' + GITHUB + ':' + clean.replace(/\.git$/u, '') + '.git'
    : clean;
  if (url.length > 1024 || /[^!-~]|[%?#\\]/u.test(url)) return null;
  if (!/^(?:(?:https|ssh):\/\/(?:[\w.-]+@)?[\w.-]+(?::\d+)?\/|[\w.-]+@[\w.-]+:)[\w.-]+(?:\/[\w.-]+)+$/u.test(url))
    return null;
  if (url.split(/[/:]/u).some((p) => p === '.' || p === '..') || !repository(url)) return null;
  return url;
}

export async function remote(ctx: Context, ui: KitchenUI, key?: string): Promise<Outcome> {
  const gitTargets = stateTargets(ctx.decl).filter((t) => t.kind === 'git');
  const q = ui.interview;
  if (!q) throw new KitchenError('E_CONTRACT', 'remote needs an interactive terminal');
  if (!gitTargets.length) throw new KitchenError('E_DECL', 'no Git state in this declaration');
  if (!key && gitTargets.length > 1) {
    key =
      (await q.select(
        'Git state to back up',
        gitTargets.map((t) => t.key),
      )) ?? undefined;
    if (!key) throw new KitchenError('E_ABORTED', 'no Git state selected');
  }
  const target = key ? gitTargets.find((t) => t.key === key) : gitTargets[0];
  if (!target) throw new KitchenError('E_DECL', 'select a declared Git state');
  // The memory of the conversation in use. An older conversation's keeps the backup it has.
  const resource = target.key, path = inUse(ctx.decl, target);
  const run = (...args: string[]) => git(ctx.decl.tools.git, ['-C', path, ...args]);
  const result = (status: string): Outcome => ({
    status: 0,
    core: { resource, path, origin: status, changed: status === 'added' },
  });
  function available() {
    const rows = stateChecks(ctx.decl, ctx.uid, ctx.host ?? realHost).filter((row) =>
      row.name.startsWith('state.' + resource + '.'),
    );
    if (!rows.length || rows.some((row) => !row.ok))
      throw new KitchenError('E_STATE_CHECK', 'run prepare and verify this Git state first');
    const names = run('remote');
    if (names.status !== 0) throw new KitchenError('E_STATE_CHECK', 'cannot read Git remotes');
    if (names.stdout.split('\n').includes('origin')) {
      ui.note('An origin already exists. Its address is unchanged.');
      return false;
    }
    return true;
  }
  ui.section('Optional Git backup');
  ui.note('Local repository: ' + path);
  for (const line of rejoinBackup(ctx.decl, path)) ui.note(line);
  if (!available()) {
    const outcome = result('existing');
    const urls = run('remote', 'get-url', '--push', '--all', 'origin');
    const url = remoteAddress(urls.stdout.trim());
    const safe = urls.status === 0 && url && !ctx.scrubber.unsafe(url);
    outcome.core.backup = await offerBackup(ctx, ui, path, safe ? url : undefined);
    outcome.core.changed = ['scheduled', 'disabled'].includes(String(outcome.core.backup));
    return outcome;
  }
  const existing = await offerBackup(ctx, ui, path);
  if (existing === 'disabled' || existing === 'unchanged')
    return { status: 0, core: { resource, path, changed: existing === 'disabled', backup: existing } };
  ui.note('Create an empty private repository first. Paste its SSH or HTTPS URL without credentials.');
  ui.note('GitHub shortcut: owner/repo uses SSH. Enter skips this step. Adding an address alone sends nothing.');
  for (;;) {
    const input = (await q.text('Private repository'))?.trim();
    if (!input) return result('skipped');
    const url = remoteAddress(input);
    if (!url || ctx.scrubber.unsafe(url)) {
      ui.failure('Use owner/repo or a repository URL without a password, token or query.');
      continue;
    }
    const taken = memories(ctx.decl, target.path).find((other) => other !== path && git(ctx.decl.tools.git,
      ['-C', other, 'config', '--local', '--fixed-value', '--get', 'remote.origin.url', url]).status === 0);
    if (taken) {
      ui.failure('That repository is the backup of another memory of this agent, ' + taken + '. This one needs a repository of its own.');
      continue;
    }
    const fd = lockKitchen(ctx, true);
    try {
      if (!available()) return result('existing');
      if (run('remote', 'add', 'origin', url).status !== 0)
        throw new KitchenError('E_STATE_CHECK', 'Git could not add origin. Check git remote before retrying.');
      ctx.changes.push('added origin to state.' + resource);
      ui.success('Origin added locally. No files sent.');
      ui.note('After checking the destination is private, send the full committed history with:');
      ui.note('git -C ' + quote(path) + " push -u origin main 'refs/heads/memory-*:refs/heads/memory-*'");
    } finally {
      fs.closeSync(fd);
    }
    const outcome = result('added');
    outcome.core.backup = await offerBackup(ctx, ui, path, url);
    return outcome;
  }
}
