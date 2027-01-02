import { createHash } from 'node:crypto';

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
    const from = kept.agent.model_bindings[id === 'claude-api' || id === 'gate-claude' ? 'claude' : id];
    if (!from) throw new Error('the template repository has no route ' + id);
    route.bindings = from.bindings;
    route.models = from.models;
    // `agent_clis`: an earlier release's Host ran the Codex CLI; whether this one does, the template says.
    for (const key of ['limits', 'agent_clis']) if (from[key]) route[key] = from[key]; else delete route[key];
  }
}

/**
 * The connectors that only a release has (`setup.connectors`; the package of each, `externals`, is built with the release): their
 * settings, and the slots of the recipe that they fill, for the template. releaseRecipe puts their servers into each recipe.
 */
export function addConnectors(next, setup, externals) {
  for (const [name, { parameters, bindings }] of Object.entries(setup.connectors ?? {})) {
    const pin = externals[name], own = Object.values(parameters).filter(each => each.connector !== undefined);
    if (!pin || own.length !== 1 || own[0].connector !== name || own[0].default !== 'off') throw new Error('the connector ' + name + ' needs its package, and one box that is off for an agent without an answer');
    for (const key of Object.keys(parameters)) if (Object.hasOwn(next.parameters, key)) throw new Error('two settings are called ' + key);
    if (!bindings.every(slot => slot.at.startsWith('/mcpServers/' + name + '/'))) throw new Error('the connector ' + name + ' fills slots of its own server only');
    Object.assign(next.parameters, parameters);
    next.externals[name] = pin;
    next.agent.bindings = [...next.agent.bindings, ...bindings];
  }
}

/** The recipe as this release has it: the extension is the Host's own, the connectors of the release are there, and the slots that setup.json fills are empty. */
export function releaseRecipe(recipe, setup) {
  const extension = recipe.extensions?.['bundle-memory'];
  for (const [name, { server }] of Object.entries(setup.connectors ?? {})) {
    if (Object.hasOwn(recipe.mcpServers, name)) throw new Error('the recipe has a server called ' + name + ' already');
    recipe.mcpServers[name] = structuredClone(server);
    if (extension) extension.config.ordinaryConnectors[name] = { kind: 'open' };
  }
  if (extension) {
    delete extension.source;
    extension.path = 'extensions/bundle-memory/' + extension.path;
  }
  for (const binding of setup.bindings) {
    const way = binding.at.split('/').slice(1), slot = way.pop(), holder = way.reduce((at, key) => at?.[key], recipe);
    // The list of the single tools that are off has no slot in the recipe yet.
    const own = setup.parameters?.[binding.value.replace('parameters.', '')]?.kind === 'tools' && holder !== undefined && holder[slot] === undefined;
    if (!/^(?:\/[A-Za-z]+)+$/u.test(binding.at) || (!own && typeof holder?.[slot] !== 'string')) throw new Error('setup binds a slot the recipe does not have: ' + binding.at);
    holder[slot] = null;
  }
  return recipe;
}

/**
 * The other kinds of agent that the template has (its `variants`), with `write(input, bytes)` for their recipes and seeds and `read` for those of the
 * repository. Where an agent of a kind has no note that holds its name (`setup.name_in_prompt`), its system prompt begins with it.
 */
export function releaseVariants(kept, setup, read, write) {
  const variants = structuredClone(kept.variants), named = setup.name_in_prompt;
  for (const [kind, variant] of Object.entries(variants.of)) {
    const pinned = pin => {
      const bytes = read(pin.input);
      if (sha256(bytes) !== pin.sha256) throw new Error(pin.input + ' of the template repository is not the one that its template.yaml names');
      return bytes;
    };
    const recipe = releaseRecipe(JSON.parse(pinned(variant.recipe)), setup);
    if (named?.variant === kind) {
      (variant.bindings ??= []).push({ at: '/agent/systemPrompt', value: 'parameters.' + named.parameter, text: named.text + '\n\n' + recipe.agent.systemPrompt });
      recipe.agent.systemPrompt = null;
    }
    // The single tools that an agent of this kind has not.
    const lacks = setup.without_tools?.[kind];
    if (lacks) variant.without = { ...variant.without, tools: lacks };
    const bytes = JSON.stringify(recipe, null, 2) + '\n';
    variant.recipe.sha256 = sha256(bytes);
    write(variant.recipe.input, bytes);
    for (const seed of Object.values(variant.seeds ?? {})) write(seed.input, pinned(seed));
  }
  for (const kind of Object.keys(setup.without_tools ?? {})) if (!variants.of[kind]) throw new Error('setup.without_tools names no kind of agent: ' + kind);
  if (named && !variants.of[named.variant]) throw new Error('setup.name_in_prompt names no kind of agent: ' + named.variant);
  return variants;
}
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
