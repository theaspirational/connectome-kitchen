// A gateway of the person's own, with the accounts of both makers behind it: one way in the list, its address first, and a token that goes nowhere else.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import path from 'node:path';
import { gatewayFault, secretValueRules } from '../../dist/kitchen/decl.js';
import { askModel } from '../../dist/kitchen/install-answers.js';
import { collectSecrets } from '../../dist/kitchen/install.js';
import { SecretScrubber } from '../../dist/kitchen/secrets.js';
import { privateScratch } from '../kitchen/world.mjs';

const CLAUDE = ['CLAUDE_GATE_URL', 'CLAUDE_GATE_TOKEN'], GPT = ['CODEX_GATE_TOKEN', 'CODEX_BASE_URL'];
const table = {
  codex: { provider: 'openai-codex', models: ['gpt-6.3-astra', 'gpt-*'] },
  claude: { provider: 'anthropic', models: ['claude-opus-5-6', 'claude-*'], secrets: ['ANTHROPIC_AUTH_TOKEN'] },
  'gate-claude': { provider: 'anthropic', models: ['claude-opus-5-6', 'claude-*'], secrets: CLAUDE },
  gate: { provider: 'openai-codex', models: ['gpt-6.3-astra', 'gpt-*'], secrets: GPT },
};
const template = { agent: { model: 'gpt-6.3-astra', model_bindings: table } };
/** Answers by the part of the question that names it, and keeps what was asked and offered. */
function person(answers) {
  const seen = [], notes = [], reply = (label, offered) => {
    seen.push([label, offered]);
    const at = answers.findIndex(([part]) => label.includes(part));
    assert.ok(at >= 0, 'nobody answers ' + label);
    return answers.splice(at, 1)[0][1] ?? offered;
  };
  return { seen, notes, left: answers, ui: { note: text => void notes.push(text), interview: {
    text: async (label, fallback) => reply(label, fallback), password: async (label, kept) => { const given = reply(label, kept); return given === kept ? '' : given; }, confirm: async label => reply(label),
    select: async (label, choices, fallback) => { const given = reply(label, fallback); seen.at(-1).push(choices); return given === '@bare' ? choices[1] : choices.find(each => each.startsWith(given)); } } } };
}

test('the gateway is one way to both makers, and the model says which of its sides the agent uses', async () => {
  for (const [model, binding] of [['claude-opus-5-6', 'gate-claude'], ['gpt-6.3-astra', 'gate']]) {
    const one = person([['How does', 'Gate'], ['Model', model]]);
    assert.deepEqual(await askModel(template, one.ui), { model, binding });
    assert.deepEqual(one.seen[0][2], ['ChatGPT subscription (sign in with a code in your browser)', 'Claude auth token', 'Gate (its address and your token)']);
    assert.deepEqual(one.seen[1][2], ['claude-opus-5-6', 'gpt-6.3-astra', 'Another model (claude-*, gpt-*)']);
  }
  const typed = person([['How does', 'Gate'], ['Model', 'Another'], ['Model ID', 'claude-sonnet-5-6']]);
  assert.deepEqual(await askModel(template, typed.ui), { model: 'claude-sonnet-5-6', binding: 'gate-claude' });
  // An agent that has it already starts from there.
  const again = person([['How does', undefined], ['Model', undefined]]);
  assert.deepEqual(await askModel(template, again.ui, 'claude-opus-5-6', 'gate-claude'), { model: 'claude-opus-5-6', binding: 'gate-claude' });
});

test('an address where the token may not go, or that cannot work, is refused', () => {
  for (const name of ['CLAUDE_GATE_URL', 'CODEX_BASE_URL']) {
    for (const bad of ['', 'gate.example.com', 'ftp://gate.example.com', 'https://me:secret@gate.example.com', 'https://gate.example.com?key=1', 'https://api.anthropic.com', 'https://API.OpenAI.com./v1', 'https://chatgpt.com/backend-api/codex'])
      assert.ok(gatewayFault(name, bad), name + ' ' + bad);
    for (const good of ['https://gate.example.com/anthropic', 'http://127.0.0.1:8080', 'https://anthropic.com.example.net/codex']) assert.equal(gatewayFault(name, good), undefined, good);
  }
  assert.match(gatewayFault('CLAUDE_GATE_URL', 'https://gate.example.com/anthropic/v1/'), /Leave out the \/v1/u);
  assert.equal(gatewayFault('CODEX_BASE_URL', 'https://gate.example.com/v1'), undefined);
  const rules = secretValueRules({ agent: { provider: 'anthropic', secrets: CLAUDE } });
  assert.equal(rules.get('CLAUDE_GATE_URL')('https://api.anthropic.com'), false);
  assert.equal(rules.get('CLAUDE_GATE_TOKEN')('  '), false);
});

