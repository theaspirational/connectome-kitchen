import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lostConversation, withLost } from '../../dist/kitchen/conversation.js';
import { humanOutcome } from '../../dist/kitchen/human.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'conversation-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const ID = 'a1b2c3d4';

/** A data directory with one conversation, as the Host leaves it. */
function agent(name, session = {}) {
  const data = path.join(root, name), store = path.join(data, 'sessions', ID);
  fs.mkdirSync(store, { recursive: true });
  fs.writeFileSync(path.join(store, 'MANIFEST'), '');
  fs.writeFileSync(path.join(data, 'sessions.json'), JSON.stringify({ version: 1, activeSessionId: ID, sessions: { [ID]: { id: ID, ...session } } }));
  return { data, store, index: path.join(data, 'sessions.json'), said: (ran = true) => lostConversation({ paths: { data_dir: data } }, ran) };
}

test('a conversation that is there is not reported', () => {
  const { said } = agent('whole');
  assert.equal(said(), null);
  assert.equal(said(false), null);
});

test('its folder is gone, or has no store in it: what is missing, that nothing new begins, and what to do', () => {
  const { store, data, said } = agent('lost');
  fs.rmSync(path.join(store, 'MANIFEST'));
  assert.match(said(), new RegExp('^the agent\'s conversation is gone: ' + store + ' is not complete\\. ', 'u'));
  fs.rmSync(store, { recursive: true });
  for (const ran of [true, false]) {
    const words = said(ran);
    assert.match(words, new RegExp('^the agent\'s conversation is gone: ' + store + ' is not there\\. '
      + 'The agent does not start, and does not begin a new conversation in its place\\. ', 'u'));
    assert.match(words, new RegExp('put back all of ' + data + ' \\(sessions\\.json and sessions/\\) from the latest backup', 'u'));
  }
});

test('everything is gone: reported only for an agent that has run before', () => {
  for (const [name, remove] of [['empty', w => { fs.rmSync(w.index); fs.rmSync(path.join(w.data, 'sessions'), { recursive: true }); }],
    ['stage', w => { fs.rmSync(w.index); fs.renameSync(w.store, path.join(w.data, 'sessions/.new-' + ID)); }],
    ['nothing', w => fs.rmSync(w.data, { recursive: true })]]) {
    const w = agent(name);
    remove(w);
    assert.equal(w.said(false), null, name);
    assert.match(w.said(true), /conversation is gone/u, name);
  }
});

test('what the Host settles by itself, or cannot be told from here, is not called a loss', () => {
  const lone = agent('lone');
  fs.rmSync(lone.index);                          // the Host selects the one store again, or says why not
  assert.equal(lone.said(), null);
  const cut = agent('cut', { pendingCreation: { kind: 'first-chronicle-v1' } });
  fs.rmSync(cut.store, { recursive: true });      // the next start finishes a first one
  assert.equal(cut.said(), null);
  const torn = agent('torn');
  fs.writeFileSync(torn.index, '{"version":1,');
  assert.equal(torn.said(), null);
});

test('where nothing shows that the agent ever ran, a first start that was refused is not called a loss', () => {
  const { data, store, index, said } = agent('refused-first');
  fs.rmSync(path.join(data, 'sessions'), { recursive: true });
  fs.rmSync(index);
  assert.match(said(true), /^the agent's conversation is gone: /u);
  assert.equal(said(false), null);
  const lost = said('perhaps');
  assert.match(lost, /^If this agent has talked with somebody before, its conversation is gone: /u);
  assert.equal(withLost('the check refused the release', lost, 'perhaps'), 'the check refused the release. ' + lost);
  assert.equal(withLost('the check refused the release', said(true), true), said(true) + '. the check refused the release');
  // One that sessions.json names was there.
  const named = agent('refused-named');
  fs.rmSync(named.store, { recursive: true });
  assert.match(named.said('perhaps'), /^the agent's conversation is gone: /u);
});

test('a person reads it in place of the unit state, in chat and in start', () => {
  const { store, said } = agent('words');
  fs.rmSync(store, { recursive: true });
  const lines = humanOutcome('chat', { status: 1, core: { error_code: 'E_UNIT', msg: said() } }, null);
  assert.deepEqual(lines.slice(0, 1), ['Could not open the chat.']);
  assert.match(lines[1], /^Why: the agent's conversation is gone: /u);
});
