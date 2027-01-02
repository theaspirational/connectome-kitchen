/**
 * The kitchen CLI's body (src/cli.ts starts it). See src/cli.ts for the invocation and the exit statuses.
 */
import fs from 'node:fs';
import path from 'node:path';
import { VERSION } from '../contract.js';
import { isPackedHost, readTemplateDeclaration, validateTemplateCommit, type TemplateDeclaration, type TemplateReference } from './decl.js';
import { readTemplateObject } from './inputs.js';
import { KITCHEN_CODES, KitchenError, lateFailureStatus } from './errors.js';
import { readSecretDescriptor, SecretScrubber } from './secrets.js';
import { hasSystemCAStartup, nullStdin, resetEnvironment } from './process.js';
import { MESSAGES } from '../errors.js';
import { isatty } from 'node:tty';
import { chat, OPS, keepReceipt, loadCaller, callerFromBytes, resolveCaller, readback, runOp, verifyLocal } from './ops.js';
import type { Caller, Context, Op, Outcome } from './ops.js';
import type { StateSeams } from './state.js';
import { locatorPath, readCurrentRelease } from './release.js';
import { accountInfo } from '../io/account.js';
import { fetchInputs } from './fetch.js';
import type { FetchFacts, FetchSeams } from './fetch.js';
import { remove } from './retire.js';
import { deleteAgent, uninstall, type DeleteSeams } from './delete.js';
import { newDeclaration, type NewArgs } from './new.js';
import type { TemplateGitSeams } from './template-git.js';
import { realHost, type Host } from '../io/host.js';
import { ADMIN_BIN, terminalPath } from '../io/platform.js';
import { distinctReceipt, snapshotDeclaration } from './decl-edit.js';
import { annotateContext, fetchCheckpoint, CLI_CONTRACT, operationFailure, receiptLine, writeAtomic } from './receipt.js';
import { update, type UpdateOptions } from './update.js';
import { adopt, type AdoptArgs } from './adopt.js';
import { remote } from './remote.js';
import { listAgents } from './list.js';
import { login, loginHostAgent } from './login.js';
import { ownBuild, ownCode, type CodeSeams } from './code.js';
import { showHostWeb, showWeb } from './web.js';
import { chatHostAgent, checkHostAgent, hostBack, hostCommand, installed, isHostAgent, startHostAgent, stopHostAgent, unfinished, wentBackTo } from './host-agent.js';
import { configureArgs, install, type InstallArgs } from './install.js';
import { openKitchenUI, type KitchenUI } from './prompt.js';
import { launchCheck, launcherEnvironment } from './launch-check.js';
import { ensurePrerequisites, showInstallCommands, type Need } from './prerequisites.js';
import { HELP, humanOutcome } from './human.js';
import { agentCommand, agents, linkAgent, named, namedHelp, typed } from './typed.js';
import { updateToNewest, type NewestSeams } from './newest.js';

export { CLI_CONTRACT };

interface Args { hostArgs?: string[]; need?: Need; yes?: boolean; bundle?: string; adopt?: AdoptArgs; op: Op | 'new' | 'install' | 'adopt' | 'login' | 'remote' | 'chat' | 'web' | 'code' | 'configure' | 'version' | 'list' | 'help' | 'launch-check' | 'prerequisites' | 'delete' | 'uninstall' | 'host' | 'update-all'; build?: string; decl: string | null; locator: string | null; receipt: string | null; human: boolean; secretsFd: number | null; localOnly: boolean; newArgs?: NewArgs; installArgs?: InstallArgs; to?: string; model?: string; binding?: string; planOnly?: boolean; interactive?: boolean; answers?: string; back?: boolean; }

function parseSecretFd(word: string | undefined): number {
  if (word === undefined || !/^\d+$/u.test(word)) throw new KitchenError('E_SECRETS', 'descriptor');
  return Number(word);
}

/**
 * Words of the `connectome` command of Anima Labs' own installation (connectome-host, src/cli/connectome.ts), which that
 * project's documents tell agents to type, and what does the same here. They do nothing here but say it.
 */
