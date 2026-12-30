import assert from 'node:assert/strict';
import test from 'node:test';
import { followRepository } from '../../scripts/release-template.mjs';

test('a release has the settings and the models of the template repository, and none that it no longer has', () => {
  const route = change => ({ provider: 'openai-codex', profile: { version: 3 }, ...change });
  const next = { parameters: { context_max: { kind: 'integer' }, effort: { kind: 'word' } }, module_secrets: { web: 'OLD' },
    agent: { bindings: ['old'], model_bindings: { codex: route({ models: ['a'], agent_clis: { codex: 1 } }), claude: route({ models: ['c'] }), 'claude-api': route({ models: ['c'] }) } } };
  const kept = { parameters: { hard: { kind: 'integer' }, effort: { kind: 'word' } }, agent: { bindings: ['new'], model_bindings: {
    codex: { models: ['a', 'b'], limits: { a: 5 }, bindings: ['slot'] }, claude: { models: ['c', 'd'], limits: { c: 7 } } } } };
  followRepository(next, kept, { parameters: { title: { kind: 'title' } } });
  assert.deepEqual(Object.keys(next.parameters), ['hard', 'effort', 'title']);
  assert.deepEqual([next.agent.bindings, next.module_secrets], [['new'], undefined]);
  const { codex, claude, 'claude-api': api } = next.agent.model_bindings;
  assert.deepEqual([codex.models, codex.limits, codex.bindings, codex.agent_clis, codex.profile], [['a', 'b'], { a: 5 }, ['slot'], undefined, { version: 3 }]);
  assert.deepEqual([claude.limits, api.limits, api.models], [{ c: 7 }, { c: 7 }, ['c', 'd']]);
  assert.throws(() => followRepository({ parameters: {}, agent: { model_bindings: { other: {} } } }, kept, {}), /has no route other/u);
});
