"""Collect bounded, value-free evidence. Run through qual-steps.sh, as qual."""
import argparse
from datetime import datetime, timezone
import fcntl
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import pwd
import re
import socket
import signal
import stat
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
KEY = 'ANTHROPIC_API_KEY'
MIRROR = 'kitchen-qual.test'
LOOPBACK = socket.inet_ntoa(socket.INADDR_LOOPBACK.to_bytes(4, 'big'))
TARGETS = ('mirror', 'plain', 'memory')
TARGET_STEPS = ('new', 'edit', 'secrets-file', 'fetch', 'plan', 'prepare', 'verify', 'start',
                'live-key', 'idle-replay', 'restart', 'stop-readback')
HEX = r'[a-f0-9]{64}'
PROTOCOL = 'connectome.kitchen-cli/v1'
MANAGER_FIELDS = ('InvocationID', 'ActiveState', 'SubState', 'MainPID', 'ExecStartPre',
                  'ExecMainStartTimestampMonotonic', 'UnitFileState')
INACCESSIBLE = {'dir': stat.S_ISDIR, 'reg': stat.S_ISREG, 'chr': stat.S_ISCHR,
                'fifo': stat.S_ISFIFO, 'sock': stat.S_ISSOCK}


class Refusal(Exception):
    """Only fixed (or explicitly sanitized) diagnostics."""


def need(condition, reason):
    if not condition:
        raise Refusal(reason)


def load(file):
    return json.loads(file.read_bytes())


def sha(file):
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def atomic(file, data):
    with tempfile.NamedTemporaryFile(dir=file.parent, delete=False) as stream:
        tmp = Path(stream.name)
        stream.write(data)
    try:
        tmp.replace(file)
    finally:
        tmp.unlink(missing_ok=True)


def encode(value):
    return (json.dumps(value, indent=2, sort_keys=True) + '\n').encode()


def stamp():
    return datetime.now(timezone.utc).isoformat()


def stream_hits(stream, needles):
    """Search binary bytes across chunk boundaries, without retaining the stream."""
    carry = b''
    hits = set()
    keep = max(map(len, needles.values())) - 1
    for block in iter(lambda: stream.read(256 * 1024), b''):
        chunk = carry + block
        hits.update(name for name, value in needles.items() if value in chunk)
        carry = chunk[-keep:]
    return hits


def parse_show(raw, fields):
    facts = {}
    for line in raw.decode().splitlines():
        key, sep, value = line.partition('=')
        need(sep and key in fields and key not in facts, 'invalid systemd show output')
        facts[key] = value
    need(set(facts) == set(fields), 'missing systemd show properties')
    return facts


def qual_sessions(raw):
    ids = []
    for line in raw.decode().splitlines():
        cols = line.split()
        need(len(cols) >= 3 and re.fullmatch(r'[a-zA-Z0-9]+', cols[0]) and cols[1].isdigit(),
             'invalid loginctl session listing')
        if cols[1] == '1000' or cols[2] == 'qual':
            need(cols[1:3] == ['1000', 'qual'] and cols[0] not in ids, 'inconsistent qual session listing')
            ids.append(cols[0])
    return ids


