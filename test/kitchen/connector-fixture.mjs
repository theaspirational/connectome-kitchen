// The connector-secrets fixture shared by the connector routing tests: a plain agent with three stdio connectors (one
// secret file each) and one websocket MCPL server (a token). The stand-in Host starts every stdio server of the recipe
// as a reporter stand-in with the environment the pinned Host and agent-framework would give it
// (test/kitchen/host-child-env.mjs); each reports its environment's names, the names holding a value the fixture
// assigns to another server or to no server (by digest), and the digests of the watched names. Never a value.
// Dummy values only: nothing here is a credential.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OKFY, bindRecipe, kitchen, putObject, repinRecipe, sha256, sha256File, world } from './world.mjs';
import { DISCORD_BASELINE_NAME, passedByDefault } from './host-child-env.mjs';

export const ref = name => '${' + name + '}';
export const VALUES = {
  telegram: 'fixture-only telegram dummy apron 7731',
  terminal: 'fixture-only terminal dummy ladle 4412',
  zulip: '[api]\nemail=fixture-bot@example.invalid\nnote=fixture-only zulip dummy whisk 5590\n',
  mcpl: 'fixture-only mcpl dummy colander 2268',
};
export const NAMES = {
  telegram: { secret: 'TELEGRAM_BOT_TOKEN', env: 'TELEGRAM_BOT_TOKEN_FILE' },
  terminal: { secret: 'TERMINAL_SESSION_TOKEN', env: 'SESSION_SERVER_TOKEN_FILE' },
  zulip: { secret: 'ZULIPRC_CONTENT', env: 'ZULIP_RC_PATH' },
  mcpl: 'MCPL_SERVER_TOKEN',
};
export const STDIO = ['telegram', 'terminal', 'zulip'];
const canaries = Object.values(VALUES).flatMap(value => [value, ...value.split('\n').filter(line => line.includes('fixture-only'))]);
export const clean = (bytes, label, extra = []) => {
  for (const value of [...canaries, ...extra]) assert.ok(!Buffer.from(bytes).includes(value), 'a dummy value leaked into ' + label);
};
export const recipeServers = names => ({
  ...Object.fromEntries(STDIO.map(server => [server, { command: OKFY.command, args: [OKFY.script], source: { external: true },
    env: { [names[server].env]: ref(names[server].env), ...(server === 'terminal' ? { TERM_LABEL: 'desk' } : {}) } }])),
  mcpl: { url: 'ws://mcpl.example.invalid:18765/mcpl', transport: 'websocket', token: ref(names.mcpl), tokenTransport: 'header', toolPrefix: 'mcpl' },
});
export const expect = (result, status = 0, code = undefined) => {
  assert.equal(result.status, status, (result.stdout || result.stderr).slice(0, 2500));
  if (code) assert.equal(result.receipt.core.error_code, code);
  return result.receipt.core;
};

