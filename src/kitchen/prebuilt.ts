/** The release supplies only app/. Kitchen owns every other byte of the installation. */
import fs from 'node:fs';
import path from 'node:path';
import { directSecretNames, isPrebuilt, isSystemEngine, secretFiles, unitName, type Declaration } from './decl.js';
import { KitchenError } from './errors.js';
import { runtimeRecipePath } from './host-admission.js';
import { digestFd, inputPath, openObject } from './inputs.js';
import { canonicalJson, isObj, sha256, type Obj } from './recipe.js';
import { openedBytes, RECIPE_LIMIT, RELEASE_RECORD_LIMIT } from './release.js';
import { occupied, renameNoReplace } from './state.js';
import { treeDigest, unpack } from './store.js';
import { parseJson, type Json } from './yaml.js';
import { fdPath, MAC } from '../io/platform.js';
import type { CliFacts } from './agent-cli.js';
import { bunVersion, requireSystemBun, systemBunPath, versionAtLeast } from './system-tools.js';
import { sharedPackages, sharedVenv } from './shared-store.js';

export const MATERIALIZER = 'kitchen-prebuilt-host/1';
/** The Bun a build runs its Host with: the build's own copy for a prebuilt Host, else the pinned input or the system Bun. */
export const hostBun = (decl: Declaration, build: string) => {
  const pin = decl.pins.bun;
  return isPrebuilt(decl.pins.host) ? ownBun(build) : isSystemEngine(pin) ? systemBunPath(decl) : inputPath(decl, pin);
};
/**
 * macOS names the running program in its windows ("bun" would like to access ...), and shows an application's name if
 * the program is in one. So there the build's copy of Bun is the program of a small application called Connectome. Its
 * bytes and their signature stay Bun's own, and macOS keeps the person's answers for the application by that signature
 * and APP_ID: a new build with another Bun asks nothing again. A build made before this has a plain `bun`.
 */
const APP = 'Connectome.app/Contents';
export const APP_ID = 'connectome-kitchen.connectome-agent';
export function ownBun(build: string, mac = MAC): string {
  const plain = path.join(build, 'bun');
  return mac && !occupied(plain) ? path.join(build, APP, 'MacOS/Connectome') : plain;
}
/** What those windows say below the question; macOS ends a program that asks for something its application gives no reason for. */
const REASON = 'Your agent, or a command that it ran, asks for this. You can refuse: the agent works without it.';
const ASKS = ['AppleEvents', 'AppleMusic', 'BluetoothAlways', 'CalendarsFullAccess', 'Calendars', 'Camera', 'Contacts', 'DesktopFolder', 'DocumentsFolder',
  'DownloadsFolder', 'FileProviderDomain', 'FocusStatus', 'LocalNetwork', 'Location', 'LocationWhenInUse', 'Microphone', 'Motion', 'NetworkVolumes',
  'PhotoLibrary', 'RemindersFullAccess', 'Reminders', 'RemovableVolumes', 'SpeechRecognition', 'SystemAdministration'];
export const appInfo = (): string => {
  const text = (name: string, value: string) => '  <key>' + name + '</key><string>' + value + '</string>';
  return ['<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">', '<plist version="1.0">', '<dict>',
    text('CFBundleIdentifier', APP_ID), text('CFBundleName', 'Connectome'), text('CFBundleDisplayName', 'Connectome'), text('CFBundleExecutable', 'Connectome'),
    text('CFBundlePackageType', 'APPL'), text('CFBundleInfoDictionaryVersion', '6.0'), text('CFBundleShortVersionString', '1.0'), text('CFBundleVersion', '1'),
    '  <key>LSUIElement</key><true/>', ...ASKS.map(what => text('NS' + what + 'UsageDescription', REASON)), '</dict>', '</plist>', ''].join('\n');
};
/** A system Bun copied into a prebuilt build: its version and digest, recorded in the build's lock as `runtimeBun`. */
type RuntimeBun = { version: string; sha256: string };
const isRuntimeBun = (value: unknown): value is RuntimeBun => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return Object.keys(record).sort().join() === 'sha256,version'
    && typeof record.version === 'string' && /^[0-9]+\.[0-9]+\.[0-9]+$/u.test(record.version)
    && typeof record.sha256 === 'string' && /^[0-9a-f]{64}$/u.test(record.sha256);
};
/**
 * The machine's Python behind each shared venv (pins.python), as the build found it: recorded in the lock as
 * `runtimePython`, one entry per package tree with python/venv.json. The venvs themselves are checked on every use.
 */