const BY_PERSON = 'The person does this in a terminal of their own, never the agent, whose own Shell ends with it: ';
const HOST_WORDS: Record<string, string> = {
  setup: 'connectome configure AGENT changes what an agent may use, and its other settings. The install command of a release sets up an agent, and connectome install --from github.com/OWNER/TEMPLATE one from a template',
  service: 'connectome readback AGENT shows whether the agent runs. ' + BY_PERSON + 'connectome start AGENT and connectome stop AGENT',
  doctor: 'connectome verify AGENT checks everything and changes nothing', send: 'connectome chat AGENT talks to the agent',
  shell: 'Shell is a choice of the agent. To turn it on: connectome configure AGENT',
  backup: BY_PERSON + 'connectome remote AGENT, which backs up its memory. For a copy of everything they stop the agent and copy its folder',
  restore: BY_PERSON + 'connectome stop AGENT, and then the copy of its folder goes back in its place',
  quarantine: 'There is nothing like it. connectome verify AGENT says what is wrong with the agent',
  'stop-if-idle': BY_PERSON + 'connectome stop AGENT', restart: BY_PERSON + 'connectome stop AGENT, then connectome start AGENT', status: 'connectome readback AGENT',
};
const HOST_UPDATE = new Set(['check', 'install', 'restart', 'back']);
/** Of those words, the ones that an agent whose Host looks after itself (src/kitchen/host-agent.ts) has: they go to its Host. */
const HOST_OWN = new Set(['send', 'doctor', 'service', 'quarantine']);
/** Which agent of that form `rest` is about: the one it names, or the only agent there is. The rest is the Host's. */
function hostArgs(op: string, rest: readonly string[]): { decl: string; hostArgs: string[] } | undefined {
  const found = agents(), at = op === 'send' ? (rest[0] === '--decl' ? 0 : -1) : rest.indexOf('--decl');
  if (at >= 0) {
    const file = rest[at + 1];
    if (file === undefined || !path.isAbsolute(file)) throw new KitchenError('E_CONTRACT', '--decl takes one absolute path, once');
    return isHostSettings(file) ? { decl: file, hostArgs: [op, ...rest.slice(0, at), ...rest.slice(at + 2)] } : undefined;
  }
  const named = rest[0] !== undefined && found.has(rest[0]), decl = named ? found.get(rest[0]!)! : found.size === 1 ? [...found.values()][0]! : undefined;
  if (decl === undefined || !isHostSettings(decl)) return undefined;
  // `send ann hello` where there is no ann: these words are not for the one agent that there is.
  if (op === 'send' && !named && rest.length > 1) throw new KitchenError('E_CONTRACT', 'write the message in quotation marks: connectome send "' + rest.join(' ').slice(0, 60) + '". Of several agents, the name comes before it. Nothing was sent');
  return { decl, hostArgs: [op, ...(named ? rest.slice(1) : rest)] };
}
function isHostSettings(file: string): boolean { try { return isHostAgent(loadCaller(file, {}, true)); } catch { return false; } }

