// What an agent may use, in the categories of its template: the list itself, the menu, its pages at a real terminal, and what the recipe gets.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DECL_SCHEMA, resolveDeclarations, templateFor, validateInstanceDeclaration, validateTemplateDeclaration } from '../../dist/kitchen/decl.js';
import { offElsewhere, toolFault, toolMenu } from '../../dist/kitchen/install-answers.js';
import { interview, whatToChange } from '../../dist/kitchen/install.js';
import { WayBack } from '../../dist/kitchen/way-back.js';
import { privateScratch } from '../kitchen/world.mjs';

const scratch = privateScratch('tools');
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
const python = ['/usr/bin/python3', '/usr/local/bin/python3'].find(file => fs.existsSync(file));
const hash = 'a'.repeat(64), commit = 'b'.repeat(40), pin = { input: 'example', sha256: hash }, home = '/fixture/account';
const toggle = more => ({ kind: 'toggle', default: 'off', ...more });
const manifest = change => {
  const it = { schema: DECL_SCHEMA,
    pins: { node: { version: '24.14.0', sha256: hash }, bun: { ...pin, version: '1.5.0' }, cook: { ...pin, commit }, host: { ...pin, commit },
      packages: { 'agent-framework': { ...pin, commit, name: '@animalabs/agent-framework', version: '0.1.0' } } },
    agent: { model: 'one-1', recipe: { input: 'recipe.json', sha256: hash },
      model_bindings: { one: { provider: 'mock', models: ['one-*'], secrets: [], profile: { id: 'notes', version: 4 }, bindings: [],
        plugin: { ...pin, capabilities: ['check', 'state', 'host_admission'], readback: ['data_dir'], config: {} } } },
      bindings: [{ at: '/agent/withheldTools', value: 'parameters.off' }] },
    parameters: { files: toggle(), shell: toggle(), lessons: toggle(), recall: toggle({ needs: 'lessons' }), size: { kind: 'integer', default: '7' }, room: { kind: 'word', needs: 'files', default: 'small' },
      off: { kind: 'tools', default: 'none' } },
    externals: { shell: { commit, command: '/opt/x/bin/python3', script: '/opt/x/x.py', sha256: hash } },
    install: { prompts: { name: { label: 'Name', required: true }, 'settings.size': { label: 'Size: of it', default: '7', validation: { min: 1 } }, 'settings.files': { label: 'Files: a folder', help: 'About the folder.', default: 'on' },
      'settings.shell': { label: 'Shell: commands', default: 'off' }, 'settings.lessons': { label: 'Lessons: rules', default: 'off' }, 'settings.recall': { label: 'Recall: brings them', default: 'off' },
      'settings.room': { label: 'Room: for files', default: 'small', alone: true }, 'settings.off': { label: 'Single tools that are off', default: 'none' } },
    tools: [
      { title: 'Thinking', group: 'Built in', rows: ['think', 'skip_reply'], tools: { think: { label: 'thinks aloud' }, skip_reply: { label: 'says nothing' }, report: { label: 'reports', always: 'its copies report with it.' } } },
      { title: 'Files and lessons', group: 'Built in', about: 'What it keeps.', rows: ['settings.files', 'settings.lessons', 'settings.recall'], tools: { 'files--read': { label: 'reads a file', help: 'One at a time.', needs: ['files'] },
        'files--write': { label: 'writes a file', needs: ['files'] }, 'lessons--change': { label: 'changes a rule', needs: ['files', 'lessons'] } } },
      { title: 'This computer', group: 'Programs', rows: ['settings.shell'], tools: { 'shell--run': { label: 'runs a command', needs: ['shell'] }, 'shell--all': { label: 'the whole of it', needs: ['shell'], whole: true }, 'power--run': { label: 'on Windows', needs: ['shell'], on: 'windows' } } },
    ] } };
  change?.(it, it.install.tools);
  return it;
};
const template = validateTemplateDeclaration(manifest());
const menuFor = ({ on = {}, off = [], windows = false, of = template } = {}) => toolMenu(of.install.prompts, of, prompt => on[prompt.key.slice(9)], off, windows);
const instance = settings => validateInstanceDeclaration({ schema: DECL_SCHEMA, name: 'example', user: 'example', home, git: { name: 'Example', email: 'example@example.invalid' },
  extends: { source: 'example.invalid/example', commit, sha256: hash }, inputs: { dir: home + '/inputs' }, ...(settings && { settings }),
  paths: { base: home + '/base', root: home + '/base/example', unit_dir: home + '/unit', secrets_file: home + '/secret/values' } });

