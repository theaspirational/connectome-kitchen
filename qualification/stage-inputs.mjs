// Assemble two offline templates from verified operator inputs.
import fs from 'node:fs';
import { join, dirname, basename, resolve, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs, isDeepStrictEqual } from 'node:util';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { atomicRename, defaultBun } from '../dist/kitchen/atomic.js';
const here = import.meta.dirname,
  root = dirname(here),
  nodeName = 'node-v24.14.0-linux-x64';
const packages = ['agent-framework', 'context-manager', 'membrane', 'chronicle'];
const frozen = 'dna/10-discipline.md';
const read = (f) => fs.readFileSync(f, 'utf8');
const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const write = (file, value) =>
  fs.writeFileSync(
    file,
    JSON.stringify(
      value,
      (_, v) =>
        v && typeof v === 'object' && !Array.isArray(v)
          ? Object.fromEntries(
              Object.keys(v)
                .sort()
                .map((k) => [k, v[k]]),
            )
          : v,
      2,
    ) + '\n',
  );
const pin = (file, fields = {}) => ({ input: basename(file), sha256: sha(file), ...fields });
function need(ok, msg) {
  if (!ok) throw Error(msg);
}
function commitId(value) {
  need(
    typeof value === 'string' && /^[a-f0-9]{40}$/.test(value) && value !== '0'.repeat(40),
    'invalid supplied digest or commit',
  );
  return value;
}
const env = {
  PATH: '/usr/bin:/bin',
  HOME: '/nonexistent',
  LC_ALL: 'C',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_ALLOW_PROTOCOL: 'file',
  GIT_NO_LAZY_FETCH: '1',
};
for (const role of ['AUTHOR', 'COMMITTER'])
  for (const [k, v] of Object.entries({
    NAME: 'Kitchen Contributors',
    EMAIL: 'qualification@example.invalid',
    DATE: '2026-11-28T00:00:00Z',
  }))
    env['GIT_' + role + '_' + k] = v;
function run(cwd, argv, input) {
  const p = spawnSync(argv[0], argv.slice(1), { env, cwd, input, maxBuffer: 256 * 1024 * 1024, timeout: 300000 });
  need(p.status === 0, basename(argv[0]) + ' failed');
  return p.stdout;
}
const git = (cwd, ...args) =>
  run(cwd, ['/usr/bin/git', '-c', 'core.hooksPath=/dev/null', ...args])
    .toString()
    .trim();
