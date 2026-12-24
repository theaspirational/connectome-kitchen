#!/usr/bin/env node
// Diagnostics report rules, never matched text. No private policy is stored here.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const RESERVED_EMAIL_DOMAINS = ['example.com', 'example.net', 'example.org', 'invalid', 'example', 'test', 'localhost'];
const ALLOWED_REPOS = {
  'anima-research': [
    'agent-framework',
    'connectome-cook',
    'connectome-host',
    'github-mcpl',
    'heartbeat-mcpl',
    'slack-mcpl',
    'terminal-sessions-mcp',
  ],
  theaspirational: [
    'connectome-bundle-memory-agent-template',
    'connectome-cook',
    'connectome-kitchen',
    'slack-mcpl',
    'telegram-bot-mcpl',
    'terminal-sessions-mcp',
    'zulip_mcp',
  ],
  'antra-tess': ['zulip_mcp'],
  // Official release downloads of Bun, and of Python on macOS (the prerequisite offer, src/kitchen/prerequisites.ts).
  'oven-sh': ['bun'],
  'astral-sh': ['python-build-standalone'],
};
const EMAIL =
  /[A-Za-z0-9.!#$%&*+=?^_`{|}~-]+@(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)*(?:[A-Za-z]{2,}|xn--[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)(?![A-Za-z0-9]|-[A-Za-z0-9]|\.[A-Za-z0-9-])/gu;
const EMAIL_TOKEN = /[A-Za-z0-9.!#$%&*+=?^_`{|}~@-]+/gu;
const EMAIL_CHAIN =
  /[^@]@[^@]*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)*(?:[A-Za-z]{2,}|xn--[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)(?![A-Za-z0-9]|-[A-Za-z0-9]|\.[A-Za-z0-9-])/u;
const rules = new Map([
  ['private path', /\/s[r]v(?:\/|\b)|\/home\/[\w.-]+|\/opt\/support-agents/u],
  ['IPv4 address', /\b(?:\d{1,3}\.){3}\d{1,3}\b/u],
  ['IPv6 address', /(?<!\w)(?:[a-fA-F0-9]{0,4}:){2,}[a-fA-F0-9:]+(?!\w)/u],
  ['provider token', /(?:ghp|github_pat|glpat)_[A-Za-z0-9_]{12,}|xox[baprs]-[A-Za-z0-9-]{12,}/u],
  ['API token', /\bsk-[A-Za-z0-9_-]{16,}|\bhvs\.[A-Za-z0-9_-]+/u],
  ['bot token or private key', /\b\d{8,10}:[A-Za-z0-9_-]{30,}|-----BEGIN .*PRIVAT[E] KEY-----/u],
  ['JWT', /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/u],
  ['secret store path', /(?:vault|secret)\/[a-z][\w-]+\/[\w\/-]+/iu],
  ['inventory key', /^\s*(?:ansible_host|ansible_user|hostname|user_name)\s*:/imu],
  ['literal credential', /^\s*(?:[A-Z_]*(?:TOKEN|PASSWORD|API_KEY|SECRET))\s*[:=]\s*(['"])[^\r\n]+\1\s*$/imu],
]);
function privateEmail(text) {
  for (const [token] of text.matchAll(EMAIL_TOKEN)) if (EMAIL_CHAIN.test(token)) return true;
  // Only test tokens containing @. This also keeps long generated lines cheap.
  for (const [token] of text.matchAll(EMAIL_TOKEN)) {
    if (!token.includes('@')) continue;
    for (const [address] of token.matchAll(EMAIL)) {
      const domain = address.split('@').at(-1).toLowerCase();
      if (
        domain !== 'users.noreply.github.com' &&
        !RESERVED_EMAIL_DOMAINS.some((d) => domain === d || domain.endsWith('.' + d))
      )
        return true;
    }
  }
  return false;
}
function privateHost(text) {
  return /\b[\w-]+\.(?:internal|lan|local|ts\.net)\b/iu.test(
    text.replace(/(['"`])bin\/Modules\/Setup\.local\1/gu, ' '),
  );
}
function unreviewed(text) {
  for (const [, owner, repo] of text.matchAll(/https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)/gu)) {
    if (!Object.hasOwn(ALLOWED_REPOS, owner) || !ALLOWED_REPOS[owner].includes(repo.replace(/\.git$/u, '')))
      return true;
  }
  return false;
}
rules.set('private hostname', { test: privateHost });
rules.set('non-public email address', { test: privateEmail });
rules.set('unreviewed repository identity', { test: unreviewed });
const decode = (data) => new TextDecoder('utf-8', { fatal: true }).decode(data);
const read = (file) => decode(fs.readFileSync(file));
export function policy(files) {
  const terms = new Set(
    files
      .flatMap((f) => read(f).split(/\r?\n/u))
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith('#')),
  );
  const result = new Map(rules);
  if (terms.size) {
    const pattern = [...terms].map((s) => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('|');
    result.set('denied identifier', new RegExp('(?<![\\p{L}\\p{N}_])(?:' + pattern + ')(?![\\p{L}\\p{N}_])', 'iu'));
  }
  return result;
}
// Duplicate keys, multiline scalars, aliases, tags and escapes are refused.
// Use the same strict parser as Kitchen so a last-wins object cannot hide a value.
function configViews(text, file) {
  if (/[\\\x85\u2028\u2029]/u.test(text)) throw Error();
  const { parseJson, parseYaml, scalarOrFlow } = require('../dist/kitchen/yaml.js');
  const views = [];
  function visit(value, parent = 'scalar') {
    if (Array.isArray(value)) {
      for (const child of value) visit(child, parent);
    } else if (value !== null && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        visit(key);
        visit(child, key);
      }
    } else views.push(String(value), 'scalar: ' + value, value + ':', parent + ': "' + value + '"');
  }
  if (/\.json$/iu.test(file)) visit(parseJson(text, { numbers: 'finite' }));
  else {
    if (text.includes("''")) throw Error();
    for (const part of text.split(/^---[ \t]*\r?$/mu)) {
      const doc = part.trim();
      if (!doc) continue;
      if (/^[{\[]/u.test(doc)) {
        try {
          visit(parseJson(doc, { numbers: 'finite' }));
        } catch {
          if (doc.includes('\n')) throw Error();
          visit(scalarOrFlow(doc, 1));
        }
      } else if (!doc.includes('\n') && !/:\s|:$|^-\s/u.test(doc)) visit(scalarOrFlow(doc, 1));
      else visit(parseYaml(doc));
    }
  }
  return views;
}
export function hits(text, file = '', active = rules) {
  const found = [],
    views = [text];
  if (/\.(?:ya?ml|json)$/iu.test(file)) {
    try {
      views.push(...configViews(text, file));
    } catch {
      found.push('config scalar syntax');
    }
  }
  for (const [name, rule] of active) if (views.some((v) => rule.test(v))) found.push(name);
  return found;
}
const git = (...args) =>
  execFileSync('git', args, { stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024 });
function scanHistory(range, blobs, active, report) {
  const fields = decode(
    git(
      'log',
      '--no-show-signature',
      '--format=%H%x00%B%x00Author %an <%ae>%x00Committer %cn <%ce>%x00',
      '--end-of-options',
      range,
      '--',
    ),
  ).split('\0');
  for (let i = 0; i < fields.length - 1; i += 4) {
    for (const [j, key] of ['message', 'author', 'committer'].entries())
      report(fields[i].trim() + ' ' + key, hits(fields[i + j + 1], '', active));
  }
  if (!blobs) return;
  for (const entry of decode(git('rev-list', '--objects', '--end-of-options', range, '--')).split('\n')) {
    const at = entry.indexOf(' ');
    if (at < 0) continue;
    const id = entry.slice(0, at),
      file = entry.slice(at + 1);
    if (!file || git('cat-file', '-t', id).toString().trim() !== 'blob') continue;
    const data = git('cat-file', 'blob', id);
    let text;
    try {
      text = decode(data);
    } catch {
      report(id, ['unreviewed binary historical blob']);
      continue;
    }
    report(id + ' historical blob', [...hits(file, '', active), ...hits(text, file, active)]);
  }
}
function main() {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'history-blobs': { type: 'boolean' },
      range: { type: 'string' },
      'deny-file': { type: 'string', multiple: true },
      'require-denylist': { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  if (v.help) {
    console.log('check-public [--range A..B [--history-blobs]] [--deny-file PATH] [--require-denylist] [FILES...]');
    return 0;
  }
  if (v['history-blobs'] && !v.range) {
    console.error('--history-blobs requires --range');
    return 2;
  }
  let active;
  try {
    active = policy([...(v['deny-file'] ?? []), process.env.CONNECTOME_PUBLIC_DENYLIST].filter((f) => f !== undefined));
  } catch {
    console.error('unable to read external denylist');
    return 2;
  }
  if (!active.has('denied identifier')) {
    if (v['require-denylist']) {
      console.error('--require-denylist needs a nonempty external denylist');
      return 2;
    }
    console.error('WARNING: no denylist terms loaded. Private identifiers are NOT checked.');
  }
  const names = positionals.length
    ? positionals
    : decode(git('ls-files', '--cached', '--others', '--exclude-standard', '-z'))
        .split('\0')
        .filter(Boolean);
  let failed = false;
  function report(label, found) {
    if (found.length) {
      failed = true;
      console.error(label, 'rejected public-content rule(s)', [...new Set(found)].join(', '));
    }
  }
  for (const file of new Set(names)) {
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
      if (positionals.length) report('input', ['missing or unreadable file']);
      continue;
    }
    const badName = hits(file, '', active);
    report(badName.length ? '[redacted path]' : file, [...badName, ...hits(read(file), file, active)]);
  }
  if (v.range) {
    try {
      scanHistory(v.range, v['history-blobs'], active, report);
    } catch {
      console.error('rejected: unable to scan requested commit range');
      return 1;
    }
  }
  if (!failed)
    console.log(
      'PASS: public content scan',
      v.range ? '(working tree + requested commit range)' : '(working tree only)',
    );
  return Number(failed);
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    process.exitCode = main();
  } catch {
    console.error('Unable to parse arguments or read public scan inputs');
    process.exitCode = 2;
  }
}
