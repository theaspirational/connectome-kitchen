#!/usr/bin/env node
// The synthetic end-to-end run on dist/kitchen-0.1.0.mjs itself, in a fresh HOME:
//
//   kitchen-e2e.mjs --scratch <absolute new directory> --evidence <absolute directory>
//                   [--cook-repo <cook repository with COOK_COMMIT>] [--chronicle <@animalabs/chronicle package dir>]
//                   [--loginctl <absolute loginctl>]
//
// Live template: plan -> prepare -> verify -> start (fd 0, fd 5, file) -> readback while running and stopped
// -> prepare an agreement-only candidate and restart the deployed unit -> stop -> remove -> first start again.
// The plain scenario checks mock
// with no values. Every start of the unit runs `kitchen verify --local`
// first (the unit's ExecStartPre=); the summary records that it ran. Then run a fresh plain agent through the same chain.
// Every step is a fresh process with a login's environment only (HOME, USER, LOGNAME, PATH=/usr/bin:/bin, LANG,
// XDG_RUNTIME_DIR) plus a non-credential-shaped secret canary that may reach only the private value files. There is no seam in the CLI: with
// --cook-repo the engine's own `verify_cook` holds a real cook checkout at the reviewed commit, and with --chronicle
// the stand-in Host writes the store using the real Chronicle. Readback parses the copied logs without opening a store. What stands in (Bun as cook's runtime, the Host, OKFy, the
// service manager) is listed in test/kitchen/world.mjs and in the summary. No network is used; nothing is fetched.
// The receipts, the decl, the service-manager calls and a summary are written to --evidence.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { treeInventory } from '../dist/kitchen/state.js';
import { PACK_FILES, world, assertBundleDropin, bindRecipe, BUNDLE_ENTRY, git, kitchen, sha256, splitTemplate } from '../test/kitchen/world.mjs';

const args = Object.fromEntries((() => { const a = process.argv.slice(2), out = []; for (let i = 0; i < a.length; i += 2) out.push([a[i].replace(/^--/u, ''), a[i + 1]]); return out; })());
for (const key of ['scratch', 'evidence']) if (!args[key] || !path.isAbsolute(args[key])) { console.error('usage: kitchen-e2e.mjs --scratch <abs> --evidence <abs> [--cook-repo <dir>] [--chronicle <dir>] [--loginctl <abs>]'); process.exit(2); }
if (fs.existsSync(args.scratch)) { console.error('the scratch directory must not exist'); process.exit(2); }
fs.mkdirSync(args.evidence, { recursive: true });