function bundle(scratch, repo, file, id) {
  const bare = join(scratch, basename(file, '.bundle') + '.git');
  fs.mkdirSync(bare);
  git(bare, 'init', '--bare', '-q');
  git(bare, 'fetch', '-q', '--no-tags', '--no-write-fetch-head', repo, id + ':refs/heads/main');
  git(bare, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  git(bare, 'bundle', 'create', file, 'refs/heads/main');
  return pin(file, { commit: id });
}
function publish(repo, out) {
  git(repo, 'clone', '-q', '--bare', '--no-hardlinks', repo, out);
  git(out, 'remote', 'remove', 'origin');
  fs.rmSync(join(out, 'hooks'), { recursive: true });
  git(out, 'update-server-info');
}
function bank(file) {
  const names = ['plain', 'mirror', 'memory', 'rotated'];
  if (!file) return Object.fromEntries(names.map((k) => [k, 'qual-canary-' + randomBytes(20).toString('hex')]));
  try {
    if (fs.statSync(file).size <= 8192) {
      const data = JSON.parse(read(file));
      if (
        Object.keys(data).length === 4 &&
        names.every((n) => typeof data[n] === 'string' && /^qual-canary-[a-f0-9]{40}$/.test(data[n])) &&
        new Set(Object.values(data)).size === 4
      )
        return data;
    }
  } catch {}
  throw Error('invalid canary bank');
}
function stage(a, scratch, out, { cook, host, verifyBun }) {
  const files = join(scratch, 'files');
  fs.mkdirSync(files);
  function copy(src, dir, name = basename(src)) {
    const dest = join(dir, name);
    fs.copyFileSync(src, dest);
    fs.chmodSync(dest, 0o600);
    return dest;
  }
  const archive = copy(a['node-tar'], out, nodeName + '.tar.xz'),
    node = join(scratch, 'node');
  const tar = (file, item) => {
    const info = run(scratch, ['/usr/bin/tar', '-tvf', file, '--', item]).toString().trim();
    need(info.startsWith('-') && !info.includes('\n'), 'expected one regular archive member');
    return run(scratch, ['/usr/bin/tar', '-xOf', file, '--', item]);
  };
  fs.writeFileSync(node, tar(archive, nodeName + '/bin/node'), { mode: 0o500 });
  let ns = ['/usr/bin/unshare', '-rn', '--'];
  try {
    run(scratch, [...ns, '/usr/bin/true']);
  } catch {
    ns = [];
    console.error('stage-inputs: unshare -rn unavailable, executing verified binaries without network isolation');
  }
  need(
    run(scratch, [...ns, node, '--version'])
      .toString()
      .trim() === 'v24.14.0',
    'wrong Node version',
  );
  const cli = copy(join(root, 'dist/kitchen-0.1.0.mjs'), out);
  // The bootstrap runs Kitchen on the machine's Node; the kit hands it this verified one (KITCHEN_NODE, qual-steps).
  fs.copyFileSync(node, join(out, 'node'));
  fs.chmodSync(join(out, 'node'), 0o555);
  fs.writeFileSync(
    join(out, 'kitchen-bootstrap.sh'),
    read(join(root, 'kitchen-bootstrap.sh')).replace('bundle_sha=UNSET', 'bundle_sha=' + sha(cli)),
  );
  const pins = { node: { version: '24.14.0', sha256: sha(node) }, packages: {} };
  for (const [role, id] of Object.entries({ cook, host }))
    pins[role] = bundle(scratch, a[role + '-repo'], join(files, role + '.bundle'), commitId(id));
  const integrity = a['agent-framework-integrity'];
  for (const name of packages) {
    const file = copy(a[name], files, name + '.tgz');
    if (name === 'agent-framework' && integrity !== undefined)
      need(
        integrity === 'sha512-' + createHash('sha512').update(fs.readFileSync(file)).digest('base64'),
        'agent-framework integrity must be canonical sha512 SRI matching the archive',
      );
    const data = JSON.parse(tar(file, 'package/package.json'));
    need(
      data.name === '@animalabs/' + name && /^\d+\.\d+\.\d+$/.test(data.version),
      'unexpected package name or version',
    );
    pins.packages[name] = pin(file, {
      name: data.name,
      version: data.version,
      ...('gitHead' in data ? { commit: commitId(data.gitHead) } : {}),
    });
  }
  const records = structuredClone(pins.packages),
    framework = records['agent-framework'];
  framework.kind = framework.commit ? 'git_commit' : 'artifact';
  if (!framework.commit) framework.provenance = 'registry artifact, commit not verifiable';
  if (integrity) framework.integrity = integrity;
  const bun = copy(a['bun-a'], files, 'bun-a');
  fs.chmodSync(bun, 0o500);
  verifyBun(bun, () =>
    run(scratch, [...ns, bun, '--version'])
      .toString()
      .trim(),
  );
  pins.bun = pin(bun, { version: '1.4.4' });
  const repo = a['memory-seed-repo'],
    seedId = commitId(git(repo, 'rev-parse', 'HEAD'));
  const seed = bundle(scratch, repo, join(files, 'seed.bundle'), seedId);
  const dna = git(repo, 'ls-tree', '-r', '--name-only', seedId, '--', 'dna/').split('\n').sort();
  need(
    dna.includes(frozen) && dna.every((s) => /^dna\/\d\d-[a-z0-9-]+\.md$/.test(s)),
    'seed must have canonical DNA files',
  );
  const h = createHash('sha256').update('connectome.bundle-memory.dna.manifest.v1\0');
  function length(n) {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n);
    h.update(b);
  }
  length(dna.length);
  for (const name of dna)
    for (const b of [Buffer.from(name), run(repo, ['/usr/bin/git', 'show', seedId + ':' + name])]) {
      length(b.length);
      h.update(b);
    }
  const okfy = fs.statSync(a['okfy-launcher']);
  need(
    okfy.isFile() && okfy.mode & 0o111 && isAbsolute(a['vm-okfy-launcher']),
    'expected executable OKFy and absolute VM path',
  );
  const common = {
    schema: 'connectome.kitchen-agent/v1',
    build: { network: 'public' },
    pins,
    agent: { provider: 'anthropic', model: 'claude-sonnet-4-6', secrets: ['ANTHROPIC_API_KEY'] },
  };
  const recipe = {
    name: 'Qualification',
    agent: { name: 'Qualification', provider: null, model: null, systemPrompt: '' },
    modules: { history: true, workspace: false, instructions: false },
  };
  function template(name, doc, description) {
    const dir = join(scratch, name);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir);
      git(dir, 'init', '-q', '--initial-branch=main');
      for (const f of fs.readdirSync(files)) if (name === 'memory' || f !== 'seed.bundle') copy(join(files, f), dir);
      if (name === 'memory')
        doc.plugin = {
          ...pin(copy(join(root, 'dist/plugins/bundle-memory.mjs'), dir)),
          capabilities: ['check', 'state'],
          readback: ['pack', 'data_dir'],
        };
    }
    write(join(dir, 'recipe.json'), recipe);
    doc.agent.recipe = pin(join(dir, 'recipe.json'));
    const file = join(dir, 'template.yaml');
    write(file, doc);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', description);
    return { commit: git(dir, 'rev-parse', 'HEAD'), sha256: sha(file) };
  }
  const plain = { ...structuredClone(common), profile: { id: 'qual-plain', version: 1 } };
  const first = template('plain', plain, 'A: Qualification');
  const alternate = structuredClone(plain);
  recipe.agent.systemPrompt = 'Qualification revision B (no turns requested).';
  const b = template('plain', alternate, 'B: Qualification recipe revision');
  recipe.agent.systemPrompt = '';
  const code =
    'import {profileOf} from ' +
    JSON.stringify(pathToFileURL(join(root, 'dist/kitchen/release.js'))) +
    ";import fs from 'node:fs';process.stdout.write(JSON.stringify(JSON.parse(fs.readFileSync(0)).map(profileOf)))";
  const [before, after] = JSON.parse(
    run(scratch, [...ns, node, '--input-type=module', '-e', code], JSON.stringify([plain, alternate])),
  );
  need(isDeepStrictEqual(before, after), 'recipe-only B changed the stack profile');
  publish(join(scratch, 'plain'), join(out, 'plain.git'));
  const hostDir = join(scratch, 'host.git'),
    tree = host + ':extensions/bundle-memory',
    extension = join(out, 'memory-extension.git');
  git(hostDir, 'cat-file', '-e', tree + '/index.ts');
  const ref = git(hostDir, 'commit-tree', tree, '-m', 'Qualification pinned Host bundle-memory tree');
  git(hostDir, 'update-ref', 'refs/heads/qualification-memory-extension', ref);
  fs.mkdirSync(extension);
  git(extension, 'init', '--bare', '-q', '--initial-branch=main');
  git(
    extension,
    'fetch',
    '-q',
    '--no-tags',
    '--no-write-fetch-head',
    hostDir,
    'refs/heads/qualification-memory-extension:refs/heads/main',
  );
  fs.rmSync(join(extension, 'hooks'), { recursive: true });
  const memory = structuredClone(common);
  memory.state = { pack: { kind: 'git', seed, frozen: [frozen] } };
  memory.externals = {
    memory: {
      command: a['vm-okfy-launcher'],
      sha256: sha(a['okfy-launcher']),
      commit: 'ebb8827d0cfd587c01da666a8ad8864bf9df7d32',
      data: 'pack',
    },
  };
  memory.parameters = { extension_repo: { kind: 'text' } };
  memory.agent.bindings = [
    ['/extensions/bundle-memory/config/bundlePath', 'state.pack'],
    ['/extensions/bundle-memory/source/url', 'parameters.extension_repo'],
    ['/mcpServers/memory/command', 'externals.memory.command'],
    ['/mcpServers/memory/args/1', 'state.pack'],
  ].map(([at, value]) => ({ at, value }));
  recipe.agent.strategy = { type: 'bundle-memory', maxMessageTokens: 10000 };
  recipe.extensions = {
    'bundle-memory': {
      kind: 'strategy',
      path: 'index.ts',
      source: { url: null, ref },
      config: { bundlePath: null, dnaPath: 'dna', coreDir: 'core', notesDir: 'notes', dnaSha256: h.digest('hex') },
    },
  };
  recipe.mcpServers = {
    memory: {
      command: null,
      args: ['serve', null],
      source: { external: true },
      toolPrefix: 'memory',
      enabledTools: ['okfy_show', 'okfy_overview', 'okfy_query', 'okfy_write', 'okfy_propose', 'okfy_history'],
    },
  };
  const m = template('memory', memory, 'Qualification bundle-memory template');
  publish(join(scratch, 'memory'), join(out, 'memory.git'));
  write(join(out, 'inputs.json'), {
    templates: { plain: first, mirror: first, memory: m },
    b,
    profiles: [before],
    frozen,
    stage_binary_isolation: ns.length ? 'unshare -rn' : 'not available',
    host,
    cook,
    node: sha(node),
    bun: [pins.bun],
    packages: records,
    okfy: memory.externals.memory,
    bundles: { host: pins.host, cook: pins.cook, seed },
  });
  write(join(out, 'canaries.json'), bank(a['canary-bank']));
  for (const f of [
    'qual-steps.sh',
    'qual-steps.mjs',
    'protocol.json',
    'report.mjs',
    'mirror.mjs',
    'reboot-witness.mjs',
  ])
    copy(join(here, f), out);
  const list = fs
    .readdirSync(out, { recursive: true })
    .sort()
    .filter((f) => fs.statSync(join(out, f)).isFile());
  fs.writeFileSync(join(out, 'SHA256SUMS'), list.map((f) => sha(join(out, f)) + '  ' + f + '\n').join(''));
}
export function main(
  config = {
    cook: '33ca46392867c7ca0841786cadb522b561f87ab6',
    host: '760d382d176c5f9b369e9e443e1fd1a4058bd5e9',
    verifyBun(file, version) {
      const b = fs.readFileSync(file);
      need(
        b.subarray(0, 6).equals(Buffer.from([127, 69, 76, 70, 2, 1])) &&
          b.readUInt16LE(18) === 62 &&
          version() === '1.4.4',
        'need Linux x64 Bun 1.4.4',
      );
    },
  },
) {
  process.umask(0o077);
  const required = [
    'out',
    'node-tar',
    'cook-repo',
    'host-repo',
    'bun-a',
    'okfy-launcher',
    'vm-okfy-launcher',
    'memory-seed-repo',
    ...packages,
  ];
  const options = Object.fromEntries(
    [...required, 'canary-bank', 'agent-framework-integrity'].map((k) => [k, { type: 'string' }]),
  );
  const { values: a } = parseArgs({ options });
  for (const k of required) need(a[k], 'missing --' + k);
  for (const key of Object.keys(a))
    if (!['vm-okfy-launcher', 'agent-framework-integrity'].includes(key)) a[key] = resolve(a[key]);
  need(!fs.lstatSync(a.out, { throwIfNoEntry: false }), '--out must not exist');
  const scratch = fs.mkdtempSync(join(dirname(a.out), '.qual-stage-')),
    out = join(scratch, 'sealed');
  try {
    fs.mkdirSync(out);
    stage(a, scratch, out, config);
    need(atomicRename(defaultBun(), out, a.out, 'publish') === 'renamed', 'output already exists');
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}
if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error('stage-inputs:', error instanceof SyntaxError ? 'invalid input document' : error.message);
    process.exitCode = 1;
  }
}
