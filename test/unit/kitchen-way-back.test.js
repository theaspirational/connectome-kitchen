// The way back through the questions: with a person who answers from a list, and at a real terminal, on Node and on Bun.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { WentBack } from '../../dist/kitchen/prompt.js';
import { WayBack } from '../../dist/kitchen/way-back.js';
import { privateScratch } from '../kitchen/world.mjs';

const BACK = Symbol('back');
/** Answers each question in turn, and keeps what was on the screen. `undefined` is Enter alone. */
function person(replies) {
  const seen = [], say = text => void seen.push(text), reply = (kind, label, offered, allowed) => {
    seen.push(kind + ': ' + label + ' [' + offered + ']');
    assert.ok(replies.length, 'an answer too few for ' + label);
    const answer = replies.shift();
    if (answer === BACK) { assert.ok(allowed, 'back from ' + label); throw new WentBack(); }
    return answer === undefined ? offered : answer;
  };
  const interview = {
    async text(label, fallback) { return reply('text', label, fallback, this.mayGoBack); },
    async select(label, choices, fallback) { const answer = reply('select', label, fallback, this.mayGoBack); return typeof answer === 'number' ? choices[answer] : answer; },
    async checklist(label, items) { const answer = reply('boxes', label, items.filter(each => each.checked).map(each => each.label).join('+'), this.mayGoBack); return items.map(each => answer.split('+').includes(each.label)); },
    async password(label, kept) { return reply('password', label + (kept ? ', Enter keeps ' + kept : ''), '', this.mayGoBack); },
    async confirm(label, fallback) { return reply('confirm', label, fallback, this.mayGoBack); }, close() {},
  };
  return { seen, left: replies, ui: { interview, section: say, note: say, plain: say, success: say, failure: say, spinner: () => () => {} } };
}
/** An agent's questions in small: what the second one offers hangs on the first, and so does which key is needed. */
const questions = (way, { interview: ask, ...ui }) => way.through(async () => {
  const first = way.asked;
  ui.note('about the route');
  const route = await ask.select('Route?', ['claude', 'gpt'], 'claude');
  const model = await ask.select('Model', route === 'claude' ? ['opus', 'sonnet'] : ['astra', 'sol'], route === 'claude' ? 'opus' : 'astra');
  const name = await ask.text('Name', 'Mac');
  ui.note('about the boxes');
  const boxes = await ask.checklist('Tools', [{ label: 'files', checked: false }, { label: 'web', checked: true }]);
  let size;
  for (;;) { size = await ask.text('Size', '100'); if (Number(size) <= (model === 'opus' ? 1000 : 100)) break; ui.note(size + ' is too large'); }
  const key = await ask.password('Key of ' + route);
  await way.review(first, 'Yes');
  return { route, model, name, boxes, size, key };
});
async function run(replies) {
  const one = person(replies), way = new WayBack(one.ui), answers = await questions(way, way.ui);
  way.end();
  assert.deepEqual(one.left, [], 'an answer too many');
  return { answers, seen: one.seen };
}

test('back from every kind of question: the answers stay, and are offered again', async () => {
  const { answers, seen } = await run([1 /* gpt */, BACK, 0 /* claude */, 1 /* sonnet */, 'Bob', BACK, undefined, BACK, undefined, 'files', BACK, undefined, '50', BACK, '60', 'key-1', undefined]);
  assert.deepEqual(answers, { route: 'claude', model: 'sonnet', name: 'Bob', boxes: [true, false], size: '60', key: 'key-1' });
  assert.ok(seen.includes('select: Route? [gpt]'), 'the route is offered as it was answered\n' + seen.join('\n'));
  assert.ok(seen.includes('text: Name [Bob]') && seen.includes('boxes: Tools [files]') && seen.includes('text: Size [50]'), seen.join('\n'));
});

test('a changed answer asks again only what it takes the answer from, and what it brings up', async () => {
  const { answers, seen } = await run([undefined, undefined, 'Bob', 'web', '900', 'key-claude',
    1 /* the route, in the list of answers */, 1 /* gpt */, undefined /* its model */, '100' /* 900 is too large now */, 'key-gpt', undefined]);
  assert.deepEqual(answers, { route: 'gpt', model: 'astra', name: 'Bob', boxes: [false, true], size: '100', key: 'key-gpt' });
  const after = seen.slice(seen.indexOf('← Back'));
  assert.deepEqual(after.filter(line => /^(?:text|boxes): (?:Name|Tools)/u.test(line)), [], 'what still holds is not asked again');
  assert.ok(after.includes('900 is too large') && !after.includes('about the boxes'), after.join('\n'));
  assert.ok(after.some(line => line.startsWith('select: Is all of this right?')));
});

