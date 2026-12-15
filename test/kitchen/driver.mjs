#!/usr/bin/env node
// The kitchen CLI with two seams, for test/unit/kitchen-*.test.js:
//   - the corpus adapter seam (test/corpus/adapter_seam.mjs) is started in place of the adapter, because no synthetic
//     cook repository can hold the reviewed COOK_COMMIT that the adapter's `verify_cook` asks for;
//   - the engine's host model says the directories above the sandbox (KITCHEN_SANDBOX, the first argument here) are
//     root's and 0755, because a test tree lies under a directory that is group-writable, which the engine refuses
//     (E_ANCESTOR_WRITABLE).
// Everything else is `main` of src/kitchen/main.ts, argument for argument. The e2e (scripts/kitchen-e2e.mjs) runs
// dist/kitchen-0.1.0.mjs itself, with a real cook bundle under a clean home, and needs neither seam.
//
//   driver.mjs <sandbox> <kitchen arguments...>
import fs from 'node:fs';
import childProcess from 'node:child_process';
import net from 'node:net';
import tls from 'node:tls';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const [sandbox, ...argv] = process.argv.slice(2);
// A file-backed service manager gets a file-backed runtime directory, even on CI
// accounts without a user bus. Only this test process redirects the directory stat.
// The packaged CLI and real systemd tests always inspect the actual account.
const runtime = path.join(sandbox, 'xdg');
if (fs.existsSync(runtime) && (fs.existsSync(path.join(sandbox, 'tools/systemctl')) || process.env.KITCHEN_TEST_QUAL_RUNTIME === runtime)) {
  const stat = fs.statSync;
  fs.statSync = (name, ...options) => stat(name === '/run/user/' + process.getuid() ? runtime : name, ...options);
}
// C47 inventories a private temp root. Kitchen scrubs the inherited TMPDIR;
// use the fixture's saved value for Node temp paths without changing the hook environment.
const planTemp = argv[0] === 'plan' && process.env.TMPDIR;
if (planTemp) {
  os.tmpdir = () => planTemp;
  syncBuiltinESMExports();
}
// Keep parallel unit-test Git scratch in each test’s private directory.
const mkdtemp = fs.mkdtempSync;
if (argv[0] === 'fetch' || argv[0] === 'update') fs.mkdtempSync = prefix =>
  mkdtemp(path.basename(prefix) === 'kitchen-template-' ? path.join(sandbox, 'kitchen-template-') : prefix);
