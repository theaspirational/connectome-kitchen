/**
 * What a release takes over from the template's own repository (its template.yaml, `kept`, and setup.json, `setup`) into the template
 * of the release that it is made from (`next`): the settings with the slots of the recipe that they fill, and for each route its own
 * slots, its models and what they take. A setting that the repository no longer has goes.
 */
export function followRepository(next, kept, setup) {
  next.parameters = { ...kept.parameters, ...setup.parameters };
  next.agent.bindings = kept.agent.bindings;
  if (kept.module_secrets) next.module_secrets = kept.module_secrets; else delete next.module_secrets;
  for (const [id, route] of Object.entries(next.agent.model_bindings)) {
    const from = kept.agent.model_bindings[id === 'claude-api' ? 'claude' : id];
    if (!from) throw new Error('the template repository has no route ' + id);
    route.bindings = from.bindings;
    route.models = from.models;
    // `agent_clis`: an earlier release's Host ran the Codex CLI; whether this one does, the template says.
    for (const key of ['limits', 'agent_clis']) if (from[key]) route[key] = from[key]; else delete route[key];
  }
}
