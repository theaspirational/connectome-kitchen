"""Offline assembler for the two qualification templates (no downloads)."""
import argparse
import base64
import copy
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
import tarfile
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
NODE = 'node-v24.14.0-linux-x64'
COOK = '33ca46392867c7ca0841786cadb522b561f87ab6'
# Host tree from which the shipped bundle-memory policy and DNA checks were ported.
HOST = '760d382d176c5f9b369e9e443e1fd1a4058bd5e9'
KEY = 'ANTHROPIC_API_KEY'
PACKAGE_NAMES = ('agent-framework', 'context-manager', 'membrane', 'chronicle')
OKFY = 'ebb8827d0cfd587c01da666a8ad8864bf9df7d32'
FROZEN = 'dna/10-discipline.md'


def sha(file):
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def write(file, value):
    file.write_text(json.dumps(value, sort_keys=True, indent=2) + '\n')


def run(*args, cwd, input=None):
    env = dict(PATH='/usr/bin:/bin', HOME='/nonexistent', LC_ALL='C',
               GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL='/dev/null',
               GIT_ALLOW_PROTOCOL='file', GIT_NO_LAZY_FETCH='1',
               GIT_AUTHOR_NAME='Kitchen Contributors', GIT_AUTHOR_EMAIL='qualification@example.invalid',
               GIT_AUTHOR_DATE='2026-11-28T00:00:00Z', GIT_COMMITTER_NAME='Kitchen Contributors',
               GIT_COMMITTER_EMAIL='qualification@example.invalid', GIT_COMMITTER_DATE='2026-11-28T00:00:00Z')
    p = subprocess.run(args, cwd=cwd, env=env, input=input, capture_output=True, timeout=300)
    if p.returncode:
        raise ValueError(f'{Path(args[0]).name} {args[1]} exited {p.returncode}')
    return p.stdout


def git(repo, *args):
    return run('/usr/bin/git', '-c', 'core.hooksPath=/dev/null', *args, cwd=repo).decode().strip()


def commit(repo, message):
    git(repo, 'add', '-A')
    git(repo, 'commit', '-qm', message)
    return git(repo, 'rev-parse', 'HEAD')


def source_bundle(scratch, repo, pin, output):
    # Use a fresh bare repo and a single ref: no caller Git config, remotes or hooks in the bundle.
    bare = scratch / (output.stem + '.git')
    bare.mkdir()
    git(bare, 'init', '--bare', '-q')
    git(bare, '-c', 'protocol.file.allow=always', 'fetch', '-q', '--no-tags', '--no-write-fetch-head',
        str(repo), pin + ':refs/heads/main')
    git(bare, 'symbolic-ref', 'HEAD', 'refs/heads/main')
    git(bare, 'bundle', 'create', str(output), 'refs/heads/main')


def input_pin(file, **fields):
    return dict(input=file.name, sha256=sha(file), **fields)


def package_pin(file, name, integrity=None):
    if integrity is not None:
        with file.open('rb') as stream:
            actual = 'sha512-' + base64.b64encode(hashlib.file_digest(stream, 'sha512').digest()).decode('ascii')
        if integrity != actual:
            raise ValueError('agent-framework integrity must be canonical sha512 SRI matching the archive')
    with tarfile.open(file, 'r:gz') as tar:
        manifest = json.load(tar.extractfile('package/package.json'))
    if manifest['name'] != '@animalabs/' + name or not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', manifest['version']):
        raise ValueError('unexpected package name or version: ' + name)
    pin = input_pin(file, name=manifest['name'], version=manifest['version'])
    if 'gitHead' in manifest:
        pin['commit'] = digest_word(manifest['gitHead'], 40)
    return pin


def check_bun(file, namespace, scratch):
    with file.open('rb') as binary:
        header = binary.read(20)
    if not (header[:6] == b'\x7fELF\x02\x01' and header[18:20] == b'\x3e\x00'):
        raise ValueError('Bun must be a Linux x64 ELF executable')
    version = run(*namespace, str(file), '--version', cwd=scratch).decode().strip()
    if version != '1.4.4':
        raise ValueError('need Bun 1.4.4')
    return version