test('the menu: what waits for another one, what stays on, and what is off', () => {
  const menu = menuFor({ on: { files: 'on' }, off: ['think', 'files--read', 'report'] });
  assert.deepEqual([menu.ticked('think'), menu.ticked('skip_reply'), menu.ticked('report'), menu.ticked('files--read'), menu.ticked('files--write'), menu.ticked('shell--run')], [false, true, true, false, true, false]);
  assert.deepEqual(menu.off(), ['think', 'files--read'], 'what stays on is not among them, whoever wrote it there');
  assert.deepEqual(menu.stays('report'), { row: 'always on', why: 'Always on: its copies report with it.' });
  assert.deepEqual(menu.stays('shell--run'), { row: 'needs Shell', why: 'Turn Shell on first.' });
  assert.deepEqual(menu.stays('lessons--change'), { row: 'needs Lessons', why: 'Turn Lessons on first.' });
  assert.equal(menu.stays('think'), undefined);
  for (const id of ['report', 'shell--run', 'settings.recall']) assert.equal(menu.toggle(id), false, id);
  assert.equal(menu.toggle('settings.shell'), true);
  assert.deepEqual(menu.stays('shell--all'), { row: 'goes with Shell', why: 'To be without it, turn Shell off.' });
  assert.deepEqual([menu.ticked('shell--all'), menu.toggle('shell--all')], [true, false]);
  // A box goes off with what it needs and stays off; a single tool keeps its own answer.
  menu.toggle('settings.lessons'); menu.toggle('settings.recall'); menu.toggle('lessons--change');
  assert.deepEqual([...menu.boxes()], [['settings.files', true], ['settings.lessons', true], ['settings.recall', true], ['settings.shell', true]]);
  menu.toggle('settings.lessons'); menu.toggle('settings.lessons');
  assert.deepEqual([menu.ticked('settings.recall'), menu.ticked('lessons--change')], [false, false]);
  assert.equal(menu.summary(), 'Files, Lessons, Shell; without the single tools think, files--read, lessons--change');
  assert.equal(menu.about(menu.parts[0]), 'On: skip_reply. Off: think.');
  assert.equal(menu.about(menu.parts[1]), 'On: Files, Lessons. Off: Recall. 2 more single tools are off.');
  assert.deepEqual(menu.count(menu.parts[1]), { all: 3, on: 1 });
});

test('what was answered before the menu is shown there as it was answered, and is not asked again', () => {
  for (const lessons of ['on', 'off']) {
    const menu = toolMenu(template.install.prompts, template, prompt => ({ files: 'on', lessons })[prompt.key.slice(9)], [], false, prompt => /\.(?:lessons|recall)$/u.test(prompt.key));
    assert.deepEqual([menu.ticked('settings.lessons'), menu.toggle('settings.lessons'), menu.ticked('settings.lessons'), menu.toggle('settings.recall')], [lessons === 'on', false, lessons === 'on', false]);
    assert.equal(menu.stays('settings.recall').row, 'chosen with its memory', 'not that Lessons is to be turned on first');
    assert.equal(menu.about(menu.parts[1]), lessons === 'on' ? 'On: Files, Lessons. Off: Recall.' : 'On: Files. Off: Lessons, Recall.');
    assert.equal(menu.toggle('settings.files'), true);
  }
});

test('the menu has what this system has, and what another one has stays as it was', () => {
  const tools = menu => menu.parts.flatMap(part => part.tools), off = ['power--run', 'think', 'gone'];
  const here = menuFor({ off }), windows = menuFor({ off, windows: true });
  assert.ok(!tools(here).includes('power--run') && tools(windows).includes('power--run'));
  assert.deepEqual([here.off(), offElsewhere(here, template, off), windows.off(), offElsewhere(windows, template, off)], [['think'], ['power--run'], ['think', 'power--run'], []]);
  // A box that is not asked about here takes its tools along, and a part without any is gone.
  const without = toolMenu(template.install.prompts.filter(prompt => prompt.key !== 'settings.shell'), template, () => undefined, [], false);
  assert.deepEqual(without.parts.map(part => part.title), ['Thinking', 'Files and lessons']);
});

