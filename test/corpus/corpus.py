#!/usr/bin/env python3
"""Exercise the Kitchen takeover and release workflow using synthetic or imported deployments.

    corpus.py check --corpus synthetic [--case NAME] [--node NODE]
    corpus.py import-layer --help
    corpus.py import-build --help
"""
import argparse, base64, contextlib, copy, hashlib, json, os, pwd, re, shutil, stat, subprocess, sys
from pathlib import Path
from unittest.mock import patch

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
FIXTURES = ROOT / 'test/fixtures/deploy'
import replay_cook


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=True)


def remove(root):
    if root.is_symlink() or root.is_file():
        root.unlink()
        return
    if root.is_dir():
        os.chmod(root, 0o700)
        for directory, names, _files in os.walk(root):
            for name in names:  # before the walk descends: a 0000 directory cannot be listed
                child = os.path.join(directory, name)
                if not os.path.islink(child):
                    os.chmod(child, 0o700)
        shutil.rmtree(root)


def tgz(members):
    """`[[name, content or None for a directory], ...]` -> bytes. No clock, no compressor: reproducible anywhere."""
    tar = b''
    for name, spec in members:
        data = b'' if spec is None else spec.encode()
        head = bytearray(512)
        head[0:len(name)] = name.encode()
        head[100:108], head[108:116], head[116:124] = b'0000644\0', b'0000000\0', b'0000000\0'
        head[124:136] = b'%011o\0' % len(data)
        head[136:148] = b'00000000000\0'
        head[148:156] = b' ' * 8
        head[156:157] = b'5' if spec is None else b'0'
        head[257:265] = b'ustar\x0000'
        head[329:337], head[337:345] = b'0000000\0', b'0000000\0'
        head[148:156] = b'%06o\0 ' % sum(head)
        tar += bytes(head) + data + b'\0' * (-len(data) % 512)
    return stored_gzip(tar + b'\0' * 1024)


def stored_gzip(tar):
    """These bytes as one gzip member of stored blocks."""
    out = bytearray(b'\x1f\x8b\x08\x00\x00\x00\x00\x00\x00\xff')
    for start in range(0, len(tar), 65535):
        chunk = tar[start:start + 65535]
        out += bytes([int(start + 65535 >= len(tar))]) + len(chunk).to_bytes(2, 'little') + (len(chunk) ^ 0xffff).to_bytes(2, 'little') + chunk
    import zlib
    return bytes(out) + zlib.crc32(tar).to_bytes(4, 'little') + (len(tar) & 0xffffffff).to_bytes(4, 'little')


# Top-level directories of the deployed hosts. A path under one of them is moved under the sandbox root.
MOVED = ('home', 'opt', 'srv', 'root', 'usr')
ABSOLUTE = re.compile(r'(?<![A-Za-z0-9_.~/-])/(?=(?:%s)/)' % '|'.join(MOVED))
# Of those, the ones the deployed hosts keep root-owned. Under the sandbox they are the user's own files and are shown as root's.
ROOT_OWNED = ('opt', 'srv', 'usr')
HEX64 = re.compile(r'(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])')
SYSTEMD_PATH = re.compile(r'/[A-Za-z0-9_./:@+-]+')
PLACEHOLDER = 'corpus-placeholder-for-'
TEXT_LIMIT = 1 << 18


class CorpusError(RuntimeError):
    pass


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def move(value, prefix):
    """Every absolute path under a moved directory, anywhere inside a value, under `prefix`."""
    if isinstance(value, str):
        return ABSOLUTE.sub(prefix + '/', value)
    if isinstance(value, list):
        return [move(item, prefix) for item in value]
    if isinstance(value, dict):
        return {move(key, prefix): move(item, prefix) for key, item in value.items()}
    return value


def make_directory(path, mode=0o755, private_under=None):
    """Creates missing directories with exact modes: 0700 under `private_under`, `mode` elsewhere."""
    missing = []
    current = Path(path)
    while not current.exists():
        missing.append(current)
        current = current.parent
    for directory in reversed(missing):
        directory.mkdir()
        directory.chmod(0o700 if private_under and directory.is_relative_to(private_under) and directory != private_under else mode)


def write(path, content, mode=0o644, private_under=None):
    make_directory(Path(path).parent, private_under=private_under)
    Path(path).write_bytes(content if isinstance(content, bytes) else content.encode())
    Path(path).chmod(mode)


def package_archive(name, version):
    """A registry-shaped archive with nothing but its manifest. The bytes are the same on any host."""
    manifest = json.dumps({'name': name, 'version': version}, sort_keys=True)
    return tgz([['package/package.json', manifest]])


class Case:
    def __init__(self, directory):
        self.directory = Path(directory)
        self.data = json.loads((self.directory / 'case.json').read_text())
        self.name = self.data['name']

    def tools(self):
        """The four engine paths of the role's cook command, by flag."""
        argv = self.data['cook_command']
        try:
            return {key: argv[argv.index(flag) + 1] for key, flag in
                    (('runtime', '--runtime'), ('entrypoint', '--entrypoint'), ('bun', '--bun-path'), ('node', '--node-path'))}
        except (ValueError, IndexError):
            raise CorpusError('case %s: the cook command names no runtime, entrypoint, Bun or Node' % self.name) from None


def model(layers, versions, *, fixture=False, wrong_recipe=False, node='node'):
    job = dict(layers=layers, versions=versions, fixture=fixture, wrong_recipe=wrong_recipe)
    done = subprocess.run([node, str(HERE / 'model.mjs')], input=json.dumps(job), capture_output=True, text=True, timeout=60)
    if done.returncode:
        raise CorpusError('could not construct fixture: ' + done.stderr[-1500:])
    return json.loads(done.stdout)


