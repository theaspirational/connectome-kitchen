/**
 * `connectome code`: what an agent wants to change in the program that runs it (`modules.ownCode` of its recipe), the person's
 * yes to it, and the way back to the program as released. The Host does all of it in `<root>/own-code` (its src/own-code/);
 * this runs its `cli.ts` from the released program that the agent was last started with, and asks.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isPackedHost } from './decl.js';
import { KitchenError } from './errors.js';
import { bunOf, current, keptSecrets, PACKAGE, recipeOf, rootOf, workOf } from './host-agent.js';
import { above } from './newest.js';
import { hostBun } from './prebuilt.js';
import type { Context, Outcome } from './ops.js';
import { terminalInputUnavailable, type KitchenUI } from './prompt.js';
import { isObj, type Obj } from './recipe.js';
import { storedSecrets } from './secrets.js';
import { agentCommand, typed } from './typed.js';
import { parseJson } from './yaml.js';

interface Change { changed: string[]; diff: string }
/** What `cli.ts show` prints. */
interface Shown {
  running: 'release' | { build: string; why: string; kept: boolean } & Change;
  waiting: { build: string; at: string; why: string; problem: string | null } & Change | null;
  /** It has the yes, and the agent is about to restart into it. */
  starting: string | null;
  last: { build: string; at: string; why: string } | null;
}
interface Returned { how: 'released already' | 'went back' | 'at the next start'; dropped: string | null }
export interface CodeSeams { above?: () => readonly string[]; cli?: (argv: readonly string[]) => { status: number | null; stdout: string | null; stderr: string | null } }

const folderOf = (root: string): string => path.join(root, 'own-code');

/** The build that the agent runs, or ran last: where it may change its program, that is `<build>/app`. Null where it may not. */
function releasedBuild(root: string): string | null {
  let build: string;
  try { build = fs.readlinkSync(path.join(root, 'current')); }
  catch { // stopped
    try { build = path.dirname(fs.readFileSync(path.join(folderOf(root), 'releases/release/host'), 'utf8').trim()); } catch { return null; }
  }
  try { return path.dirname(build) === path.join(root, 'builds') && /^[0-9a-f]{64}$/u.test(path.basename(build)) && fs.readFileSync(path.join(build, 'run.sh'), 'utf8').includes("/app/src/own-code/start.ts' on '") ? build : null; } catch { return null; }
}

/** The agent's own build that runs in place of the installed program, for what reports on the agent. */
export function ownBuild(root: string): string | null {
  if (releasedBuild(root) === null) return null;
  try { return /\/(own-[0-9a-f]{16})$/u.exec(fs.readlinkSync(path.join(folderOf(root), 'current')))?.[1] ?? null; } catch { return null; }
}

/** The same for an agent whose Host looks after itself (src/kitchen/packed-host.ts): the release that it runs, or that its own build was made from. */
function packedCli(ctx: Context): CodeSeams['cli'] {
  const work = workOf(ctx.decl), release = current(work), folder = path.join(rootOf(work), 'own-code');
  if (release === null || !fs.existsSync(path.join(folder, 'install.json'))) return undefined;
  const { modules } = parseJson(fs.readFileSync(recipeOf(work, release), 'utf8'), { numbers: 'finite' }) as Obj;
  if (!isObj(modules) || !isObj(modules.ownCode) || modules.ownCode.on !== true) return undefined;
  return runCli(bunOf(ctx), path.join(rootOf(work), 'releases', release, PACKAGE), folder);
}
const runCli = (bun: string, app: string, folder: string): CodeSeams['cli'] => argv => spawnSync(bun, ['--no-install', '--no-env-file', '--config=/dev/null', path.join(app, 'src/own-code/cli.ts'), folder, ...argv],
  { cwd: '/', encoding: 'utf8', maxBuffer: 64 << 20, timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: '/usr/bin:/bin', LC_ALL: 'C.UTF-8' } });

/** The Host's command, from the released program. */
function hostCli(ctx: Context): CodeSeams['cli'] {
  const { decl } = ctx;
  if (isPackedHost(decl.pins.host)) return packedCli(ctx);
  const build = releasedBuild(decl.paths.root);
  if (build === null || !fs.existsSync(path.join(folderOf(decl.paths.root), 'install.json'))) return undefined;
  return runCli(hostBun(decl, build), path.join(build, 'app'), folderOf(decl.paths.root));
}

const LET = 'Let it run', LATER = 'Not now', NO = 'No, take it out';