type RuntimePython = { tree_sha256: string; path: string; version: string; sha256: string };
const isRuntimePythons = (value: unknown): value is RuntimePython[] => Array.isArray(value) && value.length > 0 && value.every(entry => {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return false;
  const record = entry as Record<string, unknown>;
  return Object.keys(record).sort().join() === 'path,sha256,tree_sha256,version' && typeof record.path === 'string' && record.path.startsWith('/')
    && typeof record.version === 'string' && /^[0-9]+\.[0-9]+\.[0-9]+$/u.test(record.version)
    && typeof record.sha256 === 'string' && /^[0-9a-f]{64}$/u.test(record.sha256)
    && typeof record.tree_sha256 === 'string' && /^[0-9a-f]{64}$/u.test(record.tree_sha256);
});
function runtimePythons(decl: Declaration): RuntimePython[] | undefined {
  if (!decl.pins.python) return undefined;
  const found: RuntimePython[] = [];
  for (const pkg of sharedPackages(decl)) {
    const venv = sharedVenv(pkg.tree_sha256);
    if (venv) found.push({ tree_sha256: pkg.tree_sha256, path: venv.base, version: venv.version, sha256: venv.sha256 });
  }
  return found.length ? found.sort((a, b) => a.tree_sha256 < b.tree_sha256 ? -1 : 1) : undefined;
}
export function runtimePin(decl: Declaration) {
  const pin = decl.pins.host;
  if (!isPrebuilt(pin)) throw new Error('not a prebuilt Host');
  return { commit: pin.commit, sha256: pin.sha256, tree_sha256: pin.tree_sha256 };
}

/**
 * A copy of the machine's Bun for an agent alone, in a folder of `store` that is called after it, in the form above: a later Bun
 * on the machine does not change what the agent runs, and macOS keeps what the person allowed. Returns the program.
 */
export function copyBun(decl: Declaration, store: string): string {
  const { path: from } = requireSystemBun(decl), digest = sha256(fs.readFileSync(from)), dir = path.join(store, 'bun-' + digest.slice(0, 16)), program = ownBun(dir);
  const whole = () => { try { return fs.lstatSync(program).isFile() && sha256(fs.readFileSync(program)) === digest; } catch { return false; } };
  if (whole()) return program;
  const made = path.join(store, '.bun.new'), copy = ownBun(made);
  for (const each of [made, dir]) fs.rmSync(each, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(copy), { recursive: true, mode: 0o700 });
  fs.copyFileSync(from, copy);
  fs.chmodSync(copy, 0o500);
  if (path.dirname(copy) !== made) fs.writeFileSync(path.join(made, APP, 'Info.plist'), appInfo(), { mode: 0o600 });
  fs.renameSync(made, dir);
  if (!whole()) throw new KitchenError('E_INPUT_DIGEST', 'the agent\'s copy of Bun is not the Bun at ' + from);
  return program;
}

function checkTree(app: string, decl: Declaration) {
  if (treeDigest(app) !== runtimePin(decl).tree_sha256 || !fs.lstatSync(path.join(app, 'src/index.ts')).isFile())
    throw new Error('invalid Host tree');
}

/** Keep asynchronous bounded decoding outside the synchronous engine. Bind both reads to one opened object.
 * The scratch parent is private; only the checked app moves, and only into a fresh engine-owned build. */