def request_of(data, node='node'):
    layers = copy.deepcopy(data['layers'])
    if 'recipe_file' in layers['agent']:
        layers['agent']['recipe_file']['sha256'] = data['recipe']['committed_sha256']
    result = model(layers, data['versions'], node=node)
    spec = result['spec']
    return result['effective'], spec, sha256(canonical({'spec': spec, 'cook': data['cook_command']}).encode())


def cases(corpus, only=None):
    found = [Case(path.parent) for path in sorted(Path(corpus).glob('cases/*/case.json'))]
    if only:
        found = [case for case in found if case.name in only]
    if not found:
        raise CorpusError('no case found under ' + str(corpus))
    return found


def snapshot(root):
    """Capture each file and its mode for the deployment assertions."""
    rows = {}
    for directory, names, files in os.walk(root):
        for name in sorted(names + files):
            path = Path(directory) / name
            info = path.lstat()
            row = {'mode': '%04o' % stat.S_IMODE(info.st_mode)}
            if path.is_symlink():
                row = {'link': os.readlink(path)}
            elif path.is_dir():
                row['kind'] = 'directory'
            else:
                data = path.read_bytes()
                row['sha256'] = sha256(data)
                try:
                    if len(data) <= TEXT_LIMIT:
                        row['text'] = data.decode('utf-8')
                except UnicodeDecodeError:
                    pass
            rows[str(path)] = row
    return rows


def lines(path):
    return [json.loads(line) for line in Path(path).read_text().splitlines()] if Path(path).is_file() else []


OWN_CACHE = ('BUN_INSTALL_CACHE_DIR', 'COOK_PASS_ENV')


def cook_calls(path):
    """Check that the adapter isolates each build's Bun cache."""
    calls = lines(path)
    for call in calls:
        names = call.get('environment_names', [])
        if not set(OWN_CACHE) <= set(names):
            raise CorpusError('the TS adapter called cook without a Bun cache of the build\'s own: %s lacks %s' % (path, ', '.join(sorted(set(OWN_CACHE) - set(names)))))
    return calls


def fixture_environment():
    """The environment of every engine and adapter the corpus starts, whoever calls it. The adapter hands cook the caller's
    PATH, HOME, LANG, LC_ALL and TMPDIR where they are set (cook.py:60-63), and a record names them. So they are set here
    and not taken from the caller: PATH and HOME as they are (a default where one is missing), LANG fixed, LC_ALL and
    TMPDIR not set. A golden then says HOME, LANG and PATH on every machine."""
    os.environ.pop('LC_ALL', None)
    os.environ.pop('TMPDIR', None)
    os.environ['LANG'] = 'C.UTF-8'
    os.environ.setdefault('PATH', os.defpath)
    os.environ.setdefault('HOME', pwd.getpwuid(os.geteuid()).pw_dir)


def found_node(node):
    """A Node named by a bare word is the one on the search path, as a shell would find it; a path stays a path."""
    if os.sep in node:
        return node
    found = shutil.which(node)
    if found is None:
        raise CorpusError('no %s on the search path: --node <path of a Node>' % node)
    return found


