/**
 * For a template whose Host has no strategy or state of its own that Kitchen would have to look into: the Host's own recipe
 * reader decides before every start whether it takes the agent's settings. The template's Host tree has the script that asks
 * it (config.script, kitchen/admit.ts by default), written for that Host; the answer's form is the one below.
 */
const PROTOCOL = 'connectome.kitchen-plugin/v1';
type Change = { from: { id: string | null; sha256: string }; to: { id: string | null; sha256: string } };
type CheckRequest = { phase: string; transition?: Change };
const SCHEMA = {
  facts: [['servers', 'count']],
  codes: {
    // `recipe-refused`: the Host's reader does not take it. `context-too-large`: what it may carry does not fit the model's window.
    recipe: { ok: [[], []], 'recipe-refused': [[], []], 'context-too-large': [[], []] },
    // A server of the recipe that a file in the data directory gives another program to.
    'host-isolation': { ok: [['servers'], []], 'servers-unreadable': [[], []], 'server-replaced': [['servers'], []] },
  },
  errors: ['usage', 'admission-error'],
};

export function check(request: CheckRequest) {
  const change = request.phase === 'upgrade' ? request.transition : undefined;
  // The stable launcher asks the target's Host itself (host_admission). Without it, a change inside one line of templates is
  // what their author made for the same conversations.
  return { protocol: PROTOCOL, hook: 'check', checks: [], ...(change && { compatibility: { from: change.from.sha256, to: change.to.sha256,
    compatible: change.from.id !== null && change.from.id === change.to.id, basis: 'same_template' } }) };
}

export function host_admission(request: { config: unknown }) {
  const config = request.config as { script?: unknown } | null;
  return { protocol: PROTOCOL, hook: 'host_admission', preflight: { script: typeof config?.script === 'string' ? config.script : 'kitchen/admit.ts', schema: SCHEMA } };
}