def make_template(repo, shared, template, recipe, plugin=None):
    repo.mkdir()
    git(repo, 'init', '-q', '--initial-branch=main')
    for file in shared:
        shutil.copyfile(file, repo / file.name)
    write(repo / 'recipe.json', recipe)
    template['agent']['recipe'] = input_pin(repo / 'recipe.json')
    if plugin:
        shutil.copyfile(plugin, repo / plugin.name)
        template['plugin'] = dict(input_pin(repo / plugin.name), capabilities=['check', 'state'],
                                  readback=['pack', 'data_dir'])


def publish(repo, output):
    git(repo, 'clone', '-q', '--bare', '--no-hardlinks', str(repo), str(output))
    # A published snapshot has no upstream; do not seal its scratch origin.
    git(output, 'remote', 'remove', 'origin')
    # Build a dumb HTTPS Git mirror from the actual bare plain repository.
    shutil.rmtree(output / 'hooks')
    git(output, 'update-server-info')


def stage(args, scratch, out):
    files = scratch / 'files'
    files.mkdir()
    archive = out / (NODE + '.tar.xz')
    shutil.copyfile(args.node_tar, archive)
    node = scratch / 'node'
    with tarfile.open(archive, 'r:xz') as tar:
        member = tar.getmember(NODE + '/bin/node')
        if not member.isfile():
            raise ValueError('Node archive executable is not regular')
        with tar.extractfile(member) as src, node.open('wb') as dst:
            shutil.copyfileobj(src, dst)
    node.chmod(0o500)
    namespace = ('/usr/bin/unshare', '-rn', '--')
    try:
        run(*namespace, '/usr/bin/true', cwd=scratch)
    except (FileNotFoundError, ValueError):
        namespace = ()
        print('stage-inputs: unshare -rn unavailable; executing verified binaries without network isolation',
              file=sys.stderr)
    if run(*namespace, str(node), '--version', cwd=scratch).strip() != b'v24.14.0':
        raise ValueError('wrong Node version')
    bundle = out / 'kitchen-0.1.0.mjs'
    shutil.copyfile(ROOT / 'dist/kitchen-0.1.0.mjs', bundle)
    bootstrap = (ROOT / 'kitchen-bootstrap.sh').read_text()
    (out / 'kitchen-bootstrap.sh').write_text(bootstrap.replace('node_sha=UNSET', 'node_sha=' + sha(archive))
                                           .replace('bundle_sha=UNSET', 'bundle_sha=' + sha(bundle)))

    pins = {'node': dict(version='24.14.0', sha256=sha(node)), 'packages': {}}
    for role, name, pin in [('cook', 'cook.bundle', COOK), ('host', 'host.bundle', HOST)]:
        file = files / name
        source_bundle(scratch, getattr(args, role + '_repo'), pin, file)
        pins[role] = input_pin(file, commit=pin)
    for name in PACKAGE_NAMES:
        file = files / (name + '.tgz')
        shutil.copyfile(getattr(args, name.replace('-', '_')), file)
        integrity = args.agent_framework_integrity if name == 'agent-framework' else None
        pins['packages'][name] = package_pin(file, name, integrity)
    packages = copy.deepcopy(pins['packages'])
    framework = packages['agent-framework']
    framework['kind'] = 'git_commit' if 'commit' in framework else 'artifact'
    if framework['kind'] == 'artifact':
        framework['provenance'] = 'registry artifact, commit not verifiable'
    if args.agent_framework_integrity is not None:
        framework['integrity'] = args.agent_framework_integrity

    file = files / 'bun-a'
    shutil.copyfile(args.bun_a, file)
    file.chmod(0o500)
    pins['bun'] = input_pin(file, version=check_bun(file, namespace, scratch))

    seed = args.memory_seed_repo
    seed_pin = digest_word(git(seed, 'rev-parse', 'HEAD'), 40)
    seed_bundle = files / 'seed.bundle'
    source_bundle(scratch, seed, seed_pin, seed_bundle)
    dna_files = git(seed, 'ls-tree', '-r', '--name-only', seed_pin, '--', 'dna/').splitlines()
    if FROZEN not in dna_files or not dna_files or not all(re.fullmatch(r'dna/[0-9]{2}-[a-z0-9-]+\.md', f) for f in dna_files):
        raise ValueError('seed must have canonical DNA files, including ' + FROZEN)
    dna_hash = hashlib.sha256(b'connectome.bundle-memory.dna.manifest.v1\0')
    dna_hash.update(len(dna_files).to_bytes(4, 'big'))
    for file in sorted(dna_files):
        label = file.encode('ascii')
        contents = run('/usr/bin/git', 'show', seed_pin + ':' + file, cwd=seed)
        dna_hash.update(len(label).to_bytes(4, 'big') + label + len(contents).to_bytes(4, 'big') + contents)
    okfy = args.okfy_launcher
    if not okfy.is_file() or not okfy.stat().st_mode & 0o111:
        raise ValueError('the reviewed OKFy launcher must be an executable file')
    if not args.vm_okfy_launcher.is_absolute():
        raise ValueError('--vm-okfy-launcher must be absolute')
    common = dict(schema='connectome.kitchen-agent/v1', build=dict(network='public'), pins=pins,
                  agent=dict(provider='anthropic', model='claude-sonnet-4-6', secrets=[KEY]))
    # No channels/connectors/turns requested. Do not send this canary to a provider.
    recipe = dict(name='Qualification', agent=dict(name='Qualification', provider=None, model=None, systemPrompt=''),
                  modules=dict(history=True, workspace=False, instructions=False))
    plain = copy.deepcopy(common)
    plain['profile'] = dict(id='qual-plain', version=1)
    plain_repo = scratch / 'plain'
    make_template(plain_repo, [p for p in files.iterdir() if p != seed_bundle], plain, recipe)
    write(plain_repo / 'template.yaml', plain)
    a = dict(commit=commit(plain_repo, 'A: Qualification'), sha256=sha(plain_repo / 'template.yaml'))
    # B has the same stack, changing only the recipe and its input digest.
    alt = copy.deepcopy(plain)
    alt_recipe = copy.deepcopy(recipe)
    alt_recipe['agent']['systemPrompt'] = 'Qualification revision B (no turns requested).'
    write(plain_repo / 'recipe.json', alt_recipe)
    alt['agent']['recipe'] = input_pin(plain_repo / 'recipe.json')
    write(plain_repo / 'template.yaml', alt)
    b = dict(commit=commit(plain_repo, 'B: Qualification recipe revision'), sha256=sha(plain_repo / 'template.yaml'))
    code = ("import {profileOf} from " + json.dumps((ROOT / 'dist/kitchen/release.js').as_uri())
            + "; import fs from 'node:fs'; process.stdout.write(JSON.stringify(JSON.parse(fs.readFileSync(0)).map(profileOf)));")
    profile_a, profile_b = json.loads(run(*namespace, str(node), '--input-type=module', '-e', code, cwd=scratch,
                                          input=json.dumps([plain, alt]).encode()))
    if profile_a != profile_b:
        raise ValueError('recipe-only B changed the stack profile')
    publish(plain_repo, out / 'plain.git')

    memory = copy.deepcopy(common)
    memory['state'] = dict(pack=dict(kind='git', seed=input_pin(seed_bundle, commit=seed_pin), frozen=[FROZEN]))
    memory['externals'] = dict(memory=dict(command=str(args.vm_okfy_launcher), sha256=sha(okfy), commit=OKFY, data='pack'))
    # Cook checks source-less paths before it installs Host, so the Host
    # sample's relative path cannot work here. Cook installs Git extensions
    # underneath app/extensions/<name>. At that destination it will replace
    # Host's directory of the same name: supply exactly its pinned Git tree,
    # not a wrapper or a second version of the strategy.
    host = scratch / 'host.git'
    extension_tree = HOST + ':extensions/bundle-memory'
    git(host, 'cat-file', '-e', extension_tree + '/index.ts')
    extension_pin = git(host, 'commit-tree', extension_tree, '-m', 'Qualification pinned Host bundle-memory tree')
    git(host, 'update-ref', 'refs/heads/qualification-memory-extension', extension_pin)
    extension = out / 'memory-extension.git'
    extension.mkdir()
    git(extension, 'init', '--bare', '-q', '--initial-branch=main')
    git(extension, 'fetch', '-q', '--no-tags', '--no-write-fetch-head', str(host),
        'refs/heads/qualification-memory-extension:refs/heads/main')
    shutil.rmtree(extension / 'hooks')
    memory['parameters'] = dict(extension_repo=dict(kind='text'))
    memory['agent']['bindings'] = [
        dict(at=pos, value=value) for pos, value in [
            ('/extensions/bundle-memory/config/bundlePath', 'state.pack'),
            ('/extensions/bundle-memory/source/url', 'parameters.extension_repo'),
            ('/mcpServers/memory/command', 'externals.memory.command'),
            ('/mcpServers/memory/args/1', 'state.pack')]]
    recipe['agent']['strategy'] = dict(type='bundle-memory', maxMessageTokens=10000)
    recipe['extensions'] = {'bundle-memory': dict(kind='strategy', path='index.ts', source=dict(url=None, ref=extension_pin),
                              config=dict(bundlePath=None, dnaPath='dna', coreDir='core', notesDir='notes', dnaSha256=dna_hash.hexdigest()))}
    recipe['mcpServers'] = dict(memory=dict(command=None, args=['serve', None], source=dict(external=True),
                                           toolPrefix='memory', enabledTools=['okfy_show', 'okfy_overview', 'okfy_query',
                                           'okfy_write', 'okfy_propose', 'okfy_history']))
    mem_repo = scratch / 'memory'
    make_template(mem_repo, files.iterdir(), memory, recipe,
                  ROOT / 'dist/plugins/bundle-memory.mjs')
    write(mem_repo / 'template.yaml', memory)
    m = dict(commit=commit(mem_repo, 'Qualification bundle-memory template'), sha256=sha(mem_repo / 'template.yaml'))
    publish(mem_repo, out / 'memory.git')

    metadata = dict(templates=dict(plain=a, mirror=a, memory=m), b=b, profiles=[profile_a], frozen=FROZEN,
                    stage_binary_isolation='unshare -rn' if namespace else 'not available',
                    host=HOST, cook=COOK, node=sha(node), bun=[pins['bun']], packages=packages, okfy=memory['externals']['memory'],
                    bundles={'host': pins['host'], 'cook': pins['cook'], 'seed': memory['state']['pack']['seed']})
    write(out / 'inputs.json', metadata)
    write(out / 'canaries.json', canary_bank(args.canary_bank))
    for name in ('qual-steps.sh', 'qual_steps.py', 'protocol.json', 'report.mjs', 'mirror.py', 'reboot-witness.py'):
        shutil.copyfile(HERE / name, out / name)
    manifest = ''.join(f'{sha(p)}  {p.relative_to(out).as_posix()}\n'
                       for p in sorted(out.rglob('*')) if p.is_file())
    (out / 'SHA256SUMS').write_text(manifest)