test('the list of answers shows each of them, a key only as set, and going back from it leads to the last one', async () => {
  const one = person([undefined, undefined, undefined, 'web', '10', 'a-secret', BACK, '', undefined]), choices = [], { select } = one.ui.interview;
  one.ui.interview.select = function (label, all, fallback) { if (label.startsWith('Is all')) choices.push(all); return select.call(this, label, all, fallback); };
  const way = new WayBack(one.ui), answers = await questions(way, way.ui);
  assert.deepEqual(choices[0], ['Yes', 'Route: claude', 'Model: opus', 'Name: Mac', 'Tools: web', 'Size: 10', 'Key of claude: set']);
  assert.equal(answers.key, 'a-secret', 'Enter keeps the key that was given');
  assert.ok(one.seen.includes('password: Key of claude, Enter keeps the one you gave []'));
});

test('nobody goes back behind what was done already, nor from the first question', async () => {
  const one = person(['a', 'b', BACK, 'c', 'd']), way = new WayBack(one.ui), { interview } = way.ui, allowed = [];
  const { text } = one.ui.interview;
  one.ui.interview.text = function (...all) { allowed.push(this.mayGoBack); return text.apply(this, all); };
  let installs = 0;
  const answers = await way.through(async () => {
    const before = await interview.text('Before');
    installs++; way.fix();
    return await way.through(async () => [before, await interview.text('First after'), await interview.text('Second after')]);
  });
  assert.deepEqual([answers, installs, allowed], [['a', 'c', 'd'], 1, [false, false, true, false, true]]);
});

const python = ['/usr/bin/python3', '/usr/local/bin/python3'].find(file => fs.existsSync(file)), scratch = privateScratch('way-back');
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
const bun = [process.env.KITCHEN_TEST_BUN, '/usr/local/bin/bun'].find(file => file && fs.existsSync(file));
for (const [name, program] of [['Node', process.execPath], ...(bun ? [['Bun', bun]] : [])])
  for (const how of ['rich', 'plain']) test('the key for it at a real terminal, ' + how + ', on ' + name, { skip: !python && 'needs python3 for the pseudo-terminal' }, () => {
    const script = path.join(scratch, 'questions.mjs'), log = path.join(scratch, name + how + '.log');
    fs.writeFileSync(script, [
      'import { openKitchenUI } from ' + JSON.stringify(path.resolve('dist/kitchen/prompt.js')) + ';', 'import { WayBack } from ' + JSON.stringify(path.resolve('dist/kitchen/way-back.js')) + ';',
      "const way = new WayBack(openKitchenUI({ unsafe: () => false, register() {} }, process.argv[2] === 'plain')), it = way.ui.interview;",
      'const answers = await way.through(async () => [await it.select("Pick", ["a", "b", "c"], "a"), await it.text("Name", "Mac"), await it.checklist("Which", [{ label: "x", checked: false }, { label: "y", checked: true }]),',
      '  (await it.password("Secret")).length, await it.confirm("Sure?", true), await way.review(0, "Yes")]);',
      'way.end(); it.close(); console.log("got " + JSON.stringify(answers));',
    ].join('\n'));
    const tab = '\x1b[Z', rich = how === 'rich', yes = 'Is all of this right?';
    // pty-drive sends Enter with each answer. One that comes in one piece with the key that goes back answers nothing.
    const keys = rich
      ? ['then Enter', '2', 'goes back to the question before', 'half' + tab, 'then Enter', '', 'Name [Mac]: ', 'Bob', 'Enter goes on', ' \x1b[D', 'Name [Bob]: ', '', 'Enter goes on', '', 'Secret (hidden): ', 'one' + tab, 'Enter goes on', '', 'Secret (hidden): ', 'four', 'Sure? [Y/n] ', tab, 'you gave (hidden): ', '', 'Sure? [Y/n] ', 'n', yes, '3', 'Name [Bob]: ', 'Eve', yes, '']
      : ['Number [1]: ', '2', 'Name [Mac]: ', tab, 'Number [2]: ', '', 'Name [Mac]: ', 'Bob', 'or Enter [y]: ', tab, 'Name [Bob]: ', '', 'or Enter [y]: ', '1', 'or Enter [x, y]: ', '', 'Secret (hidden): ', 'four', 'Sure? [Y/n] ', tab, 'you gave (hidden): ', '', 'Sure? [Y/n] ', 'n', 'Number [1]: ', '3', 'Name [Bob]: ', 'Eve', 'Number [1]: ', ''];
    const done = spawnSync(python, ['-I', path.resolve('test/kitchen/pty-drive.py'), log, '30', ...keys, '--', program, script, how], { encoding: 'utf8' }), out = fs.readFileSync(log, 'utf8');
    assert.equal(done.status, 0, out);
    assert.ok(out.includes('got ["b","Eve",[' + (rich ? 'false' : 'true') + ',true],4,false,null]'), out);
    if (rich) assert.ok(out.includes('← or Shift+Tab goes back'), out);
    assert.ok(!out.includes('four'), 'the password is not echoed');
  });
