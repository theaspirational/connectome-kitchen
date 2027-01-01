/** What a person at a terminal reads in place of the JSON receipt (src/kitchen/main.ts): what happened and what to do next. */
import type { Outcome } from './ops.js';
import path from 'node:path';
import { agentCommand, agents, homely, typed } from './typed.js';

const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
const text = (value: unknown): string | undefined => typeof value === 'string' && value ? value : undefined;

export const HELP = [
  'This is connectome-kitchen, which installs, runs, updates and removes the Connectome agents of this account.',
  'Its command has two names that do the same: connectome, and kitchen.',
  '',
  'AGENT is the name of its folder in ~/connectome. Leave it out when there is only one agent. For an agent that',
  'is elsewhere, name its settings file instead: --decl /full/path/to/agent.yaml',
  '',
  '  connectome chat AGENT       talk to the agent; /detach leaves it running',
  '  connectome list             every agent here, the version it runs, and whether it runs',
  '  connectome web AGENT        open its Web UI, and show the login and password',
  '  connectome code AGENT       look at a change that it wants to make in its own program, and answer',
  '  connectome code AGENT back  return to the program as released',
  '  connectome stop AGENT       stop it; its memory and conversation stay (remove is the same)',
  '  connectome start AGENT      start it again',
  '  connectome update AGENT     look for a newer release; shows what would change, and asks',
  '  connectome update --all     the same for every agent, one after another',
  '  connectome doctor AGENT     find out what is wrong with it',
  '  connectome login AGENT      sign in again with a ChatGPT subscription',
  '',
  'An agent whose template keeps its memory as files also has:',
  '  connectome verify AGENT     check everything, changing nothing, in place of doctor',
  '  connectome readback AGENT   show what is installed and whether it runs',
  '  connectome remote AGENT     back up its memory to a private Git repository',
  '  connectome adopt AGENT --data FOLDER --memory FOLDER',
  '                              go on with the conversation of an older agent, over the memory it filled',
  '',
  'Any other also has:',
  '  connectome send AGENT TEXT  say one thing to it, and see its answer here',
  '  connectome update AGENT back keep   go back to the version before its last update, with what was said since',
  '',
  '  connectome delete AGENT     delete it with its memory and conversation; shows what goes, and asks',
  '  connectome uninstall        delete every agent of this account, connectome-kitchen and Connectome',
  '',
  '  connectome install --from github.com/OWNER/TEMPLATE    set up a new agent from a template',
  '',
  'Also: new, fetch, plan, prepare, prerequisites, version. Everything, with the JSON receipts for scripts:',
  'https://github.com/theaspirational/connectome-kitchen/blob/main/docs/kitchen-cli.md',
];

const DOING: Record<string, string> = { new: 'write the declaration', install: 'install the agent', login: 'sign in', remote: 'set up the backup', chat: 'open the chat', web: 'show the Web UI', code: 'answer about its program',
  prerequisites: 'install what is missing', fetch: 'fetch the parts', plan: 'make the plan', prepare: 'build the agent', verify: 'finish the checks', start: 'start the agent',
  readback: 'read everything back', remove: 'stop the agent', update: 'update the agent', adopt: 'take over the old agent', delete: 'delete the agent', uninstall: 'uninstall' };

const PARTS: Record<string, string> = { host: 'Connectome itself (its Host and framework)', host_packages: 'the packages it runs on', runtime: 'the Bun and Node it runs on',
  connectors: 'its connectors', plugin: "the template's checks of its memory", agent_clis: 'how it signs in to ChatGPT', profile: 'the settings of its memory extension', route: 'how it gets to its model' };

/** What an update changes, or changed, by the names of the parts; the digests are in the receipt. */
function updated(core: Record<string, unknown>): string[] {
  const summary = record(core['summary']), names = Object.keys(summary).flatMap(key => {
    const { from, to } = record(summary[key]);
    if (key === 'model') return record(from)['effective'] === record(to)['effective'] ? [] : ['its model: ' + String(record(from)['effective']) + ' to ' + String(record(to)['effective'])];
    if (key === 'connectors') return ['its connectors: ' + [...new Set([...Object.keys(record(from)), ...Object.keys(record(to))])]
      .filter(name => JSON.stringify(record(from)[name]) !== JSON.stringify(record(to)[name])).join(', ')];
    return PARTS[key] ? [PARTS[key]!] : [];
  });
  const admin = text(record(record(core['steps'])['fetch'] && record(record(core['steps'])['fetch'])['core'])['admin_command']);
  return [...names.map(name => '  - ' + name), ...[core['cli_diff'], core['cli_warnings']].flatMap(each => Array.isArray(each) ? each.map(line => '  - ' + String(line)) : []),
    ...(admin ? ['An administrator installs the missing shared packages with:', admin] : [])];
}