export async function stageHost(decl: Declaration, keep: string, uid: number, expectedBuild: string, recipe: Buffer) {
  const pin = decl.pins.host;
  if (!isPrebuilt(pin)) throw new Error('not a prebuilt Host');
  const scratch = fs.mkdtempSync(path.join(keep, '.host-')), app = path.join(scratch, 'app');
  const close = () => fs.rmSync(scratch, { recursive: true, force: true });
  try {
    const fd = openObject(decl, { key: 'pins.host', ...pin }, uid);
    try {
      if (digestFd(fd, 1 << 30) !== pin.sha256) throw new Error('archive changed');
      fs.mkdirSync(app, 0o755);
      fs.chmodSync(app, 0o755);
      await unpack(fdPath(fd), app);
    } finally { fs.closeSync(fd); }
    checkTree(app, decl);
  } catch {
    close();
    throw new KitchenError('E_INPUT_DIGEST', 'pins.host: not the pinned kitchen package tree with src/index.ts');
  }
  return { close, materialize(build: string) {
    if (build !== expectedBuild || renameNoReplace(decl.tools.bun, app, path.join(build, 'app')) !== 'renamed')
      throw new Error('unexpected prebuilt destination');
    // The local launch check and the service must not depend on the input store.
    const bun = hostBun(decl, build), pin = decl.pins.bun;
    // The pinned form copies the template's Bun input; the system form copies the machine's Bun (tools.bun), so a
    // later Bun upgrade on the machine does not change what this build runs.
    const system = isSystemEngine(pin) ? requireSystemBun(decl) : undefined;
    const fd = system ? fs.openSync(system.path, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK)
      : openObject(decl, { key: 'pins.bun', ...(pin as Exclude<typeof pin, { min_version: string }>), executable: true }, uid);
    if (path.dirname(bun) !== build) for (const each of ['Connectome.app', APP, APP + '/MacOS']) fs.mkdirSync(path.join(build, each), 0o700);
    try { fs.copyFileSync(fdPath(fd), bun, fs.constants.COPYFILE_EXCL); }
    finally { fs.closeSync(fd); }
    fs.chmodSync(bun, 0o500);
    // The bytes that landed in the build, not only the store input, are the pinned Bun (or the checked system Bun).
    const copied = fs.openSync(bun, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    let runtimeBun: RuntimeBun | undefined;
    try {
      const digest = fs.fstatSync(copied).isFile() ? digestFd(copied, 1 << 30) : '';
      if (system) {
        const version = bunVersion(bun);
        if (!version || !versionAtLeast(version, (pin as { min_version: string }).min_version))
          throw new KitchenError('E_HOST_PREREQ', 'pins.bun: the system Bun copied into the build is not Bun ' + (pin as { min_version: string }).min_version + ' or newer');
        runtimeBun = { version, sha256: digest };
      } else if (digest !== (pin as { sha256: string }).sha256)
        throw new KitchenError('E_INPUT_DIGEST', 'pins.bun: the copy in the build is not the pinned Bun');
    } finally { fs.closeSync(copied); }
    const { files, lock } = artifacts(decl, build, recipe, new Date().toISOString(), runtimeBun, runtimePythons(decl));
    for (const { file, mode, text } of files) {
      // The per-request configuration is outside the build; never replace a foreign entry on retry.
      if (!file.startsWith(build + '/')) {
        configDirectories(decl, build, uid, true);
        if (occupied(file)) {
          if (openedBytes(file, uid, mode, RECIPE_LIMIT).equals(Buffer.from(text))) continue;
          throw new Error('runtime recipe conflict');
        }
      }
      fs.writeFileSync(file, text, { flag: 'wx', mode });
    }
    fs.writeFileSync(path.join(build, 'connectome.lock'), canonicalJson(lock), { flag: 'wx', mode: 0o600 });
  } };
}

function configDirectories(decl: Declaration, build: string, uid: number, create: boolean) {
  const root = decl.paths.root, config = path.join(root, 'cook-config'), release = path.join(config, path.basename(build));
  for (const dir of [path.join(root, 'workspace'), config, release, path.join(release, 'recipes')]) {
    if (create && !occupied(dir)) fs.mkdirSync(dir, 0o700);
    const info = fs.lstatSync(dir);
    if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o022)) throw new Error('unsafe config directory');
  }
}

