/** Write only a starter instance. Template bytes are data; no input is installed or executed here. */
import fs from 'node:fs';
import { accountInfo } from '../io/account.js';
import path from 'node:path';
import { DECL_SCHEMA, TOOL_DEFAULTS, modelBindings, readTemplateDeclaration, validateAgentName, validateInstanceDeclaration,
  validateTemplateCommit, validateTemplateSource, type TemplateDeclaration, type TemplateReference } from './decl.js';
import { askModel, chooseBinding } from './install-answers.js';
import type { KitchenUI } from './prompt.js';
import { agentFolder } from './typed.js';
import { requireAncestors } from './state.js';
import { realHost } from '../io/host.js';
import { resolveLatest } from './cli-pins.js';
import type { Transport } from './download.js';
import { KitchenError } from './errors.js';
import { TEMPLATE_LIMIT, templateView } from './inputs.js';
import { declarationFailure, type Outcome } from './ops.js';
import { sha256 } from './recipe.js';
import { openTemplateGit, type TemplateGitSeams } from './template-git.js';

export interface NewArgs { name: string; source: string; commit: string | null; out: string | null; model?: string; }
export const TOFU = "Trust on first use: compare this commit and digest with the values the template's author publishes before running fetch or plan; plan runs the template's plugin.";
const exists = () => new KitchenError('E_DECL_EXISTS', 'the output already exists; it was left untouched');
const errno = (error: unknown) => (error as NodeJS.ErrnoException).code;

function writeDeclaration(out: string, text: string): void {
  let fd: number;
  try { fd = fs.openSync(out, 'wx', 0o600); }
  catch (error) {
    if (errno(error) === 'EEXIST') throw exists();
    throw new KitchenError('E_DECL', 'the output cannot be created');
  }
  let info: fs.Stats | undefined;
  try {
    try {
      info = fs.fstatSync(fd);
      fs.writeFileSync(fd, text);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
  } catch {
    try {
      const current = fs.lstatSync(out);
      if (info && current.dev === info.dev && current.ino === info.ino) fs.unlinkSync(out);
    } catch { /* never remove another entry */ }
    throw new KitchenError('E_DECL', 'the output could not be written');
  }
}

export async function resolveTemplate(sourceArg: string, commitArg: string | null, uid: number, seams?: TemplateGitSeams, bundle?: string):
Promise<{ ref: TemplateReference; template: TemplateDeclaration }> {
  let source: string, commit: string | null;
  try {
    source = validateTemplateSource(sourceArg);
    commit = commitArg === null ? null : validateTemplateCommit(commitArg);
  } catch (error) { declarationFailure(error, 'template arguments must be valid strings'); }
  const git = await openTemplateGit(TOOL_DEFAULTS.git, source, commit, uid, seams, bundle);
  let bytes: Buffer;
  try { bytes = await git.manifest(git.entry('template.yaml', TEMPLATE_LIMIT)); }
  finally { git.close(); }
  const ref = { source, commit: git.commit, sha256: sha256(bytes) };
  try {
    return { ref, template: readTemplateDeclaration(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)) };
  } catch (error) { declarationFailure(error, 'template: template.yaml is not UTF-8'); }
}

export function starterInstance(extendsRef: TemplateReference, state: TemplateDeclaration['state'], name: string, user: string, home: string, folder = agentFolder(home, name)) {
  const base = folder + '/system/program', packs = Object.entries(state ?? {}).filter(([, entry]) => entry.kind === 'git').map(([key]) => key);
  return { schema: DECL_SCHEMA, extends: extendsRef, name, user, home,
    paths: { base, root: base + '/' + name, unit_dir: home + '/.config/systemd/user',
      secrets_file: folder + '/secrets/keys/keys.json', data_dir: folder + '/conversation', state: folder + '/secrets/sign-in',
      // The one resource with a Git history is what the person wants to open: the memory itself, not a folder with it.
      ...(packs.length === 1 && { resources: { [packs[0]!]: folder + '/memory' } }) },
    inputs: { dir: folder + '/system/downloads' },
  };
}
/** The starter of releases before that folder: each part in its own place under home. Read, never written. */
export function scatteredStarter(extendsRef: TemplateReference, name: string, user: string, home: string) {
  const base = home + '/.local/share/connectome';
  return { schema: DECL_SCHEMA, extends: extendsRef, name, user, home,
    paths: { base, root: base + '/' + name, unit_dir: home + '/.config/systemd/user',
      secrets_file: home + '/.config/connectome-secrets/' + name + '.json' },
    inputs: { dir: home + '/kitchen-inputs' },
  };
}