class World:
    """One case laid out under one sandbox root, and the TypeScript engine run on it."""

    def __init__(self, case, sandbox, node=None):
        self.case, self.sandbox = case, Path(sandbox)
        self.node = node or found_node('node')
        self.install = HERE  # where ts_driver.mjs and adapter_seam.mjs are, with the `dist` they import two levels up
        self.tell = False  # whether an outcome says which adapter command the engine asked for
        self.contract = None
        if not SYSTEMD_PATH.fullmatch(str(self.sandbox)) or self.sandbox.resolve() != self.sandbox:
            raise CorpusError('the scratch path must be a real path of letters, digits and _./:@+- only: the engine refuses any other')
        self.account = case.data['account']
        self.home = self.sandbox / 'home' / self.account
        self.mutation = None

    def moved(self, value):
        return move(value, str(self.sandbox))

    def build(self, mutation=None, unit_without_install=False):
        """Lays the files out and returns nothing; `self.request` is what the engine is then asked.

        With `unit_without_install`, cook is the stand-in in every case, and the unit it writes has no `[Install]` section."""
        data, self.mutation = self.case.data, mutation
        self.verifier = None
        remove(self.sandbox)
        make_directory(self.sandbox)
        make_directory(self.sandbox / 'home')
        self.home.mkdir()
        self.home.chmod(0o755)
        layers = self.moved(copy.deepcopy(data['layers']))
        agent = layers['agent']
        self.pins = {}
        if 'recipe_file' in agent:
            text = self.moved((self.case.directory / data['recipe']['file']).read_bytes().decode('utf-8')).encode('utf-8')
            write(agent['recipe_file']['path'], text, 0o600, self.home)
            agent['recipe_file']['sha256'] = self.pins['recipe'] = sha256(text)
            if mutation == 'recipe-pin':
                # The pin as the layer commits it, where the corpus recipe is not those bytes; else a pin one digit off.
                committed = data['recipe'].get('committed_sha256')
                agent['recipe_file']['sha256'] = committed if committed and committed != sha256(
                    (self.case.directory / data['recipe']['file']).read_bytes()) else self.pins['recipe'][:-1] + ('0' if self.pins['recipe'][-1] != '0' else '1')
        cook = agent.get('cook', {})
        records = [(entry, 'archive') for entry in cook.get('host_dependencies', [])]
        if 'framework_archive' in cook:
            records.append((cook['framework_archive'], 'path'))
        originals = [entry[key] for layer in (data['layers']['agent'].get('cook', {}),)
                     for entry, key in [(e, 'archive') for e in layer.get('host_dependencies', [])] +
                     ([(layer['framework_archive'], 'path')] if 'framework_archive' in layer else [])]
        for index, ((entry, key), original) in enumerate(zip(records, originals)):
            source = data['archives'][original]
            content = (self.case.directory / source['file']).read_bytes() if 'file' in source else package_archive(**source['package'])
            if entry['sha256'] is None and 'package' in source:
                entry['sha256'] = sha256(content)  # a made-up package: its pin is the digest of the bytes generated here
            if sha256(content) != entry['sha256']:
                raise CorpusError('case %s: archive %d is not the bytes its pin names' % (self.case.name, index))
            write(entry[key], content)
            if mutation == 'archive-pin' and index == 0:
                entry['sha256'] = entry['sha256'][:-1] + ('0' if entry['sha256'][-1] != '0' else '1')
        self.model = model(layers, data['versions'], fixture=True, wrong_recipe=mutation == 'recipe-pin', node=self.node)
        self.raw_layers = layers
        self.layers = self.model['layers']
        self.effective = self.model['effective']
        self.versions = copy.deepcopy(data['versions'])
        self.root, self.base, self.unit_dir = (self.moved(data[key]) for key in ('root', 'base', 'unit_dir'))
        self.role_command = self.moved(data['cook_command'])
        # The secrets file: placeholders under the declared names, never a value of the host.
        self.names = self.model['names']
        self.secrets = {name: PLACEHOLDER + name for name in self.names}
        secrets_file = Path(self.effective.get('secrets_file', str(self.home / '.config/connectome-secrets' / (self.effective['name'] + '.json'))))
        if mutation != 'secrets-file-missing':
            write(secrets_file, json.dumps(self.secrets, sort_keys=True), 0o600, self.home)
        # The engines the cook command names. The runtime is the stand-in; nothing here is Bun, Node or cook.
        tools = {key: self.moved(value) for key, value in self.case.tools().items()}
        stand_in = '#!%s -I\nimport runpy, sys\nsys.dont_write_bytecode = True\nrunpy.run_path(%r, run_name="__main__")\n' % (sys.executable, str(HERE / 'stand_in_cook.py'))
        # A case with the files of a real build: the runtime replays that build's lock instead (replay_cook.py).
        self.replay = None
        if 'cook_build' in data and not unit_without_install:
            self.replay = {'directory': str((self.case.directory / data['cook_build']['directory']).resolve()), 'request_id': data['cook_build']['request_id'],
                           'sandbox': str(self.sandbox), 'absolute': ABSOLUTE.pattern,
                           'cooked': str((self.case.directory / data['cook_build']['cooked']).resolve()) if data['cook_build'].get('cooked') else None}
            stand_in = '#!%s -I\nimport runpy, sys\nsys.dont_write_bytecode = True\nrunpy.run_path(%r, init_globals={"REPLAY": %r}, run_name="__main__")\n' % (
                sys.executable, str(HERE / 'replay_cook.py'), self.replay)
        write(tools['entrypoint'], '#!/bin/sh\n# stand-in entrypoint: never executed\nexit 64\n', 0o755)
        for key in ('bun', 'node', 'runtime'):
            write(tools[key], stand_in if tools[key] == tools['runtime'] else '#!/bin/sh\n# stand-in engine: never executed\nexit 64\n', 0o755)
        self.tools_moved = tools
        # What the recipe's host-installed servers point at.
        self.external = []
        if 'recipe_file' in agent:
            recipe = json.loads(Path(agent['recipe_file']['path']).read_text())
            private = {(entry['server'], entry['path']): entry['kind'] for entry in self.effective.get('external_data_args', [])}
            for name, server in sorted((recipe.get('mcpServers') or {}).items()):
                if not (isinstance(server, dict) and isinstance(server.get('source'), dict) and 'external' in server['source']):
                    continue
                if not Path(server['command']).exists():
                    write(server['command'], '#!/bin/sh\n# stand-in server command: never executed\nexit 64\n', 0o755)
                self.external.append(server['command'])
                for raw in server.get('args', []):
                    value = self.model['paths'][raw]
                    if value is None or not value.startswith('/') or Path(value).exists():
                        continue
                    kind = private.get((name, value))
                    if kind == 'dir' or (kind is None and not Path(value).suffix):
                        make_directory(value, private_under=self.home)
                        if kind:
                            Path(value).chmod(0o700)
                    else:
                        write(value, '', 0o600 if kind else 0o644, self.home)
            # A server command that is not also one of the engines: without an engine the adapter refuses first, for another reason.
            self.external = [command for command in self.external if command not in tools.values()]
            if mutation == 'external-command-missing' and self.external:
                Path(self.external[0]).unlink()
        # The fake service manager; with this marker it answers `inactive` until it is told to start a unit.
        make_directory(Path(self.root).parent, private_under=self.home)
        (Path(self.root).parent / 'track-unit-state').write_text('')
        if unit_without_install:
            (Path(self.root).parent / 'unit-without-install-section').write_text('')  # read by stand_in_cook.py
        self.systemctl = [sys.executable, str(FIXTURES / 'systemctl.py'), self.root]
        self.request = {'base': self.base, 'root': self.root, 'unit_dir': self.unit_dir, 'layers': copy.deepcopy(self.layers),
                        'versions': self.versions, 'engines': {'cook': tools}, 'systemctl': self.systemctl}

    def port(self, job):
        """One call of the TS engine, in the fixture sandbox (ts_driver.mjs)."""
        job.update(sandbox=str(self.sandbox), account=self.account, root_owned=list(ROOT_OWNED), seam=str(self.install / 'adapter_seam.mjs'))
        if self.tell:
            job['tell_adapter'] = True
        job_file, out_file = (self.sandbox.parent / ('%s.%s-%d.json' % (self.sandbox.name, kind, os.getpid())) for kind in ('job', 'outcome'))
        try:
            job_file.touch(mode=0o600)
            job_file.write_text(json.dumps(job))
            done = subprocess.run([self.node, str(self.install / 'ts_driver.mjs'), str(job_file), str(out_file)], cwd=ROOT, capture_output=True, text=True, timeout=600)
            if done.returncode:
                raise CorpusError('the TS engine stopped on case %s: %s' % (self.case.name, done.stderr[-2000:]))
            if done.stderr:
                sys.stderr.write(done.stderr)
            return json.loads(out_file.read_text())
        finally:
            job_file.unlink(missing_ok=True)
            out_file.unlink(missing_ok=True)

    def stand_in_verifier(self, verdict=None):
        """Puts a `systemd-analyze` where both engines find it first: stand_in_verifier.py, which writes its calls beside the
        other logs of the root. With `verdict` it gives that exit status whatever the units are. Until the next `build`."""
        self.verifier = self.sandbox / 'verifier'
        calls, verdict_file = Path(self.root) / VERIFIER_LOG, self.verifier / 'verdict'
        write(self.verifier / 'systemd-analyze', '#!%s -I\nimport runpy, sys\nsys.dont_write_bytecode = True\nrunpy.run_path(%r, init_globals={"CALLS": %r, "VERDICT": %r}, run_name="__main__")\n' % (
            sys.executable, str(HERE / 'stand_in_verifier.py'), str(calls), str(verdict_file)), 0o755)
        if verdict is not None:
            write(verdict_file, '%d\n' % verdict)

    @contextlib.contextmanager
    def search_path(self):
        """The search path of an engine call: with a stand-in verifier, its directory first. The TS driver inherits this path."""
        if self.verifier is None:
            yield
            return
        with patch.dict(os.environ, {'PATH': str(self.verifier) + os.pathsep + os.environ.get('PATH', os.defpath)}):
            yield

    def dispatch(self, command, activation=None, **extra):
        """Contract v1 `plan` or `apply`. With `activation`, the agent's layer asks for that activation; the rest is the same request."""
        request = dict(copy.deepcopy(self.request), **extra)
        if activation is not None:
            request['layers'][-1]['activation'] = activation
        with self.search_path():
            return self.port({'op': 'dispatch', 'command': command, 'request': request, 'secrets': self.secrets if command == 'apply' else None})

    def where(self):
        return self.port({'op': 'where'})

    def naming(self):
        if self.contract is None:
            self.contract = self.where()['contract']
        cook = self.tools_moved
        return [self.contract, '--spec', '{recipe}', '--out', '{build_dir}', '--state', '{state_dir}',
                '--runtime', cook['runtime'], '--entrypoint', cook['entrypoint'], '--bun-path', cook['bun'], '--node-path', cook['node']]

    def role_apply(self, files):
        with self.search_path():
            return self.port({'op': 'role_apply', 'secrets': self.secrets, 'files': files, 'role': {
                'root': self.root, 'unit_dir': self.unit_dir, 'base': self.base, 'effective': self.effective, 'versions': self.versions,
                'cook_command': self.role_command, 'systemctl': self.systemctl}})

    def operator_files(self):
        if 'files' not in self.model:
            raise ValueError('fixture has a mismatched recipe')
        return self.model['files']

    def request_id(self):
        return sha256(canonical({'spec': self.model['spec'], 'cook': self.naming()}).encode())


