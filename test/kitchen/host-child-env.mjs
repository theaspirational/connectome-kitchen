// How the pinned Host starts a recipe's stdio MCPL servers, and with what environment: a model for the stand-in Host
// (test/kitchen/mock-host.mjs) and kitchen's tests. Test fixture only; POSIX only.
//
// Executed from the pin, verbatim (test/kitchen/pinned/, under agent-framework's MIT license, LICENSE.agent-framework;
// manifest.json gives each slice's repository, commit, path, lines and sha256; test/unit/kitchen-host-child-env-pin.test.js
// checks them, and against the pin's Git objects when KITCHEN_PIN_AF names a checkout that holds it):
// - CHILD_ENV_ALLOWLIST and buildChildEnv: agent-framework aa134e75 src/mcpl/transport.ts:185-242; the stdio spawn
//   (:460-462) passes exactly buildChildEnv of the connection's config.
// - resolveServerBinding (src/mcpl/protocol-family.ts:549-558, :568-605) and isWebSocketTransport (transport.ts:989-995):
//   which servers are stdio, and their family.
// - The legacy stdio connection's env getter, which layers DISCORD_SUPPRESSED_REACTIONS_BASELINE over the config's env
//   at every spawn: src/framework.ts:36748-36770 in connectHeldMcplServer, with derivesReactionBaseline (:37324-37326),
//   getPlacedReactionBaseline (:37341-37361) and declaredReactionBaseline (:37385-37414); the baseline constants
//   src/refusal-reactions.ts:22-39 and src/recovery/discord-awareness-outbox.ts:57. A fresh framework: no Discord
//   awareness outbox, the default awareness emoji.
// - resolveTimeZone: agent-framework src/timezone.ts:11-29, called by the Host with the recipe's agent.timezone
//   (connectome-host 0d316aaa src/index.ts:283).
// Restated here (reviewed against the pins; not executed from them):
// - composeMcplChildEnv (AGENT_TIMEZONE over the server's env): connectome-host src/mcpl-config.ts:818-826, applied to
//   every merged server at src/index.ts:500-504.
// - substituteEnvVars and ENV_REFERENCE: connectome-host src/recipe.ts:1639 and :1706-1737 (applied to the whole recipe
//   before validation, :1789).
// - loadMcplServers (from the working directory's mcpl-servers.json), RECIPE_OVERRIDABLE_SERVER_FIELDS,
//   applyRecipeServerOverrides and mergeRecipeServers: src/mcpl-config.ts:11, :78-188, used at src/index.ts:491-497.
//
// Not modelled: the agent overlay (mcpl-servers.agent.json), which may not set inheritEnv and is not substituted
// (src/mcpl-config.ts:298, :561-595); a modern-family stdio server (refused here); Windows name folding; argument path
// resolution; a Discord awareness outbox holding retained markers.
import fs from 'node:fs';
import path from 'node:path';
import * as nodeModule from 'node:module';

const PINNED = path.join(path.dirname(new URL(import.meta.url).pathname), 'pinned');
export const PIN_MANIFEST = JSON.parse(fs.readFileSync(path.join(PINNED, 'manifest.json'), 'utf8'));
const slice = file => fs.readFileSync(path.join(PINNED, file), 'utf8');
export const DISCORD_BASELINE_NAME = 'DISCORD_SUPPRESSED_REACTIONS_BASELINE';

/**
 * The pinned framework functions, evaluated against `hostEnv` as the Host process's environment (`process.env` in the pinned
 * code) on Linux. The slices are joined unchanged apart from dropping `export`, and wrapped: the framework's methods in
 * a class with a fresh framework's fields, the connect's env getter block in a method returning its connection config.
 */
export function pinnedHost(hostEnv) {
  const source = [
    slice('af-transport-child-env.ts'), slice('af-transport-websocket.ts'), slice('af-protocol-url-scheme.ts'),
    slice('af-protocol-binding.ts'), slice('af-timezone.ts'), slice('af-refusal-reactions.ts'), slice('af-awareness-emoji.ts'),
    'class PinnedFramework {',
    '  discordAwarenessOutbox = undefined;',
    '  discordAwarenessEmoji = DEFAULT_DISCORD_AWARENESS_EMOJI;',
    slice('af-framework-derives-baseline.ts'), slice('af-framework-placed-baseline.ts'), slice('af-framework-declared-baseline.ts'),
    '  legacyStdioConnection(config) {', slice('af-framework-stdio-env-getter.ts'), '    return connectionConfig;', '  }',
    '}',
  ].join('\n').replace(/^export /gmu, '');
  // Node 24 marks the type stripper experimental; its one-time warning would reach the stand-in Host's stderr.
  const emitWarning = process.emitWarning;
  let stripped;
  process.emitWarning = (warning, ...rest) => { if (!String(warning).includes('stripTypeScriptTypes')) emitWarning.call(process, warning, ...rest); };
  // Under Bun (no stripTypeScriptTypes), Bun's own transpiler removes the types.
  try { stripped = typeof nodeModule.stripTypeScriptTypes === 'function' ? nodeModule.stripTypeScriptTypes(source, { mode: 'strip' })
    : new globalThis.Bun.Transpiler({ loader: 'ts', deadCodeElimination: false }).transformSync(source); } finally { process.emitWarning = emitWarning; }
  const body = stripped +
    '\nreturn { CHILD_ENV_ALLOWLIST, buildChildEnv, resolveServerBinding, isWebSocketTransport, resolveTimeZone, isValidTimeZone,' +
    ' REFUSAL_REACTION_BASELINE, DEFAULT_DISCORD_AWARENESS_EMOJI, PinnedFramework };';
  const shim = { env: hostEnv, platform: 'linux' };
  const quiet = { error: () => {}, warn: () => {}, log: () => {} };
  const redactUrl = () => '(url withheld)';
  class DiscordAwarenessAccountingError extends Error {}
  return new Function('process', 'console', 'redactUrl', 'DiscordAwarenessAccountingError', body)(shim, quiet, redactUrl, DiscordAwarenessAccountingError);
}