def digest_word(value, size):
    if not isinstance(value, str) or value == '0' * size or not re.fullmatch(f'[a-f0-9]{{{size}}}', value):
        raise ValueError('invalid supplied digest or commit')
    return value


def canary_bank(path):
    names = ('plain', 'mirror', 'memory', 'rotated')
    if path is None:
        return {name: 'qual-canary-' + secrets.token_hex(20) for name in names}
    with path.open('rb') as stream:
        raw = stream.read(8193)
    try:
        value = json.loads(raw) if len(raw) <= 8192 else None
    except (UnicodeError, ValueError):
        value = None
    if not (isinstance(value, dict) and set(value) == set(names)
            and all(isinstance(v, str) and re.fullmatch(r'qual-canary-[a-f0-9]{40}', v) for v in value.values())
            and len(set(value.values())) == len(names)):
        raise ValueError('invalid canary bank')
    return value


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('out', 'node-tar', 'cook-repo', 'host-repo', 'bun-a', 'okfy-launcher',
                 'vm-okfy-launcher', 'memory-seed-repo', *PACKAGE_NAMES):
        parser.add_argument('--' + name, type=Path, required=True)
    parser.add_argument('--canary-bank', type=Path, help='reuse an inert bank only to reproduce an existing kit seal')
    parser.add_argument('--agent-framework-integrity', metavar='sha512-…',
                        help='optional independently obtained SHA-512 SRI for the framework tarball')
    args = parser.parse_args()
    for name, value in vars(args).items():
        if isinstance(value, Path) and not name.startswith('vm_'):
            setattr(args, name, value.resolve())
    if args.out.exists():
        parser.error('--out must not exist')
    try:
        with tempfile.TemporaryDirectory(prefix='.qual-stage-', dir=args.out.parent) as temp:
            scratch = Path(temp)
            out = scratch / 'sealed'
            out.mkdir()
            stage(args, scratch, out)
            # A seal is integrity metadata, not authenticity: trust the manifest out-of-band.
            out.rename(args.out)
    except (OSError, ValueError, KeyError, tarfile.TarError, subprocess.TimeoutExpired) as error:
        parser.exit(1, f'stage-inputs: {error}\n')


if __name__ == '__main__':
    main()