function parse(argv: readonly string[]): Args {
  // stop is remove by the name of what a person wants: the service goes, and start brings the agent back.
  const [word, ...rest] = argv, op = word === 'stop' ? 'remove' : word === 'setup' && agents().size ? 'configure' : word;
  if ((op === 'help' || op === '--help' || op === '-h') && rest.length === 0) return { op: 'help', decl: null, locator: null, receipt: null, human: false, secretsFd: null, localOnly: false };
  if ((op === 'version' || op === 'list') && rest.length === 0) return { op, decl: null, locator: null, receipt: null, human: false, secretsFd: null, localOnly: false };
  // The stable launcher's per-build check (src/kitchen/launch-check.ts); written by the engine, not typed by an operator.
  if (op === 'launch-check') {
    const [flag, locator, build] = rest;
    if (rest.length !== 3 || flag !== '--locator' || !path.isAbsolute(locator!) || !path.isAbsolute(build!))
      throw new KitchenError('E_CONTRACT', 'launch-check takes --locator <absolute file> <absolute build directory>');
    return { op, build: build!, decl: null, locator: locator!, receipt: null, human: false, secretsFd: null, localOnly: false };
  }
  if (op === 'update' && rest.length === 1 && rest[0] === '--all') return { op: 'update-all', decl: null, locator: null, receipt: null, human: false, secretsFd: null, localOnly: false };
  if (op === 'uninstall') {
    if (rest.length > 1 || (rest.length === 1 && rest[0] !== '--plan-only')) throw new KitchenError('E_CONTRACT', 'uninstall is about every agent of this account, and takes only --plan-only');
    return { op, planOnly: rest.length === 1, decl: null, locator: null, receipt: null, human: false, secretsFd: null, localOnly: false };
  }
  // The machine's tools for the administrator (install-prerequisites.sh, as root): check, and at a terminal offer to install.
  if (op === 'prerequisites') {
    const need: Need = { scope: 'system' };
    const version = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/u;
    const yes = rest[0] === '--yes'; // the caller has asked already
    if (yes) rest.shift();
    for (let index = 0; index < rest.length; index += 2) {
      const flag = rest[index], value = rest[index + 1] ?? '';
      // Node is optional: connectors that run on it need it at /usr/local/bin/node (so does the Git form's adapter).
      if (flag === '--node' && !need.node && version.test(value)) Object.assign(need, { node: value, nodeDirs: [ADMIN_BIN], nodeFor: 'the connectors that run on Node use this path' });
      else if (flag === '--bun' && !need.bun && version.test(value)) need.bun = value;
      else if (flag === '--codex' && !need.codex && version.test(value)) need.codex = { min: value, required: true };
      else if (flag === '--python' && !need.python && /^[0-9.]+:cp3[0-9]{1,2}(?:,cp3[0-9]{1,2})*$/u.test(value) && version.test(value.split(':')[0]!))
        need.python = { min_version: value.split(':')[0]!, tags: value.split(':')[1]!.split(',') };
      else throw new KitchenError('E_CONTRACT', 'prerequisites takes --node <x.y.z>, --bun <x.y.z>, --python <x.y.z>:<cp3NN,...> and --codex <x.y.z>, each once, after an optional --yes');
    }
    if (!need.node && !need.bun && !need.python && !need.codex) throw new KitchenError('E_CONTRACT', 'prerequisites needs at least one tool');
    return { op, need, ...(yes && { yes }), decl: null, locator: null, receipt: null, human: false, secretsFd: null, localOnly: false };
  }
  if (op !== undefined && (HOST_OWN.has(op) || (op === 'update' && rest.includes('back')))) {
    const own = hostArgs(op, rest);
    if (own) return { op: 'host', ...own, locator: null, receipt: null, human: false, secretsFd: null, localOnly: false };
  }
  if (op !== undefined && Object.hasOwn(HOST_WORDS, op)) throw new KitchenError('E_CONTRACT', op + ' is no command here; it is one of an installation of Connectome that Anima Labs\' own installer made. This one is of connectome-kitchen. Here: ' + HOST_WORDS[op] + '. Nothing was changed');
  if (op !== 'new' && op !== 'install' && op !== 'login' && op !== 'remote' && op !== 'chat' && op !== 'web' && op !== 'code' && op !== 'configure' && op !== 'adopt' && op !== 'delete' && !OPS.includes(op as Op)) throw new KitchenError('E_CONTRACT', 'the first word must be one of new, install, configure, login, remote, chat, web, code, adopt, delete, uninstall, prerequisites, ' + OPS.join(', ') + ', version, or help');
  const args: Args = { op: op as Op | 'new' | 'install' | 'configure' | 'login' | 'remote' | 'chat' | 'web' | 'code' | 'adopt' | 'delete', decl: null, locator: null, receipt: null, human: false, secretsFd: null, localOnly: false };
  if (op === 'install') {
    const settings: InstallArgs = { source: null, commit: null, dir: null, decl: null, answers: null, secretsFd: null, yes: false };
    for (let index = 0; index < rest.length; index++) {
      const flag = rest[index];
      if (flag === '--tui' && !settings.tui) { settings.tui = true; continue; }
      if (flag === '--yes' && !settings.yes) { settings.yes = true; continue; }
      if (flag === '--accept-pin' && !settings.acceptPin) { settings.acceptPin = true; continue; }
      const value = rest[++index];
      if (!value || value.startsWith('--') || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value))
        throw new KitchenError('E_CONTRACT', 'install option requires one usable value');
      if (flag === '--secrets-fd' && settings.secretsFd === null) settings.secretsFd = parseSecretFd(value);
      else if (flag === '--bundle' && settings.bundle === undefined && path.isAbsolute(value)) settings.bundle = value;
      else if (flag === '--from' && settings.source === null) settings.source = value;
      else if (flag === '--commit' && settings.commit === null) settings.commit = value;
      else if (flag === '--dir' && settings.dir === null) settings.dir = value;
      else if (flag === '--answers' && settings.answers === null) settings.answers = value;
      else if (flag === '--decl' && settings.decl === null && path.isAbsolute(value)) settings.decl = value;
      else throw new KitchenError('E_CONTRACT', 'unknown or repeated install argument, or non-absolute --decl');
    }
    if (settings.decl === null ? settings.source === null : settings.source !== null || settings.commit !== null || settings.dir !== null)
      throw new KitchenError('E_CONTRACT', 'install takes --from <source> or resumes with --decl <absolute agent.yaml>');
    if (settings.acceptPin && settings.decl === null && settings.commit === null)
      throw new KitchenError('E_CONTRACT', '--accept-pin needs the --commit that was accepted');
    args.installArgs = settings;
    args.secretsFd = settings.secretsFd;
    return args;
  }
  if (op === 'new') {
    const [name, ...flags] = rest;
    let source: string | null = null, commit: string | null = null, out: string | null = null, model: string | undefined;
    for (let i = 0; i < flags.length; i++) {
      const flag = flags[i];
      if (flag === '--human' && !args.human) { args.human = true; continue; }
      const value = flags[++i];
      if (value === undefined || value.startsWith('--')) throw new KitchenError('E_CONTRACT', 'new option requires a value');
      if (flag === '--from' && source === null) source = value;
      else if (flag === '--commit' && commit === null) commit = value;
      else if (flag === '--model' && model === undefined) model = value;
      else if (flag === '--out' && out === null && path.isAbsolute(value)) out = value;
      else throw new KitchenError('E_CONTRACT', 'unknown or repeated new argument, or non-absolute --out');
    }
    if (!name || source === null) throw new KitchenError('E_CONTRACT', 'new takes a name and --from <source>');
    args.newArgs = { name, source, commit, out, ...(model !== undefined && { model }) };
    return args;
  }
  // `connectome code back`, where the one agent there is needs no name.
  if (op === 'code' && rest.length === 1 && rest[0] === 'back' && !agents().has('back')) { args.back = true; rest.shift(); }
  // `connectome chat mac` is the agent in ~/connectome/mac.
  if (rest[0] !== undefined && /^[a-z0-9][a-z0-9-]*$/u.test(rest[0]) && !rest.includes('--decl')) {
    const name = rest.shift()!, found = agents(), file = found.get(name);
    if (file === undefined && op === 'update' && HOST_UPDATE.has(name)) throw new KitchenError('E_CONTRACT', 'update ' + name + ' belongs to an installation of Connectome that Anima Labs\' own installer made. Here connectome update AGENT looks for a newer release, shows what would change, and asks. Nothing was changed');
    if (file === undefined) throw new KitchenError('E_CONTRACT', 'there is no agent called ' + name + ' in ~/connectome' +
      (found.size ? '. There is ' + [...found.keys()].join(', ') : '; for one elsewhere, give --decl with the full path of its agent.yaml'));
    args.decl = file;
  }
  const from: Partial<AdoptArgs> = {};
  for (let index = 0; index < rest.length; index++) {
    const word = rest[index]!;
    if (word === '--decl' || word === '--receipt' || word === '--locator') {
      const value = rest[++index];
      const key = word === '--decl' ? 'decl' : word === '--locator' ? 'locator' : 'receipt';
      if (value === undefined || !path.isAbsolute(value) || args[key] !== null) throw new KitchenError('E_CONTRACT', word + ' takes one absolute path, once');
      args[key] = value;
    } else if (word === '--bundle' && (op === 'update' || op === 'fetch') && args.bundle === undefined) {
      const file = rest[++index];
      if (!file || !path.isAbsolute(file)) throw new KitchenError('E_CONTRACT', '--bundle requires an absolute Git bundle path');
      args.bundle = file;
    } else if ((word === '--data' || word === '--memory') && op === 'adopt' && !from[word.slice(2) as 'data' | 'memory']) {
      const folder = rest[++index];
      if (!folder || !path.isAbsolute(folder)) throw new KitchenError('E_CONTRACT', word + ' takes the full path of a folder');
      from[word.slice(2) as 'data' | 'memory'] = folder;
    } else if (word === 'back' && op === 'code' && !args.back) args.back = true;
    else if (word === '--human' && !args.human) args.human = true;
    else if (word === '--secrets-fd') {
      if ((op !== 'start' && op !== 'update' && op !== 'chat') || args.secretsFd !== null) throw new KitchenError('E_CONTRACT', '--secrets-fd belongs to start, chat or update and is accepted once');
      args.secretsFd = parseSecretFd(rest[++index]);
    }
    else if (word === '--to' && op === 'update' && args.to === undefined) {
      const commit = rest[++index];
      try { args.to = validateTemplateCommit(commit); }
      catch { throw new KitchenError('E_CONTRACT', '--to takes an exact Git commit (40 or 64 lowercase hex digits) or a retained build ID'); }
    }
    else if (word === '--model' && op === 'update' && args.model === undefined) {
      const model = rest[++index];
      if (!model || model.startsWith('--')) throw new KitchenError('E_CONTRACT', '--model takes one model ID');
      args.model = model;
    }
    else if (word === '--binding' && op === 'update' && args.binding === undefined) {
      const binding = rest[++index];
      if (!binding || !/^[a-z][a-z0-9-]{0,31}$/u.test(binding))
        throw new KitchenError('E_CONTRACT', '--binding takes one binding ID');
      args.binding = binding;
    }
    else if (word === '--answers' && op === 'update' && args.answers === undefined) {
      const file = rest[++index];
      if (!file || !path.isAbsolute(file)) throw new KitchenError('E_CONTRACT', '--answers takes one absolute path');
      args.answers = file;
    }
    else if (word === '--plan-only' && (op === 'update' || op === 'delete') && !args.planOnly) args.planOnly = true;
    else if (word === '--interactive' && op === 'update' && !args.interactive) args.interactive = true;
    else if (word === '--local' && !args.localOnly) args.localOnly = true;
    else throw new KitchenError('E_CONTRACT', 'unknown or repeated argument');
  }
  if (op === 'adopt') {
    if (!from.data || !from.memory) throw new KitchenError('E_CONTRACT', 'adopt takes --data <the old agent\'s data folder> and --memory <the filled copy of the new agent\'s memory>');
    args.adopt = { data: from.data, memory: from.memory };
  }
  if (args.locator !== null && (!args.localOnly || args.op !== 'verify' || args.decl !== null))
    throw new KitchenError('E_CONTRACT', '--locator belongs to verify --local and cannot be combined with --decl');
  // Without a name: the settings file of the current directory for chat, web, code and remote, or else the only agent there is. An
  // agent is deleted by its name only.
  if ((op === 'remote' || op === 'chat' || op === 'web' || op === 'code') && args.decl === null && fs.existsSync('agent.yaml')) args.decl = path.resolve('agent.yaml');
  if (args.decl === null && args.locator === null) {
    const found = agents();
    if (found.size === 1 && op !== 'delete') args.decl = [...found.values()][0]!;
  }
  if (args.decl === null && args.locator === null) throw new KitchenError('E_CONTRACT', '--decl is required');
  if ((args.op === 'login' || args.op === 'remote' || args.op === 'chat' || args.op === 'web' || args.op === 'code' || args.op === 'delete') && args.receipt) throw new KitchenError('E_CONTRACT', args.op + ' writes only its stdout receipt');
  if (args.op !== 'verify' && args.localOnly) throw new KitchenError('E_CONTRACT', '--local belongs to verify');
  return args;
}