export const CHILD_ENV_ALLOWLIST = [...pinnedHost({}).CHILD_ENV_ALLOWLIST];
/** A name every stdio child gets from the Host's environment by default. */
export const passedByDefault = name => CHILD_ENV_ALLOWLIST.includes(name) || name.startsWith('LC_');

const ENV_REFERENCE = String.raw`\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}`;
export function substituteEnvVars(value, hostEnv) {
  if (typeof value === 'string') {
    return value.replace(new RegExp(ENV_REFERENCE, 'g'), (_match, name, defaultValue) => {
      const v = hostEnv[name];
      if (defaultValue !== undefined) return v !== undefined && v !== '' ? v : defaultValue;
      if (v === undefined) throw new Error('the recipe references an environment variable that is not set');
      return v;
    });
  }
  if (Array.isArray(value)) return value.map(v => substituteEnvVars(v, hostEnv));
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = substituteEnvVars(v, hostEnv);
    return out;
  }
  return value;
}

export function loadMcplServers(file) {
  if (!fs.existsSync(file)) return [];
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!parsed.mcplServers || typeof parsed.mcplServers !== 'object') return [];
  return Object.entries(parsed.mcplServers).map(([id, entry]) => ({
    id, command: entry.command, args: entry.args, env: entry.env,
    ...(entry.inheritEnv !== undefined ? { inheritEnv: entry.inheritEnv } : {}),
    toolPrefix: entry.toolPrefix, reconnect: entry.reconnect,
  }));
}

const RECIPE_OVERRIDABLE_SERVER_FIELDS = [
  'channelSubscription', 'toolPrefix', 'enabledFeatureSets', 'disabledFeatureSets',
  'enabledTools', 'disabledTools', 'reconnect', 'reconnectIntervalMs', 'reconnectMaxIntervalMs',
  'inheritEnv', 'url', 'transport', 'token', 'access', 'toolLifecycle', 'toolHints', 'presentation',
];
export function mergeRecipeServers(recipeServers, fileServers) {
  const fileById = new Map(fileServers.map(s => [s.id, s]));
  const out = [];
  for (const [id, recipeEntry] of Object.entries(recipeServers)) {
    const fileEntry = fileById.get(id);
    if (fileEntry) {
      const merged = { ...fileEntry };
      for (const field of RECIPE_OVERRIDABLE_SERVER_FIELDS) if (recipeEntry[field] !== undefined) merged[field] = recipeEntry[field];
      out.push(merged);
    } else if (recipeEntry.command || recipeEntry.url) out.push({ id, ...recipeEntry });
    else throw new Error('a recipe server has neither command nor url, and no server file entry');
  }
  return out;
}

// connectome-host 0d316aaa src/mcpl-config.ts:818-826.
export const composeMcplChildEnv = (serverEnv, timeZone) => ({ ...(serverEnv ?? {}), AGENT_TIMEZONE: timeZone });

/** The stdio children the Host would spawn for `rawRecipe`, run with `hostEnv` in `cwd`: id, command, args, env. */
export function stdioChildren(rawRecipe, hostEnv, cwd) {
  const pinned = pinnedHost(hostEnv);
  const recipe = substituteEnvVars(rawRecipe, hostEnv);
  const timeZone = pinned.resolveTimeZone(recipe.agent?.timezone);
  const servers = mergeRecipeServers(recipe.mcpServers ?? {}, loadMcplServers(path.resolve(cwd, 'mcpl-servers.json')))
    .map(server => ({ ...server, env: composeMcplChildEnv(server.env, timeZone) }));
  const framework = new pinned.PinnedFramework();
  const children = [];
  for (const server of servers) {
    const binding = pinned.resolveServerBinding(server);
    if (binding.transport !== 'stdio') continue;
    if (binding.family !== 'legacy') throw new Error('a modern stdio server is not modelled');
    const connection = framework.legacyStdioConnection(server);
    children.push({ id: server.id, command: server.command, args: server.args ?? [], env: pinned.buildChildEnv(connection, hostEnv, 'linux') });
  }
  return children;
}

/** The protective reaction default a fresh pinned framework gives a stdio child that declares none. */
export const placedReactionBaseline = () => new (pinnedHost({}).PinnedFramework)().getPlacedReactionBaseline().join(',');