// Single, Host-ready recipe. External launchers are already pinned and bound by effectiveFacts;
// no clone, install, overlays or child recipes. Keep standalone stdio free of build metadata.
export function checkPrebuiltRecipe(recipe: Obj) {
  if (recipe.extensions !== undefined && (!isObj(recipe.extensions) || Object.values(recipe.extensions).some(e =>
    !isObj(e) || e.source !== undefined || e.sourceMeta !== undefined || typeof e.path !== 'string' ||
    !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*(?:\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)*$/u.test(e.path))))
    throw new KitchenError('E_RECIPE', 'prebuilt extensions require plain entry paths relative to the verified Host app, without source');
  // A mount without a path of its own would be made where the Host runs, among its data.
  const mounted = (workspace: Json | undefined) => workspace === undefined || typeof workspace === 'boolean' ||
    (isObj(workspace) && Array.isArray(workspace.mounts) && workspace.mounts.every(mount => isObj(mount) && typeof mount.path === 'string' && path.isAbsolute(mount.path)));
  if (recipe.modules !== undefined && (!isObj(recipe.modules) || !mounted(recipe.modules.workspace)))
    throw new KitchenError('E_RECIPE', 'prebuilt Host supports only default or disabled workspace mounts, or mounts with absolute paths');
  if (recipe.services !== undefined || recipe.credentialFiles !== undefined || recipe.containerTemplateFiles !== undefined)
    throw new KitchenError('E_RECIPE', 'prebuilt Host requires a runtime-ready recipe without Cook sources or services');
}

/**
 * How run.sh starts the Host. With `modules.ownCode` in the recipe its src/own-code/start.ts decides which program runs, the
 * released one or the agent's own build. Turned off, that runs only where the agent had it on, to settle what is left. An agent
 * that runs in a terminal alone (launch: tui) has no service that would start it again, so for it the setting is off.
 */
export function hostLaunch(decl: Pick<Declaration, 'name' | 'paths' | 'launch'>, recipe: Obj, build: string, bun: string, runtime: string): string[] {
  const host = (entry: string, words = '') => "exec '" + bun + "' --no-install --no-env-file --config=/dev/null '" + path.join(build, 'app/src', entry) + "' " + words + "'" + runtime + "' \"$@\"";
  const own = isObj(recipe.modules) ? recipe.modules.ownCode : undefined, folder = path.join(decl.paths.root, 'own-code');
  if (!isObj(own)) return [host('index.ts')];
  // The agent's folder has its name: <folder>/system/program/<name> is its root.
  const name = /\/([^/]+)\/system\/program\/[^/]+$/u.exec(decl.paths.root)?.[1] ?? decl.name;
  return own.on === true && decl.launch !== 'tui' ? ["export CONNECTOME_OWN_CODE_COMMAND='~/.local/bin/connectome code " + name + "'", host('own-code/start.ts', "on '" + folder + "' ")]
    : ["if [ -e '" + folder + "/install.json' ]; then", '  ' + host('own-code/start.ts', "off '" + folder + "' "), 'fi', host('index.ts')];
}

/** The effective recipe as the Host in `app` reads it: its extensions are that Host's, and nothing in it is Kitchen's own. */
export function hostRecipe(decl: Declaration, app: string, bytes: Buffer): Obj {
  const root = decl.paths.root, recipe = JSON.parse(bytes.toString()) as Obj;
  delete recipe.requirements;
  const modules = (recipe.modules ??= {}) as Obj;
  if (modules.workspace !== false && !isObj(modules.workspace)) modules.workspace = { mounts: [
    { name: 'input', path: path.join(root, 'workspace/input'), mode: 'read-only' },
    { name: 'products', path: path.join(root, 'workspace/output'), mode: 'read-write' },
  ] };
  for (const entry of Object.values((recipe.extensions ?? {}) as Obj)) {
    const extension = entry as Obj;
    extension.path = path.join(app, extension.path as string);
    if (!fs.lstatSync(extension.path).isFile()) throw new Error('missing packaged extension');
  }
  for (const [name, pin] of Object.entries(decl.externals ?? {})) {
    const server = (recipe.mcpServers as Obj)[name] as Obj;
    delete server.source;
    if (pin.script) server.sourceMeta = { external: true };
  }
  return recipe;
}

