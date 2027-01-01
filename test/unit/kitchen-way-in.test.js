// The way to the model is opened right after the model is chosen: a key, or the sign-in to ChatGPT, kept in memory until the agent is wanted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { KitchenError } from '../../dist/kitchen/errors.js';
import { WentBack } from '../../dist/kitchen/prompt.js';
import { SecretScrubber } from '../../dist/kitchen/secrets.js';
import { WayBack } from '../../dist/kitchen/way-back.js';
import { WayIn } from '../../dist/kitchen/way-in.js';

const BACK = Symbol('back'), CODEX = { provider: 'openai-codex' }, KEY = { provider: 'anthropic', secrets: ['ANTHROPIC_API_KEY'] }, NOW = 'Now, with a code in your browser', LATER = 'At the end, once the agent is built';
function setting(replies, signIn) {
  const seen = [], say = text => void seen.push(text), reply = (label, offered) => {
    seen.push(label + ' [' + offered + ']');
    assert.ok(replies.length, 'an answer too few for ' + label);
    const answer = replies.shift();
    if (answer === BACK) throw new WentBack();
    return answer ?? offered;
  };
  const shown = { section: say, note: say, plain: say, success: say, failure: say, spinner: () => () => {}, interview: {
    text: async (label, fallback) => reply(label, fallback), select: async (label, choices, fallback) => reply(label, fallback),
    password: async (label, kept) => { const given = reply(label, kept); return given === kept ? '' : given; }, confirm: async (label, fallback) => reply(label, fallback), checklist: async () => [], close() {} } };
  const way = new WayBack(shown), scrubber = new SecretScrubber();
  return { seen, left: replies, way, scrubber, wayIn: new WayIn(way.ui, () => way.live(), scrubber, undefined, signIn) };
}

test('a key is asked for with the place where one is made, and what does not fit is explained', async () => {
  const one = setting(['short', 'two lines\nin one', 'sk-ant-of-the-test']);
  await one.wayIn.ask(KEY, new Map(), false);
  assert.match(one.seen[0], /No key yet\? .*https:\/\/platform\.claude\.com\/keys\/api-keys/u);
  assert.match(one.seen[2], /too short/u);
  assert.match(one.seen[4], /does not belong there/u);
  assert.deepEqual([...one.wayIn.keys], [['ANTHROPIC_API_KEY', 'sk-ant-of-the-test']]);
  assert.ok(one.scrubber.unsafe('sk-ant-of-the-test'));
});

test('an agent keeps the key that it has with Enter alone', async () => {
  const one = setting([undefined]);
  await one.wayIn.ask(KEY, new Map([['ANTHROPIC_API_KEY', 'sk-ant-of-the-test'], ['OTHER', 'x']]), false);
  assert.match(one.seen[1], /\[the one it has\]/u);
  assert.deepEqual([...one.wayIn.keys], [['ANTHROPIC_API_KEY', 'sk-ant-of-the-test']]);
});

test('no help is given for a token of a Claude subscription', async () => {
  const one = setting(['a-token-of-the-test']);
  await one.wayIn.ask({ provider: 'anthropic', secrets: ['ANTHROPIC_AUTH_TOKEN'] }, new Map(), false);
  assert.equal(one.seen.length, 1);
});

test('one sign-in to ChatGPT serves through every step back, and none is kept for another way to the model', async () => {
  let times = 0;
  const one = setting(['codex', NOW, 'Bob', BACK /* from the last one to the name */, BACK /* to the sign-in */, NOW, 'yes'], async ui => { times++; ui.plain('the code'); return { access_token: 'access-of-the-test', refresh_token: 'refresh-of-the-test' }; });
  const answers = await one.way.through(async () => {
    const route = await one.way.ui.interview.text('Route?');
    await one.wayIn.ask(route === 'codex' ? CODEX : KEY, new Map(), false);
    return [route, await one.way.ui.interview.text('Name'), await one.way.ui.interview.text('Last')];
  });
  assert.deepEqual([answers, times, one.left], [['codex', 'Bob', 'yes'], 1, []]);
  assert.equal(one.seen.filter(line => line === 'the code').length, 1);
  assert.equal(one.wayIn.signedIn.refresh_token, 'refresh-of-the-test');
  assert.ok(one.scrubber.unsafe('refresh-of-the-test') && one.scrubber.unsafe('access-of-the-test'));
  one.left.push('sk-ant-of-the-test');
  await one.wayIn.ask(KEY, new Map(), false);
  assert.equal(one.wayIn.signedIn, undefined);
});

test('a sign-in that did not finish is asked about again; later, and one that the agent has, need none now', async () => {
  const one = setting([NOW, LATER], async () => { throw new KitchenError('E_SECRETS', 'the sign-in did not finish: the code was not typed in time'); });
  await one.wayIn.ask(CODEX, new Map(), false);
  assert.ok(one.seen.includes('The sign-in did not finish: the code was not typed in time.'), one.seen.join('\n'));
  assert.equal(one.wayIn.signedIn, undefined);
  await one.wayIn.ask(CODEX, new Map(), true);
  assert.equal(one.left.length, 0);
  const gone = setting([NOW], async () => { throw new KitchenError('E_ABORTED', 'the sign-in was cancelled'); });
  await assert.rejects(gone.wayIn.ask(CODEX, new Map(), false), { code: 'E_ABORTED' });
});
