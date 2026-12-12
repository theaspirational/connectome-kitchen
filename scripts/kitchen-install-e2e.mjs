#!/usr/bin/env node
// Public bundle + real util-linux PTY, local Git and the stand-in service manager. Run under no-ip.mjs.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BUNDLE_CLI, assertBundleDropin, bindRecipe, kitchen, sha256, world } from '../test/kitchen/world.mjs';
import { commit, load, mkdir, templateRepository, write } from '../test/kitchen/fetch-world.mjs';
import { TOFU } from '../dist/kitchen/new.js';

const options = Object.fromEntries(process.argv.slice(2).flatMap((value, i, all) =>
  i % 2 === 0 ? [[value.slice(2), all[i + 1]]] : []));
for (const key of ['scratch', 'evidence', 'cook-repo'])
  assert.ok(options[key] && path.isAbsolute(options[key]), 'need --' + key + ' <absolute dir>');
assert.equal(fs.existsSync(options.scratch), false);
mkdir(options.evidence);
const node = process.execPath;
const canary = 'fixture-install-value-7F435d221';
const secret = JSON.stringify({ ANTHROPIC_API_KEY: canary }) + '\n';
const account = os.userInfo();
const paths = [];
const evidence = file => path.join(options.evidence, file);
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const rewriteNote = /agent\.yaml will be rewritten as JSON; comments are not kept/gu;
const ttyError = /cannot open the terminal for input .*log in as the agent account/u;

function writeYaml(file, doc) {
  const flow = value => value !== null && typeof value === 'object' && !Array.isArray(value)
    ? '{' + Object.entries(value).map(([key, child]) => key + ': ' + flow(child)).join(', ') + '}'
    : JSON.stringify(value);
  fs.writeFileSync(file, '# Operator comment\n' + Object.entries(doc)
    .map(([key, value]) => key + ': ' + flow(value)).join('\n') + '\n');
  return fs.readFileSync(file);
}

function fixture(label) {
  const w = world({ scratch: path.join(options.scratch, label), node, account: account.username,
    cookRepo: options['cook-repo'], chronicle: options.chronicle, name: 'friend-agent', plain: true, liveDigest: sha256(canary) });
  bindRecipe(w, true);
  const t = templateRepository(w, template => {
    template.install = { prompts: {
      name: { label: 'Agent name', required: true, default: w.name, validation: { pattern: '^[a-z][a-z0-9-]{0,30}$' } },
      home: { label: 'Deployment home', default: w.home },
      'paths.secrets_file': { label: 'Private secrets file', default: w.paths.secrets_file },
      'agent.model': { label: 'Select a model', help: 'Choose the fixture model.', required: true,
        default: 'small', choices: ['small', 'large'] },
      'tools.systemctl': { label: 'Manager executable', required: true },
      'tools.loginctl': { label: 'Linger executable', required: true },
    } };
    if (label === 'abort') {
      const alternate = w.paths.store + '-other';
      template.install.prompts['paths.data_dir'] = {
        label: 'Data directory', default: alternate, validation: { enum: [alternate] },
      };
    }
  });
  const dir = path.join(w.scratch, 'operator'), decl = path.join(dir, 'agent.yaml');
  const from = ['install', '--from', t.directory, '--dir', dir];
  const resume = ['install', '--decl', decl];
  const answer = path.join(w.scratch, 'answers.yaml');
  const values = { name: w.name, 'agent.model': 'large', 'tools.systemctl': w.tools + '/systemctl', 'tools.loginctl': w.tools + '/loginctl' };
  fs.writeFileSync(answer, Object.entries(values).map(([key, value]) => key + ': ' + JSON.stringify(value)).join('\n') + '\n');
  return { ...w, t, dir, decl, from, resume, answer, values };
}

function assertResult(result, status, code) {
  assert.equal(result.lines, 1, 'exactly one JSON receipt');
  assert.equal(result.status, status, JSON.stringify({ step: result.receipt?.core.failed_step, msg: result.receipt?.core.msg }));
  assert.equal(result.receipt.meta.exit, status);
  assert.equal(result.receipt.core.error_code, code);
  return result.receipt.core;
}

