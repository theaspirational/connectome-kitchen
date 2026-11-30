"""Test-only backend. The staged kit does not ship or load this module."""
import hashlib
import os
from pathlib import Path
import sys

# The wrapper in the fixture's staged directory keeps the production shell entry.
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'qualification'))
from qual_steps import KEY, LOOPBACK, Run, encode, load, main  # noqa: E402

KIT = Path(sys.argv.pop(1))
CONFIG = load(KIT.parent / 'test.json')


class World(Run):
    mode = 'synthetic'

    def __init__(self, kit, args):
        super().__init__(kit, args)
        self.home = kit.parent / 'home'
        self.runtime = kit.parent / 'xdg'
        self.base = self.home / '.local/share/connectome'
        self.unit_dir = self.home / '.config/systemd/user'
        self.bin = self.home / '.local/bin/kitchen'
        self.env.update(HOME=str(self.home), XDG_RUNTIME_DIR=str(self.runtime))

    @property
    def tools(self):
        return Path(CONFIG['tools'][self.target])

    @property
    def source(self):
        return str(self.kit / ('memory.git' if self.target == 'memory' else 'plain.git'))

    def setup_platform(self, facts):
        assert facts['uid'] != 0

    def mirror_ready(self):
        self.save('loopback.json', {'status': 'not tested; local repository substituted in synthetic run'})

    def outbound(self):
        public = (self.kit.parent / 'public').exists()
        if public:
            (self.results / 'registry-addresses.json').write_bytes(encode([LOOPBACK]))
        return public

    def cli_argv(self, *args):
        if args[0] == 'version':
            return super().cli_argv(*args)
        if '--secrets-fd' in args:
            (self.kit.parent / 'tools/expect-digest').write_text(hashlib.sha256(self.secrets['rotated']).hexdigest())
        return (CONFIG['node'], CONFIG['driver'], self.kit.parent, *args)

    def edit_doc(self, doc):
        doc['tools'] = {cmd: str(self.tools / cmd) for cmd in ('systemctl', 'loginctl', 'sudo')}
        return doc

    def systemctl(self, label, *args):
        return self.command(label, self.tools / 'systemctl', '--user', *args)

    def manager(self):
        facts = super().manager()
        facts['ExecMainStartTimestampMonotonic'] = '1'
        return facts

    def host_identity(self, pid, build, bun):
        assert pid > 0 and (build / 'mock-host.mjs').exists()

    def environ(self, pid):
        # Match only if the stand-in Host actually saw the expected secret,
        # without pretending that its synthetic PID can be read from /proc.
        value = load_last(self.kit.parent / 'tools/host-executions', str(self.current()))['valueDigest']
        for secret in self.secrets.values():
            if value == hashlib.sha256(secret).hexdigest():
                return KEY.encode() + b'=' + secret + b'\0'
        return b''

    def ran_pre(self, facts, status):
        journal = self.tools / 'fake-systemd' / (self.unit + '.journal')
        import json
        receipts = [json.loads(line) for line in journal.read_text().splitlines()
                    if line.startswith('{"contract":"connectome.kitchen-cli/v1","op":"verify",')]
        return bool(receipts) and receipts[-1]['meta']['exit'] == status

    def journal(self, label, *args):
        hits = set()
        for tools in CONFIG['tools'].values():
            for file in (Path(tools) / 'fake-systemd').glob('*.journal'):
                data = file.read_bytes()
                hits.update(k for k, v in self.secrets.items() if v in data)
        self.codes[label] = 0
        return 0, hits

    def linger(self, expected='yes'):
        for tools in CONFIG['tools'].values():
            path = Path(tools) / 'linger'
            assert (path.read_text().strip() if path.exists() else 'no') == expected
        self.save('linger.json', {'linger': expected, 'expected': expected})

    def boot_id(self):
        return (self.kit.parent / 'boot').read_text()

    def login_witness(self, boot):
        return 2

    def journal_boot_witness(self, boot, invocation):
        pass  # No persistent system journal in the model.

    def scan_roots(self):
        return [(self.kit.parent, False)]


def load_last(path, build):
    import json
    return next(row for line in reversed(path.read_text().splitlines()) if (row := json.loads(line))['build'] == build)


if __name__ == '__main__':
    sys.exit(main(World, KIT))
