import { DeployError, type Run, type RunOptions } from '../deploy.js';
import { guardVerb, sameWords } from './guard.js';

export interface RunPermit {
  guard: readonly string[];
  adapter?: { argv: readonly string[]; cwd: string };
  /** Recorded from the same validated locks the engine uses, indexed by their build cwd. */
  health?: ReadonlyMap<string, readonly string[]>;
}

export function admitRun(argv: readonly string[], options: RunOptions, permit: RunPermit):
  { kind: 'guard'; verb: string } | { kind: 'adapter' | 'health' } {
  if (options.adapter === true) {
    if (permit.adapter && options.cwd === permit.adapter.cwd && sameWords(argv, permit.adapter.argv)) return { kind: 'adapter' };
  } else {
    const verb = guardVerb(argv, permit.guard);
    if (verb !== undefined) return { kind: 'guard', verb };
    const health = options.cwd == null ? undefined : permit.health?.get(options.cwd);
    if (health && health.length && sameWords(argv, health)) return { kind: 'health' };
  }
  throw new DeployError('kitchen refused a child command outside the run boundary');
}

export function boundary(permit: RunPermit, run: Run, gate?: (verb: string, start: () => void) => void): Run {
  return (argv, options = {}) => {
    const call = admitRun(argv, options, permit);
    const invoke = () => run(argv, { ...options, stdin: 'ignore', env: { ...process.env } as Record<string, string> });
    if (gate && call.kind === 'guard') gate(call.verb, invoke);
    else invoke();
  };
}