export function humanOutcome(op: string | undefined, outcome: Outcome, decl: string | null): string[] {
  const core = outcome.core as Record<string, unknown>, file = decl ?? undefined;
  const checks = (Array.isArray(core['checks']) ? core['checks'] : []) as { name: string; ok: boolean; detail: string }[];
  const own = typeof core['own_code'] === 'string' ? ['The agent runs its own build ' + core['own_code'] + ' in place of the installed program. To look at it, or to return: ' + (file ? agentCommand('code', file) : 'connectome code')] : [];
  const red = checks.filter(check => !check.ok);
  const lines: string[] = [], next = (what: string, command: string) => lines.push(what, '  ' + typed(command));
  if (outcome.status !== 0) {
    if (core['installer'] === 'stopped') return []; // it has said why, or the person said no
    // The checks below say it better than the list of their names.
    const why = red.length && core['error_code'] === 'E_CHECK' ? red.length + ' of ' + checks.length + ' checks did not pass' : text(core['msg']);
    if (core['msg'] === '--decl is required') {
      const names = [...agents().keys()];
      return names.length ? ['Which agent? On this account:', ...names.map(name => '  ' + typed('connectome ' + (op ?? 'chat') + ' ' + name))]
        : ['Which agent? Name its settings file:', '  ' + typed('connectome ' + (op ?? 'chat') + ' --decl /full/path/to/agent.yaml')];
    }
    lines.push('Could not ' + (DOING[op ?? ''] ?? 'do that') + '.', ...(why ? ['Why: ' + why + (text(core['error_code']) ? ' (' + String(core['error_code']) + ')' : '')] : []));
    for (const check of red) lines.push('  ✖ ' + check.name + ': ' + check.detail);
    if (op === undefined) next('What it can do:', 'connectome help');
    return lines;
  }
  if (op === 'list') {
    const agents = core['agents'] as { name: string; host: string | null; runs: boolean | null }[], wide = Math.max(0, ...agents.map(each => each.name.length));
    if (!agents.length) return ['There is no agent on this account yet.'];
    return agents.map(({ name, host, runs }) => name.padEnd(wide) + '  ' + (host ? 'Connectome ' + host : 'not installed').padEnd(20) + '  ' + (runs === null ? '' : runs ? 'runs' : 'stopped')).map(line => line.trimEnd());
  }
  if (op === 'version') return ['connectome-kitchen ' + String(core['version'])];
  if (op === 'start') {
    lines.push('The agent is running.');
    if (file) next('Talk to it:', agentCommand('chat', file));
  } else if (op === 'adopt') {
    const { data, memory_commit } = record(core['adopted']), left = record(core['not_carried']);
    if (core['changed'] !== true) lines.push('The agent goes on with that conversation already. Nothing was changed.');
    else {
      lines.push('The agent is running. It goes on with the conversation of the old agent, over the memory at ' + String(memory_commit).slice(0, 12) + '.',
        'The old agent is not changed: ' + homely(String(data)) + '. It is the way back: stop this agent, then start the old one. Never run both.');
      const names = [...(Array.isArray(left['modules']) ? left['modules'] : []).map(each => 'its module ' + String(each)), ...(Array.isArray(left['files']) ? left['files'] : []).map(String)];
      if (names.length) lines.push('Not taken over, because this agent has no place for it: ' + names.join(', ') + '. What of it still matters belongs in the memory.');
      if (text(core['set_aside'])) lines.push('What this agent had said before is kept in ' + homely(String(core['set_aside'])) + '.');
    }
    if (file) next('Talk to it:', agentCommand('chat', file));
  } else if (op === 'remove') {
    const kept = record(core['retained']);
    const memory = Array.isArray(kept['resources']) && kept['resources'].length ? kept['resources'][0] as unknown : kept['state'];
    const all = [memory, kept['data_dir'], kept['secrets_file'], kept['builds']], folder = file && path.dirname(file);
    const whole = folder && all.every(each => typeof each === 'string' && each.startsWith(folder + '/'));
    if (whole) lines.push('The agent is stopped. Its memory, conversation, settings and credentials stay in its folder:', '  ' + homely(folder),
      'To delete the agent for good:', '  ' + typed(agentCommand('delete', file)));
    else lines.push('The agent is stopped. These stay on this computer:');
    if (!whole) for (const [what, key] of [['its memory', memory], ['its conversation', kept['data_dir']], ['its credentials', kept['secrets_file']], ['its program', kept['builds']]] as const)
      if (text(key)) lines.push('  ' + what + ': ' + String(key));
    if (file) next('Start it again:', agentCommand('start', file));
  } else if (op === 'verify') lines.push('All ' + checks.length + ' checks passed.', ...own);
  else if (op === 'update' && core['release']) { // the installer of that release has said it, where it ran
    if (core['newest'] === true) lines.push('There is nothing to update: ' + (core['runs'] === core['release'] ? 'the agent runs ' + String(core['release']) + ', the newest release.'
      : (core['runs'] ? 'the agent runs ' + String(core['runs']) + ', and ' : '') + 'the newest release is ' + String(core['release']) + '.'));
  } else if (op === 'update') {
    const parts = updated(core);
    if (core['plan_only'] === true) lines.push(parts.length ? 'The update would change:' : 'The update would change nothing that the agent runs on.', ...parts, 'Nothing has been changed yet. Its settings, memory and conversation stay as they are.');
    else if (core['changed'] === true) lines.push('The agent is updated' + (parts.length ? ':' : '.'), ...parts);
    else lines.push('There was nothing to change.');
    for (const what of Array.isArray(core['left_off']) ? core['left_off'] as string[] : [])
      lines.push('New, and off for this agent: ' + what + '. An update does not turn it on by itself. To turn it on, go through the questions of the installation again.');
    const kept = Array.isArray(core['kept']) ? core['kept'] as string[] : [];
    if (kept.length) lines.push('Taken over from its earlier settings, which have other names now: ' + kept.join(', ') + '. To change them, go through the questions of the installation again.');
    if (typeof core['lowered'] === 'string') lines.push(core['lowered']);
    const choices = Array.isArray(core['new_choices']) ? core['new_choices'] as string[] : [];
    if (choices.length) lines.push('New for the agent, and off until you turn them on: ' + choices.join(', ') + '. To choose, run the install command again and say yes when it offers to go through its questions: they say what each one does.');
  }
  else if (op === 'delete' || op === 'uninstall') {
    const agents = (Array.isArray(core['agents']) ? core['agents'] : []) as { name: string; deletes: { path: string }[]; not_ours: { path: string }[]; stays: { path: string; why: string }[]; memory: string[] }[];
    for (const each of agents) {
      lines.push('It would delete the agent ' + each.name + ':', ...each.deletes.map(({ path: at }) => '  ' + homely(at)), ...each.memory);
      if (each.not_ours.length) lines.push('It would ask about these, which connectome-kitchen did not put there:', ...each.not_ours.map(({ path: at }) => '  ' + homely(at)));
    }
    const rest = [...(Array.isArray(core['deletes']) ? core['deletes'] as { path: string }[] : []).map(({ path: at }) => at), ...(Array.isArray(core['machine']) ? core['machine'] as string[] : [])], words = (value: unknown) => Array.isArray(value) ? value as string[] : [];
    for (const each of words(core['services'])) rest.push('the service ' + each + ' of an agent whose folder is gone');
    for (const each of [...agents.flatMap(agent => words((agent as Record<string, unknown>)['backup_schedules'])), ...words(core['backup_schedules'])]) rest.push('the backup schedule ' + each);
    if (core['privacy']) rest.push('the answers you gave macOS about what Connectome may use');
    if (rest.length) lines.push(op === 'uninstall' ? 'It would delete connectome-kitchen and Connectome:' : 'And:', ...rest.map(at => '  ' + homely(at)), ...words(core['memory']));
    const stays = [...agents.flatMap(each => each.stays), ...(op === 'uninstall' && Array.isArray(core['stays']) ? core['stays'] as { path: string; why: string }[] : [])];
    if (stays.length) lines.push('This would stay:', ...stays.map(({ path: at, why }) => '  ' + homely(at) + '  (' + why + ')'));
    lines.push(...words(core['notes']), 'Nothing has been deleted.');
  }
  else if (op === 'web') lines.push('Its Web UI: ' + String(record(core['web'])['url']) + '  (login ' + String(record(core['web'])['username']) + ')');
  else if (op === 'code') lines.push(...[text(core['msg'])].flatMap(each => each ? [each[0]!.toUpperCase() + each.slice(1) + '.'] : []));
  else if (op === 'login') lines.push('Signed in.');
  else if (op === 'plan' || op === 'fetch' || op === 'prepare' || op === 'readback') {
    lines.push({ plan: 'The plan holds. Nothing was changed.', fetch: 'Every part is here and has the right SHA-256.', prepare: 'The agent is built. Nothing was started.', readback: 'Everything is as it was installed.' }[op]);
    for (const check of checks) lines.push('  ✔ ' + check.name + ': ' + check.detail);
    lines.push(...own);
    lines.push('The whole receipt is JSON. To see it, put | cat after the command.');
  }
  return lines;
}