VERIFIER_LOG = 'unit-verifier-calls.jsonl'
VOLATILE = ('systemctl-calls', 'unit-states.json')
LOGS = ('cook-calls.jsonl', 'verify-cook-calls.jsonl', VERIFIER_LOG)
class Steps:
    """Engine calls on one world, one after another, each with what it changed and whom it called."""

    def __init__(self, world, files):
        self.world, self.files = world, files
        self.state = snapshot(world.sandbox)
        self.kept = (world.unit_dir, str(Path(world.root) / 'state'))  # the text of what the engine itself writes
        self.seen = self.counts()

    def logs(self):
        root = Path(self.world.root)
        return {'systemctl_calls_before_the_root_existed': root.parent / 'preflight-systemctl-calls', 'systemctl_calls': root / 'systemctl-calls',
                'cook_calls': root / 'cook-calls.jsonl', 'verify_cook_calls': root / 'verify-cook-calls.jsonl', 'unit_verifier_calls': root / VERIFIER_LOG}

    def counts(self):
        return {name: len(lines(path)) for name, path in self.logs().items()}

    def call(self, command, activation, **extra):
        outcome = self.world.dispatch(command, activation=activation, **extra, **({'operator_files': self.files} if command == 'apply' else {}))
        now = snapshot(self.world.sandbox)
        outcome['command'], outcome['activation'] = command, activation
        outcome['tree'] = {path: (row if path.startswith(self.kept) else {key: value for key, value in row.items() if key != 'text'})
                           for path, row in now.items() if self.state.get(path) != row and Path(path).name not in VOLATILE + LOGS + ('preflight-systemctl-calls',)}
        outcome['removed'] = sorted(path for path in self.state if path not in now)
        for name, path in self.logs().items():
            calls = lines(path)[self.seen[name]:]
            outcome[name] = len(calls) if name in ('cook_calls', 'verify_cook_calls') else calls
        self.state, self.seen = now, self.counts()
        return outcome


def located_nowhere(record, world):
    """A record as text, with what follows from where it was made given a name: the sandbox, this checkout, the name of the build, this interpreter."""
    # Tools and fixtures of this checkout appear in argv; they are not part of what the engine decided.
    text = json.dumps(record, indent=1, sort_keys=True, ensure_ascii=False)
    for value, token in ((str(world.sandbox), '{ROOT}'), (str(ROOT), '{KITCHEN}'), (world.request_id(), '{REQUEST}')):
        text = text.replace(value, token)
    text = text.replace(json.dumps(sys.executable), json.dumps('{PYTHON}'))  # as a whole argument only, never inside a moved path
    return re.sub(r'\{ROOT\}/(%s)(?=[/"\\])' % '|'.join(MOVED), r'{ROOT:\1}', text)