export async function newDeclaration(args: NewArgs, seams?: TemplateGitSeams, transport?: Transport, ui?: KitchenUI): Promise<Outcome> {
  let name: string;
  try { name = validateAgentName(args.name); }
  catch (error) { declarationFailure(error, 'new arguments must be valid strings'); }
  const { uid, username: user, homedir: home } = accountInfo();
  if (uid === 0) throw new KitchenError('E_HOST_PREREQ', 'kitchen never runs as root: run it as the agent\'s own account');
  // Everything goes beside agent.yaml, as with `install --dir`; a declaration of another name only describes the usual folder.
  const folder = args.out !== null && path.basename(args.out) === 'agent.yaml' ? path.dirname(args.out) : agentFolder(home, name);
  const out = args.out ?? path.join(folder, 'agent.yaml');
  try { fs.lstatSync(out); throw exists(); }
  catch (error) {
    if (error instanceof KitchenError) throw error;
    if (errno(error) !== 'ENOENT') throw new KitchenError('E_DECL', 'the output path is not usable');
  }
  if (args.out !== null && !fs.existsSync(path.dirname(out))) throw new KitchenError('E_DECL', 'the output cannot be created: its directory is not there');

  const { ref: extendsRef, template } = await resolveTemplate(args.source, args.commit, uid, seams);
  const instance = starterInstance(extendsRef, template.state, name, user, home, folder);
  let agent: { model: string; binding: string } | undefined;
  let cliPolicy: { agent_clis?: TemplateDeclaration['agent_clis'] } = template;
  if (modelBindings(template) || args.model !== undefined) {
    try {
      const asked = args.model === undefined && ui?.interview && modelBindings(template) ? await askModel(template, ui) : undefined;
      const model = asked?.model ?? args.model ?? template.agent.model;
      const validated = validateInstanceDeclaration({ ...instance, ...(model !== undefined && { agent: { ...asked, model } }) });
      const route = await chooseBinding(validated.agent, template, ui);
      agent = { model: route.agent.model, binding: route.agent.binding };
      cliPolicy = route;
    } catch (error) { declarationFailure(error, 'invalid model selection'); }
  }
  const cli_pins = await resolveLatest(cliPolicy, transport);
  let needsGit: boolean;
  try {
    needsGit = Object.values(template.state ?? {}).some(entry => entry.kind === 'git');
    // Validate the generated fields; the only intentionally invalid field is the Git email placeholder.
    validateInstanceDeclaration({ ...instance, ...(Object.keys(cli_pins).length && { cli_pins }) });
  } catch (error) { declarationFailure(error, 'template: template.yaml is not UTF-8'); }
  const lines = ['# Instance fields: schema, extends, name, user, home, paths, tools, inputs.dir,',
    '# git (for Git state), settings, agreed, agent.model and agent.binding. Pins belong to the template.'];
  for (const [key, value] of Object.entries({ ...instance, ...(agent && { agent }) })) {
    if (typeof value === 'string') lines.push(key + ': ' + JSON.stringify(value));
    else {
      lines.push(key + ':');
      for (const [member, scalar] of Object.entries(value)) {
        if (typeof scalar === 'string') lines.push('  ' + member + ': ' + JSON.stringify(scalar));
        else lines.push('  ' + member + ':', ...Object.entries(scalar as Record<string, string>).map(([key, each]) => '    ' + key + ': ' + JSON.stringify(each)));
      }
    }
  }
  if (Object.keys(cli_pins).length) {
    lines.push('# Native CLI archive pins resolved from npm latest (trust on first use).', 'cli_pins:');
    for (const [name, pin] of Object.entries(cli_pins))
      lines.push('  ' + name + ':', '    version: ' + JSON.stringify(pin.version), '    sha256: ' + JSON.stringify(pin.sha256));
  }
  if (needsGit) lines.push('# Set your Git name and email before running fetch or plan.',
    'git:', '  name: "Edit Me"', '  email: "EDIT-ME"');
  // The folder of everything the declaration names, whichever place the declaration itself goes to.
  try {
    requireAncestors(path.join(folder, 'agent.yaml'), uid, realHost);
    fs.mkdirSync(path.dirname(instance.inputs.dir), { mode: 0o700, recursive: true });
  } catch { throw new KitchenError('E_DECL', 'the agent\'s folder cannot be made: ' + folder + ' needs parents of this account that nobody else can write to'); }
  writeDeclaration(out, lines.join('\n') + '\n');
  return { status: 0, core: { changed: true, changes: ['declaration ' + out], template: templateView(extendsRef), ...(agent && { binding: agent.binding }),
    ...(Object.keys(cli_pins).length ? { cli_pins, cli_warning: 'CLI registry pins are trust on first use; review before prepare' } : {}),
    ...(args.commit === null ? { warning: TOFU } : {}) } };
}
