/** The agent only reads the machine store. Its sole writer is the separately installed kitchen-store helper. */
import fs from 'node:fs';
import { realHost } from '../io/host.js';
import { SHARED_STORE, type Declaration } from './decl.js';
import { KitchenError } from './errors.js';
import { inputPath, type Pin } from './inputs.js';
import { runtimeManifest } from './runtime-manifest.js';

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
  try {
    if (runtimeManifest(root, realHost).sha256 === tree) return true;
  } catch { /* same refusal for unreadable files and changed bytes */ }
  throw new KitchenError('E_INPUT_DIGEST', 'shared package failed whole-tree verification at ' + root);
}

export function sharedReceipt(decl: Declaration, packages: Package[], missing: Package[]) {
  if (!packages.length) return {};
  const shared_packages = packages.map(pkg => ({ tree_sha256: pkg.tree_sha256, archive_sha256: pkg.sha256,
    status: missing.includes(pkg) ? 'needs_install' : 'verified' }));
  if (!missing.length) return { shared_packages };
  // Declaration paths and basenames are restricted to shell-safe characters. Only the sending side reads them.
  const paths = missing.map(pkg => inputPath(decl, pkg));
  const specs = missing.map((pkg, i) => fs.statSync(paths[i]!).size + ',' + pkg.sha256 + ',' + pkg.tree_sha256);
  const admin_command = '/usr/bin/cat -- ' + paths.join(' ') +
    ' | /usr/bin/sudo /usr/local/sbin/kitchen-store install ' + specs.join(' ');
  return { shared_packages, admin_command };
}

export function requireShared(decl: Declaration): Set<string> {
  const packages = sharedPackages(decl);
  for (const pkg of packages) if (!installed(pkg.tree_sha256))
    throw new KitchenError('E_HOST_PREREQ', pkg.key + ' is missing. Run kitchen fetch, then its admin_command and retry.');
  return new Set(packages.map(pkg => pkg.tree_sha256));
}