def normalize(first, second):
    """Two runs at two sandbox roots -> one text. A digest that differs between them is derived from a path and gets a name."""
    one, two = HEX64.findall(first), HEX64.findall(second)
    if len(one) != len(two) or HEX64.sub('#', first) != HEX64.sub('#', second):
        raise CorpusError('the two runs differ in more than digests: adapter output depends on its root')
    names = {}
    for left, right in zip(one, two):
        if left != right:
            names.setdefault(left, '{sha256:path-derived:%d}' % (len(names) + 1))
    for left, right in zip(one, two):
        if (left in names) != (left != right):
            raise CorpusError('a digest is path-derived in one place and not in another')
    return HEX64.sub(lambda match: names.get(match[0], match[0]), first), names


SYNTHETIC = 'synthetic'


def scratch_of(corpus, given):
    if given:
        return Path(given).resolve()
    if corpus == SYNTHETIC or Path(corpus).resolve().is_relative_to(ROOT):
        return (ROOT / '.cache/corpus').resolve()
    return (Path(corpus) / 'scratch').resolve()


def located(corpus, scratch, node='node'):
    """The directory that holds `cases/`. The synthetic corpus is generated, from test/corpus/synthetic.py, each time."""
    if corpus != SYNTHETIC:
        return Path(corpus)
    import synthetic
    generated = scratch / 'synthetic-cases'
    remove(generated)
    catalog = json.loads((FIXTURES / 'catalog.json').read_text())
    versions = json.loads((FIXTURES / 'example.json').read_text())['versions']
    synthetic.build(generated, catalog['defaults'], catalog['catalog'], versions,
                    replay={'archive': package_archive, 'request_of': lambda data: request_of(data, node), 'canonical': canonical})
    return generated


def differences(expected, actual, path='', limit=12):
    """Where two records part: the paths of the first values that differ, for a message."""
    if type(expected) is not type(actual):
        return [path or '.']
    if isinstance(expected, dict):
        found = []
        for key in sorted(set(expected) | set(actual)):
            if key not in expected or key not in actual:
                found.append('%s/%s (only in the %s)' % (path, key, 'expected output' if key in expected else 'actual output'))
            else:
                found += differences(expected[key], actual[key], path + '/' + key, limit)
            if len(found) >= limit:
                break
        return found[:limit]
    if isinstance(expected, list):
        if len(expected) != len(actual):
            return ['%s (length %d, actual %d)' % (path, len(expected), len(actual))]
        return [entry for index, (left, right) in enumerate(zip(expected, actual)) for entry in differences(left, right, '%s/%d' % (path, index), limit)][:limit]
    return [] if expected == actual else [path]


def engine_elsewhere(scratch, node):
    """The same Node at another path and the same kitchen at another install location. Returns the Node and the directory of
    the driver there. The Node is a second name of the same file where the file system allows one, else a copy; `dist`, the
    package file that makes it a module tree and the two test drivers are copies."""
    there = scratch / 'elsewhere'
    remove(there)
    (there / 'node/bin').mkdir(parents=True)
    moved = there / 'node/bin/node'
    try:
        os.link(Path(node).resolve(), moved)
    except OSError:
        shutil.copy2(Path(node).resolve(), moved)
    shutil.copytree(ROOT / 'dist', there / 'kitchen/dist')
    shutil.copy2(ROOT / 'package.json', there / 'kitchen/package.json')
    (there / 'kitchen/test/corpus').mkdir(parents=True)
    for name in ('ts_driver.mjs', 'adapter_seam.mjs'):
        shutil.copy2(HERE / name, there / 'kitchen/test/corpus' / name)
    return str(moved), there / 'kitchen/test/corpus'