test('a template names each tool and each box once, and what it says of them has to hold', () => {
  for (const [change, why] of [
    [it => { it.parameters.off.default = 'think'; }, /kind tools whose default is none/u], [it => { it.parameters.more = { kind: 'tools', default: 'none' }; }, /one setting of kind tools/u],
    [it => { delete it.install.prompts['settings.off']; }, /needs a question about off/u],
    [(_, tools) => { tools[0].tools['files--read'] = { label: 'again' }; }, /files--read is there twice/u], [(_, tools) => { tools[0].rows.push('settings.files'); }, /settings\.files is there twice/u],
    [(_, tools) => { tools[0].rows.push('other'); }, /is no question with a box, and no tool of this category/u], [(_, tools) => { tools[0].rows.push('files--read'); }, /no tool of this category/u],
    [(_, tools) => { tools[0].rows.push('settings.size'); }, /is no question with a box/u], [(_, tools) => { tools[2].rows = []; }, /has no place for settings\.shell/u],
    [(_, tools) => { tools[0].tools.think.needs = ['size']; }, /names no setting that is on or off/u], [(_, tools) => { tools[0].tools.think.needs = ['nothing']; }, /names no setting/u],
    [(_, tools) => { tools[0].tools.think.whole = true; }, /for a tool that needs one setting/u], [(_, tools) => { tools[0].tools['a b'] = { label: 'x' }; }, /full name of a tool/u],
    [(_, tools) => { tools[1].title = 'Thinking'; }, /duplicate|twice|unique/iu], [(_, tools) => { tools[0].tools.think.on = 'mac'; }, /windows/u],
  ]) assert.throws(() => validateTemplateDeclaration(manifest(change)), why, String(change));
  const setting = value => validateInstanceDeclaration({ ...JSON.parse(JSON.stringify(instance())), settings: { off: value } });
  assert.equal(resolveDeclarations(setting('think,  skip_reply'), template).agent.bindings.length, 1);
  assert.throws(() => resolveDeclarations(setting('think; rm'), template), /names of tools with commas/u);
  assert.throws(() => resolveDeclarations(setting('think, think'), template), /duplicate|twice|unique/iu);
});

test('the Host is told of the tools that are off and that the agent would have, and of no other', () => {
  const off = settings => resolveDeclarations(instance(settings), template).settings?.off;
  assert.equal(off(undefined), undefined);
  assert.equal(off({ off: 'none' }), 'none');
  assert.equal(off({ off: 'think, files--read, shell--run, report, gone' }), 'think', 'files and shell are off, a report stays, and one that the template no longer has is nothing');
  assert.equal(off({ off: 'think,files--read,  lessons--change', files: 'on' }), 'think, files--read', 'also as a person writes it');
  assert.equal(off({ off: 'shell--all, shell--run', shell: 'on' }), 'shell--run');
  assert.equal(off({ off: 'power--run', shell: 'on' }), process.platform === 'win32' ? 'power--run' : 'none');
});

test('a kind of agent goes without the tools of what it has not', () => {
  const made = change => validateTemplateDeclaration(manifest((it, tools) => {
    it.parameters.memory = { kind: 'word', default: 'notes' };
    it.install.prompts['settings.memory'] = { label: 'Memory?', default: 'notes', choices: ['notes', 'plain'], labels: ['Notes', 'Plain'] };
    const plain = { recipe: { input: 'plain.json', sha256: hash }, profile: 'plain', without: { externals: ['shell'], prompts: ['settings.lessons', 'settings.recall'], tools: ['skip_reply'] } };
    it.variants = { setting: 'memory', of: { plain } };
    change?.(plain, tools);
  }));
  const plain = templateFor({ memory: 'plain' }, made((_, tools) => { tools[2].rows = ['settings.shell']; _.without.prompts.push('settings.shell'); }));
  assert.deepEqual(plain.install.tools.map(part => [part.title, part.rows, part.tools.map(each => each.name)]), [
    ['Thinking', ['think'], ['think', 'report']], ['Files and lessons', ['settings.files'], ['files--read', 'files--write']], ['This computer', [], []]]);
  assert.throws(() => made(variant => { variant.without.tools = ['nothing']; }), /the template has no nothing/u);
});

test('a list that was typed has only tools that can go off', () => {
  assert.equal(toolFault('none', template), undefined);
  assert.equal(toolFault('think, files--read', template), undefined);
  assert.equal(toolFault('think, thnik', template), 'there is no tool thnik');
  assert.equal(toolFault('report', template), 'report stays on: its copies report with it.');
  assert.equal(toolFault('shell--all', template), 'shell--all goes on and off with settings.shell');
});