function artifacts(decl: Declaration, build: string, bytes: Buffer, createdAt: string, runtimeBun?: RuntimeBun, runtimePython?: RuntimePython[]) {
  const id = path.basename(build), root = decl.paths.root, state = decl.paths.data_dir, recipe = hostRecipe(decl, path.join(build, 'app'), bytes);
  const external = Object.keys(decl.externals ?? {}).sort().map(name => ({ name, command: decl.externals![name]!.command }));
  const script = path.join(build, 'run.sh'), unit = path.join(build, unitName(decl));
  const runtime = runtimeRecipePath(root, id), bun = hostBun(decl, build);
  const files = [
    { file: runtime, mode: 0o600, text: canonicalJson(recipe) },
    ...(path.dirname(bun) === build ? [] : [{ file: path.join(build, APP, 'Info.plist'), mode: 0o600, text: appInfo() }]),
    { file: script, mode: 0o700, text: [
      '#!/bin/bash', 'set -eu', 'umask 077', 'unset BUN_OPTIONS',
      'export CONNECTOME_UPDATE_CHECK=0 NO_UPDATE_NOTIFIER=1',
      "export DATA_DIR='" + state + "'", "export WORKSPACE_DIR='" + path.join(root, 'workspace') + "'", 'cd "$DATA_DIR"',
      ...hostLaunch(decl, recipe, build, bun, runtime), '',
    ].join('\n') },
    { file: unit, mode: 0o600, text: [
      '[Unit]', 'Description=Connectome agent', '[Service]', 'Type=simple', 'WorkingDirectory=' + state,
      'ExecStart=/bin/bash "' + script + '" --headless', 'Restart=on-failure', 'RestartSec=5s', 'UMask=0077',
      '[Install]', 'WantedBy=default.target', '',
    ].join('\n') },
  ];
  const names = [...directSecretNames(decl), ...secretFiles(decl).map(file => file.env)].sort();
  const recipePath = path.join(build, 'cook-recipe.json');
  const lock = {
    version: 2, backend: 'host', prebuiltHost: runtimePin(decl), createdAt, build: { id, dir: build },
    connectomeHost: { commit: decl.pins.host.commit, path: path.join(build, 'app') },
    recipePath, recipe: { path: recipePath, sha256: sha256(bytes) }, state: { path: state },
    components: [], localExtensions: [], credentials: [],
    requirements: names.map(name => ({ name, envName: name, origin: 'unresolved' })),
    ...(external.length && { external }),
    outputs: files.map(({ file, mode, text }) => ({ path: path.relative(build, file), mode, sha256: sha256(text) })),
    launch: { kind: 'script', script, userUnit: unit },
    ...(runtimeBun && { runtimeBun }),
    ...(runtimePython && { runtimePython }),
  };
  return { files, lock };
}

/** Recompute, don't take paths, hashes or launcher contents from a mutable lock. */
export function verifyHost(decl: Declaration, build: string, uid: number, recipe: Buffer, clis?: CliFacts) {
  try {
    checkTree(path.join(build, 'app'), decl);
    configDirectories(decl, build, uid, false);
    const recorded = parseJson(openedBytes(path.join(build, 'connectome.lock'), uid, 0o600, RELEASE_RECORD_LIMIT).toString());
    if (!isObj(recorded) || typeof recorded.createdAt !== 'string') return false;
    // A system Bun has no pin: the build's copy must still be the bytes recorded when it was made.
    const pin = decl.pins.bun, runtimeBun = isSystemEngine(pin) ? recorded.runtimeBun : undefined;
    if (isSystemEngine(pin) ? !isRuntimeBun(runtimeBun) || !versionAtLeast(runtimeBun.version, pin.min_version)
      : recorded.runtimeBun !== undefined) return false;
    const fd = fs.openSync(hostBun(decl, build), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.uid !== uid || st.nlink !== 1 || (st.mode & 0o7777) !== 0o500 ||
          digestFd(fd, 1 << 30) !== (runtimeBun ? (runtimeBun as RuntimeBun).sha256 : (pin as { sha256: string }).sha256)) return false;
    } finally { fs.closeSync(fd); }
    // The Python record is what the build found; the venvs are checked live (shared packages) on every use.
    const runtimePython = recorded.runtimePython;
    if (runtimePython !== undefined && (!decl.pins.python || !isRuntimePythons(runtimePython))) return false;
    const { files, lock } = artifacts(decl, build, recipe, recorded.createdAt, runtimeBun as RuntimeBun | undefined, runtimePython as RuntimePython[] | undefined);
    return canonicalJson(recorded) === canonicalJson({ ...lock, ...(decl.agent.binding && { agent_binding: decl.agent.binding }),
      ...(clis && Object.keys(clis).length && { agent_clis: clis }) })
      && files.every(({ file, mode, text }) => openedBytes(file, uid, mode, RECIPE_LIMIT).equals(Buffer.from(text)));
  } catch { return false; }
}