/** What tests hand in: the adapter started in place of this install's own (see `Context.adapter`). Never set by the CLI. */
export interface MainOptions {
  adapter?: readonly string[];
  host?: Host;
  stateSeams?: StateSeams;
  fetchSeams?: FetchSeams;
  newSeams?: TemplateGitSeams;
  secretSeams?: NonNullable<Context['secretSeams']>;
  retireCheckpoint?: NonNullable<Context['retireCheckpoint']>;
  updateCheckpoint?: NonNullable<UpdateOptions['checkpoint']>;
  hostGitSeams?: NonNullable<Context['hostGitSeams']>;
  deleteSeams?: DeleteSeams;
  newestSeams?: NewestSeams;
  codeSeams?: CodeSeams;
}

/** The template's commit of the release that runs, or null where none does, or its records cannot be read. */
function runningCommit(caller: Caller): string | null {
  try { return readCurrentRelease(locatorPath(caller.keep), accountInfo().uid, caller.host ?? realHost).policy.template?.commit ?? null; } catch { return null; }
}

export async function main(argv: readonly string[], options: MainOptions = {}): Promise<number> {
  let terminal: number | undefined;
  try {
    if ((argv[0] === 'chat' || argv[0] === 'install' || argv[0] === 'update') && isatty(0) && isatty(1) && isatty(2)) {
      try { terminal = fs.openSync(terminalPath(0), fs.constants.O_RDONLY | fs.constants.O_NOCTTY); }
      catch { /* install can still complete without starting chat */ }
    }
    const term = process.env['TERM'] ?? '';
    return await execute(argv, options, terminal, /^[a-zA-Z0-9._+-]{1,64}$/u.test(term) ? term : 'xterm');
  } finally { if (terminal !== undefined) fs.closeSync(terminal); }
}