/** The questions of an installation, by a person who changes `flip` in the menu and takes the rest as it is offered. */
async function through({ starter = true, settings, flip = [], only, answers } = {}) {
  const asked = [], notes = [];
  const ui = { note: line => notes.push(line), warning() {}, plain() {}, section() {}, interview: {
    select: async (label, _shown, fallback) => { asked.push(label); return fallback; }, text: async (label, fallback) => { asked.push(label); return fallback ?? 'example'; }, confirm: async label => { asked.push(label); return true; },
    checklist: async label => { asked.push(label); return []; }, tools: async (label, menu) => { asked.push([label, menu.summary()]); for (const id of flip) assert.ok(menu.toggle(id), id); } } };
  const doc = { name: 'example', home, git: { name: 'Example', email: 'example@example.invalid' }, paths: {}, extends: { source: 'example.invalid/example', commit, sha256: hash }, ...(!starter && { agent: { model: 'one-1' } }), ...(settings && { settings }) };
  const file = answers && path.join(scratch, 'answers.json');
  if (file) fs.writeFileSync(file, JSON.stringify(answers), { mode: 0o600 });
  const result = await interview(doc, template, starter, { answers: file ?? null, keepAnswers: false, ...(only && { only }) }, { ui }, [], undefined, { stands: () => !starter, setting: () => undefined, taken: () => false });
  return { asked, notes, settings: result.settings };
}
const MENU = 'What may the agent use?';

test('a new agent: one menu for all that it may use, and the numbers of what is on after it', async () => {
  const usual = await through();
  assert.deepEqual(usual.asked.filter(Array.isArray), [[MENU, 'Files']]);
  assert.deepEqual(usual.settings, { size: '7', files: 'on', shell: 'off', lessons: 'off', recall: 'off', room: 'small', off: 'none' });
  const chosen = await through({ flip: ['think', 'settings.files', 'settings.lessons', 'settings.recall'] });
  assert.ok(!chosen.asked.some(each => String(each).startsWith('Room')), 'there are no files');
  assert.deepEqual(chosen.settings, { size: '7', files: 'off', shell: 'off', lessons: 'on', recall: 'on', room: 'small', off: 'think' });
});

test('an agent that is there: nothing changes by itself, and with the menu alone the rest is not asked', async () => {
  const had = { size: '9', files: 'on', room: 'big', off: 'think, power--run' };
  const whole = await through({ starter: false, settings: had });
  assert.deepEqual(whole.asked.filter(Array.isArray), [[MENU, 'Files; without the single tools think']]);
  const same = { size: '9', files: 'on', shell: 'off', lessons: 'off', recall: 'off', room: 'big' };
  for (const { settings } of [whole, await through({ starter: false, settings: had, only: 'tools' })]) {
    const { off, ...rest } = settings;
    assert.deepEqual(rest, same); assert.deepEqual(off.split(', ').sort(), ['power--run', 'think']);
  }
  // One from before there were categories.
  assert.equal((await through({ starter: false, settings: { size: '9', files: 'on' } })).settings.off, 'none');
  const only = await through({ starter: false, settings: had, only: 'tools', flip: ['think', 'skip_reply', 'settings.shell'] });
  assert.deepEqual(only.asked, [[MENU, 'Files; without the single tools think']]);
  assert.deepEqual([only.settings.shell, only.settings.off, only.settings.room, only.settings.size], ['on', 'skip_reply, power--run', 'big', '9']);
  // What is turned on now is asked about.
  const files = await through({ starter: false, settings: { size: '9', files: 'off' }, only: 'tools', flip: ['settings.files'] });
  assert.deepEqual(files.asked.map(each => String(each).split(/[:,]/u)[0]), [MENU, 'Room']);
});

test('answers from a file: the single tools too, and a wrong name is an error', async () => {
  const all = { name: 'example', 'agent.model': 'one-1', 'settings.size': '7', 'settings.files': 'on', 'settings.shell': 'off', 'settings.lessons': 'off', 'settings.recall': 'off', 'settings.room': 'small' };
  assert.equal((await through({ answers: { ...all, 'settings.off': 'skip_reply, think' } })).settings.off, 'skip_reply, think');
  await assert.rejects(through({ answers: { ...all, 'settings.off': 'thnik' } }), /settings\.off: there is no tool thnik/u);
  await assert.rejects(through({ answers: { ...all, 'settings.off': 'report' } }), /report stays on/u);
});