def taking_over(case, sandbox, node, elsewhere):
    """What it means for an agent the role deployed that a kitchen takes it over, and what a move of Node or of kitchen means after that.

    On a sandbox of its own, with a stand-in unit verifier: the role command through the TypeScript engine, with the role's
    cook command, which is the build a deployed agent runs today. Then the TS engine as a kitchen runs it: `plan`, `apply`
    and `apply` again. Then the same engine from another Node path and another install location: `plan` and `apply`, a later
    release (another cook pin), and that release once more from where the engine was first. Returns what does not hold, and
    one line that says what was seen.
    """
    world = World(case, sandbox, node)
    world.build()
    world.stand_in_verifier()
    files = world.operator_files()
    steps = Steps(world, files)
    role = world.role_apply(files)
    steps.state, steps.seen = snapshot(world.sandbox), steps.counts()
    world.node, world.tell = node, True
    here, name = world.where(), world.request_id()
    build = str(Path(world.root) / 'builds' / name)
    unit = 'connectome-%s.service' % world.effective['name']
    restarts = lambda step: sum(call[:2] == ['restart', unit] for call in step['systemctl_calls'])
    # A deployment that is installed and not started (`activation: install_only`) is built and never restarted: the new
    # build costs it one cook run and no restart, and nothing of it may be started, restarted or enabled at all.
    started = world.effective.get('activation', 'start') != 'install_only'
    due = 1 if started else 0
    untouched = lambda step: started or not [call for call in step['systemctl_calls'] if set(call) & {'start', 'restart', 'enable', 'reenable'}]
    quiet = lambda step: (step['status'], step['core'].get('changed'), step['cook_calls'], restarts(step), step.get('adapter_started', []), step['removed']) == (0, False, 0, 0, [], []) \
        and step['core']['prepare']['build_dir'] == build and not [path for path in step['tree'] if '/builds/' in path or path == str(Path(world.root) / 'current')]
    built = lambda step, where: (step['status'], step['core'].get('changed'), step['core']['prepare']['changed'], step['cook_calls'], restarts(step), step['adapter_started']) == (0, True, True, 1, due, [where['adapter']]) and untouched(step)
    planned, taken = steps.call('plan', None), steps.call('apply', None)
    current = os.readlink(Path(world.root) / 'current')
    again = steps.call('apply', None)
    world.node, world.install = elsewhere
    there = world.where()
    moved_plan, moved_apply = steps.call('plan', None), steps.call('apply', None)
    later = copy.deepcopy(world.versions)
    pin = later['runtime']['cook']
    later['runtime']['cook'] = pin[:-1] + ('0' if pin[-1] != '0' else '1')
    released = steps.call('apply', None, versions=later)
    world.node, world.install = node, HERE
    released_again = steps.call('apply', None, versions=later)
    holds = {
        'the role\'s apply builds and starts the agent under the role\'s name for the build': role['prepare']['changed'] is True and role['activate']['changed'] is True and (Path(world.root) / 'builds' / role['request_id'] / '.prepared').is_file(),
        'a kitchen gives the build another name than the role': name != role['request_id'],
        'plan says so: a build to make, under the kitchen\'s name, and nothing written': (planned['status'], planned['core']['prepare']['changed'], planned['core']['prepare']['build_dir'], planned['tree'], planned['cook_calls']) == (0, True, build, {}, 0),
        'the first apply is one cook run with the adapter of this Node and this install, and one restart (none where the deployment is installed and not started)': built(taken, here) and taken['core']['prepare']['build_dir'] == build,
        'it leaves the kitchen\'s build current and the role\'s build in place': current == build and (Path(world.root) / 'builds' / role['request_id'] / '.prepared').is_file(),
        'the second apply changes nothing: no cook run, no restart': quiet(again),
        'the other Node and the other install are other paths, with the same contract name': there['contract'] == here['contract'] and all(a != b for a, b in zip(here['adapter'], there['adapter'])) and there['adapter'] == [elsewhere[0], str(elsewhere[1].parents[1] / 'dist/cook-adapter.js')],
        'from there plan and apply change nothing: the same name, no cook run, no restart': quiet(moved_plan) and quiet(moved_apply),
        'a later release from there is one cook run, started with the adapter of that Node and that install': built(released, there) and released['core']['prepare']['build_dir'] != build,
        'and from here again that release changes nothing': (released_again['status'], released_again['core'].get('changed'), released_again['cook_calls'], restarts(released_again), released_again['core']['prepare']['build_dir']) == (0, False, 0, 0, released['core']['prepare']['build_dir']),
    }
    return [what for what, held in holds.items() if not held], 'one new build, cook run and %s, then none from another Node path and install location (%s)' % (
        'restart' if started else 'no restart (installed, not started)', here['contract'])


def command_check(args):
    scratch = scratch_of(args.corpus, args.scratch)
    failed = False
    elsewhere = engine_elsewhere(scratch, args.node)
    try:
        for case in cases(located(args.corpus, scratch, args.node), args.case):
            sandbox = scratch / 'taking-over' / case.name
            try:
                problems, report = taking_over(case, sandbox, args.node, elsewhere)
                failed |= bool(problems)
                print('%s %s: %s' % ('FAIL' if problems else 'PASS', case.name, ', '.join(problems) if problems else report))
            finally:
                remove(sandbox)
    finally:
        remove(scratch / 'elsewhere')
    return int(failed)


def resolver(sources, files_root, nominal_root):
    """Evaluates the variables of a play the way the role would see them: lazily, each expression with the names it uses."""
    import jinja2, yaml
    from jinja2 import meta
    environment = jinja2.Environment(undefined=jinja2.StrictUndefined)
    environment.filters.update(from_yaml=yaml.safe_load, combine=lambda left, right: dict(left, **right), to_json=json.dumps,
                               bool=lambda value: value in (True, 1, 'true', 'True', 'yes', 'on'))
    done, active = {}, []

    def lookup(kind, argument):
        if kind != 'file':
            raise CorpusError('only file lookups are evaluated')
        path = Path(argument)
        return (files_root / path.relative_to(nominal_root) if path.is_relative_to(nominal_root) else path).read_text().rstrip('\n')

    def render(value):
        if isinstance(value, dict):
            return {key: render(item) for key, item in value.items()}
        if isinstance(value, list):
            return [render(item) for item in value]
        if not isinstance(value, str) or '{{' not in value:
            return value
        source = value.strip()
        context = {name: get(name) for name in meta.find_undeclared_variables(environment.parse(source)) if name != 'lookup'}
        context['lookup'] = lookup
        if source.startswith('{{') and source.endswith('}}') and source.count('{{') == 1:
            return environment.compile_expression(source[2:-2].strip(), undefined_to_none=False)(**context)
        return environment.from_string(value).render(**context)

    def get(name):
        if name not in done:
            if name not in sources:
                raise CorpusError('the play uses a variable the layer does not set: ' + name)
            if name in active:
                raise CorpusError('variable defined by itself: ' + name)
            active.append(name)
            done[name] = render(sources[name])
            active.pop()
        return done[name]
    return get