export async function ownCode(ctx: Context, file: string, back: boolean, ui: KitchenUI, seams: CodeSeams = {}): Promise<Outcome> {
  const { decl, scrubber, uid } = ctx, { root } = decl.paths, packed = isPackedHost(decl.pins.host);
  if ((seams.above ?? above)().some(args => ['/builds/', '/current/', '/own-code/'].some(part => args.includes(root + part)) || (packed && args.includes(rootOf(workOf(decl)) + '/'))))
    throw new KitchenError('E_CONTRACT', 'this runs inside the agent, and only the person decides about its program. Nothing was changed. The person runs it in a terminal of their own');
  const cli = seams.cli ?? hostCli(ctx);
  if (!cli) throw new KitchenError('E_CONTRACT', decl.launch === 'tui' ? 'an agent that runs only while its chat is open cannot change its own program. It runs the program as released'
    : 'this agent may not change its own program, or was not started since that was turned on. It runs the program as released. To turn it on, run the install command again and go through the questions');
  const run = (...argv: string[]): string => {
    const done = cli(argv);
    if (done.status !== 0) throw new KitchenError('E_FAILED', (done.stderr ?? '').trim().split('\n').at(-1)!.slice(0, 500) || 'the Host gave no answer about the agent\'s own code');
    return done.stdout ?? '';
  };
  const undo = '  ' + typed(agentCommand('code', file) + ' back');
  if (back) {
    const { how, dropped } = JSON.parse(run('back')) as Returned;
    return { status: 0, core: { own_code: { running: 'release' }, changed: how !== 'released already' || dropped !== null, msg: (how === 'released already' ? 'the agent runs the program as released'
      : how === 'went back' ? 'the agent restarts on the program as released. Its conversation and memory stay, and its change stays in its copy of the code'
        : 'the agent does not run now. Its next start is on the program as released') + (dropped === null ? '' : '. The change that waited for your answer, or for a restart, is taken out') } };
  }
  const { running, waiting, starting, last } = JSON.parse(run('show')) as Shown;
  // The agent's words and lines are for the screen alone: nothing may drop or rewrite them, but for the agent's keys.
  const own_code = { running: running === 'release' ? 'release' : running.build, waiting: waiting && { build: waiting.build, at: waiting.at, runs: waiting.problem === null }, starting, last: last && { build: last.build, at: last.at } };
  let keys: string[] = [];
  try { keys = [...(packed ? keptSecrets(decl) : storedSecrets(decl.paths.secrets_file, uid, scrubber)).values()].filter((each): each is string => typeof each === 'string' && each.length >= 8); } catch { /* no keys of its own */ }
  const says = (text: string): void => (ui.verbatim ?? ui.plain).call(ui, keys.reduce((shown, key) => shown.replaceAll(key, '[one of its keys]'), text));
  const changes = ({ changed, diff }: Change): void => {
    ui.note('What it changes, in ' + changed.length + (changed.length === 1 ? ' file' : ' files') + ' (- as released, + its own):');
    says(diff);
  };
  ui.section('The program of the agent');
  if (running === 'release') ui.note('It runs the program as released.');
  else {
    ui.note('It runs its own build ' + running.build + (running.kept ? '' : ', which it is trying out') + '. In its words, that is for:');
    says(running.why);
    if (!waiting && running.diff) changes(running);
    ui.note('To return to the program as released, at any time:');
    ui.plain(undo);
  }
  if (last && (running === 'release' || running.build !== last.build)) {
    ui.note('Its build ' + last.build + ' does not run:');
    says(last.why);
  }
  if (starting) {
    ui.note('Its build ' + starting + ' has a yes. The agent restarts into it at its next quiet moment, or says why not. To stop that:');
    ui.plain(undo);
  }
  if (!waiting) {
    ui.success('Nothing waits for you');
    return { status: 0, core: { own_code, changed: false } };
  }
  ui.section('A change that it wants to make');
  ui.note('In its words:');
  says(waiting.why);
  if (waiting.problem !== null) {
    ui.failure('This build cannot run any more: ' + waiting.problem);
    return { status: 0, core: { own_code, changed: false } };
  }
  changes(waiting);
  (ui.warning ?? ui.note).call(ui, 'Its own program runs with everything that the agent has: its keys, its memory, and your files and commands where it may use them. Say yes only to a change that you understand.');
  if (ui.inputUnavailable) throw terminalInputUnavailable();
  if (!ui.interview) return { status: 0, core: { own_code, changed: false, note: 'at a terminal this command asks whether it may run' } };
  const answer = await ui.interview.select('May it run this?', [LET, LATER, NO], LATER);
  if (answer === LET) {
    run('approve', waiting.build);
    ui.success('The agent starts it once with a stand-in model, and then restarts into it at its next quiet moment');
    ui.note('If the agent is stopped, it does that after its next start. If the change does not start, ends by itself, or the agent does not confirm it within 15 minutes, the program as released comes back by itself. To return at any time:');
    ui.plain(undo);
  } else if (answer === NO) {
    run('refuse', waiting.build);
    ui.success('The change does not wait any more. Tell the agent why');
  } else ui.success('It waits. Nothing was changed');
  return { status: 0, core: { own_code, changed: answer === LET || answer === NO, answer: answer === LET ? 'approved' : answer === NO ? 'refused' : 'waits' } };
}