/** The commands of an agent whose Host looks after itself. */
async function hostOp({ op, back }: Pick<Args, 'op' | 'back'>, caller: Caller, file: string, ui: KitchenUI | undefined, terminal: number | undefined, term: string, codeSeams?: CodeSeams): Promise<Outcome> {
  if (op === 'start') return startHostAgent(caller);
  if (op === 'remove') return stopHostAgent(caller);
  if (op === 'web') return showHostWeb(resolveCaller(caller), file, ui!);
  if (op === 'login') return loginHostAgent(caller, ui!);
  if (op === 'remote' || op === 'code') {
    const ctx = installed(caller); // of a template with a memory in Git, or with an agent that may change its program
    if (isPackedHost(ctx.decl.pins.host)) return op === 'remote' ? remote(ctx, ui!) : ownCode(ctx, file, back === true, ui!, codeSeams);
  }
  if (op !== 'chat') throw new KitchenError('E_CONTRACT', op + ' is not for this agent, whose Connectome looks after itself. The install command, connectome update and connectome doctor do what it needs');
  if (terminal === undefined) throw new KitchenError('E_CONTRACT', 'connectome chat needs an interactive terminal');
  process.stderr.write('\nOpening the chat. /detach leaves it, and the agent keeps running.\n\n');
  const outcome = await chatHostAgent(caller, file, terminal, term);
  process.stderr.write('\nThe agent keeps running. Come back to it with:\n  ' + typed(agentCommand('chat', file)) + '\n');
  return outcome;
}

/** The agent's own template; undefined where it is not there. */
function templateOf(caller: Caller, from: TemplateReference): TemplateDeclaration | undefined {
  try { return readTemplateDeclaration(readTemplateObject(caller.layer, from, caller.uid).bytes.toString()); }
  catch { return undefined; }
}

