#!/usr/bin/env node
// Render only what exists, including failed attempts and missing checklist rows.
import fs from 'node:fs';
import path from 'node:path';

const protocol = JSON.parse(fs.readFileSync(new URL('./protocol.json', import.meta.url)));
if (process.argv.length !== 3) {
  console.error('usage: node report.mjs results/');
  process.exit(2);
}

const root = path.resolve(process.argv[2]);
const targeted = new Set(['new', 'edit', 'secrets-file', 'fetch', 'plan', 'prepare', 'verify', 'start',
  'live-key', 'idle-replay', 'restart', 'stop-readback']);
const targets = ['mirror', 'plain', 'memory'];
const ordered = protocol.flatMap(([step, item, criterion]) =>
  (targeted.has(step) ? targets.map(t => t + '-' + step) : [step]).map(label => [label, item, criterion]));
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const exists = file => fs.existsSync(path.join(root, file));
const lines = [];
const safe = value => String(value).replace(/qual-canary-[a-f0-9]{40}/gu, '[withheld]').replace(/[\r\n|<>\x00-\x1f]/gu, ' ').replace(/[\\`*\[\]]/gu, '\\$&');
const rows = ordered.map(([step, item, criterion]) => {
  const file = path.join(root, step + '.json');
  let record;
  if (fs.existsSync(file)) {
    record = read(file);
    if (record.step !== step || record.criterion !== criterion ||
      ![true, false, null].includes(record.pass) || !['vm', 'synthetic'].includes(record.mode) ||
      !Array.isArray(record.evidence) || !record.exit_codes) throw new Error('malformed result for ' + step);
  }
  return { step, item, criterion, record };
});
const attempts = [];
for (const {step, criterion} of rows) {
  const dir = path.join(root, 'attempts', step);
  if (!fs.existsSync(dir)) continue;
  for (const entry of fs.readdirSync(dir).sort()) {
    const file = path.join(dir, entry, 'result.json');
    if (!fs.existsSync(file)) continue;
    const result = read(file);
    if (result.step !== step || result.criterion !== criterion || !['vm', 'synthetic'].includes(result.mode))
      throw new Error('malformed attempt for ' + step);
    attempts.push({result, file: path.relative(root, file)});
  }
}
const synthetic = [...rows.map(r => r.record), ...attempts.map(a => a.result)].some(r => r?.mode === 'synthetic');
const strictPrepare = ['plain', 'memory'].every(t =>
  attempts.some(({result}) => result.step === t + '-prepare' && result.network === 'off' && result.pass === true &&
    artifact(result, 'build-before.json')?.fresh === true));
lines.push('# Kitchen 0.1.0 — ' + (synthetic ? 'synthetic rehearsal (not qualification)' : 'qualification observations'), '',
  'Generated from recorded results only. The table shows the latest attempt; failed and retried attempts are retained.',
  'A registry reachability probe is not proof of all network isolation. Review the operator attestations and original evidence.',
  'Provider integration is not shown. The shipped bundle-memory milestone is unsupported; no Review success is inferred.', '');
if (synthetic) lines.push('**Synthetic observations are not evidence of real Host operation, systemd, or reboot.**', '');
if (!strictPrepare) lines.push('**The strict offline-after-fetch public prepare path was not demonstrated for both local templates.**',
  'A successful approved public retry does not tick that part of the original procedure.', '');

function artifact(record, leaf) {
  const relative = record?.evidence.find(p => path.basename(p) === leaf);
  if (typeof relative !== 'string' || !/^attempts\/[a-z0-9-]+\/[A-Za-z0-9_-]+\/[a-zA-Z0-9.-]+$/u.test(relative)
      || !exists(relative)) return null;
  return read(path.join(root, relative));
}
const setup = rows.find(r => r.step === 'setup').record;
const env = artifact(setup, 'environment.json');
lines.push('## Environment', '');
if (env) {
  for (const key of ['mode', 'account', 'uid', 'arch', 'kernel', 'cpus', 'mem_kib', 'systemd'])
    lines.push(`- ${key}: ${safe(env[key])}`);
  for (const line of env.os.split('\n').filter(l => /^(PRETTY_NAME|VERSION_ID)=/u.test(l))) lines.push('- ' + safe(line));
} else lines.push('Not recorded.');
lines.push('', '## Sealed inputs', '');
const inputs = artifact(setup, 'inputs.json');
if (inputs) {
  lines.push('Manifest SHA-256: ' + safe(inputs.manifest_sha256), '', '| File | SHA-256 |', '| --- | --- |');
  for (const [name, sum] of Object.entries(inputs.digests).sort(([a], [b]) => a.localeCompare(b)))
    lines.push(`| ${safe(name)} | ${safe(sum)} |`);
  lines.push('', 'Pin identities (additional to file digests):', '');
  for (const key of ['host', 'cook', 'node']) lines.push(`- ${key}: ${safe(inputs.pins[key])}`);
  for (const [target, pin] of Object.entries(inputs.pins.templates))
    lines.push(`- ${safe(target)} A: commit ${safe(pin.commit)}, manifest ${safe(pin.sha256)}`);
  lines.push(`- plain B: commit ${safe(inputs.pins.b.commit)}, manifest ${safe(inputs.pins.b.sha256)}`);
  for (const [key, pin] of Object.entries({ ...inputs.pins.bundles, ...inputs.pins.packages, okfy: inputs.pins.okfy }))
    if (pin) lines.push(`- ${safe(key)}${pin.version ? ' ' + safe(pin.version) : ''}: SHA-256 ${safe(pin.sha256)}` +
      (pin.commit ? ', commit ' + safe(pin.commit) : '') + (pin.integrity ? ', integrity ' + safe(pin.integrity) : ''));
  const framework = inputs.pins.packages?.['agent-framework'];
  if (framework?.provenance) lines.push('- Framework provenance: ' + safe(framework.provenance));
  for (const pin of inputs.pins.bun)
    lines.push(`- Bun ${safe(pin.version)} (all templates): SHA-256 ${safe(pin.sha256)}`);
  if (inputs.pins.stage_binary_isolation)
    lines.push('- Stager binary isolation: ' + safe(inputs.pins.stage_binary_isolation));
} else lines.push('Not recorded.');

function status(r) {
  if (r?.pass !== true) return r?.pass === false ? 'FAIL' : 'UNTESTED';
  if (r.network === 'public' && ['plain-prepare', 'memory-prepare'].includes(r.step) &&
    artifact(r, 'deviation.json')?.approval) return 'PASS (O6 public retry)';
  return 'PASS';
}
lines.push('', '## Checklist', '', '| Checklist item | Step | Criterion | Result | Network / detail | Exit codes | Evidence (relative to results/) |',
  '| --- | --- | --- | --- | --- | --- | --- |');
for (const {step, item, criterion, record} of rows) {
  const evidence = record?.evidence.map(p => safe(p) + (exists(p) ? '' : ' (missing)')).join(', ');
  const detail = [record?.network, record?.reason, record ? null : 'not run'].filter(Boolean).join('; ');
  lines.push(`| ${safe(item)} | ${step} | ${safe(criterion)} | ${status(record)} | ${safe(detail)} | ${safe(Object.entries(record?.exit_codes ?? {}).map(([k,v]) => k + '=' + v).join(', '))} | ${evidence ?? ''} |`);
}
lines.push('', '## Untested items', '');
for (const row of rows.filter(r => status(r.record) === 'UNTESTED')) lines.push(`- ${row.step}: ${safe(row.record ? row.criterion : 'no result')}`);
lines.push('', '## Network actions, deviations and other failed attempts', '');
let shown = 0;
for (const {result, file} of attempts) {
  const phase = artifact(result, 'phase.json');
  const deviation = artifact(result, 'deviation.json');
  if (phase || deviation || result.pass === false) {
    shown++;
    lines.push(`- ${safe(result.utc)} — ${result.step}: ${status(result)}` +
      [result.network, (deviation ?? phase)?.limit, (deviation ?? phase)?.approval && 'approval: ' + (deviation ?? phase).approval,
        phase?.operator_attestation && 'operator attested: ' + phase.phase, result.reason].filter(Boolean).map(v => '; ' + safe(v)).join('') +
      `; ${safe(file)}`);
  }
}
if (!shown) lines.push('None recorded.');
process.stdout.write(lines.join('\n') + '\n');