class Run:
    mode = 'vm'

    def __init__(self, kit, args):
        self.kit = kit
        self.args = args
        self.home = Path(pwd.getpwuid(os.getuid()).pw_dir)
        self.runtime = Path('/run/user') / str(os.getuid())
        self.base = self.home / '.local/share/connectome'
        self.unit_dir = self.home / '.config/systemd/user'
        self.bin = self.home / '.local/bin/kitchen'
        self.target = args.target
        self.secrets = {}
        self.codes = {}
        self.evidence = []
        self.label = f'{self.target}-{args.step}' if self.target else args.step
        self.results = kit / 'results'
        self.env = dict(PATH='/usr/bin:/bin', HOME=str(self.home), USER=pwd.getpwuid(os.getuid()).pw_name,
                        LOGNAME=pwd.getpwuid(os.getuid()).pw_name, LANG='C.UTF-8',
                        XDG_RUNTIME_DIR=str(self.runtime), DBUS_SESSION_BUS_ADDRESS=f'unix:path={self.runtime}/bus')
        self.started_at = stamp()

    def checked_bank(self):
        entries = self.manifest()
        raw = sys.stdin.buffer.read(8193)
        need(len(raw) <= 8192 and hashlib.sha256(raw).hexdigest() == entries['canaries.json'],
             'sealed canaries.json must be provided on stdin')
        value = json.loads(raw)
        need(set(value) == {*TARGETS, 'rotated'} and len(set(value.values())) == 4
             and all(re.fullmatch(r'qual-canary-[a-f0-9]{40}', v) for v in value.values()), 'invalid canary bank')
        self.secrets = {k: v.encode() for k, v in value.items()}

    def manifest(self):
        result = {}
        for line in (self.kit / 'SHA256SUMS').read_text().splitlines():
            digest, name = line.split('  ', 1)
            need(re.fullmatch(HEX, digest) and re.fullmatch(r'[a-zA-Z0-9._/-]+', name)
                 and all(c not in ('', '.', '..') for c in name.split('/')) and name not in result, 'invalid seal')
            result[name] = digest
        return result

    def facts(self):
        return dict(mode=self.mode, os=Path('/etc/os-release').read_text(), kernel=os.uname().release,
                    arch=os.uname().machine, uid=os.getuid(), account=self.env['USER'],
                    cpus=os.cpu_count(), mem_kib=int(Path('/proc/meminfo').read_text().splitlines()[0].split()[1]),
                    systemd=self.command('systemd-version', '/usr/bin/systemctl', '--version').stdout.decode().splitlines()[0])

    def save(self, name, data):
        if not isinstance(data, bytes):
            data = encode(data)
        need(not any(v in data for v in self.secrets.values()), 'detected canary in command evidence; evidence withheld')
        file = self.attempt / name
        atomic(file, data)
        self.evidence.append(str(file.relative_to(self.results)))

    def command(self, label, *args, data=None, timeout=180, cwd=None):
        # No terminal, ambient tool variables, proxy or credentials. Never copy stderr to a result.
        with subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              env=self.env, cwd=cwd or self.kit, start_new_session=True) as child:
            try:
                stdout, _ = child.communicate(data if data is not None else b'', timeout=timeout)
            except (subprocess.TimeoutExpired, KeyboardInterrupt) as error:
                # Give the CLI the chance to forward SIGTERM to its Git/build helpers.
                try:
                    os.killpg(child.pid, signal.SIGTERM)
                except ProcessLookupError:
                    pass
                try:
                    child.communicate(timeout=10)
                except subprocess.TimeoutExpired:
                    try:
                        os.killpg(child.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                    child.wait()
                self.codes[label] = 124 if isinstance(error, subprocess.TimeoutExpired) else 130
                raise Refusal('command timed out or was interrupted: ' + label) from None
            self.codes[label] = child.returncode
            return subprocess.CompletedProcess(args, child.returncode, stdout)

    def cli_argv(self, *args):
        return (self.bin, *args)

    def cli(self, label, *args, expected=0, data=None):
        p = self.command(label, *self.cli_argv(*args), data=data, timeout=900)
        self.save(label + '.json', p.stdout)  # preserve authoritative CLI receipt, not arbitrary diagnostics
        row = json.loads(p.stdout)
        need(row.get('contract') == PROTOCOL and row.get('op') == args[0]
             and row['meta']['exit'] == p.returncode, 'missing or invalid CLI receipt: ' + label)
        need(p.returncode == expected, 'unexpected CLI exit: ' + label)
        return row['core']

    def cli_decl(self, label, op, *args, **kwargs):
        return self.cli(label, op, '--decl', self.decl, *args, **kwargs)

    @property
    def name(self):
        return 'qual-' + self.target

    @property
    def decl(self):
        return self.kit / 'instances' / (self.name + '.yaml')

    @property
    def root(self):
        return self.base / self.name

    @property
    def secrets_file(self):
        return self.home / '.config/connectome-secrets' / (self.name + '.json')

    @property
    def data_dir(self):
        return self.home / '.local/state/connectome' / self.name

    @property
    def state_dir(self):
        return self.home / '.local/share/connectome-state' / self.name

    @property
    def store(self):
        return self.home / 'kitchen-inputs' / self.name

    @property
    def unit(self):
        return 'connectome-' + self.name + '.service'

    @property
    def source(self):
        return MIRROR + '/plain.git' if self.target == 'mirror' else str(self.kit / (self.target + '.git'))

    def pin(self, which='a'):
        pair = self.inputs['b'] if which == 'b' else self.inputs['templates'][self.target]
        return dict(source=self.source, **pair)

    def template_proof(self, core, which='a', observed=True):
        template = core['template']
        need(all(template.get(k) == v for k, v in self.pin(which).items())
             and template.get('bytes_verified') is True, 'wrong template source, commit or bytes')
        if observed:
            need(re.fullmatch(r'fetch receipt [1-9][0-9]*', template.get('commit_observed', '')),
                 'template observation not bound to a fetch receipt')

    def setup_platform(self, facts):
        need(facts['arch'] == 'x86_64'
             and 'ID=ubuntu\n' in facts['os'] and 'VERSION_ID="24.04"' in facts['os'], 'wrong VM platform')
        need(not any(os.path.lexists(p) for p in (self.home / '.gitconfig', self.home / '.config/git/config',
                  self.bin, self.base)), 'account not clean')
        for path in (self.home, self.kit):
            st = path.stat()
            need(path.resolve() == path and st.st_uid == os.getuid() and not st.st_mode & 0o022,
                 'unsafe account or kit directory')
        p = self.command('sudo-list', '/usr/bin/sudo', '-n', '-l')
        lines = [line.strip() for line in p.stdout.decode().splitlines() if line.lstrip().startswith('(')]
        need(p.returncode == 0 and len(lines) == 1 and re.fullmatch(
            r'\(root\) NOPASSWD: /usr/bin/loginctl enable-linger qual|\(ALL\) NOPASSWD: /usr/bin/loginctl enable-linger qual', lines[0]),
             'sudo listing does not match the permitted rule')
        need(self.runtime.stat().st_uid == os.getuid() and (self.runtime / 'bus').is_socket()
             and self.command('user-manager', '/usr/bin/systemctl', '--user', 'show', '-p', 'Version').returncode == 0,
             'real user manager not reachable')

    def check_okfy(self):
        okfy = self.inputs['okfy']
        launcher = Path(okfy['command'])
        try:
            info = launcher.lstat()
            need(launcher.is_absolute() and stat.S_ISREG(info.st_mode)
                 and info.st_uid == 0 and not info.st_mode & 0o022 and os.access(launcher, os.R_OK | os.X_OK),
                 'unsafe installed OKFy executable')
            for parent in launcher.parents:
                ancestor = parent.lstat()
                need(stat.S_ISDIR(ancestor.st_mode) and ancestor.st_uid == 0 and not ancestor.st_mode & 0o022,
                     'unsafe OKFy launcher ancestry')
            need(sha(launcher) == okfy['sha256'], 'wrong installed OKFy launcher bytes')
        except OSError:
            raise Refusal('installed OKFy executable unavailable') from None

    def mirror_ready(self):
        p = self.command('mirror-resolution', '/usr/bin/getent', 'ahosts', MIRROR)
        addrs = {line.split()[0] for line in p.stdout.decode().splitlines()}
        need(p.returncode == 0 and addrs == {LOOPBACK}, 'mirror must resolve only to the IPv4 loopback')
        self.save('loopback.json', {'address': LOOPBACK, 'source': MIRROR + '/plain.git'})

    def setup(self):
        entries = self.manifest()
        files = {str(p.relative_to(self.kit)) for p in self.kit.rglob('*') if p.is_file() or p.is_symlink()}
        files = {p for p in files if not p.startswith('results/')}
        need(files == set(entries) - {'canaries.json'} | {'SHA256SUMS'}, 'kit has missing or unsealed files')
        for name, digest in entries.items():
            if name == 'canaries.json':
                continue
            file = self.kit / name
            need(file.resolve() == file and file.is_file() and sha(file) == digest, 'sealed input mismatch')
        facts = self.facts()
        self.save('environment.json', facts)
        self.save('inputs.json', {'manifest_sha256': sha(self.kit / 'SHA256SUMS'), 'digests': entries, 'pins': self.inputs})
        self.setup_platform(facts)
        self.check_okfy()
        self.linger('no')
        self.mirror_ready()

    def outbound(self):
        # DNS and TCP probes are controls, not proof of firewall configuration or every route.
        p = self.command('registry-dns', '/usr/bin/timeout', '8', '/usr/bin/getent', 'ahosts', 'registry.npmjs.org', timeout=12)
        addrs = {str(ipaddress.ip_address(line.split()[0])) for line in p.stdout.decode().splitlines() if line.split()}
        # Reuse addresses observed with public egress open: a missing DNS
        # answer after the cut does not by itself prove TCP is unreachable.
        previous = self.results / 'registry-addresses.json'
        if previous.is_file():
            addrs.update(str(ipaddress.ip_address(a)) for a in load(previous))
        reachable = False
        for address in sorted(addrs)[:32]:
            try:
                with socket.create_connection((address, 443), timeout=1.5):
                    reachable = True
                    break
            except OSError:
                pass
        self.save('reachability.json', {'registry_dns_answer': p.returncode == 0,
                                       'registry_tcp_candidates': min(len(addrs), 32),
                                       'registry_tcp_reachable': reachable})
        if reachable:
            atomic(previous, encode(sorted(addrs)))
        return reachable

    def bootstrap(self):
        need(self.pass_row('public-window') and (self.results / 'registry-addresses.json').is_file(),
             'learn registry probe addresses in the initial public window first')
        need(not self.outbound(), 'bootstrap requires registry egress cut')
        p = self.command('sealed-bootstrap', '/bin/sh', self.kit / 'kitchen-bootstrap.sh', self.base)
        need(p.returncode == 0, 'sealed offline bootstrap failed')
        self.cli('version', 'version')
        row = load(self.attempt / 'version.json')
        need(row['core']['version'] == '0.1.0' and row['meta']['node'] in ('24.14.0', 'v24.14.0'),
             'wrong installed versions')

    def new(self):
        if self.target == 'mirror':
            self.mirror_ready()
        self.decl.parent.mkdir(exist_ok=True, mode=0o700)
        core = self.cli('new', 'new', self.name, '--from', self.source,
                        '--commit', self.pin()['commit'], '--out', self.decl)
        self.template_proof(core, observed=False)
        need(core['changed'] is True and stat.S_IMODE(self.decl.stat().st_mode) == 0o600, 'starter not written privately')

    def edit(self):
        # Kitchen new writes a well-defined starter. Preserve its exact, independently
        # checked extends fields, and edit the instance layer only.
        text = self.decl.read_text()
        need(all(re.search(r'^  ' + k + ': ' + re.escape(json.dumps(v)) + r'$', text, re.M)
                 for k, v in self.pin().items()), 'starter pin differs from the sealed pin')
        doc = dict(schema='connectome.kitchen-agent/v1', name=self.name, user=self.env['USER'], home=str(self.home),
                   extends=self.pin(), paths=dict(base=str(self.base), root=str(self.root), unit_dir=str(self.unit_dir),
                                                 secrets_file=str(self.secrets_file), data_dir=str(self.data_dir),
                                                 state=str(self.state_dir)), inputs=dict(dir=str(self.store)))
        if self.target == 'memory':
            doc['git'] = dict(name='Kitchen Qualification', email='qual@example.invalid')
            doc['settings'] = dict(extension_repo=str(self.kit / 'memory-extension.git'))
        atomic(self.decl, encode(self.edit_doc(doc)))
        self.save('declaration.json', load(self.decl))

    def edit_doc(self, doc):
        return doc

    def secret_data(self, name):
        return encode({KEY: self.secrets[name].decode()})

    def secrets_file_step(self):
        need(load(self.decl)['paths']['secrets_file'] == str(self.secrets_file), 'edit the declaration first')
        self.secrets_file.parent.mkdir(mode=0o700, exist_ok=True, parents=True)
        need(self.secrets_file.parent.resolve() == self.secrets_file.parent and self.private(self.secrets_file.parent, 0o700), 'unsafe secrets directory')
        need(not os.path.lexists(self.secrets_file), 'operator file already exists')
        atomic(self.secrets_file, self.secret_data(self.target))
        need(self.private(self.secrets_file, 0o600), 'operator file not private')

    def private(self, path, mode):
        info = path.lstat()
        return info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == mode and (
            stat.S_ISDIR(info.st_mode) if mode == 0o700 else stat.S_ISREG(info.st_mode) and info.st_nlink == 1)

    def fetch(self):
        if self.target == 'mirror':
            self.mirror_ready()
        self.store.parent.mkdir(exist_ok=True, mode=0o700)
        self.template_proof(self.cli_decl('fetch', 'fetch'))
        need(self.command('store-checksums', '/usr/bin/sha256sum', '--strict', '-c', 'SHA256SUMS',
                          cwd=self.store).returncode == 0, 'input store checksum mismatch')

    def pass_row(self, label):
        file = self.results / (label + '.json')
        return file.is_file() and load(file).get('pass') is True

    def cut_network(self):
        need(self.pass_row('mirror-idle-replay') and all(self.pass_row(t + '-fetch') for t in ('plain', 'memory')),
             'finish mirror replay and both local fetches first')
        need(not self.outbound(), 'public registry is still reachable')
        self.save('phase.json', {'phase': 'off', 'operator_attestation': self.args.attest})

    def public_window(self):
        need(self.outbound(), 'public registry is not reachable by the probe')
        self.save('phase.json', {'phase': 'public', 'operator_attestation': self.args.attest,
                                 'approval': self.args.approval})

    def phase(self):
        rows = [load(p) for phase in ('cut-network', 'public-window')
                if (p := self.results / (phase + '.json')).exists()]
        latest = max(rows, key=lambda row: row['utc'], default=None)
        if latest is None or latest['pass'] is not True:
            return None
        return 'off' if latest['step'] == 'cut-network' else 'public'

    def require_off(self):
        need(self.phase() == 'off', 'record cut-network after physically cutting egress')
        need(not self.outbound(), 'external registry reachable during offline step')

    def prior_receipt(self, step, leaf):
        label = self.target + '-' + step
        need(self.pass_row(label), 'complete ' + label + ' first')
        record = load(self.results / (label + '.json'))
        return load(self.results / next(p for p in record['evidence'] if Path(p).name == leaf))['core']

    def plan(self):
        if self.target != 'mirror':
            self.require_off()
        core = self.cli_decl('plan', 'plan')
        self.template_proof(core)
        need(core['changed'] is False and re.fullmatch(HEX, core.get('request_id') or ''), 'plan not read-only or unnamed')

    def prepare(self):
        plan = self.prior_receipt('plan', 'plan.json')
        if self.phase() == 'public':
            need(self.outbound(), 'public registry not reachable')
            if self.target != 'mirror':
                need(self.args.approval is not None and self.attempted_offline_prepare(),
                     'local public prepare needs a recorded offline attempt and owner approval')
                self.save('deviation.json', {'limit': 'O6 public prepare', 'approval': self.args.approval})
        else:
            self.require_off()
        build = self.root / 'builds' / plan['request_id']
        # A cached result cannot redeem a failed strict offline build. This is
        # the initial Prepare item; cache use has its own idle-replay item.
        fresh = not os.path.lexists(build / '.prepared')
        self.save('build-before.json', {'request_id': build.name, 'fresh': fresh})
        need(fresh, 'already prepared; report this only as replay, not a fresh build')
        core = self.cli_decl('prepare', 'prepare')
        self.template_proof(core)
        need(core.get('request_id') == plan['request_id'] and (build / '.prepared').is_file()
             and core['network']['record'] == 'present', 'prepare did not complete the planned build with a build record')

    def attempted_offline_prepare(self):
        label = self.target + '-prepare'
        rows = list((self.results / 'attempts' / label).glob('*/result.json'))
        return any((row := load(p)).get('network') == 'off' and 'prepare' in row['exit_codes']
                   and row['pass'] is False for p in rows)

    def verify(self):
        prepared = self.prior_receipt('prepare', 'prepare.json')
        core = self.cli_decl('verify', 'verify')
        need(core['request_id'] == prepared['request_id'] and core.get('checks')
             and all(c['ok'] is True for c in core['checks']), 'pre-start checks not green for the prepared build')

    def systemctl(self, label, *args):
        return self.command(label, '/usr/bin/systemctl', '--user', *args)

    def prop(self, name):
        p = self.systemctl('show-' + name, 'show', '-p', name, '--value', self.unit)
        need(p.returncode == 0, 'manager property read failed')
        return p.stdout.decode().strip()

    def current(self):
        link = self.root / 'current'
        build = link.resolve(strict=True)
        need(link.is_symlink() and build.parent == self.root / 'builds' and re.fullmatch(HEX, build.name),
             'current is not a build in the expected root')
        return build

    def manager(self):
        p = self.systemctl('manager-show', 'show', '--all', '-p', ','.join(MANAGER_FIELDS), self.unit)
        need(p.returncode == 0, 'manager state read failed')
        return parse_show(p.stdout, MANAGER_FIELDS)

    def active(self, facts):
        need(facts['ActiveState'] == 'active' and facts['SubState'] == 'running'
             and int(facts['MainPID']) > 0 and re.fullmatch(r'[a-f0-9]{32}', facts['InvocationID']),
             'unit is not active and running')

    def host_identity(self, pid, build, bun):
        proc = Path('/proc') / str(pid)
        # The simple service may still be in run.sh just after systemctl returns.
        for _ in range(80):
            try:
                argv = (proc / 'cmdline').read_bytes().split(b'\0')
                if os.fsencode(build / 'app/src/index.ts') in argv and (self.data_dir / 'ipc.sock').is_socket():
                    need(sha(proc / 'exe') == bun['sha256'], 'Host executable differs from the pinned Bun')
                    return
            except FileNotFoundError:
                break
            time.sleep(0.25)
        raise Refusal('MainPID is not the deployed headless Host or the local IPC socket did not appear')

    def deployed(self, which='a'):
        core = self.cli_decl('deployed', 'readback')
        self.template_proof(core, which)
        rb = core['readback']
        need(rb['config']['lock']['connectome_host'] == self.inputs['host']
             and rb['config']['request_id'] == self.current().name
             and rb['running']['local_check_taken_up'] is True, 'not the sealed Host and local check')
        if self.target != 'memory':
            need(rb['config']['profile'] == self.inputs['profiles'][0], 'wrong deployed profile')
        facts = self.manager()
        self.active(facts)
        self.host_identity(int(facts['MainPID']), self.current(), self.inputs['bun'][0])
        need((self.prop('MainPID'), self.prop('InvocationID')) == (facts['MainPID'], facts['InvocationID']),
             'Host invocation changed during identity check')
        self.save('manager.json', facts)
        return facts

    def start(self):
        verified = self.prior_receipt('verify', 'verify.json')
        core = self.cli_decl('start', 'start')
        need(core['request_id'] == verified['request_id'] and core['local_check']['loaded'] is True,
             'blocking verify --local not loaded for the verified build')
        self.deployed()

    def environ(self, pid):
        return Path(f'/proc/{pid}/environ').read_bytes()

    def key_match(self, expected, facts=None):
        facts = facts or self.manager()
        self.active(facts)
        found = [entry for entry in self.environ(int(facts['MainPID'])).split(b'\0') if entry.startswith(KEY.encode() + b'=')]
        return found == [KEY.encode() + b'=' + self.secrets[expected]] and (
            self.prop('InvocationID'), self.prop('MainPID')) == (facts['InvocationID'], facts['MainPID'])

    def live_key(self):
        need(self.key_match(self.target, self.deployed()), 'MainPID canary no-match')
        self.save('match.json', {'match': True, 'key': KEY})

    def host_probe(self):
        self.save('limitation.json', {'status': 'untested', 'reason': 'provider integration not shown; 2i used a stand-in Host'})
        return None

    def idle_replay(self):
        if self.target == 'mirror':
            need(self.phase() != 'off', 'mirror replay belongs before the cut')
            self.mirror_ready()
        else:
            self.require_off()
        before = self.prop('InvocationID')
        for op in ('fetch', 'plan', 'prepare', 'verify', 'start', 'readback'):
            need(self.cli_decl('replay-' + op, op)['changed'] is False, op + ' replay changed')
            need(self.prop('InvocationID') == before, op + ' replay restarted the unit')
        self.active(self.manager())

    def ran_pre(self, facts, status):
        for record in re.findall(r'\{([^{}]*)\}', facts['ExecStartPre']):
            fields = dict(field.strip().split('=', 1) for field in record.split(';') if '=' in field)
            if (' verify --local --locator ' in fields.get('argv[]', '') and fields.get('ignore_errors') == 'no'
                and re.fullmatch(r'[1-9][0-9]*', fields.get('pid', '')) and fields.get('code') == 'exited'
                and re.fullmatch(str(status) + r'(?:/[A-Za-z0-9_-]+)?', fields.get('status', ''))):
                return True
        return False

    def journal(self, label, *args):
        # Stream every field (including binary messages), not merely rendered lines.
        # Do not read or persist stderr; do not stop reading on the first hit.
        with subprocess.Popen(('/usr/bin/journalctl', '--user', '--no-pager', '--output=export', *args),
                              env=self.env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as p:
            hits = stream_hits(p.stdout, self.secrets)
            status = p.wait()
        self.codes[label] = status
        return status, hits

    def clean_journal(self, label='journal', *args):
        status, hits = self.journal(label, *args)
        self.save(label + '.json', {'canary_hit': bool(hits), 'exit': status})
        need(status == 0 and not hits, 'journal could not be read or contains a canary')

    def restart(self):
        self.require_off()
        before = self.prop('InvocationID')
        need(self.systemctl('restart', 'restart', self.unit).returncode == 0, 'manager restart failed')
        after = self.manager()
        self.save('manager.json', after)
        self.active(after)
        need(after['InvocationID'] != before and self.ran_pre(after, 0), 'no successful blocking pre-start execution in new invocation')
        self.host_identity(int(after['MainPID']), self.current(), self.inputs['bun'][0])
        self.clean_journal()
        need(self.key_match(self.target, after), 'canary no-match after restart')

    def red_frozen(self):
        self.require_off()
        self.target = 'memory'
        file = self.state_dir / 'pack' / self.inputs['frozen']
        before = self.manager()
        self.active(before)
        contents, perms = file.read_bytes(), stat.S_IMODE(file.stat().st_mode)
        self.save('agreed-bytes.dat', contents)
        self.save('restore.json', {'path': str(file), 'mode': oct(perms), 'sha256': hashlib.sha256(contents).hexdigest()})
        try:
            file.write_bytes(contents + b'\nDeliberately changed qualification bytes.\n')
            core = self.cli_decl('verify-red', 'verify', '--local', expected=3)
            need(core.get('error_code') == 'E_CHECK' and any(c['name'] == 'state.pack.frozen' and c['ok'] is False
                 for c in core['checks']), 'negative control did not reach a frozen file check')
            p = self.systemctl('restart-red', 'restart', self.unit)
            red = self.manager()
            self.save('manager-red.json', red)
            need(p.returncode != 0 and red['MainPID'] == '0' and self.ran_pre(red, 3)
                 and red['ExecMainStartTimestampMonotonic'] in ('0', before['ExecMainStartTimestampMonotonic']),
                 'manager did not prove ExecStartPre blocked the Host')
        finally:
            stopped = self.systemctl('stop-red-retries', 'stop', self.unit)
            file.write_bytes(contents)
            file.chmod(perms)
            need(stopped.returncode == 0, 'could not stop restart retries before restoration')
        need(file.read_bytes() == contents and stat.S_IMODE(file.stat().st_mode) == perms, 'failed to restore exactly')
        need(self.systemctl('reset-failed', 'reset-failed', self.unit).returncode == 0, 'could not reset start limit')
        need(self.systemctl('restart-restored', 'start', self.unit).returncode == 0, 'restored unit did not start')
        after = self.manager()
        self.save('manager-restored.json', after)
        self.active(after)
        self.host_identity(int(after['MainPID']), self.current(), self.inputs['bun'][0])
        need(self.ran_pre(after, 0) and self.key_match('memory', after), 'restored local check or key proof failed')
        self.clean_journal()

    def linger(self, expected='yes'):
        p = self.command('linger', '/usr/bin/loginctl', 'show-user', self.env['USER'], '-p', 'Linger', '--value')
        value = p.stdout.strip().decode() if p.returncode == 0 and p.stdout.strip() in (b'yes', b'no') else None
        self.save('linger.json', {'linger': value, 'expected': expected})
        need(value == expected, 'loginctl did not report Linger=' + expected)

    def boot_id(self):
        return Path('/proc/sys/kernel/random/boot_id').read_text().strip()

    def boot_facts(self):
        self.linger()
        units = {}
        for target in TARGETS:
            self.target = target
            facts = self.manager()
            self.active(facts)
            need(facts['UnitFileState'] == 'enabled' and self.ran_pre(facts, 0), 'unit not enabled or no completed pre-start')
            self.host_identity(int(facts['MainPID']), self.current(), self.inputs['bun'][0])
            need(self.key_match(target, facts), 'boot check canary no-match')
            units[target] = facts
        return {'boot_id': self.boot_id(), 'units': units}

    def pre_reboot(self):
        self.require_off()
        facts = self.boot_facts()
        self.clean_journal()
        self.save('boot.json', facts)
        atomic(self.results / 'pre-reboot-state.json', encode(facts))

    def login_witness(self, boot):
        session = os.environ.get('XDG_SESSION_ID', '')
        need(re.fullmatch(r'[a-zA-Z0-9]+', session), 'post-reboot needs the first PAM SSH session ID')
        fields = ('Id', 'User', 'Name', 'Service', 'TimestampMonotonic')
        p = self.command('login-time', '/usr/bin/loginctl', 'show-session', session, *(arg for name in fields for arg in ('-p', name)))
        need(p.returncode == 0, 'cannot establish first SSH login time')
        facts = parse_show(p.stdout, fields)
        need((facts['Id'], facts['User'], facts['Name'], facts['Service']) == (session, '1000', 'qual', 'sshd')
             and re.fullmatch(r'[1-9][0-9]*', facts['TimestampMonotonic']), 'cannot establish first SSH login time')
        p = self.command('login-sessions', '/usr/bin/loginctl', 'list-sessions', '--no-legend', '--no-pager')
        need(p.returncode == 0, 'cannot list logind sessions')
        ids = qual_sessions(p.stdout)
        session_us = int(facts['TimestampMonotonic'])
        self.save('first-login.json', {'session_id': session, 'session_monotonic_us': session_us,
                                       'qual_sessions': ids, 'source': 'loginctl'})
        need(ids == [session], 'current PAM SSH session is not the only qual session')
        # list-sessions cannot see sessions that already ended (including SSH -T).
        path = Path('/run/kitchen-qualification-boot.json')
        st = path.lstat()
        need(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and stat.S_IMODE(st.st_mode) == 0o644 and st.st_size <= 4096,
             'unsafe admin logind history witness')
        witness = load(path)
        self.save('logind-history.json', witness)
        sampled = witness['sampled_monotonic_us']
        need(witness['boot_id'] == boot.replace('-', '') and witness['logind_session_starts'] > 0
             and witness['qual_session_starts'] == 0 and 0 < sampled < session_us,
             'admin logind history does not precede the first qual login on this boot')
        return sampled

    def journal_boot_witness(self, boot, invocation):
        boot = boot.replace('-', '')
        label = 'journal-boot-' + self.target + '-' + boot
        p = self.command(label, '/usr/bin/journalctl', '--user', '--no-pager',
                         '--boot=' + boot, '-n', '1', '--output=json',
                         '--output-fields=_BOOT_ID,_SYSTEMD_INVOCATION_ID,USER_INVOCATION_ID,USER_UNIT',
                         '_SYSTEMD_INVOCATION_ID=' + invocation, '+',
                         'USER_INVOCATION_ID=' + invocation, 'USER_UNIT=' + self.unit)
        need(p.returncode == 0 and p.stdout.strip(), 'no matching invocation witness in persistent user journal')
        row = json.loads(p.stdout)
        need(row.get('_BOOT_ID') == boot and (row.get('_SYSTEMD_INVOCATION_ID') == invocation or
             (row.get('USER_INVOCATION_ID') == invocation and row.get('USER_UNIT') == self.unit)),
             'no matching invocation witness in persistent user journal')
        self.save(label + '.json', {'boot_id': boot, 'invocation': invocation, 'unit': self.unit})

    def post_reboot(self):
        self.require_off()
        need(self.pass_row('pre-reboot'), 'no successful pre-reboot evidence')
        before = load(self.results / 'pre-reboot-state.json')
        after = self.boot_facts()
        self.save('boot.json', after)
        need(after['boot_id'] != before['boot_id'], 'boot ID did not change')
        before_login = self.login_witness(after['boot_id'])
        for target, unit in after['units'].items():
            need(unit['InvocationID'] != before['units'][target]['InvocationID']
                 and 0 < int(unit['ExecMainStartTimestampMonotonic']) < before_login, 'Host start not before the pre-login logind witness')
        for row in (before, after):
            for target, unit in row['units'].items():
                self.target = target
                self.journal_boot_witness(row['boot_id'], unit['InvocationID'])
        self.clean_journal()

    def stopped(self):
        need(self.prop('ActiveState') in ('inactive', 'failed') and self.prop('SubState') in ('dead', 'failed')
             and self.prop('MainPID') == '0', 'manager did not confirm the unit stopped')

    def stop_readback(self):
        self.require_off()
        need(self.systemctl('stop', 'stop', self.unit).returncode == 0, 'manager stop failed')
        self.stopped()
        core = self.cli_decl('stopped-readback', 'readback')
        rb = core['readback']
        state, milestone = rb['state'], rb['milestone']
        need(core['changed'] is False and rb['running']['status'] == 'stopped', 'readback did not confirm unchanged stopped state')
        need(state['status'] == ('ok' if self.target == 'memory' else 'unsupported'), 'stopped copy readback status differs')
        need(milestone['status'] == 'unsupported' and milestone['evidence'] is None, 'milestone status differs')
        if self.target == 'memory':
            need('template' in state, 'no bundle-memory plugin result from copied state')

    def state_inode(self):
        try:
            info = self.data_dir.stat()
            return [info.st_dev, info.st_ino, sha(self.data_dir / '.kitchen-origin')]
        except OSError:
            raise Refusal('cannot verify owned runtime state') from None

    def update(self):
        self.target = 'plain'
        need(self.phase() == 'public' and self.args.approval is not None and self.outbound(), 'B needs an owner-approved O6 public build window')
        self.save('deviation.json', {'limit': 'O6 B build', 'approval': self.args.approval})
        need(self.pass_row('plain-stop-readback'), 'finish plain stop/readback first')
        # After stop/readback, bring A up independently so update starts from running A.
        check = self.cli_decl('ensure-a-running', 'start')
        need(check['local_check']['loaded'], 'A not running with blocking pre-start')
        before, state = self.current(), self.state_inode()
        initial = self.manager()
        self.active(initial)
        core = self.cli_decl('update', 'update')  # deliberately resolves local HEAD to B
        after = self.deployed('b')
        need(core['changed'] is True and core['activation'] == 'active' and (self.current() != before)
             and self.state_inode() == state and after['InvocationID'] != initial['InvocationID']
             and not os.path.lexists(before / 'secrets.env') and self.key_match('plain', after),
             'B not active, runtime state changed, or A environment not swept')
        self.save('transition.json', {'a': before.name, 'b': self.current().name, 'state': state})
        atomic(self.results / 'transition-state.json', encode({'a': before.name, 'b': self.current().name, 'state': state}))

    def update_back(self):
        self.target = 'plain'
        self.require_off()
        need(self.pass_row('update'), 'need completed A to B first')
        prev = load(self.results / 'transition-state.json')
        before = self.current()
        need(before.name == prev['b'], 'not on B before update back')
        core = self.cli_decl('update-back', 'update', '--to', self.pin()['commit'])
        after = self.deployed('a')
        need(core['changed'] is True and core['activation'] == 'active' and self.current().name == prev['a']
             and self.state_inode() == prev['state'] and not os.path.lexists(before / 'secrets.env')
             and self.key_match('plain', after), 'A not reused, runtime state changed, or B environment not swept')

    def rotation(self):
        self.target = 'memory'
        self.require_off()
        need(self.pass_row('file-mode-scan') and self.pass_row('update-back'), 'complete file-mode scan and update round trip first')
        self.cli_decl('ensure-file-start', 'start')
        before, invocation = self.current(), self.prop('InvocationID')
        need(self.key_match('memory'), 'pre-rotation value no-match')
        atomic(self.secrets_file, b'{}\n')
        core = self.cli_decl('rotate', 'start', '--secrets-fd', '0', data=self.secret_data('rotated'))
        need(core['changed'] is True and self.current() == before and self.prop('InvocationID') != invocation
             and self.key_match('rotated') and self.env_copy(before / 'secrets.env', 'rotated'),
             'rotation did not replace value on the same build')

    def env_copy(self, path, name):
        return self.private(path, 0o600) and path.read_bytes() == KEY.encode() + b'="' + self.secrets[name] + b'"\n'

    def remove_remove_start(self):
        self.target = 'memory'
        self.require_off()
        need(self.pass_row('rotation'), 'finish rotation first')
        build, state = self.current(), self.state_inode()
        for idx in (1, 2):
            core = self.cli_decl('remove-' + str(idx), 'remove')
            self.stopped()
            need(core['changed'] is (idx == 1) and not os.path.lexists(self.root / 'current')
                 and not os.path.lexists(self.unit_dir / self.unit) and self.state_inode() == state
                 and self.env_copy(build / 'secrets.env', 'rotated'), 'retirement did not preserve build/env/state or replay changed')
        core = self.cli_decl('start-again', 'start', '--secrets-fd', '0', data=self.secret_data('rotated'))
        need(core['changed'] is True and self.current() == build and self.state_inode() == state
             and self.key_match('rotated'), 'start after remove did not reuse the same build/state or deliver key')

    def scan_roots(self):
        return [(self.home, False), (self.runtime, True), (Path('/tmp'), True),
                (Path('/var/tmp'), True), (Path('/dev/shm'), True)]

    def systemd_placeholder(self, path, st):
        if (path.parent != self.runtime / 'systemd/inaccessible' or st.st_uid != os.getuid()
                or stat.S_IMODE(st.st_mode) != 0 or path.name not in INACCESSIBLE
                or not INACCESSIBLE[path.name](st.st_mode)):
            return False
        if path.name == 'dir':
            # Linux tmpfs accounts 20 bytes per directory entry, including . and ..
            # A mode-0000 directory cannot be enumerated as qual. Do not infer
            # emptiness from link count alone, or apply this rule on another fs.
            if (st.st_size, st.st_nlink) != (40, 2):
                return False
            p = self.command('inaccessible-fs', '/usr/bin/stat', '-f', '-c', '%T', '--', path)
            return p.returncode == 0 and p.stdout.strip() == b'tmpfs'
        if path.name == 'reg':
            return st.st_size == 0
        return True

    def scan_files(self, allowed):
        checked = 0
        found = set()
        errors = []
        leaks = []
        skipped = []

        def safe(path):
            return '[canary in pathname]' if any(v in os.fsencode(path) for v in self.secrets.values()) else str(path)

        def visit(root, owned_only):
            nonlocal checked
            try:
                for entry in os.scandir(root):
                    path = Path(entry.path)
                    try:
                        st = entry.stat(follow_symlinks=False)
                        owned = st.st_uid == os.getuid()
                        if (owned or not owned_only) and safe(path) == '[canary in pathname]':
                            leaks.append(safe(path))
                        if self.systemd_placeholder(path, st):
                            latest = path.lstat()
                            if latest != st or latest.st_ctime_ns != st.st_ctime_ns:
                                raise OSError('placeholder changed')
                            skipped.append({'path': safe(path), 'reason': 'systemd inaccessible placeholder (owned, mode 0000, no data)'})
                        elif stat.S_ISDIR(st.st_mode):
                            visit(path, owned_only)
                        elif owned or not owned_only:
                            if stat.S_ISLNK(st.st_mode):
                                if any(v in os.fsencode(os.readlink(path)) for v in self.secrets.values()):
                                    leaks.append(safe(path))
                            elif stat.S_ISREG(st.st_mode):
                                fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
                                with os.fdopen(fd, 'rb') as stream:
                                    old = os.fstat(stream.fileno())
                                    if not stat.S_ISREG(old.st_mode) or (st.st_dev, st.st_ino) != (old.st_dev, old.st_ino):
                                        raise OSError('file changed')
                                    hits = stream_hits(stream, self.secrets)
                                    end = os.fstat(stream.fileno())
                                    if (old.st_size, old.st_ctime_ns) != (end.st_size, end.st_ctime_ns):
                                        raise OSError('file changed')
                                checked += 1
                                for name in hits:
                                    if (path, name) in allowed:
                                        found.add((path, name))
                                    else:
                                        leaks.append(safe(path))
                    except OSError:
                        errors.append(safe(path))
            except PermissionError:
                # Do not claim inaccessible account bytes were searched. Ignore private
                # directories belonging to other users in system scratch only.
                if not owned_only or root.stat().st_uid == os.getuid():
                    errors.append(safe(root))
            except OSError:
                errors.append(safe(root))

        for root, owned_only in self.scan_roots():
            if root.exists():
                visit(root, owned_only)
        self.save('files.json', {'files_checked': checked, 'allowed_hits': sorted(str(p) for p, _ in found),
                                 'unexpected_hits': sorted(set(leaks)), 'unreadable_or_raced': sorted(set(errors)),
                                 'skipped': sorted(skipped, key=lambda entry: entry['path'])})
        need(not errors and not leaks and found == allowed, 'canary file scan found unexpected/missing hits or incomplete coverage')

    def file_mode_scan(self):
        need(not self.pass_row('rotation'), 'run the file-mode scan before rotation')
        self.canary_scan()

    def canary_scan(self):
        self.require_off()
        rotated = self.pass_row('rotation')
        if self.args.step == 'canary-scan':
            need(rotated and self.pass_row('remove-remove-start'), 'finish rotation and remove/remove/start first')
        # Quiesce every Host before reading any account files. Do not weaken
        # the race check on logs or lose the persistent environment copies.
        for target in TARGETS:
            self.target = target
            need(self.systemctl('scan-stop-' + target, 'stop', self.unit).returncode == 0, 'could not stop Host before scan')
            self.stopped()
        allowed = set()
        for target in TARGETS:
            self.target = target
            name = 'rotated' if target == 'memory' and rotated else target
            env = self.current() / 'secrets.env'
            need(self.env_copy(env, name), 'current environment differs from expected private format')
            allowed.add((env, name))
            file = self.secrets_file
            need(self.private(file, 0o600), 'operator file is not private')
            if name != 'rotated':
                need(file.read_bytes() == self.secret_data(name), 'operator file differs from expected exact map')
                allowed.add((file, name))
            else:
                need(load(file) == {}, 'descriptor-mode placeholder is not empty')
        try:
            self.scan_files(allowed)
        finally:
            self.clean_journal()

    def phase_for_result(self):
        return self.phase() if self.args.step not in ('setup', 'bootstrap') else None

    def perform(self, criterion):
        self.results.mkdir(mode=0o700, exist_ok=True)
        with (self.results / '.lock').open('a') as lock:
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
            attempts = self.results / 'attempts' / self.label
            attempts.mkdir(parents=True, exist_ok=True)
            self.attempt = Path(tempfile.mkdtemp(prefix=datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S-'), dir=attempts))
            outcome = False
            reason = None
            phase = None
            try:
                self.checked_bank()
                self.inputs = load(self.kit / 'inputs.json')
                phase = self.phase_for_result()
                if self.args.step != 'setup':
                    need(self.pass_row('setup'), 'complete setup first')
                if self.args.step == 'public-window':
                    need(self.args.attest and (self.phase() != 'off' or self.args.approval), 'attest egress ACL; a reopening needs owner approval')
                if self.args.step == 'cut-network':
                    need(self.args.attest, 'attest the operator network cut')
                operation = self.args.step.replace('-', '_')
                if operation == 'secrets_file':
                    operation += '_step'
                getattr(self, operation)()
                outcome = None if self.args.step == 'host-probe' else True
            except Refusal as error:
                reason = str(error)
            except Exception as error:
                # Exception strings can carry command, input or filenames. Never print them.
                reason = 'unexpected exception: ' + type(error).__name__
            result = {'step': self.label, 'item': self.args.step, 'pass': outcome, 'criterion': criterion,
                      'mode': self.mode, 'utc': self.started_at, 'network': phase,
                      'evidence': self.evidence, 'exit_codes': self.codes, 'reason': reason}
            record = encode(result)
            atomic(self.attempt / 'result.json', record)
            atomic(self.results / (self.label + '.json'), record)
        print(('match' if outcome else 'no-match') if self.args.step == 'live-key'
              else self.label + ': ' + ('PASS' if outcome else 'UNTESTED' if outcome is None else 'FAIL'))
        return 1 if outcome is False else 0


def main(runner=Run, kit=HERE):
    protocol = {name: criterion for name, _item, criterion in load(kit / 'protocol.json')}
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('step', choices=protocol)
    parser.add_argument('target', nargs='?', choices=TARGETS)
    parser.add_argument('--attest', action='store_true', help='operator confirms the README network action')
    parser.add_argument('--approval', help='value-free owner approval reference for O6, e.g. decision-123')
    args = parser.parse_args()
    if (args.step in TARGET_STEPS) != (args.target is not None):
        parser.error('this step ' + ('requires' if args.step in TARGET_STEPS else 'does not take') + ' a target')
    if args.approval is not None and not re.fullmatch(r'[a-zA-Z0-9._-]{1,64}', args.approval):
        parser.error('invalid approval reference')
    if runner.mode == 'vm' and (os.getuid() != 1000 or os.geteuid() != 1000 or pwd.getpwuid(1000).pw_name != 'qual'):
        parser.error('every VM step must run as qual (uid 1000)')
    return runner(kit, args).perform(protocol[args.step])


if __name__ == '__main__':
    sys.exit(main())
