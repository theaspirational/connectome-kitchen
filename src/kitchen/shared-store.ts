/** The agent only reads the machine store. Its sole writer is the separately installed kitchen-store helper. */
import fs from 'node:fs';
import { realHost } from '../io/host.js';
import { ADMIN_STORE, MAC } from '../io/platform.js';
import { SHARED_STORE, type Declaration } from './decl.js';
import { KitchenError } from './errors.js';
import { inputPath, type Pin } from './inputs.js';
import { runtimeManifest } from './runtime-manifest.js';
import { readVenvSpec, VENV_STORE, VenvRefused, verifyVenv, type VenvFacts } from './python-venv.js';
import { pythonOf } from './system-tools.js';

interface Package extends Pin { tree_sha256: string }

export function sharedPackages(decl: Declaration): Package[] {
  const unique = new Map<string, Package>();
  for (const [server, pin] of Object.entries(decl.externals ?? {})) {
    const pkg = pin.package;
    if (!pkg) continue;
    const previous = unique.get(pkg.tree_sha256);
    if (previous && previous.sha256 !== pkg.sha256)
      throw new KitchenError('E_DECL', 'conflicting package archives for tree ' + pkg.tree_sha256);
    if (!previous) unique.set(pkg.tree_sha256, { ...pkg, key: 'externals.' + server + '.package' });
  }
  return [...unique.values()];
}

/** Only an absent directory is a cache miss. An unsafe or changed tree must never trigger replacement. */
export function installed(tree: string): boolean {
  const root = SHARED_STORE + '/' + tree;
  let current = '';
  for (const part of root.slice(1).split('/')) {
    current += '/' + part;
    try {
      const info = fs.lstatSync(current);
      if (!info.isDirectory() || info.uid !== 0 || info.mode & 0o022) throw new Error();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw new KitchenError('E_HOST_PREREQ', 'unsafe or unreadable shared package directory ' + current);
    }
  }
  let verified = false;
  try { verified = runtimeManifest(root, realHost).sha256 === tree; } catch { /* same refusal for unreadable files and changed bytes */ }
  if (!verified) throw new KitchenError('E_INPUT_DIGEST', 'shared package failed whole-tree verification at ' + root);
  // A package with python/venv.json is installed only with its venv, built by kitchen-store from the machine's Python.
  return sharedVenv(tree) !== false;
}

/**
 * The venv of a verified package tree that has python/venv.json: its facts when it is there and checks out (see
 * python-venv.ts), false when it is absent (the admin command builds it), null when the package needs none.
 */
export function sharedVenv(tree: string): VenvFacts | false | null {
  const root = SHARED_STORE + '/' + tree, venv = VENV_STORE + '/' + tree;
  let spec;
  try { spec = readVenvSpec(root); } catch { throw new KitchenError('E_INPUT_DIGEST', 'shared package ' + root + ' has an unreadable python/venv.json'); }
  if (spec === null) return null;
  try { fs.lstatSync(venv); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw new KitchenError('E_HOST_PREREQ', 'unreadable shared venv ' + venv);
  }
  try { return verifyVenv(venv, spec, file => realHost.lstat(file)); } catch (error) {
    if (!(error instanceof VenvRefused)) throw new KitchenError('E_INPUT_DIGEST', 'shared venv ' + venv + ' could not be read');
    throw new KitchenError('E_INPUT_DIGEST', 'shared venv failed verification at ' + venv + ': ' + error.message);
  }
}

export function sharedReceipt(decl: Declaration, packages: Package[], missing: Package[]) {
  if (!packages.length) return {};
  const shared_packages = packages.map(pkg => ({ tree_sha256: pkg.tree_sha256, archive_sha256: pkg.sha256,
    status: missing.includes(pkg) ? 'needs_install' : 'verified' }));
  if (!missing.length) return { shared_packages };
  // Declaration paths and basenames are restricted to shell-safe characters. Only the sending side reads them.
  const paths = missing.map(pkg => inputPath(decl, pkg));
  const specs = missing.map((pkg, i) => fs.statSync(paths[i]!).size + ',' + pkg.sha256 + ',' + pkg.tree_sha256);
  // With pins.python the helper builds each package's venv with tools.python (it re-checks that it is root-controlled).
  const python = decl.pins.python ? '--python ' + pythonOf(decl) + ' ' : '';
  const admin_command = (MAC ? '/bin/cat' : '/usr/bin/cat') + ' -- ' + paths.join(' ') +
    ' | /usr/bin/sudo ' + ADMIN_STORE + ' install ' + python + specs.join(' ');
  return { shared_packages, admin_command };
}

export function requireShared(decl: Declaration): Set<string> {
  const packages = sharedPackages(decl);
  for (const pkg of packages) if (!installed(pkg.tree_sha256))
    throw new KitchenError('E_HOST_PREREQ', pkg.key + ' is missing. Run connectome fetch, then its admin_command and retry.');
  return new Set(packages.map(pkg => pkg.tree_sha256));
}
