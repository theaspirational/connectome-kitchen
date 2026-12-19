// Sealed VM workflow. Never include untrusted command errors or canary values in reports.
import fs from 'node:fs';
import os from 'node:os';
import { join, dirname, basename, relative, isAbsolute } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync, spawn } from 'node:child_process';
import { parseArgs, isDeepStrictEqual as same } from 'node:util';
import { isIP, createConnection } from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
export const KEY = 'ANTHROPIC_API_KEY',
  LOOPBACK = [127, 0, 0, 1].join('.');
const mirror = 'kitchen-qual.test',
  targets = ['mirror', 'plain', 'memory'];
const targeted = [
  'new',
  'edit',
  'secrets-file',
  'fetch',
  'plan',
  'prepare',
  'verify',
  'start',
  'live-key',
  'idle-replay',
  'restart',
  'stop-readback',
];
export const fields = [
  'InvocationID',
  'ActiveState',
  'SubState',
  'MainPID',
  'ExecStartPre',
  'ExecMainStartTimestampMonotonic',
  'UnitFileState',
];
const hex = /^[a-f0-9]{64}$/,
  uid = process.getuid();
export const read = (file) => fs.readFileSync(file, 'utf8'),
  load = (file) => JSON.parse(read(file));
const lines = (raw) => raw.toString().trimEnd().split('\n').filter(Boolean);
const stat = (file) => fs.lstatSync(file, { throwIfNoEntry: false });
const exists = (file) => !!stat(file);
const mkdir = (dir) => fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
export const hash = (data) => createHash('sha256').update(data).digest('hex');
const sha = (file) => hash(fs.readFileSync(file));
export const encode = (data) => Buffer.from(JSON.stringify(data, null, 2) + '\n');
class Refusal extends Error {}
export function need(ok, message) {
  if (!ok) throw new Refusal(message);
}
export function atomic(file, data) {
  const temp = join(dirname(file), '.tmp-' + randomUUID());
  try {
    fs.writeFileSync(temp, data, { flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}
export function parseShow(raw, keys = fields) {
  const facts = {};
  for (const line of lines(raw)) {
    const n = line.indexOf('='),
      key = line.slice(0, n);
    need(n > 0 && keys.includes(key) && !Object.hasOwn(facts, key), 'invalid systemd show output');
    facts[key] = line.slice(n + 1);
  }
  need(Object.keys(facts).length === keys.length, 'missing systemd show properties');
  return facts;
}
export function sessions(raw) {
  const ids = [];
  for (const line of lines(raw)) {
    const [id, user, account] = line.trim().split(/\s+/);
    need(account && /^[a-zA-Z0-9]+$/.test(id) && /^\d+$/.test(user), 'invalid loginctl session listing');
    if (user === '1000' || account === 'qual') {
      need(user === '1000' && account === 'qual' && !ids.includes(id), 'inconsistent qual session listing');
      ids.push(id);
    }
  }
  return ids;
}
export async function hits(stream, secrets) {
  let carry = Buffer.alloc(0);
  const found = new Set(),
    keep = Math.max(...Object.values(secrets).map((v) => Buffer.byteLength(v))) - 1;
  for await (const block of stream) {
    const chunk = Buffer.concat([carry, block]);
    for (const [k, v] of Object.entries(secrets)) if (chunk.includes(v)) found.add(k);
    carry = chunk.subarray(-keep);
  }
  return found;
}
export class Run {
  mode = 'vm';
  secrets = {};
  codes = {};
  evidence = [];
  constructor(kit, args, home = os.userInfo().homedir, runtime = '/run/user/' + uid) {
    this.kit = kit;
    this.args = args;
    this.home = home;
    this.runtime = runtime;
    this.base = join(home, '.local/share/connectome');
    this.unitDir = join(home, '.config/systemd/user');
    this.bin = join(home, '.local/bin/kitchen');
    this.target = args.target;
    this.label = [args.target, args.step].filter(Boolean).join('-');
    this.results = join(kit, 'results');
    const user = os.userInfo().username;
    this.env = {
      PATH: '/usr/bin:/bin',
      HOME: home,
      USER: user,
      LOGNAME: user,
      LANG: 'C.UTF-8',
      XDG_RUNTIME_DIR: runtime,
      DBUS_SESSION_BUS_ADDRESS: 'unix:path=' + runtime + '/bus',
    };
    this.started = new Date().toISOString();
  }
  get name() {
    return 'qual-' + this.target;
  }
  get decl() {
    return join(this.kit, 'instances', this.name + '.yaml');
  }
  get root() {
    return join(this.base, this.name);
  }
  get secretsFile() {
    return join(this.home, '.config/connectome-secrets', this.name + '.json');
  }
  get dataDir() {
    return join(this.home, '.local/state/connectome', this.name);
  }
  get stateDir() {
    return join(this.home, '.local/share/connectome-state', this.name);
  }
  get store() {
    return join(this.home, 'kitchen-inputs', this.name);
  }
  get unit() {
    return 'connectome-' + this.name + '.service';
  }
  get source() {
    return this.target === 'mirror' ? mirror + '/plain.git' : join(this.kit, this.target + '.git');
  }
  pin(which = 'a') {
    return { source: this.source, ...(which === 'b' ? this.inputs.b : this.inputs.templates[this.target]) };
  }
  proof(core, which = 'a', observed = true) {
    const t = core.template;
    need(
      t?.bytes_verified === true && Object.entries(this.pin(which)).every(([k, v]) => t[k] === v),
      'wrong template source, commit or bytes',
    );
    if (observed) need(/^fetch receipt [1-9]\d*$/.test(t.commit_observed), 'missing fetch receipt');
  }
  manifest() {
    const entries = Object.create(null);
    for (const line of lines(read(join(this.kit, 'SHA256SUMS')))) {
      const [digest, name, ...rest] = line.split('  ');
      need(
        !rest.length &&
          hex.test(digest) &&
          name &&
          /^[\w./-]+$/.test(name) &&
          name.split('/').every((c) => !['', '.', '..'].includes(c)) &&
          !(name in entries),
        'invalid seal',
      );
      entries[name] = digest;
    }
    return entries;
  }
  checkedBank() {
    const raw = Buffer.alloc(8193);
    let count = 0,
      n;
    while (count < raw.length && (n = fs.readSync(0, raw, count, raw.length - count, null))) count += n;
    const bytes = raw.subarray(0, count);
    need(
      count <= 8192 && hash(bytes) === this.manifest()['canaries.json'],
      'sealed canaries.json must be provided on stdin',
    );
    const data = JSON.parse(bytes);
    need(
      Object.keys(data).length === 4 &&
        [...targets, 'rotated'].every(
          (k) => typeof data[k] === 'string' && /^qual-canary-[a-f0-9]{40}$/.test(data[k]),
        ) &&
        new Set(Object.values(data)).size === 4,
      'invalid canary bank',
    );
    this.secrets = data;
  }
  save(name, value) {
    const data = Buffer.isBuffer(value) ? value : encode(value);
    need(!Object.values(this.secrets).some((v) => data.includes(v)), 'canary in evidence withheld');
    const file = join(this.attempt, name);
    atomic(file, data);
    this.evidence.push(relative(this.results, file));
  }
  command(label, argv, { input, cwd = this.kit, timeout = 180 } = {}) {
    // GNU timeout controls the complete process group, including child Git/build jobs.
    const p = spawnSync('/usr/bin/timeout', ['-k', '10', String(timeout), ...argv], {
      cwd,
      env: this.env,
      input: input ?? Buffer.alloc(0),
      stdio: ['pipe', 'pipe', 'ignore'],
      maxBuffer: 32 * 1024 * 1024,
    });
    this.codes[label] = p.status ?? 1;
    need(!p.error && p.status !== null && ![124, 137].includes(p.status), 'command interrupted or timed out: ' + label);
    return p;
  }
  cliArgv(args) {
    return [this.bin, ...args];
  }
  cli(label, args, { expected = 0, input } = {}) {
    const p = this.command(label, this.cliArgv(args), { input, timeout: 900 });
    this.save(label + '.json', p.stdout);
    const row = JSON.parse(p.stdout);
    need(
      row.contract === 'connectome.kitchen-cli/v1' && row.op === args[0] && row.meta.exit === p.status,
      'invalid CLI receipt: ' + label,
    );
    need(p.status === expected, 'unexpected CLI exit: ' + label);
    return row.core;
  }
  declared(label, op = label, args = [], options) {
    return this.cli(label, [op, '--decl', this.decl, ...args], options);
  }
  facts() {
    return {
      mode: this.mode,
      os: read('/etc/os-release'),
      kernel: os.release(),
      arch: os.machine(),
      uid,
      account: this.env.USER,
      cpus: os.cpus().length,
      mem_kib: os.totalmem() / 1024,
      systemd: lines(this.command('systemd-version', ['/usr/bin/systemctl', '--version']).stdout)[0],
    };
  }
  setupPlatform(facts) {
    need(
      facts.arch === 'x86_64' && facts.os.includes('ID=ubuntu\n') && facts.os.includes('VERSION_ID="24.04"'),
      'wrong VM platform',
    );
    need(
      ![join(this.home, '.gitconfig'), join(this.home, '.config/git/config'), this.bin, this.base].some(exists),
      'account not clean',
    );
    for (const dir of [this.home, this.kit])
      need(
        fs.realpathSync(dir) === dir && stat(dir).uid === uid && !(stat(dir).mode & 0o022),
        'unsafe account or kit directory',
      );
    const p = this.command('sudo-list', ['/usr/bin/sudo', '-n', '-l']);
    const rules = lines(p.stdout)
      .map((s) => s.trim())
      .filter((s) => s.startsWith('('));
    need(
      !p.status &&
        rules.length === 1 &&
        /^\((root|ALL)\) NOPASSWD: \/usr\/bin\/loginctl enable-linger qual$/.test(rules[0]),
      'unexpected sudo listing',
    );
    need(
      stat(this.runtime).uid === uid &&
        stat(join(this.runtime, 'bus')).isSocket() &&
        !this.command('user-manager', ['/usr/bin/systemctl', '--user', 'show', '-p', 'Version']).status,
      'real user manager not reachable',
    );
  }
  checkOkfy() {
    const { command: file, sha256 } = this.inputs.okfy;
    need(
      isAbsolute(file) && stat(file)?.isFile() && fs.realpathSync(file) === file,
      'unsafe installed OKFy executable',
    );
    fs.accessSync(file, fs.constants.R_OK | fs.constants.X_OK);
    for (let p = file; ; p = dirname(p)) {
      const st = stat(p);
      need(st.uid === 0 && !(st.mode & 0o022), 'unsafe OKFy ancestry');
      if (p === '/') break;
    }
    need(sha(file) === sha256, 'wrong installed OKFy launcher bytes');
  }
  mirrorReady() {
    const p = this.command('mirror-resolution', ['/usr/bin/getent', 'ahosts', mirror]);
    need(
      !p.status && same(new Set(lines(p.stdout).map((s) => s.split(/\s+/)[0])), new Set([LOOPBACK])),
      'mirror must resolve only to loopback',
    );
    this.save('loopback.json', { address: LOOPBACK, source: mirror + '/plain.git' });
  }
  setup() {
    const entries = this.manifest(),
      sealed = join(this.kit, 'SHA256SUMS');
    const files = fs
      .readdirSync(this.kit, { recursive: true })
      .filter((s) => !s.startsWith('results/') && !stat(join(this.kit, s)).isDirectory());
    need(
      same(files.sort(), [...Object.keys(entries).filter((k) => k !== 'canaries.json'), 'SHA256SUMS'].sort()),
      'kit has missing or unsealed files',
    );
    for (const [name, digest] of Object.entries(entries))
      if (name !== 'canaries.json') {
        const file = join(this.kit, name);
        need(fs.realpathSync(file) === file && stat(file).isFile() && sha(file) === digest, 'sealed input mismatch');
      }
    const facts = this.facts();
    this.save('environment.json', facts);
    this.save('inputs.json', { manifest_sha256: sha(sealed), digests: entries, pins: this.inputs });
    this.setupPlatform(facts);
    this.checkOkfy();
    this.linger('no');
    this.mirrorReady();
  }
  async outbound() {
    const p = this.command(
      'registry-dns',
      ['/usr/bin/timeout', '8', '/usr/bin/getent', 'ahosts', 'registry.npmjs.org'],
      { timeout: 12 },
    );
    const previous = join(this.results, 'registry-addresses.json');
    const addresses = [
      ...new Set([...lines(p.stdout).map((line) => line.split(/\s+/)[0]), ...(exists(previous) ? load(previous) : [])]),
    ].sort();
    need(
      addresses.every((addr) => isIP(addr)),
      'invalid registry addresses',
    );
    let reachable = false;
    for (const host of addresses.slice(0, 32)) {
      const socket = createConnection({ host, port: 443, timeout: 1500 });
      socket.on('timeout', () => socket.destroy(Error()));
      try {
        await once(socket, 'connect');
        reachable = true;
        break;
      } catch {
      } finally {
        socket.destroy();
      }
    }
    this.save('reachability.json', {
      registry_dns_answer: !p.status,
      registry_tcp_candidates: Math.min(32, addresses.length),
      registry_tcp_reachable: reachable,
    });
    if (reachable) atomic(previous, encode(addresses));
    return reachable;
  }
  async bootstrap() {
    need(
      this.passed('public-window') && exists(join(this.results, 'registry-addresses.json')),
      'learn registry addresses first',
    );
    need(!(await this.outbound()), 'bootstrap requires registry egress cut');
    need(
      !this.command('sealed-bootstrap', ['/usr/bin/env', 'KITCHEN_NODE=' + join(this.kit, 'node'), '/bin/sh', join(this.kit, 'kitchen-bootstrap.sh'), this.base]).status,
      'sealed offline bootstrap failed',
    );
    this.cli('version', ['version']);
    const row = load(join(this.attempt, 'version.json'));
    need(row.core.version === '0.1.0' && ['24.14.0', 'v24.14.0'].includes(row.meta.node), 'wrong installed versions');
  }
  new() {
    if (this.target === 'mirror') this.mirrorReady();
    mkdir(dirname(this.decl));
    const core = this.cli('new', [
      'new',
      this.name,
      '--from',
      this.source,
      '--commit',
      this.pin().commit,
      '--out',
      this.decl,
    ]);
    this.proof(core, 'a', false);
    need(core.changed === true && this.private(this.decl, 0o600), 'starter not written privately');
  }
  editDoc(doc) {
    return doc;
  }
  edit() {
    const text = lines(read(this.decl));
    need(
      Object.entries(this.pin()).every(([k, v]) => text.includes('  ' + k + ': ' + JSON.stringify(v))),
      'starter pin differs from seal',
    );
    const doc = {
      schema: 'connectome.kitchen-agent/v1',
      name: this.name,
      user: this.env.USER,
      home: this.home,
      extends: this.pin(),
      paths: {
        base: this.base,
        root: this.root,
        unit_dir: this.unitDir,
        secrets_file: this.secretsFile,
        data_dir: this.dataDir,
        state: this.stateDir,
      },
      inputs: { dir: this.store },
    };
    if (this.target === 'memory') {
      doc.git = { name: 'Kitchen Qualification', email: 'qual@example.invalid' };
      doc.settings = { extension_repo: join(this.kit, 'memory-extension.git') };
    }
    atomic(this.decl, encode(this.editDoc(doc)));
    this.save('declaration.json', load(this.decl));
  }
  secretData(name) {
    return encode({ [KEY]: this.secrets[name] });
  }
  private(file, mode) {
    const s = stat(file);
    return (
      s?.uid === uid && (s.mode & 0o7777) === mode && (mode === 0o700 ? s.isDirectory() : s.isFile() && s.nlink === 1)
    );
  }
  secretsFileStep() {
    need(load(this.decl).paths.secrets_file === this.secretsFile, 'edit declaration first');
    const parent = dirname(this.secretsFile);
    mkdir(parent);
    need(fs.realpathSync(parent) === parent && this.private(parent, 0o700), 'unsafe secrets directory');
    fs.writeFileSync(this.secretsFile, this.secretData(this.target), { mode: 0o600, flag: 'wx' });
    need(this.private(this.secretsFile, 0o600), 'operator file not private');
  }
  fetch() {
    if (this.target === 'mirror') this.mirrorReady();
    mkdir(dirname(this.store));
    this.proof(this.declared('fetch'));
    need(
      !this.command('store-checksums', ['/usr/bin/sha256sum', '--strict', '-c', 'SHA256SUMS'], { cwd: this.store })
        .status,
      'input store checksum mismatch',
    );
  }
  passed(label) {
    const file = join(this.results, label + '.json');
    return exists(file) && load(file).pass === true;
  }
  async cutNetwork() {
    need(
      ['mirror-idle-replay', 'plain-fetch', 'memory-fetch'].every((k) => this.passed(k)),
      'finish mirror replay and both local fetches first',
    );
    need(!(await this.outbound()), 'public registry still reachable');
    this.save('phase.json', { phase: 'off', operator_attestation: this.args.attest });
  }
  async publicWindow() {
    need(await this.outbound(), 'public registry unreachable');
    this.save('phase.json', {
      phase: 'public',
      operator_attestation: this.args.attest,
      approval: this.args.approval ?? null,
    });
  }
  phase() {
    const last = ['cut-network', 'public-window']
      .map((k) => join(this.results, k + '.json'))
      .filter(exists)
      .map(load)
      .sort((a, b) => a.utc.localeCompare(b.utc))
      .at(-1);
    return last?.pass === true ? (last.step === 'cut-network' ? 'off' : 'public') : null;
  }
  async requireOff() {
    need(this.phase() === 'off', 'record cut-network after cutting egress');
    need(!(await this.outbound()), 'registry reachable during offline step');
  }
  prior(step, leaf = step + '.json') {
    const label = this.target + '-' + step;
    need(this.passed(label), 'complete ' + label + ' first');
    return load(
      join(
        this.results,
        load(join(this.results, label + '.json')).evidence.find((s) => basename(s) === leaf),
      ),
    ).core;
  }
  async plan() {
    if (this.target !== 'mirror') await this.requireOff();
    const core = this.declared('plan');
    this.proof(core);
    need(core.changed === false && hex.test(core.request_id), 'plan not read-only or unnamed');
  }
  async prepare() {
    const plan = this.prior('plan');
    if (this.phase() === 'public') {
      need(await this.outbound(), 'public registry unreachable');
      if (this.target !== 'mirror') {
        const dir = dirname(this.attempt);
        const tried = fs
          .readdirSync(dir)
          .map((name) => join(dir, name, 'result.json'))
          .filter(exists)
          .some((f) => {
            const row = load(f);
            return row.network === 'off' && 'prepare' in row.exit_codes && row.pass === false;
          });
        need(this.args.approval && tried, 'local public prepare needs an offline attempt and approval');
        this.save('deviation.json', { limit: 'O6 public prepare', approval: this.args.approval });
      }
    } else await this.requireOff();
    const file = join(this.root, 'builds', plan.request_id, '.prepared'),
      fresh = !exists(file);
    this.save('build-before.json', { request_id: plan.request_id, fresh });
    need(fresh, 'already prepared');
    const core = this.declared('prepare');
    this.proof(core);
    need(
      core.request_id === plan.request_id && stat(file)?.isFile() && core.network.record === 'present',
      'planned build not completed',
    );
  }
  verify() {
    const prepared = this.prior('prepare'),
      core = this.declared('verify');
    need(
      core.request_id === prepared.request_id && core.checks?.length && core.checks.every((c) => c.ok === true),
      'pre-start checks failed',
    );
  }
  systemctl(label, ...args) {
    return this.command(label, ['/usr/bin/systemctl', '--user', ...args]);
  }
  prop(name) {
    const p = this.systemctl('show-' + name, 'show', '-p', name, '--value', this.unit);
    need(!p.status, 'manager property read failed');
    return p.stdout.toString().trim();
  }
  current() {
    const link = join(this.root, 'current'),
      build = fs.realpathSync(link);
    need(
      stat(link).isSymbolicLink() && dirname(build) === join(this.root, 'builds') && hex.test(basename(build)),
      'invalid current build',
    );
    return build;
  }
  manager() {
    const p = this.systemctl('manager-show', 'show', '--all', '-p', fields.join(','), this.unit);
    need(!p.status, 'manager state read failed');
    return parseShow(p.stdout);
  }
  active(f) {
    need(
      f.ActiveState === 'active' &&
        f.SubState === 'running' &&
        /^[1-9]\d*$/.test(f.MainPID) &&
        /^[a-f0-9]{32}$/.test(f.InvocationID),
      'unit not active and running',
    );
  }
  async hostIdentity(f) {
    const proc = '/proc/' + f.MainPID,
      build = this.current();
    for (let i = 0; i < 80; i++) {
      if (
        read(join(proc, 'cmdline')).split('\0').includes(join(build, 'app/src/index.ts')) &&
        stat(join(this.dataDir, 'ipc.sock'))?.isSocket()
      ) {
        need(sha(join(proc, 'exe')) === this.inputs.bun[0].sha256, 'Host executable differs from pinned Bun');
        return;
      }
      await delay(250);
    }
    throw new Refusal('Host or local IPC socket did not appear');
  }
  async deployed(which = 'a') {
    const core = this.declared('deployed', 'readback'),
      rb = core.readback;
    this.proof(core, which);
    need(
      rb.config.lock.connectome_host === this.inputs.host &&
        rb.config.request_id === basename(this.current()) &&
        rb.running.local_check_taken_up === true,
      'wrong Host or local check',
    );
    if (this.target !== 'memory') need(same(rb.config.profile, this.inputs.profiles[0]), 'wrong deployed profile');
    const f = this.manager();
    this.active(f);
    await this.hostIdentity(f);
    need(this.prop('MainPID') === f.MainPID && this.prop('InvocationID') === f.InvocationID, 'Host invocation changed');
    this.save('manager.json', f);
    return f;
  }
  async start() {
    const verified = this.prior('verify'),
      core = this.declared('start');
    need(
      core.request_id === verified.request_id && core.local_check.loaded === true,
      'blocking verify not loaded for verified build',
    );
    await this.deployed();
  }
  environ(pid) {
    return read('/proc/' + pid + '/environ');
  }
  keyMatch(expected, f = this.manager()) {
    this.active(f);
    const found = this.environ(f.MainPID)
      .split('\0')
      .filter((s) => s.startsWith(KEY + '='));
    return (
      same(found, [KEY + '=' + this.secrets[expected]]) &&
      this.prop('InvocationID') === f.InvocationID &&
      this.prop('MainPID') === f.MainPID
    );
  }
  async liveKey() {
    need(this.keyMatch(this.target, await this.deployed()), 'MainPID canary no-match');
    this.save('match.json', { match: true, key: KEY });
  }
  hostProbe() {
    this.save('limitation.json', { status: 'untested', reason: 'provider integration untested with stand-in Host' });
  }
  async idleReplay() {
    if (this.target === 'mirror') {
      need(this.phase() !== 'off', 'mirror replay belongs before cut');
      this.mirrorReady();
    } else await this.requireOff();
    const before = this.prop('InvocationID');
    for (const op of ['fetch', 'plan', 'prepare', 'verify', 'start', 'readback']) {
      need(this.declared('replay-' + op, op).changed === false, op + ' replay changed');
      need(this.prop('InvocationID') === before, op + ' replay restarted unit');
    }
    this.active(this.manager());
  }
  ranPre(f, status) {
    for (const [, record] of f.ExecStartPre.matchAll(/\{([^{}]*)\}/g)) {
      const row = Object.fromEntries(
        record
          .split(';')
          .map((s) => s.trim())
          .filter((s) => s.includes('='))
          .map((s) => [s.slice(0, s.indexOf('=')), s.slice(s.indexOf('=') + 1)]),
      );
      if (
        row['argv[]']?.includes(' verify --local --locator ') &&
        row.ignore_errors === 'no' &&
        /^[1-9]\d*$/.test(row.pid) &&
        row.code === 'exited' &&
        new RegExp('^' + status + '(?:/[a-zA-Z0-9_-]+)?$').test(row.status)
      )
        return true;
    }
    return false;
  }
  async journal(label, ...args) {
    const child = spawn('/usr/bin/journalctl', ['--user', '--no-pager', '--output=export', ...args], {
      env: this.env,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const [[code], found] = await Promise.all([once(child, 'close'), hits(child.stdout, this.secrets)]);
    this.codes[label] = code;
    return [code, found];
  }
  async cleanJournal(label = 'journal', ...args) {
    const [exit, found] = await this.journal(label, ...args);
    this.save(label + '.json', { canary_hit: !!found.size, exit });
    need(exit === 0 && !found.size, 'unreadable journal or canary hit');
  }
  async restart() {
    await this.requireOff();
    const before = this.prop('InvocationID');
    need(!this.systemctl('restart', 'restart', this.unit).status, 'manager restart failed');
    const f = this.manager();
    this.save('manager.json', f);
    this.active(f);
    need(f.InvocationID !== before && this.ranPre(f, 0), 'no successful pre-start in new invocation');
    await this.hostIdentity(f);
    await this.cleanJournal();
    need(this.keyMatch(this.target, f), 'canary no-match after restart');
  }
  async redFrozen() {
    await this.requireOff();
    this.target = 'memory';
    const file = join(this.stateDir, 'pack', this.inputs.frozen),
      before = this.manager();
    this.active(before);
    const bytes = fs.readFileSync(file),
      mode = stat(file).mode & 0o7777;
    this.save('agreed-bytes.dat', bytes);
    this.save('restore.json', { path: file, mode: '0o' + mode.toString(8), sha256: hash(bytes) });
    try {
      fs.appendFileSync(file, '\nDeliberately changed qualification bytes.\n');
      const core = this.declared('verify-red', 'verify', ['--local'], { expected: 3 });
      need(
        core.error_code === 'E_CHECK' && core.checks.some((c) => c.name === 'state.pack.frozen' && c.ok === false),
        'frozen file check missing',
      );
      const p = this.systemctl('restart-red', 'restart', this.unit),
        red = this.manager();
      this.save('manager-red.json', red);
      need(
        p.status !== 0 &&
          red.MainPID === '0' &&
          this.ranPre(red, 3) &&
          ['0', before.ExecMainStartTimestampMonotonic].includes(red.ExecMainStartTimestampMonotonic),
        'pre-start did not block Host',
      );
    } finally {
      try {
        need(!this.systemctl('stop-red-retries', 'stop', this.unit).status, 'could not stop retries');
      } finally {
        fs.writeFileSync(file, bytes);
        fs.chmodSync(file, mode);
      }
    }
    need(fs.readFileSync(file).equals(bytes) && (stat(file).mode & 0o7777) === mode, 'restoration failed');
    need(
      !this.systemctl('reset-failed', 'reset-failed', this.unit).status &&
        !this.systemctl('restart-restored', 'start', this.unit).status,
      'restored unit did not start',
    );
    const after = this.manager();
    this.save('manager-restored.json', after);
    this.active(after);
    await this.hostIdentity(after);
    need(this.ranPre(after, 0) && this.keyMatch('memory', after), 'restored check or key proof failed');
    await this.cleanJournal();
  }
  linger(expected = 'yes') {
    const p = this.command('linger', ['/usr/bin/loginctl', 'show-user', this.env.USER, '-p', 'Linger', '--value']);
    const s = p.stdout.toString().trim(),
      linger = !p.status && ['yes', 'no'].includes(s) ? s : null;
    this.save('linger.json', { linger, expected });
    need(linger === expected, 'unexpected linger state');
  }
  bootId() {
    return read('/proc/sys/kernel/random/boot_id').trim();
  }
  async bootFacts() {
    this.linger();
    const units = {};
    for (const target of targets) {
      this.target = target;
      const f = this.manager();
      this.active(f);
      need(f.UnitFileState === 'enabled' && this.ranPre(f, 0), 'unit not enabled or no pre-start');
      await this.hostIdentity(f);
      need(this.keyMatch(target, f), 'boot canary no-match');
      units[target] = f;
    }
    return { boot_id: this.bootId(), units };
  }
  async preReboot() {
    await this.requireOff();
    const facts = await this.bootFacts();
    await this.cleanJournal();
    this.save('boot.json', facts);
    atomic(join(this.results, 'pre-reboot-state.json'), encode(facts));
  }
  loginWitness(boot) {
    const id = process.env.XDG_SESSION_ID ?? '',
      keys = ['Id', 'User', 'Name', 'Service', 'TimestampMonotonic'];
    need(/^[A-Za-z0-9]+$/.test(id), 'missing PAM session');
    const p = this.command('login-time', ['/usr/bin/loginctl', 'show-session', id, ...keys.flatMap((k) => ['-p', k])]);
    const f = parseShow(p.stdout, keys);
    need(
      !p.status &&
        f.Id === id &&
        f.User === '1000' &&
        f.Name === 'qual' &&
        f.Service === 'sshd' &&
        /^[1-9]\d*$/.test(f.TimestampMonotonic),
      'cannot establish SSH login time',
    );
    const list = this.command('login-sessions', ['/usr/bin/loginctl', 'list-sessions', '--no-legend', '--no-pager']);
    const ids = sessions(list.stdout),
      time = Number(f.TimestampMonotonic);
    this.save('first-login.json', {
      session_id: id,
      session_monotonic_us: time,
      qual_sessions: ids,
      source: 'loginctl',
    });
    need(!list.status && same(ids, [id]), 'expected exactly one qual session');
    const file = '/run/kitchen-qualification-boot.json',
      st = stat(file);
    need(
      st?.isFile() && st.uid === 0 && (st.mode & 0o7777) === 0o644 && st.size <= 4096,
      'unsafe logind history witness',
    );
    const w = load(file);
    this.save('logind-history.json', w);
    need(
      w.boot_id === boot.replaceAll('-', '') &&
        w.logind_session_starts > 0 &&
        w.qual_session_starts === 0 &&
        w.sampled_monotonic_us > 0 &&
        w.sampled_monotonic_us < time,
      'history does not precede first login',
    );
    return w.sampled_monotonic_us;
  }
  journalBootWitness(id, invocation) {
    const boot = id.replaceAll('-', ''),
      label = 'journal-boot-' + this.target + '-' + boot;
    const p = this.command(label, [
      '/usr/bin/journalctl',
      '--user',
      '--no-pager',
      '--boot=' + boot,
      '-n',
      '1',
      '--output=json',
      '--output-fields=_BOOT_ID,_SYSTEMD_INVOCATION_ID,USER_INVOCATION_ID,USER_UNIT',
      '_SYSTEMD_INVOCATION_ID=' + invocation,
      '+',
      'USER_INVOCATION_ID=' + invocation,
      'USER_UNIT=' + this.unit,
    ]);
    const row = JSON.parse(p.stdout);
    need(
      !p.status &&
        row._BOOT_ID === boot &&
        (row._SYSTEMD_INVOCATION_ID === invocation ||
          (row.USER_INVOCATION_ID === invocation && row.USER_UNIT === this.unit)),
      'missing journal invocation',
    );
    this.save(label + '.json', { boot_id: boot, invocation, unit: this.unit });
  }
  async postReboot() {
    await this.requireOff();
    need(this.passed('pre-reboot'), 'no successful pre-reboot evidence');
    const before = load(join(this.results, 'pre-reboot-state.json')),
      after = await this.bootFacts();
    this.save('boot.json', after);
    need(before.boot_id !== after.boot_id, 'boot ID unchanged');
    const time = this.loginWitness(after.boot_id);
    for (const [k, f] of Object.entries(after.units))
      need(
        f.InvocationID !== before.units[k].InvocationID &&
          f.ExecMainStartTimestampMonotonic > 0 &&
          Number(f.ExecMainStartTimestampMonotonic) < time,
        'Host not started before login',
      );
    for (const row of [before, after])
      for (const [target, f] of Object.entries(row.units)) {
        this.target = target;
        this.journalBootWitness(row.boot_id, f.InvocationID);
      }
    await this.cleanJournal();
  }
  stopped() {
    need(
      ['inactive', 'failed'].includes(this.prop('ActiveState')) &&
        ['dead', 'failed'].includes(this.prop('SubState')) &&
        this.prop('MainPID') === '0',
      'unit not stopped',
    );
  }
  async stopReadback() {
    await this.requireOff();
    need(!this.systemctl('stop', 'stop', this.unit).status, 'manager stop failed');
    this.stopped();
    const core = this.declared('stopped-readback', 'readback'),
      { state, milestone, running } = core.readback;
    need(core.changed === false && running.status === 'stopped', 'readback did not confirm unchanged stop');
    need(state.status === (this.target === 'memory' ? 'ok' : 'unsupported'), 'wrong stopped state');
    need(milestone.status === 'unsupported' && milestone.evidence === null, 'wrong milestone');
    if (this.target === 'memory') need('template' in state, 'no copied-state plugin result');
  }
  stateInode() {
    const s = fs.statSync(this.dataDir, { bigint: true });
    return [String(s.dev), String(s.ino), sha(join(this.dataDir, '.kitchen-origin'))];
  }
  async update() {
    this.target = 'plain';
    need(
      this.phase() === 'public' && this.args.approval && (await this.outbound()),
      'B needs approval and public build window',
    );
    this.save('deviation.json', { limit: 'O6 B build', approval: this.args.approval });
    need(this.passed('plain-stop-readback'), 'finish stop/readback first');
    need(this.declared('ensure-a-running', 'start').local_check.loaded, 'A not running with blocking pre-start');
    const before = this.current(),
      state = this.stateInode(),
      initial = this.manager();
    this.active(initial);
    const core = this.declared('update'),
      after = await this.deployed('b');
    need(
      core.changed === true &&
        core.activation === 'active' &&
        this.current() !== before &&
        same(this.stateInode(), state) &&
        after.InvocationID !== initial.InvocationID &&
        !exists(join(before, 'secrets.env')) &&
        this.keyMatch('plain', after),
      'B transition failed',
    );
    const transition = { a: basename(before), b: basename(this.current()), state };
    this.save('transition.json', transition);
    atomic(join(this.results, 'transition-state.json'), encode(transition));
  }
  async updateBack() {
    this.target = 'plain';
    await this.requireOff();
    need(this.passed('update'), 'complete update first');
    const prev = load(join(this.results, 'transition-state.json')),
      before = this.current();
    need(basename(before) === prev.b, 'not on B');
    const core = this.declared('update-back', 'update', ['--to', this.pin().commit]),
      after = await this.deployed();
    need(
      core.changed === true &&
        core.activation === 'active' &&
        basename(this.current()) === prev.a &&
        same(this.stateInode(), prev.state) &&
        !exists(join(before, 'secrets.env')) &&
        this.keyMatch('plain', after),
      'A transition failed',
    );
  }
  envCopy(file, name) {
    return this.private(file, 0o600) && read(file) === KEY + '="' + this.secrets[name] + '"\n';
  }
  async rotation() {
    this.target = 'memory';
    await this.requireOff();
    need(this.passed('file-mode-scan') && this.passed('update-back'), 'complete file scan and update round trip first');
    this.declared('ensure-file-start', 'start');
    const before = this.current(),
      invocation = this.prop('InvocationID');
    need(this.keyMatch('memory'), 'pre-rotation canary no-match');
    atomic(this.secretsFile, '{}\n');
    const core = this.declared('rotate', 'start', ['--secrets-fd', '0'], { input: this.secretData('rotated') });
    need(
      core.changed === true &&
        this.current() === before &&
        this.prop('InvocationID') !== invocation &&
        this.keyMatch('rotated') &&
        this.envCopy(join(before, 'secrets.env'), 'rotated'),
      'rotation failed',
    );
  }
  async removeRemoveStart() {
    this.target = 'memory';
    await this.requireOff();
    need(this.passed('rotation'), 'finish rotation first');
    const build = this.current(),
      state = this.stateInode();
    for (const n of [1, 2]) {
      const core = this.declared('remove-' + n, 'remove');
      this.stopped();
      need(
        core.changed === (n === 1) &&
          !exists(join(this.root, 'current')) &&
          !exists(join(this.unitDir, this.unit)) &&
          same(this.stateInode(), state) &&
          this.envCopy(join(build, 'secrets.env'), 'rotated'),
        'retirement or replay failed',
      );
    }
    const core = this.declared('start-again', 'start', ['--secrets-fd', '0'], { input: this.secretData('rotated') });
    need(
      core.changed === true && this.current() === build && same(this.stateInode(), state) && this.keyMatch('rotated'),
      'restart after remove failed',
    );
  }
  scanRoots() {
    return [
      [this.home, false],
      [this.runtime, true],
      ['/tmp', true],
      ['/var/tmp', true],
      ['/dev/shm', true],
    ];
  }
  placeholder(file, s) {
    if (
      dirname(file) !== join(this.runtime, 'systemd/inaccessible') ||
      s.uid !== BigInt(uid) ||
      (s.mode & 0o7777n) !== 0n
    )
      return false;
    switch (basename(file)) {
      case 'dir':
        return s.isDirectory() && s.size === 40n && s.nlink === 2n && fs.statfsSync(file).type === 0x01021994;
      case 'reg':
        return s.isFile() && s.size === 0n;
      case 'chr':
        return s.isCharacterDevice();
      case 'sock':
        return s.isSocket();
      case 'fifo':
        return s.isFIFO();
      default:
        return false;
    }
  }
  async scanFiles(allowed) {
    const found = new Map(),
      errors = new Set(),
      leaks = new Set(),
      skipped = [];
    let checked = 0;
    const contains = (s) => Object.values(this.secrets).some((v) => s.includes(v));
    const safe = (file) => (contains(file) ? '[canary in pathname]' : file);
    const visit = async (dir, ownedOnly) => {
      let names;
      try {
        names = fs.readdirSync(dir);
      } catch (e) {
        if (e.code !== 'EACCES' || !ownedOnly || stat(dir)?.uid === uid) errors.add(safe(dir));
        return;
      }
      for (const name of names) {
        const file = join(dir, name);
        try {
          const s = fs.lstatSync(file, { bigint: true }),
            audit = s.uid === BigInt(uid) || !ownedOnly;
          if (audit && contains(file)) leaks.add(safe(file));
          if (this.placeholder(file, s)) {
            const now = fs.lstatSync(file, { bigint: true });
            if (now.ino !== s.ino || now.dev !== s.dev || now.ctimeNs !== s.ctimeNs) throw Error();
            skipped.push({ path: safe(file), reason: 'systemd inaccessible placeholder (owned, mode 0000, no data)' });
          } else if (s.isDirectory()) await visit(file, ownedOnly);
          else if (audit && s.isSymbolicLink() && contains(fs.readlinkSync(file))) leaks.add(safe(file));
          else if (audit && s.isFile()) {
            const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
            try {
              const old = fs.fstatSync(fd, { bigint: true });
              if (!old.isFile() || old.ino !== s.ino || old.dev !== s.dev) throw Error();
              const matches = await hits(
                fs.createReadStream(file, { fd, autoClose: false, highWaterMark: 256 * 1024 }),
                this.secrets,
              );
              const end = fs.fstatSync(fd, { bigint: true });
              if (end.size !== old.size || end.ctimeNs !== old.ctimeNs) throw Error();
              checked++;
              for (const key of matches) {
                if (allowed.get(file) === key) found.set(file, key);
                else leaks.add(safe(file));
              }
            } finally {
              fs.closeSync(fd);
            }
          }
        } catch {
          errors.add(safe(file));
        }
      }
    };
    for (const [dir, owned] of this.scanRoots()) if (exists(dir)) await visit(dir, owned);
    this.save('files.json', {
      files_checked: checked,
      allowed_hits: [...found.keys()].sort(),
      unexpected_hits: [...leaks].sort(),
      unreadable_or_raced: [...errors].sort(),
      skipped: skipped.sort((a, b) => a.path.localeCompare(b.path)),
    });
    need(
      !errors.size && !leaks.size && same(found, allowed),
      'canary file scan found unexpected/missing hits or incomplete coverage',
    );
  }
  async fileModeScan() {
    need(!this.passed('rotation'), 'run file-mode scan before rotation');
    await this.canaryScan();
  }
  async canaryScan() {
    await this.requireOff();
    const rotated = this.passed('rotation');
    if (this.args.step === 'canary-scan')
      need(rotated && this.passed('remove-remove-start'), 'finish rotation and remove/remove/start first');
    for (const target of targets) {
      this.target = target;
      need(!this.systemctl('scan-stop-' + target, 'stop', this.unit).status, 'could not stop Host before scan');
      this.stopped();
    }
    const allowed = new Map();
    for (const target of targets) {
      this.target = target;
      const name = target === 'memory' && rotated ? 'rotated' : target,
        file = join(this.current(), 'secrets.env');
      need(this.envCopy(file, name), 'current environment differs from expected private format');
      allowed.set(file, name);
      need(this.private(this.secretsFile, 0o600), 'operator file not private');
      if (name === 'rotated') need(same(load(this.secretsFile), {}), 'nonempty descriptor placeholder');
      else {
        need(fs.readFileSync(this.secretsFile).equals(this.secretData(name)), 'operator map changed');
        allowed.set(this.secretsFile, name);
      }
    }
    try {
      await this.scanFiles(allowed);
    } finally {
      await this.cleanJournal();
    }
  }
  async perform(criterion) {
    mkdir(this.results);
    const lock = fs.openSync(join(this.results, '.lock'), 'a');
    try {
      need(
        spawnSync('/usr/bin/flock', ['-x', '3'], { stdio: ['ignore', 'ignore', 'ignore', lock] }).status === 0,
        'lock failed',
      );
      const attempts = join(this.results, 'attempts', this.label);
      mkdir(attempts);
      this.attempt = fs.mkdtempSync(join(attempts, this.started.replace(/[^\dT]/g, '') + '-'));
      let pass = false,
        reason = null,
        network = null;
      const { step, attest, approval } = this.args;
      try {
        this.checkedBank();
        this.inputs = load(join(this.kit, 'inputs.json'));
        if (!['setup', 'bootstrap'].includes(step)) network = this.phase();
        if (step !== 'setup') need(this.passed('setup'), 'complete setup first');
        if (step === 'public-window')
          need(attest && (this.phase() !== 'off' || approval), 'attest egress and supply approval for reopening');
        if (step === 'cut-network') need(attest, 'attest operator network cut');
        const op = step === 'secrets-file' ? 'secretsFileStep' : step.replace(/-(.)/g, (_, s) => s.toUpperCase());
        await this[op]();
        pass = step === 'host-probe' ? null : true;
      } catch (e) {
        reason = e instanceof Refusal ? e.message : 'unexpected exception: ' + e.name;
      }
      const record = encode({
        step: this.label,
        item: step,
        pass,
        criterion,
        mode: this.mode,
        utc: this.started,
        network,
        evidence: this.evidence,
        exit_codes: this.codes,
        reason,
      });
      need(!Object.values(this.secrets).some((v) => record.includes(v)), 'canary in result withheld');
      atomic(join(this.attempt, 'result.json'), record);
      atomic(join(this.results, this.label + '.json'), record);
      console.log(
        step === 'live-key'
          ? pass
            ? 'match'
            : 'no-match'
          : this.label + ': ' + (pass ? 'PASS' : pass === null ? 'UNTESTED' : 'FAIL'),
      );
      return Number(pass === false);
    } finally {
      fs.closeSync(lock);
    }
  }
}
export async function main(Runner = Run, kit = import.meta.dirname) {
  process.umask(0o077);
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { attest: { type: 'boolean' }, approval: { type: 'string' } },
  });
  const [step, target] = positionals;
  const item = load(join(kit, 'protocol.json')).find((row) => row[0] === step);
  need(
    item && positionals.length === (targeted.includes(step) ? 2 : 1) && (!target || targets.includes(target)),
    'invalid step or target',
  );
  if (values.approval !== undefined) need(/^[a-zA-Z0-9._-]{1,64}$/.test(values.approval), 'invalid approval reference');
  if (Runner === Run)
    need(uid === 1000 && process.geteuid() === 1000 && os.userInfo().username === 'qual', 'run as qual');
  process.exitCode = await new Runner(kit, { ...values, step, target }).perform(item[2]);
}
if (import.meta.main) {
  try {
    await main();
  } catch {
    console.error('qualification step refused');
    process.exitCode = 2;
  }
}