const seam = fileURLToPath(new URL('./observe-adapter.mjs', import.meta.url));
process.umask(0o022);
const moment = process.env.KITCHEN_TEST_STATE_STEP;
const action = process.env.KITCHEN_TEST_STATE_ACTION;
const chosen = process.env.KITCHEN_TEST_STATE_KEY ?? 'pack';
const change = (root, target) => {
  if (action === 'crash') process.exit(99); // no finally: simulate abrupt termination
  if (action === 'collision') { fs.mkdirSync(target, {mode: 0o700}); fs.writeFileSync(path.join(target, 'foreign'), 'untouched'); return; }
  if (action === 'chmod') fs.chmodSync(path.join(root, 'notes/.keep'), 0o600);
  if (action === 'append') fs.appendFileSync(path.join(root, 'notes/.keep'), 'raced');
};
// KITCHEN_TEST_PYTHON_BUILDS (test/unit/kitchen-state-init.test.js): the interpreter allowlist in place of
// SUPPORTED_PYTHON.builds, as a JSON list, for the synthetic runtime built from a copy of the host's CPython 3.12. Only
// this driver reads it and hands it to `main` (MainOptions.stateSeams); the shipped CLI reads no such variable.
const pythonBuilds = process.env.KITCHEN_TEST_PYTHON_BUILDS ? JSON.parse(process.env.KITCHEN_TEST_PYTHON_BUILDS) : undefined;
const stateSeams = moment || pythonBuilds ? {
  ...(pythonBuilds ? { pythonBuilds } : {}),
  step(step, target, scratch) {
    if (!moment) return;
    if (step === moment && target.key === chosen) change(step === 'after-rename' ? target.path : scratch, target.path);
  },
  duringCheck(view) {
    if (viewFile) {
      const observed = Object.fromEntries(Object.entries(view.paths).map(([key, root]) => {
        const info = fs.lstatSync(root, { bigint: true });
        return [key, { dev: String(info.dev), ino: String(info.ino), mode: Number(info.mode & 0o777n),
          origin: fs.existsSync(path.join(root, key === 'pack' ? '.git/kitchen-origin' : '.kitchen-origin')) }];
      }));
      fs.appendFileSync(viewFile, JSON.stringify({ ...view, observed }) + '\n');
    }
    if (moment !== 'during-check') return;
    if (action === 'cross-refuse') return [{name: 'template.test.cross_resource', ok: false, detail: 'the two scratch directories fail the cross-resource rule'}];
    change(view.paths[chosen]);
  },
} : undefined;
const viewFile = process.env.KITCHEN_TEST_VIEW;
const open = fs.openSync;
const blocked = process.env.KITCHEN_TEST_NO_OPEN ? JSON.parse(process.env.KITCHEN_TEST_NO_OPEN) : [];
const secretsFile = process.env.KITCHEN_TEST_SECRETS_FILE;
const replaceWith = process.env.KITCHEN_TEST_REPLACE_SECRETS;
const capture = process.env.KITCHEN_TEST_CAPTURE;
let forbiddenOpens = 0, secretOpens = 0;
const stat = fd => {
  try { const info = fs.fstatSync(fd); return { dev: info.dev, ino: info.ino, pipe: info.isFIFO() || info.isSocket() }; }
  catch { return null; }
};
const original = { stdin: stat(0), fd5: stat(5) };
const record = event => { if (capture) fs.appendFileSync(capture, JSON.stringify(event) + '\n'); };
if (capture) {
  const spawn = childProcess.spawnSync;
  childProcess.spawnSync = function (file, args, options) {
    record({ child: file, argv: args, env: options?.env ?? process.env, parentStdin: fs.readlinkSync('/proc/self/fd/0') });
    return spawn.call(this, file, args, options);
  };
  syncBuiltinESMExports();
}
const secretSeams = capture || secretsFile ? {
  engineRequest(body) { record({ request: JSON.parse(canonical(body)) }); },
  afterRead() {
    record({ original, env: process.env, fd5: stat(5) });
    if (replaceWith) fs.renameSync(replaceWith, secretsFile);
  },
} : undefined;
fs.openSync = function (file, ...args) {
  if (secretsFile && file === secretsFile) secretOpens++;
  if (typeof file === 'string' && blocked.some(root => file === root || file.startsWith(root + '/'))) {
    forbiddenOpens++;
    throw new Error('attempted to open a live resource');
  }
  return open.call(this, file, ...args);
};
const forbiddenTransport = process.env.KITCHEN_TEST_DENY_TRANSPORT;
const fetchSeams = forbiddenTransport ? { transport() {
  fs.writeFileSync(forbiddenTransport, 'unexpected download\n');
  throw new Error('remote access is forbidden');
} } : undefined;
const retireFault = process.env.KITCHEN_TEST_RETIRE_FAULT ? JSON.parse(process.env.KITCHEN_TEST_RETIRE_FAULT) : null;
const retireCheckpoint = retireFault ? (point, file) => {
  if (retireFault.point !== point || (retireFault.at !== undefined && retireFault.at !== file)) return;
  if (retireFault.replace) fs.appendFileSync(retireFault.replace, '# foreign change after stop\n');
  else process.exit(99); // abrupt death, not a JavaScript exception caught by retirement
} : undefined;
// KITCHEN_TEST_HOST_GIT (test/unit/kitchen-host-git.test.js, scripts/kitchen-host-git-e2e.mjs): {"<declared https URL>":
// "<file:// URL of a local bare repository>"}, the fixture that stands in for the Git-form Host's source. Only this
// driver reads it and hands it to `main` (MainOptions.hostGitSeams); the shipped CLI reads no such variable and never
// fetches a file:// source.
const hostSources = process.env.KITCHEN_TEST_HOST_GIT ? JSON.parse(process.env.KITCHEN_TEST_HOST_GIT) : null;
const hostGitSeams = hostSources ? { source: declared => Object.hasOwn(hostSources, declared) ? hostSources[declared] : undefined } : undefined;
const concurrentDeclaration = process.env.KITCHEN_TEST_UPDATE_EDIT;
const updateCheckpoint = concurrentDeclaration ? step => {
  if (step === 'declaration') fs.appendFileSync(concurrentDeclaration, '\n# concurrent operator edit\n');
} : undefined;
const denied = process.env.KITCHEN_TEST_RETIRE_NET;
if (denied) {
  const deny = source => () => { fs.appendFileSync(denied, source + '\n'); throw new Error('remote access is forbidden'); };
  globalThis.fetch = deny('fetch');
  net.connect = net.createConnection = net.Socket.prototype.connect = deny('net');
  tls.connect = deny('tls');
  const spawn = childProcess.spawnSync;
  const gitDir = process.env.KITCHEN_TEST_RETIRE_GIT_DIR;
  childProcess.spawnSync = function (file, args, options) {
    const env = { ...(options?.env ?? process.env), PATH: gitDir + ':/usr/bin:/bin' };
    return spawn.call(this, file, args, { ...options, env });
  };
  syncBuiltinESMExports();
}
// Import the same file the launcher executes, after installing the fixture's builtin probes.
const { main, canonical, Deployment, realHost, parents } = await import('../../dist/kitchen-0.1.0.mjs');
if (capture) Deployment.prototype._read_secrets = () => { throw new Error('engine tried to reopen secrets file'); };
// The origin record's write fails once this activation created its secret-files directory and files;
// first an operator puts a file of their own into that directory (its undo must leave the directory and say so).
if (process.env.KITCHEN_TEST_MODEL_WRITE_FAULT) {
  const write = Deployment.prototype._model_write;
  Deployment.prototype._model_write = function (files) {
    const made = this._created_directories.at(-1);
    if (!this._created_files.length || !made) return write.call(this, files);
    fs.writeFileSync(path.join(made.path, 'OPERATOR_NOTE'), 'operator\n', { mode: 0o600 });
    throw new Error('injected record write failure');
  };
}
const above = new Set(parents(sandbox));
// KITCHEN_TEST_ROOT_TREE (test/unit/kitchen-state-init.test.js): the host model says a synthetic OKFy runtime tree is
// root's, with its real modes, and that its ancestors are root's 0755 directories. Nothing else changes.
const rootTree = process.env.KITCHEN_TEST_ROOT_TREE;
const aboveTree = new Set(rootTree ? parents(rootTree) : []);
const host = {
  ...realHost,
  lstat(path) {
    if (above.has(path) || aboveTree.has(path)) return { mode: fs.constants.S_IFDIR | 0o755, uid: 0, gid: 0 };
    if (rootTree && (path === rootTree || path.startsWith(rootTree + '/'))) return { ...realHost.lstat(path), uid: 0, gid: 0 };
    return realHost.lstat(path);
  },
};
process.exitCode = await main(argv, { adapter: [process.execPath, seam], host, stateSeams, secretSeams, fetchSeams, retireCheckpoint, updateCheckpoint, hostGitSeams });
if (secretsFile) record({ secretOpens });
if (forbiddenOpens !== 0) process.exitCode = 90; // Detect attempted opens even if kitchen caught the seam error.