def command_import(args):
    import yaml
    private, public, out = Path(args.private).resolve(), Path(args.public).resolve(), Path(args.out).resolve()
    if out.is_relative_to(ROOT):
        raise CorpusError('a corpus imported from a private layer stays outside this repository')
    nominal = Path(args.controller_checkout)
    catalog = {}
    for path in sorted((public / 'connectors').glob('*.yml')):
        catalog.update(yaml.safe_load(path.read_text()))
    defaults = yaml.safe_load((public / 'defaults/agent.yml').read_text())
    role_defaults = yaml.safe_load((public / 'roles/connectome_agent/defaults/main.yml').read_text())
    stores = [Path(directory) for directory in args.archives or []]
    for spec in args.case:
        name, _, rest = spec.partition('=')
        playbook, inventory, host = rest.split(':')
        play = yaml.safe_load((private / playbook).read_text())[0]
        sources = dict(role_defaults)
        for path in sorted((private / inventory / 'group_vars').glob('*.yml')):
            sources.update(yaml.safe_load(path.read_text()) or {})
        for entry in play.get('vars_files', []):
            sources.update(yaml.safe_load((private / entry).read_text()) or {})
        sources.update(play.get('vars', {}))
        sources.update(playbook_dir=str(nominal), inventory_hostname=host, connectome_operator=dict(sources.get('connectome_operator', {})))
        get = resolver(sources, private, nominal)
        agent = copy.deepcopy(get('connectome_agent'))
        versions_file = Path(get('connectome_versions_file'))
        versions = yaml.safe_load((private / versions_file.relative_to(nominal)).read_text())
        directory = out / 'cases' / name
        remove(directory)
        directory.mkdir(parents=True, mode=0o700)
        substitutions, case = [], {
            'name': name, 'account': get('ansible_user'), 'versions': versions,
            'base': get('connectome_base'), 'root': get('connectome_root'), 'unit_dir': get('connectome_unit_dir'),
            'cook_command': get('connectome_cook_command'), 'systemctl': get('connectome_systemctl'), 'archives': {},
            'source': {'playbook': playbook, 'inventory': inventory, 'host': host, 'controller_checkout': str(nominal)}}
        substitutions.append('The controller checkout is taken to be at %s: the layer does not say where it is, and a recipe the layer keeps in its own tree is named by that path.' % nominal)
        if 'recipe_file' in agent:
            record = agent['recipe_file']
            path = Path(record['path'])
            case['recipe'] = {'file': 'recipe.json', 'committed_sha256': record['sha256']}
            if path.is_relative_to(nominal):
                content = (private / path.relative_to(nominal)).read_bytes()
                case['recipe']['matches_committed_pin'] = sha256(content) == record['sha256']
            else:
                template = json.loads((private / inventory / args.template).read_text())
                template['agent']['systemPrompt'] = 'Placeholder system prompt of the deploy corpus. The real prompt is withheld from the corpus inputs.'
                content = (json.dumps(template, indent=2, ensure_ascii=False) + '\n').encode('utf-8')
                case['recipe']['matches_committed_pin'] = False
                substitutions.append('The recipe is the layer\'s template (%s) with a placeholder system prompt, because the operator\'s recipe and its prompt are not in the corpus inputs. Its pin is the digest of those bytes, not the committed one; the committed pin is kept as `recipe.committed_sha256` and is what the recipe-pin refusal uses.' % args.template)
                record['sha256'] = sha256(content)
            (directory / 'recipe.json').write_bytes(content)
            os.chmod(directory / 'recipe.json', 0o600)
            substitutions.append('Every path under /%s in the layers and in the recipe is moved under the sandbox root, so the recipe the engine reads is not byte for byte the committed one and its pin is the digest of the moved bytes.' % ', /'.join(MOVED))
        cook = agent.get('cook', {})
        entries = [(entry, 'archive') for entry in cook.get('host_dependencies', [])] + ([(cook['framework_archive'], 'path')] if 'framework_archive' in cook else [])
        for entry, key in entries:
            wanted = entry['sha256']
            found = next((store / Path(entry[key]).name for store in stores
                          if (store / Path(entry[key]).name).is_file() and sha256((store / Path(entry[key]).name).read_bytes()) == wanted), None)
            if found:
                (out / 'files').mkdir(exist_ok=True, mode=0o700)
                shutil.copyfile(found, out / 'files' / (wanted + '.tgz'))
                case['archives'][entry[key]] = {'file': '../../files/' + wanted + '.tgz', 'pinned_bytes': True}
            else:
                package = {'name': entry.get('name', '@' + 'animalabs/agent-framework'), 'version': entry['version']}
                case['archives'][entry[key]] = {'package': package, 'pinned_bytes': False, 'committed_sha256': wanted}
                entry['sha256'] = sha256(package_archive(**package))
                substitutions.append('Archive %s is a stand-in holding only a manifest with the declared name and version: no file with the pinned digest was found. Its pin is the digest of the stand-in.' % Path(entry[key]).name)
        case['layers'] = {'defaults': defaults, 'catalog': catalog, 'private': get('connectome_private'), 'group': get('connectome_group'), 'agent': agent}
        case['substitutions'] = substitutions
        (directory / 'case.json').write_text(json.dumps(case, indent=1, sort_keys=True, ensure_ascii=False) + '\n')
        os.chmod(directory / 'case.json', 0o600)
        print('%s: account %s, %d archives (%d with the pinned bytes), recipe %s' % (
            name, case['account'], len(case['archives']), sum(entry['pinned_bytes'] for entry in case['archives'].values()),
            'as committed' if case.get('recipe', {}).get('matches_committed_pin') else 'placeholder prompt' if 'recipe' in case else 'none'))
    return 0


BUILD_FILES = ('connectome.lock', 'deployment.json', 'cook-recipe.json', 'cook-layout.json', '.cook-layout.json', '.prepared')