const CANARY = 'fixture-only: kitchen e2e environment canary';
const node = process.execPath;
const source = JSON.stringify({ ANTHROPIC_API_KEY: CANARY }) + '\n';
const startFrom = (step, file) => {
  fs.writeFileSync(file, source, { mode: 0o600 });
  const fd = fs.openSync(file, 'r');
  fs.unlinkSync(file);
  try { step('start-fd-5', ['start', '--secrets-fd', '5'], { stdio: ['ignore', 'pipe', 'pipe', 'ignore', 'ignore', fd] }); }
  finally { fs.closeSync(fd); }
};
function scenario(scratch, evidence, plain) {
  fs.mkdirSync(evidence, { recursive: true });
  const w = world({ scratch, node, plain, ...(!plain ? { liveDigest: sha256(CANARY), name: 'my-agent' } : {}), account: os.userInfo().username, cookRepo: args['cook-repo'] ?? null,
    chronicle: args.chronicle ?? null, loginctl: args.loginctl ?? null });
  bindRecipe(w, plain);
  if (!plain) fs.writeFileSync(w.decl, fs.readFileSync(w.decl, 'utf8').replace('    kind: git\n', '    kind: git\n    frozen: [meta/purpose.md]\n'));
  const staged = plain ? null : splitTemplate(w);
  fs.copyFileSync(w.decl, path.join(evidence, 'agent.yaml'));
  if (staged) fs.copyFileSync(staged.file, path.join(evidence, 'template.yaml'));
  const unrelated = path.join(w.home, 'existing');
  fs.mkdirSync(unrelated, { mode: 0o700 });
  fs.writeFileSync(path.join(unrelated, 'sentinel'), 'not part of this agent\n', { mode: 0o600 });
  const existing = treeInventory(unrelated);
  const store = treeInventory(w.inputs);

  const steps = [];
  let n = 0;
  const outputs = [];
  function step(label, argv, options = {}) {
    const result = kitchen(w, node, [...argv, '--decl', w.decl], { extraEnv: { ANTHROPIC_API_KEY: CANARY }, ...options });
    outputs.push(result.stdout, result.stderr);
    const file = String(++n).padStart(2, '0') + '-' + label + '.json';
    fs.writeFileSync(path.join(evidence, file), JSON.stringify(result.receipt, null, 2) + '\n');
    const core = result.receipt?.core ?? {};
    const red = Array.isArray(core.checks) ? core.checks.filter(check => !check.ok).map(check => check.name) : [];
    const row = { step: label, argv: ['node', BUNDLE_ENTRY, ...argv, '--decl', '<scratch>/agent.yaml'], exit: result.status, stdout_lines: result.lines, stderr_bytes: result.stderr.length,
      environment_names: Object.keys(result.env).sort(), error_code: core.error_code ?? null, changed: core.changed ?? null, red_checks: red, receipt: file };
    steps.push(row);
    console.log(JSON.stringify(row));
    return result;
  }

  const started = new Date().toISOString();
  const freshHome = treeInventory(w.home);
  const plan = step('plan', ['plan']);
  const planWritesNothing = JSON.stringify(treeInventory(w.home)) === JSON.stringify(freshHome);
  const prepared = step('prepare', ['prepare']);
  const build = prepared.receipt?.core?.request_id;
  const archive = staged && build ? path.join(w.root, 'kitchen', 'releases', build, 'template.yaml') : null;
  const seedInitialized = staged && fs.existsSync(w.paths.pack) && git(['-C', w.paths.pack, 'rev-parse', 'HEAD']) === w.seedCommit
    && Object.entries(PACK_FILES).every(([leaf, bytes]) => fs.readFileSync(path.join(w.paths.pack, leaf), 'utf8') === bytes);
  const templateArchived = archive !== null && fs.existsSync(archive) && fs.readFileSync(archive).equals(staged.bytes)
    && (fs.statSync(archive).mode & 0o777) === 0o400;
  const storeUnchanged = JSON.stringify(treeInventory(w.inputs)) === JSON.stringify(store);
  step('verify', ['verify']);
  if (plain) step('start', ['start']);
  else {
    // Use a real anonymous pipe for fd 0, not Node's spawnSync input socket.
    step('start-fd-0', ['start', '--secrets-fd', '0'], { stdin: source, shell: 'cat | "$@"' });
    const stopBetween = label => {
      const stop = spawnSync(path.join(w.tools, 'systemctl'), ['--user', 'stop', w.unit],
        { env: { HOME: w.home, PATH: '/usr/bin:/bin' } });
      steps.push({ step: label, exit: stop.status });
    };
    stopBetween('stop-after-fd-0');
    startFrom(step, path.join(w.scratch, 'descriptor-input'));
    stopBetween('stop-after-fd-5');
    // README's two install commands, literally, under the fresh fixture home.
    const installed = spawnSync('/bin/sh', ['-ec', 'install -d -m 0700 "$HOME/.config/connectome-secrets"\n' +
      'install -m 0600 /dev/null "$HOME/.config/connectome-secrets/my-agent.json"'],
      { env: { HOME: w.home, PATH: '/usr/bin:/bin' }, encoding: 'utf8' });
    steps.push({ step: 'readme-install', exit: installed.status });
    outputs.push(installed.stdout, installed.stderr);
    if (installed.status === 0) fs.writeFileSync(w.paths.secrets_file, source);
    step('start-file', ['start']);
  }
  const busy = step('readback-running', ['readback']);
  // The operator stops the unit (here: the stand-in service manager), and reads back after the stop.
  const stop = spawnSync(path.join(w.tools, 'systemctl'), ['--user', 'stop', w.unit]);
  steps.push({ step: 'stop', exit: stop.status, argv: ['<scratch>/tools/systemctl', '--user', 'stop', w.unit], note: 'operator action on the stand-in service manager' });
  const roots = plain ? [] : [w.paths.pack, w.paths.store];
  const inventory = () => roots.map(root => treeInventory(root));
  function stoppedReadback(label) {
    const before = inventory();
    const sections = step(label, ['readback']).receipt?.core?.readback;
    return { state: sections?.state, milestone: sections?.milestone, config: sections?.config,
      request_id: sections?.config?.request_id, live_inventory_unchanged: JSON.stringify(before) === JSON.stringify(inventory()) };
  }
  const back = stoppedReadback('readback');
  step('prepare-again', ['prepare']);
  step('verify-again', ['verify']);
  let candidate = null;
  if (plain) step('start-stopped', ['start']);
  else {
    const marker = JSON.parse(fs.readFileSync(path.join(w.root, 'kitchen', 'state', 'pack.json'), 'utf8'));
    fs.writeFileSync(w.decl, JSON.stringify({ ...staged.instance, agreed: { pack: marker.frozen.sha256 } }, null, 2) + '\n');
    candidate = step('prepare-candidate', ['prepare']).receipt?.core ?? null;
    // Only the deployed files, not the candidate declaration or its store, may feed a manager restart.
    fs.rmSync(staged.file);
    const restart = spawnSync(path.join(w.tools, 'systemctl'), ['--user', 'restart', w.unit], { env: { HOME: w.home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' } });
    steps.push({ step: 'restart-deployed', exit: restart.status, note: 'operator restart through the loaded unit; candidate not activated' });
  }
  const stopAgain = spawnSync(path.join(w.tools, 'systemctl'), ['--user', 'stop', w.unit]);
  steps.push({ step: 'stop-again', exit: stopAgain.status, argv: ['<scratch>/tools/systemctl', '--user', 'stop', w.unit], note: 'operator action on the stand-in service manager' });
  const again = stoppedReadback('readback-after-restart');
  const removed = step('remove', ['remove']).receipt?.core;
  const unitLink = path.join(w.paths.unit_dir, w.unit), keep = path.join(w.root, 'kitchen');
  const artifactsAbsent = [unitLink, unitLink + '.d', path.join(w.paths.unit_dir, 'default.target.wants', w.unit),
    path.join(w.root, 'current'), ...['unit-locator', 'local-check.json', 'retire.json', 'retire-step'].map(leaf => path.join(keep, leaf))]
    .every(file => { try { fs.lstatSync(file); return false; } catch (error) { return error.code === 'ENOENT'; } });
  // Go back to the same declaration and input bytes as the original deployment, not the agreement-only candidate.
  if (!plain) {
    fs.writeFileSync(w.decl, JSON.stringify(staged.instance, null, 2) + '\n');
    fs.writeFileSync(staged.file, staged.bytes, { flag: 'wx', mode: 0o400 });
  }
  const startedAgain = step('start-after-remove', ['start']).receipt?.core;
  assertBundleDropin(startedAgain?.local_check?.file);
  const journal = path.join(w.tools, 'fake-systemd', w.unit + '.journal');
  const journalLines = fs.existsSync(journal) ? fs.readFileSync(journal, 'utf8').split('\n') : [];
  const providerChecks = journalLines.filter(line => line === 'stand-in Host: provider environment verified').length;
  const hostTurns = journalLines.filter(line => line === (plain ? 'mock host: one plain mock turn done' : 'mock host: one mock turn done')).length;
  const unitStarts = journalLines.filter(line => line.startsWith('{')).map(line => { try { const r = JSON.parse(line); return { op: r.op, local_only: r.core?.local_only === true, exit: r.meta?.exit, request_id: r.core?.request_id, policy_sha256: r.core?.policy_sha256,
      plugin_checks: r.core?.checks?.filter(check => check.name.startsWith('template.')) ?? [] }; } catch { return null; } }).filter(Boolean);

  // No token anywhere: the canary, and the token shapes of the publication gate, in every file of the world and the evidence.
  // Split as scripts/check_public.py splits it, so that this file does not match its own rule.
  const TOKEN = new RegExp(String.raw`(?:ghp|github_pat|glpat)_[A-Za-z0-9_]{12,}|xox[baprs]-[A-Za-z0-9-]{12,}|\bsk-[A-Za-z0-9_-]{16,}|\bhvs\.[A-Za-z0-9_-]+|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|` + '-----BEGIN [A-Z ]*' + 'PRIVATE KEY' + '-----', 'u');
  const scanned = [], hits = [];
  const allowed = plain ? [] : [w.paths.secrets_file, path.join(w.root, 'builds', build ?? 'absent', 'secrets.env')];
  const walk = dir => {
    for (const leaf of fs.readdirSync(dir)) {
      const full = path.join(dir, leaf), info = fs.lstatSync(full);
      if (info.isDirectory()) walk(full);
      else if (info.isFile()) {
        const bytes = fs.readFileSync(full);
        scanned.push(full);
        if ((!allowed.includes(full) && bytes.includes(CANARY)) || TOKEN.test(bytes.toString('latin1'))) hits.push(path.relative(w.scratch, full));
      }
    }
  };
  walk(w.scratch);
  const evidenceFiles = fs.readdirSync(evidence).map(leaf => path.join(evidence, leaf)).filter(file => fs.statSync(file).isFile());
  for (const file of evidenceFiles) { const bytes = fs.readFileSync(file); if (bytes.includes(CANARY) || TOKEN.test(bytes.toString('latin1'))) hits.push('evidence/' + path.basename(file)); }

  for (const output of outputs) if (output?.includes(CANARY) || TOKEN.test(output ?? '')) hits.push('captured CLI output');
  const calls = fs.existsSync(path.join(w.tools, 'fake-systemd/calls.log')) ? fs.readFileSync(path.join(w.tools, 'fake-systemd/calls.log'), 'utf8').trim().split('\n') : [];
  const guardLog = path.join(w.root, 'kitchen/systemctl-calls.log');
  const tool = (argv) => spawnSync(argv[0], argv.slice(1), { encoding: 'utf8' }).stdout.trim();
  const summary = {
    scenario: plain ? 'kitchen-2i-mock-plain' : 'kitchen-2i-live-bundle-memory-template', started, finished: new Date().toISOString(),
    host: { uname: tool(['uname', '-srm']), node: process.version, git: tool(['git', '--version']), account_uid: process.geteuid(), home_is_fresh: true, gitconfig_in_home: fs.existsSync(path.join(w.home, '.gitconfig')) },
    real: { cli: BUNDLE_ENTRY + ' (no seam)', engine: 'src/engine.ts dispatch; real adapter: <cli> --spec', cook_checkout: args['cook-repo'] ? 'a clone of a real cook bundle at COOK_COMMIT; the adapter\'s verify_cook holds it' : 'synthetic (verify_cook would refuse)',
      chronicle: args.chronicle ? 'the real package handed in (' + JSON.parse(fs.readFileSync(path.join(args.chronicle, 'package.json'), 'utf8')).version + ')' : 'test/kitchen/fake-chronicle', loginctl: args.loginctl ?? 'stand-in', git: '/usr/bin/git' },
    stand_ins: [
      'cook\'s strict source detection and external lock rows (the stand-in refuses an MCP server without a source block under --strict, as pinned cook does, and records source.external servers as {name, command})','Bun as cook\'s runtime (inputs/bun: builds nothing, fetches nothing)', 'the Host (mock-host.mjs: one mock turn that records the first-start bundle-memory state)', 'OKFy (the host\'s /usr/bin/python3 with a root-owned standard-library file as its script: the external-server shape the engine checks; never run by a mock start)',
      'the user service manager (tools/systemctl: keeps the unit definition it loaded until daemon-reload, as systemd does, and answers DropInPaths, ExecStartPre and NeedDaemonReload from it; on restart runs every loaded ExecStartPre=, then ExecStart once; an empty ExecStartPre= resets the list and a \'-\' prefix ignores a failure, for execution and show alike; no systemd unit runs)', 'the host repository and the framework, context-manager and membrane archives (synthetic)', 'the memory seed pack (synthetic, the Host\'s layout)'],
    network: 'no network was used; build.network is public, and the receipts label the build "not offline"',
    steps, service_manager_calls: calls, guard_log: fs.existsSync(guardLog) ? fs.readFileSync(guardLog, 'utf8').trim().split('\n').map(line => line.split(' ').slice(1).join(' ')) : [],
    readback_running: busy.receipt?.core?.readback?.state?.status ?? null,
    readback_stopped: [back, again],
    preparation: { plan_wrote_nothing: planWritesNothing, seed_initialized: seedInitialized,
      archived_template: templateArchived, input_store_unchanged: storeUnchanged,
      existing_directory_unchanged: JSON.stringify(treeInventory(unrelated)) === JSON.stringify(existing),
      provenance: plan.receipt?.core?.template ?? null },
    retirement: { classification: removed?.classification, confirmed: removed?.confirmed, artifacts_absent: artifactsAbsent,
      next_activation: startedAgain?.activation, retained_build_reused: startedAgain?.request_id === build },
    deployed: prepared.receipt?.core?.request_id ?? null, candidate: candidate?.request_id ?? null,
    unit_local_checks: unitStarts, host_turns: hostTurns, live_provider_checks: providerChecks,
    token_scan: { canary_in_caller_environment: 'ANTHROPIC_API_KEY (fixture canary, not a real credential)', files_scanned: scanned.length + evidenceFiles.length, allowed_value_files: allowed.map(file => path.relative(w.scratch, file)), hits },
    all_exits: steps.filter(s => 'exit' in s).map(s => s.step + '=' + s.exit).join(' '),
  };
  fs.writeFileSync(path.join(evidence, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  const ok = summary.stand_ins.every(item => typeof item === 'string') && summary.stand_ins[4].includes("a '-' prefix")
    && steps.every(s => s.exit === 0) && hits.length === 0 && hostTurns === (plain ? 3 : 5) && providerChecks === (plain ? 0 : 5)
    && removed?.classification === 'deployed' && removed?.confirmed && artifactsAbsent
    && startedAgain?.activation === 'first' && startedAgain?.request_id === build
    && planWritesNothing && storeUnchanged && summary.preparation.existing_directory_unchanged && !summary.host.gitconfig_in_home
    && summary.readback_running === (plain ? 'unsupported' : 'not_read')
    && summary.readback_stopped.every(row => row.live_inventory_unchanged && row.request_id === summary.deployed
      && row.milestone?.status === 'unsupported' && row.milestone.evidence === null
      && (plain ? row.state?.status === 'unsupported' : row.state?.status === 'ok' && row.state.template?.sessionCount === 1
        && row.state.template?.loggedReviewSlots === 1 && row.state.template?.packDnaSha256 === w.dna))
    && (plain || (summary.candidate && summary.candidate !== summary.deployed && seedInitialized && templateArchived
      && summary.preparation.provenance?.commit_observed === 'not observed' && summary.preparation.provenance.bytes_verified === true
      && back.config?.caller.matches_deployed === true && again.config?.caller.reason === 'E_INPUT_MISSING'
      && JSON.stringify(again.config.template) === JSON.stringify(summary.preparation.provenance)))
    && unitStarts.length === (plain ? 3 : 5) && unitStarts.every(r => r.op === 'verify' && r.local_only && r.exit === 0
      && r.request_id === summary.deployed && r.policy_sha256 === prepared.receipt?.core?.policy_sha256
      && (plain ? r.plugin_checks.length === 0 : r.plugin_checks.some(check => check.name === 'template.memory.dna' && check.ok)
        && r.plugin_checks.every(check => check.ok)));
  console.log(JSON.stringify({ ok, scenario: summary.scenario, token_hits: hits.length, evidence }));
  return ok;
}
const bundle = scenario(path.join(args.scratch, 'bundle-memory'), path.join(args.evidence, 'bundle-memory'), false);
const plain = scenario(path.join(args.scratch, 'plain'), path.join(args.evidence, 'plain'), true);
process.exitCode = bundle && plain ? 0 : 1;
