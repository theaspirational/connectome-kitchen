#!/usr/bin/env node
/**
 * The kitchen CLI, slice 2p (docs/kitchen-cli.md):
 *
 *   kitchen new <name> --from <source> [--commit <commit>] [--out <absolute path>] [--human]
 *   kitchen install --from <source> [--commit <commit>] [--dir <directory>] [--tui] [--answers <file>] [--secrets-fd <n>] [--yes]
 *   kitchen install --decl <absolute agent.yaml> [--tui] [--answers <file>] [--secrets-fd <n>] [--yes]
 *   kitchen chat [--decl <absolute agent.yaml>] [--secrets-fd <n>]
 *   kitchen remote [--decl <absolute agent.yaml>]
 *   kitchen fetch|plan|prepare|verify|readback|remove --decl <absolute agent.yaml> [--receipt <absolute path>] [--human]
 *   kitchen verify --local --locator <absolute unit-locator>   (the unit's ExecStartPre=: no store, no engine)
 *   kitchen start [--secrets-fd <n>] --decl <absolute agent.yaml> [--receipt <absolute path>] [--human]
 *   kitchen update --decl <absolute agent.yaml> [--to <commit>] [--plan-only] [--interactive] [--answers <absolute file>] [--secrets-fd <n>] [--receipt <absolute path>] [--human]
 *   For bundle:<channel>, add --bundle <absolute file> to install, fetch or update. Pin --commit/--to explicitly.
 *   kitchen version
 *
 * stdout carries exactly one JSON line, the `connectome.kitchen-cli/v1` receipt; stderr carries nothing a caller may parse
 * (with --human, a short rendering). Exit status: 0 done, 1 refused or failed, 2 unusable invocation or declaration,
 * 3 a check ran and is not green. No environment defaults. Secrets never come through argv or the
 * declaration: use a private file or descriptor.
 */
import { main } from './kitchen/main.js';
import * as archive from './archive.js';
import * as inputs from './inputs.js';
import { linkLockModules } from './lock.js';
import { main as cook } from './cook.js';
import { GUARD_MODE, systemctlGuard } from './kitchen/guard.js';

// The bundle is also imported by the test drivers to exercise the existing library seams.
export { main };
export { canonical } from './pylike/pydump.js';
export { Deployment } from './deploy.js';
export { realHost } from './io/host.js';
export { parents } from './pylike/pathio.js';
export { httpsTransport } from './kitchen/download.js';

async function entry(argv: string[]): Promise<number> {
  if (argv[0] === GUARD_MODE) return systemctlGuard(argv.slice(1));
  // What the engine and adapter write without a mode must not depend on the caller's umask.
  process.umask(0o022);
  if (argv[0] === '--spec') {
    const [status, stderr] = cook(argv);
    if (stderr) process.stderr.write(stderr);
    return status;
  }
  return main(argv);
}

linkLockModules(inputs, archive);

if (import.meta.main) {
  const status = await entry(process.argv.slice(2));
  process.exitCode = status;
  // Bun keeps the process alive while the interview's closed terminal stream still has a read pending (a terminal
  // question answered before the stream was closed). On Bun, end once stdout and stderr have taken every write.
  if (process.versions['bun'] !== undefined) {
    await Promise.all([process.stdout, process.stderr].map(stream => new Promise<void>(resolve => { stream.write('', () => resolve()); })));
    process.exit(status);
  }
}