test('what is to be changed of an agent: what it may use, everything, or nothing', async () => {
  const by = answer => { const shown = []; return { shown, ask: { select: async (label, choices, fallback) => { shown.push([label, choices.length, fallback]); return answer === undefined ? fallback : choices.find(each => each.startsWith(answer)) ?? null; }, confirm: async label => { shown.push([label]); return answer === true; } } }; };
  const to = async (answer, kept, of = template) => { const one = by(answer); return [await whatToChange(one.ask, of, kept), one.shown[0][0]]; };
  assert.deepEqual(await to(undefined, true), [{ keepAnswers: true }, 'Do you want to change its settings too?']);
  assert.deepEqual(await to('What', true), [{ only: 'tools' }, 'Do you want to change its settings too?']);
  assert.deepEqual(await to('All', true), [{}, 'Do you want to change its settings too?']);
  assert.deepEqual(await to(undefined, false), [{ only: 'tools' }, 'What do you want to change?']);
  // A template without categories has the question of before.
  const plain = { install: {} };
  assert.deepEqual([await to(false, true, plain), await to(true, true, plain)], [[{ keepAnswers: true }, 'Go through its settings too?'], [{}, 'Go through its settings too?']]);
});

test('the way back keeps what was chosen in the menu', async () => {
  const seen = [], flips = [['think'], []]; let texts = 0;
  const ui = { section() {}, note() {}, plain() {}, success() {}, failure() {}, spinner: () => () => {}, interview: { close() {},
    async tools(_label, menu) { seen.push(menu.summary()); for (const id of flips.shift()) menu.toggle(id); },
    async text(_label, fallback) { if (!texts++) { const { WentBack } = await import('../../dist/kitchen/prompt.js'); throw new WentBack(); } return fallback; } } };
  const way = new WayBack(ui);
  const off = await way.through(async () => { const menu = menuFor({ on: { files: 'on' } }); await way.ui.interview.tools(MENU, menu); await way.ui.interview.text('Name', 'x'); return menu.off(); });
  way.end();
  assert.deepEqual([seen, off], [['Files', 'Files; without the single tools think'], ['think']]);
});

test('the way back: what was changed in a menu that was left stays in it, and an earlier question about the same box counts', async () => {
  const { WentBack } = await import('../../dist/kitchen/prompt.js');
  const go = async steps => {
    const seen = [], shown = [], ui = { section() {}, note() {}, plain() {}, success() {}, failure() {}, spinner: () => () => {}, interview: { close() {},
      async checklist(_label, items) { seen.push('boxes'); const step = steps.shift(); return items.map(item => step?.on ?? item.checked); },
      async tools(_label, menu) { seen.push(menu.summary()); const step = steps.shift(); for (const id of step.flip ?? []) assert.ok(menu.toggle(id), id); if (step.back) throw new WentBack(); },
      async select(label, choices, fallback) { shown.push(choices.slice(1)); const step = steps.shift(); return step?.row === undefined ? fallback : choices[step.row]; } } };
    const way = new WayBack(ui);
    const result = await way.through(async () => {
      const [lessons] = await way.ui.interview.checklist('What does it keep?', [{ label: 'Lessons', checked: false }]);
      const menu = menuFor({ on: { files: 'on', lessons: lessons ? 'on' : 'off' } });
      await way.ui.interview.tools(MENU, menu);
      await way.review(0, 'Yes');
      return [[...menu.boxes()].filter(each => each[1]).map(each => each[0]), menu.off()];
    });
    way.end();
    assert.deepEqual(steps, []);
    return { seen, shown, result };
  };
  const left = await go([{}, { flip: ['think', 'settings.shell'], back: true }, {}, {}, {}]);
  assert.deepEqual(left.seen, ['boxes', 'Files', 'boxes', 'Files, Shell; without the single tools think']);
  assert.deepEqual(left.result, [['settings.files', 'settings.shell'], ['think']]);
  // Picked in the list of all answers: the earlier question, whose new answer the menu's old one does not undo.
  const earlier = await go([{}, { flip: ['think'] }, { row: 1 }, { on: true }, {}]);
  assert.deepEqual(earlier.seen, ['boxes', 'Files', 'boxes'], 'the menu is not asked again for it');
  assert.deepEqual(earlier.result, [['settings.files', 'settings.lessons'], ['think']]);
  assert.match(earlier.shown[1][1], /Files, Lessons; without the single tools think/u);
  // And what the menu itself changed about that box stays, where the earlier question is answered as before.
  const own = await go([{}, { flip: ['settings.lessons'] }, { row: 1 }, {}, {}]);
  assert.deepEqual(own.result[0], ['settings.files', 'settings.lessons']);
});