def command_import_build(args):
    """A case that replays a real build: the deploy inputs of an existing case, the real recipe, and a copy of the build's files.

    Refused unless the copy is one build and the existing case is its input: the engine's own request for that case, with the
    committed recipe pin and the role's cook command, must be the copy's deployment.json and must give the copy's request id.
    """
    corpus, source = Path(args.corpus).resolve(), Path(args.build).resolve()
    if corpus.is_relative_to(ROOT):
        raise CorpusError('a case made from a real build stays outside this repository')
    base = json.loads((corpus / 'cases' / args.base / 'case.json').read_text())
    sums = source / 'SHA256SUMS'
    if sums.is_file():
        for line in sums.read_text().splitlines():
            digest, name = line.split(None, 1)
            if sha256((source / name.lstrip('*')).read_bytes()) != digest:
                raise CorpusError('a file of the build copy is not the bytes its checksum list names')
    lock = json.loads((source / 'connectome.lock').read_text())
    request = (source / '.prepared').read_text()
    names = BUILD_FILES + (Path(lock['launch']['script']).name, Path(lock['launch']['userUnit']).name)
    recipe = (source / 'cook-recipe.json').read_bytes()
    committed = base['recipe']['committed_sha256']
    layers = copy.deepcopy(base['layers'])
    layers['agent']['recipe_file']['sha256'] = committed
    _effective, spec, named = request_of(base)
    outputs = {entry['path']: entry.get('sha256') for entry in lock['outputs']}
    checks = {
        'the lock names one build, the one of the marker': Path(lock['build']['dir']).name == request and HEX64.fullmatch(request) is not None,
        'the recipe is the one the lock names': sha256(recipe) == lock['recipe']['sha256'] and Path(lock['recipePath']).name == 'cook-recipe.json',
        'the recipe is the one the layer pins': sha256(recipe) == committed,
        'the launcher and the unit are the ones the lock names': all(outputs.get(name) == sha256((source / name).read_bytes()) for name in names[-2:]),
        'the layout file is the layout of the lock': json.loads((source / 'cook-layout.json').read_text()) == lock['layout'],
        'the request of the base case is the deployment.json of the build': canonical(spec) == (source / 'deployment.json').read_text(),
        'the request of the base case and its cook command give the name of the build': named == request,
    }
    cooked = Path(args.cooked).read_bytes() if args.cooked else None
    if cooked is not None:
        checks['the lock as cook wrote it is the lock of the build without the provenance the adapter adds'] = json.loads(cooked) == replay_cook.cook_lock(lock)
    for what, holds in checks.items():
        print('%s %s' % ('ok  ' if holds else 'FAIL', what))
    if not all(checks.values()):
        raise CorpusError('the build copy and case %s do not belong together' % args.base)
    directory = corpus / 'cases' / args.name
    remove(directory)
    directory.mkdir(parents=True, mode=0o700)
    (directory / 'build').mkdir(mode=0o700)
    for name in names:
        if (source / name).is_file():
            shutil.copyfile(source / name, directory / 'build' / name)
            os.chmod(directory / 'build' / name, 0o600)
    case = copy.deepcopy(base)
    case['name'] = args.name
    case['layers'] = layers
    case['recipe'] = {'file': 'build/cook-recipe.json', 'committed_sha256': committed, 'matches_committed_pin': True}
    case['cook_build'] = {'directory': 'build', 'request_id': request, 'base_case': args.base}
    order = 'the lock is written with sorted keys: the order cook wrote is not in the copy'
    if cooked is not None:
        (directory / 'cooked.lock').write_bytes(cooked)
        os.chmod(directory / 'cooked.lock', 0o600)
        case['cook_build']['cooked'] = 'cooked.lock'
        order = 'the lock is written as cook wrote it, byte for byte once carried: the case keeps those bytes, taken before the adapter read them'
    case['substitutions'] = [text for text in base.get('substitutions', []) if 'placeholder' not in text] + [
        'The recipe is the one the real build was made from; it is the bytes the layer pins.',
        'Cook is not run. Its runtime is replaced by test/corpus/replay_cook.py, which writes the lock, the launcher and the unit of the real build %s, carried to the sandbox root and to the request id of the run. The provenance the adapter adds is taken out first, and %s.' % (request[:8], order),
        'The copy of the real build holds no application, engines, snapshots or per-request configuration. The snapshots are copied from the archives of the case; the rest is absent.']
    (directory / 'case.json').write_text(json.dumps(case, indent=1, sort_keys=True, ensure_ascii=False) + '\n')
    os.chmod(directory / 'case.json', 0o600)
    print('%s: replays build %s on the inputs of case %s' % (args.name, request[:8], args.base))
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest='command', required=True)
    sub = commands.add_parser('check')
    sub.add_argument('--corpus', required=True, help='a corpus directory or synthetic')
    sub.add_argument('--case', action='append')
    sub.add_argument('--scratch', help='directory for the deployment sandboxes')
    sub.add_argument('--node', default='node')
    sub = commands.add_parser('import-layer')
    sub.add_argument('--private', required=True, help='checkout of the private layer')
    sub.add_argument('--public', required=True, help='checkout of the public role the layer pins (defaults, connectors, role defaults)')
    sub.add_argument('--out', required=True, help='corpus directory, outside this repository')
    sub.add_argument('--case', action='append', required=True, metavar='NAME=PLAYBOOK:INVENTORY:HOST')
    sub.add_argument('--archives', action='append', help='directory searched for archives with the pinned digests')
    sub.add_argument('--template', default='recipe.template.json', help='name of the recipe template in an inventory directory')
    sub.add_argument('--controller-checkout', default='/root/deploy-layer', help='where the controller is taken to keep the layer')
    sub = commands.add_parser('import-build')
    sub.add_argument('--corpus', required=True, help='corpus directory, outside this repository')
    sub.add_argument('--base', required=True, help='the case whose deploy inputs the build was made from')
    sub.add_argument('--name', required=True, help='name of the new case')
    sub.add_argument('--build', required=True, help='a copy of the files of one real build (lock, request, recipe, layout, launcher, unit, marker)')
    sub.add_argument('--cooked', help='the lock of that build as cook wrote it, before the adapter rewrote it (scripts/rehearse/cook-keep keeps it)')
    args = parser.parse_args(argv)
    os.umask(0o022)  # the modes of what the adapter and the stand-in write are recorded; they must not depend on the caller's umask
    fixture_environment()  # nor the names of cook's environment on the caller's
    try:
        if args.command == 'import-layer':
            return command_import(args)
        if args.command == 'import-build':
            return command_import_build(args)
        args.node = found_node(args.node)
        return command_check(args)
    except CorpusError as error:
        print('corpus: ' + str(error), file=sys.stderr)
        return 2


if __name__ == '__main__':
    sys.exit(main())