/** Both sides of a gateway, and some addresses that are none. It answers as one does without a token, and keeps what it was sent. */
const asked = [], server = createServer((request, response) => {
  asked.push([request.url, request.headers['x-api-key'] ?? request.headers.authorization]);
  const on = request.url.startsWith('/on/'), gate = ['/anthropic/v1/messages', '/codex/responses', '/v1/messages', '/other/v1/messages', '/new/v1/messages'].includes(request.url);
  response.writeHead(on ? 307 : gate ? 401 : request.url.startsWith('/page') ? 200 : 404, { 'content-type': request.url.startsWith('/page') ? 'text/html; charset=utf-8' : 'application/json', ...(on && { location: '/anthropic' + request.url.slice(3) }) });
  response.end('{}');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
test.after(() => server.close());
const GATE = 'http://127.0.0.1:' + server.address().port;

const decl = secrets => ({ agent: { provider: secrets === CLAUDE ? 'anthropic' : 'openai-codex', secrets }, connector_secrets: {} });
async function keys(secrets, answers, former = {}) {
  const one = person(answers), scrubber = new SecretScrubber(), file = path.join(privateScratch('gateway-'), 'none');
  const { content } = await collectSecrets(file, process.getuid(), secrets, { scrubber, ui: one.ui, rules: secretValueRules(decl(secrets)), former: () => new Map(Object.entries(former)) }, true);
  return { ...one, scrubber, values: JSON.parse(content) };
}

test('the address is asked first, in sight, and the token after it', async () => {
  const one = await keys(GPT, [['address', GATE + '/codex'], ['token', 'gt_of_the_test']]);
  assert.deepEqual(one.seen.map(([label]) => label), ['The address of the Gate for GPT models', 'Your token for the Gate at ' + new URL(GATE).host]);
  assert.deepEqual(one.values, { CODEX_GATE_TOKEN: 'gt_of_the_test', CODEX_BASE_URL: GATE + '/codex' });
  assert.ok(one.scrubber.unsafe('x gt_of_the_test'), 'the token is kept off the screen');
  assert.ok(!one.scrubber.unsafe('address: ' + GATE + '/codex'), 'the address can be shown in the list of answers');
});

test('a wrong address is explained and asked again; one without a path offers the usual one', async () => {
  const one = await keys(CLAUDE, [['address', 'https://api.anthropic.com'], ['address', GATE], ['Which address', undefined], ['token', 'gt_of_the_test']]);
  assert.match(one.notes[1], /api\.anthropic\.com is no gateway/u);
  assert.equal(one.values.CLAUDE_GATE_URL, GATE + '/anthropic');
  const bare = await keys(CLAUDE, [['address', GATE + '/'], ['Which address', '@bare'], ['token', 'gt_of_the_test']]);
  assert.equal(bare.values.CLAUDE_GATE_URL, GATE);
});

test('an address that the agent has can stay, and so can its token', async () => {
  const had = { CLAUDE_GATE_URL: GATE + '/anthropic', CLAUDE_GATE_TOKEN: 'gt_of_the_test' };
  const one = await keys(CLAUDE, [['address', undefined], ['token', undefined]], had);
  assert.deepEqual(one.seen.map(([, offered]) => offered), [GATE + '/anthropic', 'the one it has']);
  assert.deepEqual(one.values, had);
});

test('from one maker to the other at the same gateway the token stays, and at another one it is asked for', async () => {
  const had = { CODEX_BASE_URL: GATE + '/codex', CODEX_GATE_TOKEN: 'gt_of_the_test' };
  const same = await keys(CLAUDE, [['address', undefined], ['token', undefined]], had);
  assert.equal(same.seen[0][1], GATE + '/anthropic');
  assert.deepEqual(same.values, { CLAUDE_GATE_URL: GATE + '/anthropic', CLAUDE_GATE_TOKEN: 'gt_of_the_test' });
  const other = await keys(CLAUDE, [['address', GATE.replace('127.0.0.1', 'localhost') + '/other'], ['token', 'gt_of_another']], had);
  assert.deepEqual(other.values, { CLAUDE_GATE_URL: GATE.replace('127.0.0.1', 'localhost') + '/other', CLAUDE_GATE_TOKEN: 'gt_of_another' });
  // A key for Anthropic itself is no gateway's token.
  const key = await keys(GPT, [['address', GATE + '/codex'], ['token', 'gt_of_the_test']], { ANTHROPIC_API_KEY: 'sk-ant-of-the-test' });
  assert.equal(key.values.CODEX_GATE_TOKEN, 'gt_of_the_test');
});

test('an address that does not take the requests of the agent is refused before the token is asked for', async () => {
  asked.length = 0;
  const one = await keys(CLAUDE, [['address', GATE + '/chat'], ['address', GATE + '/on'], ['address', GATE + '/page'], ['address', GATE + '/new'], ['token', 'gt_of_the_test']]);
  assert.equal(one.values.CLAUDE_GATE_URL, GATE + '/new');
  assert.match(one.notes[1], /There is no gateway for Claude models at this address: it has to speak Anthropic's Messages API at .*\/chat\/v1\/messages/u);
  assert.match(one.notes[2], /sends requests on to another address/u);
  assert.match(one.notes[3], /There is no gateway/u);
  assert.deepEqual(asked, ['/chat', '/on', '/page', '/new'].map(each => [each + '/v1/messages', undefined]), 'no token goes along, and no redirect is followed');
});

test('where nothing answers, the person decides', async () => {
  const gone = 'http://127.0.0.1:9/codex';
  const one = await keys(GPT, [['address', gone], ['Keep', undefined], ['address', gone], ['Keep', 'Keep it'], ['token', 'gt_of_the_test']]);
  assert.match(one.notes[1], /Nothing answers at 127\.0\.0\.1:9 .*private network/u);
  assert.equal(one.values.CODEX_BASE_URL, gone);
});