/** Fixture helpers under one private scratch `root` (the caller removes it). */
export function connectorFixtures(root) {
  const node = process.execPath, driver = path.resolve('test/kitchen/driver.mjs');
  const launch = (w, args) => kitchen(w, node, [...args, '--decl', w.decl], { driver });
  const secretFile = (w, env) => path.join(w.root, 'state', 'secret-files', env);

  /**
   * `names` renames the routes; `servers` changes the recipe's mcpServers; `extra` adds recipe members.
   * `agent` gives the agent a provider route: `{ provider: 'anthropic' | 'openai-responses' | 'openai-codex', key, secrets }`,
   * where `key` is the provider key's dummy value (the stand-in Host checks that it arrives as the provider's key; the
   * openai-codex Gate route has none: its `secrets` are the Gate pair, which the stand-in Host checks as present) and
   * `secrets` maps further agent secret names to dummy values; `inventory` lists the further names the stand-in Host
   * checks arrive with their values (the stand-in Cook lists names from the recipe alone, as the pinned Cook does). Every agent value belongs
   * to no stdio connector.
   * `stable` opts the agent in to the stable launcher (`launch: stable`) with the test plugin
   * test/plugins/admission.mjs (capability host_admission; `{ plugin: false }` pins none, `{ config }` is its config). A
   * secret file then lives in its release (`<build>/secret-files/<env>`, `w.pathOf(env, build)`), so the stand-in Host
   * is not told the paths in advance; the connectors' digests are checked against the release's afterwards.
   */
  function fixture(label, { names = NAMES, servers = recipeServers(names), extra = {}, agent = null, inventory = [], stable = null } = {}) {
    const scratch = path.join(root, label);
    const name = 'kitchen-e2e', rootDir = path.join(scratch, 'home/.local/share/connectome', name);
    const pathOf = (env, build = null) => stable ? path.join(build, 'secret-files', env) : path.join(rootDir, 'state', 'secret-files', env);
    // Which server may hold which value: each file's path its own server; the token, the file contents and every agent
    // value no stdio one.
    const owners = { [sha256(VALUES.mcpl)]: null };
    for (const server of STDIO) { if (!stable) owners[sha256(pathOf(names[server].env))] = server; owners[sha256(VALUES[server])] = null; }
    const extraSlotDigests = { [names.mcpl]: sha256(VALUES.mcpl) };
    if (!stable) for (const server of STDIO) extraSlotDigests[names[server].env] = sha256(pathOf(names[server].env));
    const gate = agent?.provider === 'openai-codex';
    const agentValues = agent ? { ...(!gate && { [agent.provider === 'openai-responses' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY']: agent.key }), ...agent.secrets } : {};
    for (const value of Object.values(agentValues)) owners[sha256(value)] = null;
    for (const slot of inventory) extraSlotDigests[slot] = sha256(agentValues[slot]);
    const watch = [...new Set([...STDIO.map(server => names[server].env), names.mcpl, DISCORD_BASELINE_NAME, 'AGENT_TIMEZONE', ...Object.keys(agentValues)])];
    const w = world({ scratch, node, account: os.userInfo().username, plain: true, liveDigest: agent ? sha256(gate ? 'openai-codex Gate route' : agent.key) : null,
      extraSlotDigests, connectorOwners: owners, connectorWatch: watch });
    bindRecipe(w, true);
    const recipe = JSON.parse(fs.readFileSync(w.objects['recipe.json'], 'utf8'));
    recipe.mcpServers = servers;
    Object.assign(recipe, extra);
    repinRecipe(w, JSON.stringify(recipe));
    const pin = 'e'.repeat(39) + '4';
    let decl = fs.readFileSync(w.decl, 'utf8');
    if (agent) {
      decl = decl.replace(/^  provider: anthropic$/mu, '  provider: ' + agent.provider)
        .replace(/^  secrets: \[ANTHROPIC_API_KEY\]$/mu, '  secrets: [' + Object.keys(agentValues).join(', ') + ']');
    }
    fs.writeFileSync(w.decl, decl + ['externals:',
      ...STDIO.map(server => '  ' + server + ': {commit: ' + pin + ', command: ' + OKFY.command + ', script: ' + OKFY.script + ', sha256: ' + sha256File(OKFY.script) + '}'),
      'connector_secrets:',
      ...STDIO.map(server => '  ' + server + ': {files: [{secret: ' + names[server].secret + ', env: ' + names[server].env + '}]}'),
      '  mcpl: {token: ' + names.mcpl + '}', ''].join('\n'));
    if (stable) {
      const lines = ['launch: stable'];
      if (stable.plugin !== false) {
        // `plugin: 'bundle-memory'`: the memory strategy's own plugin (dist/plugins/bundle-memory.mjs), host_admission only.
        const leaf = stable.plugin === 'bundle-memory' ? 'bundle-memory.mjs' : 'admission.mjs';
        const bytes = fs.readFileSync(path.resolve(stable.plugin === 'bundle-memory' ? 'dist/plugins/bundle-memory.mjs' : 'test/plugins/admission.mjs'));
        putObject(w.inputs, leaf, bytes);
        const config = Object.entries(stable.config ?? {}).map(([key, value]) => key + ': ' + value).join(', ');
        lines.push('plugin: {input: ' + leaf + ', sha256: ' + sha256(bytes) + ', capabilities: [host_admission], config: {' + config + '}}');
      }
      // `hostScripts`: the scripts the world's stand-in Host app carries (test/kitchen/stand-in-cook.mjs); default none.
      if (stable.hostScripts) fs.writeFileSync(path.join(w.tools, 'host-app-scripts.json'), JSON.stringify(stable.hostScripts));
      fs.appendFileSync(w.decl, lines.join('\n') + '\n');
      // What the admission stand-in checks each secret-file name's file holds (it records only whether it does).
      fs.writeFileSync(path.join(w.tools, 'expected-secrets.json'), JSON.stringify(Object.fromEntries(STDIO.map(server => [names[server].env, VALUES[server]]))));
    }
    assert.equal(w.root, rootDir);
    w.names = names;
    w.pathOf = pathOf;
    w.agentValues = agentValues;
    w.values = Object.fromEntries([...STDIO.map(server => [names[server].secret, VALUES[server]]), [names.mcpl, VALUES.mcpl], ...Object.entries(agentValues)]);
    return w;
  }
  const reports = w => {
    const file = path.join(w.tools, 'connector-children.jsonl');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
  };
  const prepareAndStart = w => {
    expect(launch(w, ['prepare']));
    fs.writeFileSync(w.paths.secrets_file, JSON.stringify(w.values) + '\n');
    return launch(w, ['start']);
  };
  /**
   * Every started stdio connector got only the Host's default names, its own declared env, AGENT_TIMEZONE and the
   * framework's reaction baseline; no value of another server's or of the agent's; and its own path's exact value.
   */
  function assertIsolated(w, recipe = recipeServers(w.names), build = null) {
    const seen = reports(w);
    assert.deepEqual(seen.map(report => report.server).sort(), [...STDIO].sort(), 'each stdio connector stand-in started once');
    for (const { server, names, foreign, digests } of seen) {
      assert.deepEqual(foreign, [], 'a foreign connector value reached ' + server + ' as ' + foreign.join(', '));
      const own = Object.keys(recipe[server].env ?? {});
      for (const name of names) {
        assert.ok(passedByDefault(name) || own.includes(name) || name === 'AGENT_TIMEZONE' || name === DISCORD_BASELINE_NAME, server + ' got ' + name);
      }
      const ownEnv = w.names[server].env;
      assert.equal(digests[ownEnv], sha256(w.pathOf(ownEnv, build)), server + ' got the value of its own file path');
      for (const name of Object.keys(w.agentValues)) assert.equal(digests[name], undefined, server + ' got the agent slot ' + name);
    }
    return seen;
  }
  return { launch, secretFile, fixture, reports, prepareAndStart, assertIsolated };
}