async function execute(argv: readonly string[], options: MainOptions, terminal: number | undefined, term: string): Promise<number> {
  let openChat: string | undefined;
  let args: Args | null = null, ctx: Context | null = null, outcome: Outcome;
  let caller: Caller | null = null;
  const deleted: string[] = [];
  let ui: KitchenUI | undefined;
  // The renderer is the sole consumer. Keep the environment scrub unchanged
  // and do not forward this setting (or other inherited state) to children.
  // Without color, or on a terminal that cannot move its cursor, questions are plain numbered lines.
  const plain = Object.hasOwn(process.env, 'NO_COLOR') || (process.env['TERM'] ?? 'dumb') === 'dumb';
  const scrubber = new SecretScrubber();
  const fetchFacts: FetchFacts = { scratch_not_owned: [], template: null };
  // launch-check: the launcher's environment (the unit's and the release's secrets.env), before Kitchen resets its own.
  const launcherEnv = argv[0] === 'launch-check' ? launcherEnvironment() : undefined;
  try {
    // Refuse before touching fd 0 or reading any descriptor. Merely clearing NODE_OPTIONS here
    // is too late: Node may already be opening files on its system-CA worker.
    if (hasSystemCAStartup()) {
      resetEnvironment();
      throw new KitchenError('E_CONTRACT', 'kitchen cannot run with Node system-CA startup enabled; unset NODE_USE_SYSTEM_CA and remove --use-system-ca');
    }
    let descriptor: ReturnType<typeof readSecretDescriptor> | undefined;
    try {
      try {
        args = parse(argv);
        if (args.op === 'update') {
          // Refuse an aliased receipt sink even on earlier startup failures.
          try { distinctReceipt(args.decl!, args.receipt); }
          catch (error) { args.receipt = null; throw error; }
        }
        if (args.op === 'fetch' || args.op === 'update' || args.op === 'install' || args.op === 'configure' || args.op === 'chat' || args.op === 'new') {
          const startupOption = ['NODE_EXTRA_CA_CERTS', 'NODE_OPTIONS', 'NODE_USE_ENV_PROXY'].find(key => Object.hasOwn(process.env, key));
          if (startupOption !== undefined) throw new KitchenError('E_CONTRACT', args.op + ' cannot run with inherited ' + startupOption);
        }
      } finally { resetEnvironment(); }
      if (args.secretsFd !== null) descriptor = readSecretDescriptor(args.secretsFd, scrubber);
      if (args.op === 'install' || args.op === 'configure' || args.op === 'login' || args.op === 'new' || args.op === 'remote' || args.op === 'web' || args.op === 'code' || args.op === 'prerequisites' || args.op === 'delete' || args.op === 'uninstall' || args.interactive || (args.op === 'update' && isHostSettings(args.decl!))) ui = openKitchenUI(scrubber, plain);
    } finally { nullStdin(); }
    const withScrubber = { ...options, scrubber };
    const ofHost = args.decl !== null && args.op !== 'delete' && args.op !== 'host' && args.op !== 'install' && isHostSettings(args.decl);
    // One after another, each as its own command would do it: what stops one does not stop the next.
    if (args.op === 'update-all') {
      let worst = 0;
      for (const name of agents().keys()) {
        process.stderr.write('\n' + name + '\n');
        worst = Math.max(worst, await execute(['update', name], options, terminal, term));
      }
      return worst;
    }
    if (args.op === 'host') return await (args.hostArgs![0] === 'update' ? hostBack : hostCommand)(loadCaller(args.decl!, withScrubber), args.hostArgs!);
    if (ofHost && (args.op === 'verify' || args.op === 'readback')) return checkHostAgent(loadCaller(args.decl!, withScrubber));
    if (args.op === 'help') outcome = { core: { usage: HELP }, status: 0 };
    else if (args.op === 'list') outcome = listAgents(withScrubber);
    else if (args.op === 'version') outcome = { core: { version: VERSION, contract: CLI_CONTRACT }, status: 0 };
    else if (args.op === 'new') outcome = await newDeclaration(args.newArgs!, options.newSeams, options.fetchSeams?.transport, ui);
    else if (args.op === 'install') try { outcome = await install(args.installArgs!, { callerOptions: options, scrubber, ui: ui!,
      ...(terminal === undefined ? {} : { offerChat: (file: string) => { openChat = file; } }),
      ...(options.fetchSeams && { fetchSeams: options.fetchSeams }), ...(descriptor && { descriptor }) }); }
      finally { const { dir, decl } = args.installArgs!; if (decl ?? dir) try { const file = decl ?? path.resolve(dir!, 'agent.yaml'); loadCaller(file, withScrubber, true); linkAgent(file); } catch { /* no agent's settings */ } }
    else if (args.op === 'configure') {
      if (!ofHost) throw new KitchenError('E_CONTRACT', 'this agent is of an older form, and its settings are changed by the install command of its release');
      if (!ui!.interview) throw new KitchenError('E_CONTRACT', 'its questions need a terminal');
      outcome = await install(configureArgs(args.decl!, options), { callerOptions: options, scrubber, ui: ui!, ...(options.fetchSeams && { fetchSeams: options.fetchSeams }) });
    }
    else if (args.op === 'prerequisites') {
      try {
        const found = await ensurePrerequisites(args.need!, ui!, {}, args.yes ? { yes: true } : {});
        outcome = { core: { prerequisites: found.map(f => ({ tool: f.tool, state: f.state, ...(f.version && { version: f.version }), ...(f.path && { path: f.path }) })) }, status: 0 };
      } catch (error) {
        if (error instanceof KitchenError) showInstallCommands(ui!, error.extra['install_commands']);
        throw error;
      }
    }
    else if (args.op === 'delete' || args.op === 'uninstall') {
      const how = { planOnly: args.planOnly === true, changes: deleted, ...(options.deleteSeams && { seams: options.deleteSeams }) };
      outcome = args.op === 'delete' ? await deleteAgent(args.decl!, withScrubber, ui!, how) : await uninstall(withScrubber, ui!, how);
    }
    else if (args.op === 'launch-check') outcome = launchCheck(args.locator!, args.build!, options.host, scrubber, { env: launcherEnv ?? {} });
    else if (args.locator !== null) outcome = verifyLocal(args.locator, options.host, scrubber);
    else if (args.op === 'update') {
      const original = snapshotDeclaration(args.decl!);
      caller = callerFromBytes(original.bytes, withScrubber);
      // Its template is in the archive of a release, which only the installer of that release brings.
      const from = 'extends' in caller.layer ? caller.layer.extends : null, plain = args.bundle === undefined && args.to === undefined && args.model === undefined && args.binding === undefined && args.answers === undefined && !args.planOnly && descriptor === undefined;
      if (ofHost && (!plain || !from?.source.startsWith('bundle:'))) outcome = await install({ source: null, commit: null, dir: null, decl: args.decl!, answers: args.answers ?? null, secretsFd: null, yes: false, acceptPin: true, to: args.to ?? 'newest', ...(args.bundle && { bundle: args.bundle }) },
        { callerOptions: options, scrubber, ui: ui!, ...(options.fetchSeams && { fetchSeams: options.fetchSeams }), ...(descriptor && { descriptor }) });
      else if (plain && from?.source.startsWith('bundle:')) {
        ui?.interview?.close();
        const named = ofHost ? templateOf(caller, from) : undefined;
        outcome = updateToNewest({ file: args.decl!, root: caller.layer.paths.root, commit: from.commit, runs: ofHost ? from.commit : runningCommit(caller), tui: caller.layer.launch === 'tui',
          ...(ofHost && { host: { repository: named?.install?.releases, again: wentBackTo(caller, path.dirname(args.decl!)) !== undefined || unfinished(caller), shared: isPackedHost(named?.pins.host) } }) }, terminal, term, options.newestSeams);
      }
      else outcome = await update(caller, original, { to: args.to ?? null, ...(args.bundle && { bundle: args.bundle }), planOnly: args.planOnly === true, ...(args.answers !== undefined && { answers: args.answers }), ...(args.model !== undefined && { model: args.model }), ...(args.binding !== undefined && { binding: args.binding }),
        ...(ui && { ui }),
        ...(descriptor === undefined ? {} : { descriptor }),
        ...(options.fetchSeams ? { fetchSeams: options.fetchSeams } : {}),
        ...(options.updateCheckpoint ? { checkpoint: options.updateCheckpoint } : {}) });
    } else {
      caller = loadCaller(args.decl!, withScrubber, args.op === 'remove');
      if (ofHost) outcome = await hostOp(args, caller, args.decl!, ui, terminal, term, options.codeSeams);
      else if (args.localOnly) outcome = verifyLocal(locatorPath(caller.keep), caller.host, scrubber);
      else if (args.op === 'readback') outcome = await readback(caller);
      else if (args.op === 'chat') {
        if (terminal === undefined) throw new KitchenError('E_CONTRACT', 'connectome chat needs an interactive terminal');
        ctx = resolveCaller(caller);
        const service = ctx.decl.launch !== 'tui';
        process.stderr.write(service ? '\nOpening the chat. /detach leaves it, and the agent keeps running.\n\n' : '\nOpening the chat. /quit ends it, and the agent with it.\n\n');
        outcome = await chat(ctx, terminal, term, descriptor);
        const again = agentCommand('chat', args.decl!);
        if (outcome.status === 0 && !scrubber.unsafe(again))
          process.stderr.write('\n' + (service ? 'The agent keeps running. Come back to it with:' : 'The agent is stopped. Talk to it again with:') + '\n  ' + typed(again) + '\n');
      }
      else if (args.op === 'remote') outcome = await remote(ctx = resolveCaller(caller), ui!);
      else if (args.op === 'web') outcome = await showWeb(ctx = resolveCaller(caller), args.decl!, ui!);
      else if (args.op === 'code') outcome = await ownCode(ctx = resolveCaller(caller), args.decl!, args.back === true, ui!, options.codeSeams);
      else if (args.op === 'login') outcome = await login(caller, ui!);
      else if (args.op === 'remove') outcome = remove(caller);
      else if (args.op === 'adopt') outcome = await adopt(caller, args.adopt!);
      else if (args.op === 'fetch') {
        const current = caller;
        outcome = await fetchInputs(current, fetchFacts, () => fetchCheckpoint(current, fetchFacts), options.fetchSeams, { bundle: args.bundle });
      } else {
        ctx = resolveCaller(caller);
        outcome = await runOp(args.op, ctx, descriptor === undefined ? {} : { descriptor });
      }
    }
  } catch (error) {
    // What the op had changed before it failed is reported, never hidden behind changed: false.
    const changes = deleted.length ? deleted : ctx?.changes ?? (args?.op === 'fetch' || args?.op === 'remove' || args?.op === 'update' || args?.op === 'login' || args?.op === 'adopt' ? caller?.changes : undefined) ?? [];
    outcome = operationFailure(error, args?.op, ctx ?? undefined, changes);
  } finally { ui?.interview?.close(); }
  if (ctx !== null) annotateContext(ctx, outcome);
  if (caller !== null && outcome.status === 0 && (args?.op === 'readback' || args?.op === 'verify')) {
    const own = ownBuild(caller.layer.paths.root);
    if (own) Object.assign(outcome.core, { own_code: own });
  }
  if (args?.op === 'fetch') Object.assign(outcome.core, { template: fetchFacts.template, scratch_not_owned: fetchFacts.scratch_not_owned });
  const render = (): string => {
    const digest = outcome.meta?.['decl_sha256'];
    const { msg, checks } = outcome.core as { msg?: unknown; checks?: unknown }; // the words for a reader; the rest is data
    const said = { ...outcome, core: { ...outcome.core, ...(typeof msg === 'string' && { msg: named(msg) }),
      ...(Array.isArray(checks) && { checks: (checks as { detail?: unknown }[]).map(each => typeof each?.detail === 'string' ? { ...each, detail: named(each.detail) } : each) }) } } as Outcome;
    const line = receiptLine(args?.op ?? null, caller?.declSha256 ?? (typeof digest === 'string' ? digest : null), said);
    if (!scrubber.unsafe(line)) return line;
    const original = outcome.core['error_code'];
    const code = typeof original === 'string' && (Object.hasOwn(KITCHEN_CODES, original) || Object.hasOwn(MESSAGES, original)) ? original : 'E_FAILED';
    const fixed = { changed: outcome.core['changed'] === true, error_code: code,
      msg: 'a field of this receipt is withheld', withheld: true };
    outcome = { core: fixed, status: lateFailureStatus(outcome.status) };
    // No provenance, changes, or other uncontrolled fields survive a withholding.
    const safe = JSON.stringify({ op: args?.op ?? null, core: fixed }) + '\n';
    if (!scrubber.unsafe(safe)) return safe;
    // A usable value can coincide with a fixed word. Encode strings without emitting that spelling.
    const escaped = safe.replace(/"([^"]*)"/gu, (_, word: string) => '"' +
      [...word].map(char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0')).join('') + '"');
    return scrubber.unsafe(escaped) ? '{}\n' : escaped;
  };
  let line = render();
  // --receipt first: if it cannot be written, a 0 becomes 1 (EXIT_PRECEDENCE), and every copy of the receipt says so.
  let receiptWritten = false;
  if (args?.receipt && outcome.core['cutover'] !== true) {
    try {
      if (args.op === 'update') distinctReceipt(args.decl!, args.receipt);
      writeAtomic(args.receipt, line);
      receiptWritten = true;
    } catch {
      const core = outcome.core as Record<string, unknown>;
      outcome = { core: { ...core, receipt_file: 'not written', ...(core['error_code'] ? { receipt_error_code: 'E_RECEIPT' } : { error_code: 'E_RECEIPT', msg: 'the op ran, and the --receipt copy could not be written' }) }, status: lateFailureStatus(outcome.status) };
      line = render();
    }
  }
  // A keep directory alone is not a publication; first-time refusals must not create receipts/.
  const keptUpdate = args?.op === 'update' && outcome.core['changed'] === true;
  const keepContext = ctx ?? (args?.op === 'fetch' || args?.op === 'remove' || args?.op === 'adopt' || keptUpdate ? caller : null);
  const published = keepContext?.changes.some(change => change !== 'directory ' + keepContext.keep);
  // On a refusal, fetch only keeps a receipt if the receipt directory already exists. A Git observation
  // can also have reserved a numbered checkpoint during publication; finish exactly that receipt.
  if (keepContext !== null && (args?.op === 'prepare' || args?.op === 'start' || args?.op === 'fetch' || args?.op === 'remove' || args?.op === 'update' || args?.op === 'adopt') &&
    ((outcome.status === 0 && (args.op !== 'remove' || fs.existsSync(keepContext.keep))) || (args.op !== 'fetch' && published) || fs.existsSync(path.join(keepContext.keep, 'receipts')))) {
    try {
      if (fetchFacts.receiptPath) writeAtomic(fetchFacts.receiptPath, line);
      else keepReceipt(keepContext, args.op, line);
    } catch {
      const core = outcome.core as Record<string, unknown>;
      outcome = { core: { ...core, kept_receipt: 'not written', ...(core['error_code'] ? { receipt_error_code: 'E_RECEIPT' } : { error_code: 'E_RECEIPT', msg: 'the op ran, and its numbered receipt under the root could not be kept' }) }, status: lateFailureStatus(outcome.status) };
      line = render();
      if (receiptWritten) {
        try {
          if (args.op === 'update') distinctReceipt(args.decl!, args.receipt);
          writeAtomic(args.receipt!, line);
        } catch { /* stdout below says it */ }
      }
    }
  }
  // A person at a terminal reads words; a pipe or a file gets the receipt.
  const person = isatty(1) && isatty(2);
  if (!person) process.stdout.write(line);
  else if (args?.op === 'help' || argv.length === 0) for (const text of namedHelp(HELP)) process.stdout.write(text + '\n');
  // install, remote and prerequisites have said it all while they ran, once their screens were open.
  else if (!(ui && (args?.op === 'install' || ((args?.op === 'update' || args?.op === 'configure') && outcome.core['steps']) || (args?.op === 'uninstall' && outcome.core['admin_command']) || (outcome.status === 0 && (args?.op === 'remote' || (args?.op === 'web' && ui.credentials) || (args?.op === 'code' && !args.back) || args?.op === 'prerequisites' || ((args?.op === 'delete' || args?.op === 'uninstall') && !args.planOnly))))) && !args?.human)
    for (const raw of humanOutcome(args?.op ?? argv[0], outcome, args?.decl ?? null).map(each => named(each))) {
      const printable = raw.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '?');
      if (!scrubber.unsafe(raw) && !scrubber.unsafe(printable)) process.stdout.write(printable + '\n');
    }
  if (args?.human) {
    const core = outcome.core as Record<string, unknown>;
    const checks = Array.isArray(core['checks']) ? core['checks'] as { name: string; ok: boolean; detail: string }[] : [];
    const lines = [`connectome ${args.op}: exit ${outcome.status}${core['error_code'] ? ' ' + String(core['error_code']) + ': ' + String(core['msg']) : ''}`,
      ...checks.map(check => `  [${check.ok ? ' ok ' : 'FAIL'}] ${check.name}: ${check.detail}`)];
    if (args.op === 'fetch' && typeof core['admin_command'] === 'string') lines.push('  Review the shared packages before installing.', core['admin_command']);
    if (args.op === 'new' && core['template'] && !core['error_code']) {
      const template = core['template'] as { commit: string; sha256: string };
      lines.push('  Template commit: ' + template.commit, '  template.yaml SHA-256: ' + template.sha256);
      if (typeof core['warning'] === 'string') lines.push('  ' + core['warning']);
      if (typeof core['cli_warning'] === 'string') lines.push('  ' + core['cli_warning'], '  ' + JSON.stringify(core['cli_pins']));
    }
    if (args.op === 'update') {
      if (core['failed_step']) lines.push('  Failed step: ' + String(core['failed_step']));
      if (core['declaration']) lines.push('  Declaration: ' + String(core['declaration']));
      const steps = core['steps'] as Partial<Record<string, Outcome>> | undefined;
      const admin = steps?.['fetch']?.core['admin_command'];
      if (typeof admin === 'string') lines.push('  Review the shared packages before installing.', admin);
      if (steps?.['declaration']?.core['realigned']) lines.push('  declaration realigned to the deployed release');
      if (core['target_extends']) lines.push('  Target: ' + JSON.stringify(core['target_extends']));
      for (const detail of [...(Array.isArray(core['cli_diff']) ? core['cli_diff'] : []),
        ...(Array.isArray(core['cli_warnings']) ? core['cli_warnings'] : [])]) lines.push('  ' + detail);
      for (const [key, difference] of Object.entries(core['summary'] ?? {}))
        lines.push('  ' + key + ': ' + JSON.stringify(difference));
    }
    for (const raw of lines.map(each => named(each))) {
      const printable = raw.replace(/[^ -~→]/gu, '?');
      if (!scrubber.unsafe(raw) && !scrubber.unsafe(printable)) process.stderr.write(printable + '\n');
    }
  }
  if (openChat && outcome.status === 0 && terminal !== undefined)
    return execute(['chat', '--decl', openChat], options, terminal, term);
  return outcome.status;
}