test('a name in agent.yaml that turns nothing off is said, and what is not asked about stays unwritten', async () => {
  const { notes, settings } = await through({ starter: false, settings: { files: 'on', off: 'thnik,report, think' }, only: 'tools' });
  assert.deepEqual(notes.filter(each => each.startsWith('In settings.off')), ['In settings.off: there is no tool thnik. It turns nothing off.', 'In settings.off: report stays on: its copies report with it. It turns nothing off.']);
  assert.deepEqual(settings, { files: 'on', shell: 'off', lessons: 'off', recall: 'off', off: 'think' });
});

const pages = (look, keys) => {
  const script = path.join(scratch, 'pages.mjs'), log = path.join(scratch, 'pages.log');
  fs.writeFileSync(script, ['import { openKitchenUI } from ' + JSON.stringify(path.resolve('dist/kitchen/prompt.js')) + ';', 'import { ToolMenu } from ' + JSON.stringify(path.resolve('dist/kitchen/tool-menu.js')) + ';',
    'const one = (id, label, more) => ({ id, label, single: true, on: true, needs: [], ...more });',
    "const menu = new ToolMenu([{ title: 'Thinking', group: 'Built in', rows: ['think', 'report'], tools: ['think', 'report'] }, { title: 'Files', group: 'Programs', about: 'A folder.', rows: ['f'], tools: ['quiet', 'f--read', 'f--write'] }],",
    "  [one('think', 'think: aloud'), one('report', 'report: back', { always: 'for its copies.' }), one('quiet', 'quiet: no word'), one('f', 'Files: a folder', { single: false, on: false }), one('f--read', 'f--read: reads', { needs: ['f'], detail: 'One file.' }), one('f--write', 'f--write: writes', { needs: ['f'] })]);",
    "const ui = openKitchenUI({ unsafe: () => false, register() {} }, process.argv[2] === 'plain');", "await ui.interview.tools('What may it use?', menu);",
    "console.log('chosen ' + JSON.stringify([Object.fromEntries(menu.boxes()), menu.off()]));", 'ui.interview.close();'].join('\n'));
  const done = spawnSync(python, ['-I', path.resolve('test/kitchen/pty-drive.py'), log, '20', ...keys, '--', '/bin/sh', '-c', 'stty rows 40 cols 100; exec "$0" "$1" "$2"', process.execPath, script, look], { encoding: 'utf8' });
  const out = fs.readFileSync(log, 'utf8');
  assert.equal(done.status, 0, out);
  return { out, chosen: JSON.parse(/chosen (.*)/u.exec(out)[1]) };
};

test('the pages at a terminal: a part opens, its single tools are behind Advanced, and Enter leads back', { skip: !python && 'needs python3 for the pseudo-terminal' }, () => {
  const down = '\x1b[B', up = '\x1b[A';
  assert.deepEqual(pages('rich', ['Enter goes on', '']).chosen, [{ f: false }, []], 'Enter alone goes on with what is there');
  const { out, chosen } = pages('rich', ['Enter goes on', up, 'goes back', ' ' + down, 'Files, every single tool', down + ' ', 'Enter opens the list', up, 'Enter opens a part', down]);
  assert.deepEqual(chosen, [{ f: true }, ['f--read']], out);
  assert.match(out, /Built in/u); assert.match(out, /Programs/u);
  assert.match(out, /Every agent has these/u);
  assert.ok(out.includes('1 of 1 on.') && out.includes('3 of 3 on.') && out.includes('2 of 3 on.'), 'the count follows the boxes');
  assert.match(out, /What may it use: [^\n]*Files; without the single tools f--read/u);
});

test('the pages as plain lines, by numbers', { skip: !python && 'needs python3 for the pseudo-terminal' }, () => {
  const top = 'or Enter to go on with these: ', page = 'or Enter to go back [';
  const { out, chosen } = pages('plain', [top, '9', top, '1', page, '1 2', page, '', top, '2', page, '2', page, '2', page, '', page, '1', page, '2', page, '3', page, '', page, '', top, '']);
  assert.match(out, /There is no 9\./u);
  assert.match(out, /report stays as it is\. Always on: for its copies\./u);
  assert.match(out, /f--read stays as it is\. Turn Files on first\./u);
  assert.deepEqual(chosen, [{ f: true }, ['think', 'f--write']], out);
});