function run(w, label, argv, status = 0, code, input, expectedNote) {
  const result = kitchen(w, node, argv, { stdin: input });
  for (const text of [result.stdout, result.stderr]) assert.ok(!text.includes(canary), 'installer output exposed the canary');
  assert.doesNotMatch(result.stderr, /\x1b/u, 'non-TTY output uses no ANSI');
  if (expectedNote) assert.match(result.stderr, expectedNote);
  const core = assertResult(result, status, code);
  write(evidence(label + '.json'), result.receipt);
  return core;
}

async function terminal(w, label, argv, replies, exit = 0, code, noColor = false, { unreadable = false, descriptor } = {}) {
  const receipt = evidence(label + '.json');
  const invocation = [node, BUNDLE_CLI, ...argv].map(quote).join(' ');
  // Deliberately enable terminal echo: hidden entry must turn it off itself.
  const script = 'before=$(stty -g); ' +
    (unreadable ? 'terminal=$(tty); chmod 0200 "$terminal" && [ ! -r "$terminal" ] || exit 89; ' : '') +
    invocation + ' > ' + quote(receipt) + (descriptor ? ' 3< ' + quote(descriptor) : '') +
    (unreadable ? '; rc=$?; chmod 0600 "$terminal"; (exit "$rc")' : '') +
    '; rc=$?; [ "$(stty -g)" = "$before" ] || exit 88; exit "$rc"';
  const child = spawn('/usr/bin/script', ['--quiet', '--flush', '--return', '--echo', 'always', '--command', script, '/dev/null'], {
    cwd: w.home, stdio: ['pipe', 'pipe', 'pipe'],
    env: { HOME: w.home, USER: account.username, LOGNAME: account.username, PATH: '/usr/bin:/bin', TERM: 'xterm',
      ...(noColor && { NO_COLOR: '1' }) },
  });
  child.stdin.on('error', () => {}); // It can close on a refusal.
  let cursor = 0, output = '', errors = '', index = 0;
  const feed = chunk => {
    output += chunk.toString('utf8');
    if (index === replies.length) return;
    const [cue, answer] = replies[index];
    const match = output.indexOf(cue, cursor);
    if (match < 0) return;
    index++;
    cursor = match + cue.length;
    child.stdin.write(answer);
  };
  child.stdout.on('data', feed);
  child.stderr.on('data', chunk => { errors += chunk.toString('utf8'); });
  const timeout = setTimeout(() => { child.kill('SIGKILL'); }, 30000);
  let status;
  try {
    status = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  } finally { clearTimeout(timeout); }
  assert.ok(!output.includes(canary) && !errors.includes(canary), 'PTY exposed the hidden canary');
  if (noColor) assert.doesNotMatch(output, /\x1b/u, 'NO_COLOR uses no ANSI even on a TTY');
  fs.writeFileSync(evidence(label + '.tty.txt'), output);
  assert.equal(index, replies.length, output + errors);
  const stdout = fs.readFileSync(receipt, 'utf8');
  assert.ok(!stdout.includes(canary), 'receipt exposed the canary');
  const core = assertResult({ status, receipt: JSON.parse(stdout), lines: stdout.trimEnd().split('\n').length }, exit, code);
  return { core, output };
}

function active(w, core, model, operatorFile) {
  assert.deepEqual(Object.keys(core.steps), ['fetch', 'plan', 'prepare', 'verify', 'start']);
  const started = core.steps.start.core;
  assertBundleDropin(started.local_check.file);
  const receipts = path.join(w.root, 'kitchen', 'receipts');
  for (const op of ['fetch', 'prepare', 'start']) {
    const file = fs.readdirSync(receipts).filter(file => file.endsWith('-' + op + '.json')).sort().at(-1);
    assert.ok(file);
    assert.equal(load(path.join(receipts, file)).meta.exit, 0);
  }
  const state = spawnSync(w.tools + '/systemctl', ['--user', 'is-active', w.unit], { encoding: 'utf8' });
  assert.equal(state.stdout.trim(), 'active');
  const build = fs.realpathSync(path.join(w.root, 'current'));
  assert.equal(load(path.join(build, 'cook-recipe.json')).agent.model, model);
  assert.equal(fs.statSync(w.paths.secrets_file).mode & 0o7777, 0o600);
  assert.equal(fs.statSync(path.dirname(w.paths.secrets_file)).mode & 0o7777, 0o700);
  assert.deepEqual(load(w.paths.secrets_file), operatorFile ? JSON.parse(secret) : {});
  assert.match(fs.readFileSync(path.join(build, 'secrets.env'), 'utf8'), /^ANTHROPIC_API_KEY=/mu);
  return build;
}

function scan(root, allowed) {
  let count = 0;
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      if (entry.isFile() && !allowed.has(file)) {
        assert.ok(!fs.readFileSync(file).includes(canary), 'canary found outside the allowed file paths: ' + file);
        count++;
      }
    }
  };
  walk(root);
  return count;
}

try {
  const w = fixture('interactive');
  const publicReplies = [
    ['continue? [y/N]', 'y\r'], ['Agent name', 'Bad Name\r'], ['missing or invalid; try again.', '\r'],
    ['Deployment home', '\r'], ['Private secrets file', '\r'],
    ['Select a model', '\x1b[B\r'], ['Manager executable', w.values['tools.systemctl'] + '\r'],
    ['Linger executable', w.values['tools.loginctl'] + '\r'],
  ];
  const interactive = await terminal(w, 'interactive', w.from, [...publicReplies, ['(hidden):', canary + '\r']]);
  assert.match(interactive.output, /template.yaml SHA-256: [a-f0-9]{64}/u);
  assert.match(interactive.output, /2\) large/u);
  assert.match(interactive.output, /› 2\) large/u); // Down+Return selected the second entry.
  assert.match(interactive.output, /┌─ ◆ .*Trust the template/u);
  assert.match(interactive.output, /⠋/u); // Busy frame in the rich renderer.
  assert.match(interactive.output, /Bad Name/u); // Public entry really echoed, unlike the secret.
  const deployedA = active(w, interactive.core, 'large', true);
  const original = fs.readFileSync(w.decl);
  assert.deepEqual(load(w.decl).extends, w.t.ref);

  const automated = fixture('automated');
  const noninteractive = [...automated.from, '--answers', automated.answer, '--secrets-fd', '0', '--yes'];
  const ci = run(automated, 'answers-fd', noninteractive, 0, undefined, secret, /Trust on first use:/u);
  assert.equal(ci.warning, TOFU);
  const buildCI = active(automated, ci, 'large', false);

  const refusal = fixture('refusal');
  const rejected = await terminal(refusal, 'decline-trust', refusal.from, [['continue? [y/N]', 'n\r']], 1, 'E_ABORTED');
  assert.match(rejected.output, /Resume:/u);
  assert.equal(fs.existsSync(refusal.inputs), false);
  assert.equal(fs.existsSync(refusal.paths.secrets_file), false);
  assert.deepEqual(load(refusal.decl).extends, refusal.t.ref);
  const unreadable = { unreadable: true };
  const noConfirm = await terminal(refusal, 'unreadable-confirm', [...refusal.resume, '--answers', refusal.answer],
    [], 2, 'E_CONTRACT', true, unreadable);
  assert.equal(noConfirm.core.failed_step, 'confirm');
  assert.match(noConfirm.output, ttyError);
  const noAnswers = await terminal(refusal, 'unreadable-answers', [...refusal.resume, '--yes'],
    [], 2, 'E_CONTRACT', true, unreadable);
  assert.equal(noAnswers.core.failed_step, 'answers');
  assert.match(noAnswers.output, ttyError);

  const abort = fixture('abort');
  const abortAtSecret = await terminal(abort, 'abort', abort.from, [
    ['continue? [y/N]', 'y\r'], ['Agent name', '\r'], ['Deployment home', '\r'], ['Private secrets file', '\r'],
    ['Select a model', '2\r'], ['Manager executable', abort.values['tools.systemctl'] + '\r'],
    ['Linger executable', abort.values['tools.loginctl'] + '\r'], ['Data directory', '\r'], ['(hidden):', canary + '\u0003'],
  ], 1, 'E_ABORTED', true);
  assert.equal(abortAtSecret.core.failed_step, 'secrets');
  assert.match(abortAtSecret.output, /\(arrows or number\): 2\r+\n/u);
  assert.deepEqual(load(abort.decl).extends, abort.t.ref);
  assert.equal(fs.existsSync(path.dirname(abort.paths.secrets_file)), false);
  assert.equal(fs.existsSync(abort.inputs), false);
  const automationResume = [...abort.resume, '--answers', abort.answer, '--secrets-fd', '0', '--yes'];

  // Out-of-layout refusal, no installation writes or secret collection. Fix the non-secret answer and resume.
  write(abort.answer, { ...abort.values, home: abort.home, 'paths.secrets_file': '/outside/secret/values' });
  const outside = run(abort, 'outside', automationResume, 2, 'E_DECL', secret);
  assert.equal(outside.failed_step, 'answers');
  assert.match(outside.msg, /paths.secrets_file: must lie strictly inside home/u);
  assert.equal(fs.existsSync(abort.inputs), false);
  write(abort.answer, { ...abort.values, 'agent.model': undefined });
  const missing = run(abort, 'missing-answer', automationResume, 2, 'E_DECL', secret);
  assert.deepEqual(missing.required_prompts, ['agent.model']); // An unanswered required default is not enough.
  assert.equal(fs.existsSync(abort.inputs), false);
  write(abort.answer, abort.values);

  const secretsDir = path.dirname(abort.paths.secrets_file);
  const outsideDir = path.join(abort.scratch, 'not-the-secrets-directory');
  mkdir(outsideDir);
  mkdir(path.dirname(secretsDir));
  fs.symlinkSync(outsideDir, secretsDir);
  run(abort, 'secrets-dir-link', automationResume, 1, 'E_HOST_PREREQ', secret);
  assert.deepEqual(fs.readdirSync(outsideDir), []);
  fs.unlinkSync(secretsDir);

  const handEdited = load(abort.decl);
  handEdited.paths.data_dir = abort.paths.store;
  const handEditedYaml = writeYaml(abort.decl, handEdited);
  write(abort.answer, { ...abort.values, home: abort.home, 'paths.secrets_file': abort.paths.secrets_file });
  const noSecrets = await terminal(abort, 'unreadable-secrets', [...abort.resume, '--answers', abort.answer, '--yes'],
    [], 2, 'E_CONTRACT', true, unreadable);
  assert.equal(noSecrets.core.failed_step, 'secrets');
  assert.match(noSecrets.output, ttyError);
  assert.match(noSecrets.core.msg, /--secrets-fd/u);
  assert.deepEqual(fs.readFileSync(abort.decl), handEditedYaml);
  fs.renameSync(abort.tools + '/systemctl', abort.tools + '/disabled-systemctl');
  const terminalResume = [...abort.resume, '--answers', abort.answer, '--secrets-fd', '3', '--yes'];
  const ttyWithDescriptor = { ...unreadable, descriptor: w.paths.secrets_file };
  const red = await terminal(abort, 'refusal-prepare', terminalResume, [], 1, 'E_HOST_PREREQ', true, ttyWithDescriptor);
  assert.equal(red.core.failed_step, 'prepare');
  assert.deepEqual(Object.keys(red.core.steps), ['fetch', 'plan', 'prepare']);
  assert.deepEqual(red.core.steps.prepare.core.externals, {});
  assert.deepEqual(red.core.externals, {});
  const keptFailure = fs.readdirSync(path.join(abort.root, 'kitchen', 'receipts')).find(file => file.endsWith('-prepare.json'));
  assert.deepEqual(load(path.join(abort.root, 'kitchen', 'receipts', keptFailure)).core.externals, {});
  assert.match(red.core.resume, /--secrets-fd 3 --yes$/u);
  assert.equal([...red.output.matchAll(rewriteNote)].length, 1);
  assert.match(red.output, /Keeping existing value for paths\.data_dir/u);
  assert.deepEqual(red.core.retained_invalid_optional_prompts, ['paths.data_dir']);
  assert.equal(load(abort.decl).paths.data_dir, abort.paths.store);
  fs.renameSync(abort.tools + '/disabled-systemctl', abort.tools + '/systemctl');
  const resumed = await terminal(abort, 'resume', terminalResume, [], 0, undefined, true, ttyWithDescriptor);
  assert.equal([...resumed.output.matchAll(rewriteNote)].length, 0);
  assert.equal(resumed.core.warning, undefined); // Already pinned, not following HEAD.
  const buildResume = active(abort, resumed.core, 'large', false);
  await terminal(abort, 'unreadable-resume-no-questions', [...abort.resume, '--secrets-fd', '3', '--yes'],
    [], 0, undefined, true, ttyWithDescriptor);
  assert.equal(load(abort.decl).paths.data_dir, abort.paths.store);

  const update = ['update', '--decl', w.decl];
  await terminal(w, 'update-unreadable-no-questions', [...update, '--interactive'], [], 0, undefined, true, unreadable);
  w.t.template.install.prompts['settings.greeting'] = { label: 'New greeting', required: true, default: 'hello' };
  write(path.join(w.t.directory, 'template.yaml'), w.t.template);
  const next = commit(w.t.directory);
  const blocked = run(w, 'update-required', update, 2, 'E_DECL');
  assert.deepEqual(blocked.required_prompts, ['settings.greeting']);
  run(w, 'update-pipe-is-not-tty', [...update, '--interactive'], 2, 'E_DECL', 'hello\n');
  const unreadableUpdate = await terminal(w, 'update-unreadable-question', [...update, '--interactive'],
    [], 2, 'E_CONTRACT', true, unreadable);
  assert.match(unreadableUpdate.core.msg, ttyError);
  assert.deepEqual(fs.readFileSync(w.decl), original);
  assert.equal(fs.realpathSync(path.join(w.root, 'current')), deployedA);
  await terminal(w, 'update-cancelled', [...update, '--interactive'], [['New greeting', '\u0003']], 1, 'E_ABORTED');
  assert.deepEqual(fs.readFileSync(w.decl), original);
  const yaml = writeYaml(w.decl, load(w.decl));
  const preview = await terminal(w, 'update-preview', [...update, '--interactive', '--plan-only'], [['New greeting', 'preview only\r']]);
  assert.equal([...preview.output.matchAll(rewriteNote)].length, 0);
  assert.deepEqual(fs.readFileSync(w.decl), yaml);
  const updated = await terminal(w, 'update-interactive', [...update, '--interactive'], [['New greeting', 'hello from update\r']]);
  assert.equal(updated.core.activation, 'active');
  assert.equal([...updated.output.matchAll(rewriteNote)].length, 1);
  const installed = load(w.decl);
  assert.equal(installed.extends.commit, next);
  assert.equal(installed.settings.greeting, 'hello from update');
  assert.equal(installed.agent.model, 'large');
  const deployedB = fs.realpathSync(path.join(w.root, 'current'));
  assert.equal(fs.existsSync(path.join(deployedA, 'secrets.env')), false);
  paths.push(w.paths.secrets_file, ...[buildCI, buildResume, deployedB].map(build => path.join(build, 'secrets.env')));
  const files = scan(options.scratch, new Set(paths)) + scan(options.evidence, new Set());
  const summary = { ok: true, pty: 'util-linux script: stdin + stderr TTY; stdout separate', active_stand_in: true,
    arrow_selection: true, numbered_fallback: true, rich_frames_and_spinner: true, no_color_without_ansi: true,
    interactive_secret: true, descriptor_fd0: true, abort_at_hidden_input: true, resumed: true,
    unreadable_tty_fallback: true, unreadable_tty_refusal: true, retained_invalid_optional_answer: true,
    yaml_rewrite_warning: true, unattended_tofu_warning: true, failed_step_externals: true,
    trust_decline: true, out_of_layout_refused: true, missing_required_default_refused: true,
    refused_step: 'prepare', update_without_answers: 'E_DECL', interactive_update: 'active',
    canary_scan: { files, allowed: paths.length, hits_elsewhere: 0 } };
  write(evidence('summary.json'), summary);
  console.log(JSON.stringify(summary));
} finally {
  fs.rmSync(options.scratch, { recursive: true, force: true });
}
