"""Qualification kit observer regressions (not a VM qualification)."""
import argparse
from io import BytesIO
import json
import os
from pathlib import Path
import runpy
import socket
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'qualification'))
from qual_steps import MANAGER_FIELDS, Refusal, Run, parse_show, qual_sessions, stream_hits  # noqa: E402

FIXTURES = Path(__file__).with_name('qualification-fixtures')
SCRATCH = Path(sys.argv.pop(1))
SNAPSHOT = runpy.run_path(str(Path(__file__).resolve().parents[2] / 'qualification/reboot-witness.py'))['snapshot']


class Observers(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=SCRATCH)
        self.addCleanup(temp.cleanup)
        self.run = Run(Path(temp.name), argparse.Namespace(step='canary-scan', target=None))
        self.run.results = self.run.attempt = Path(temp.name)
        self.run.secrets = {'test': b'fixture-audit-marker'}

    def test_show_systemd_255(self):
        # Ubuntu 24.04, 255.4-1ubuntu8.18. Captured with two disposable
        # user units: a successful pre-start and one that exited 3.
        # Paths are generic and wall timestamps are trimmed for publication.
        ok = parse_show((FIXTURES / 'show-0.txt').read_bytes(), MANAGER_FIELDS)
        red_raw = (FIXTURES / 'show-3.txt').read_bytes()
        red = parse_show(red_raw, MANAGER_FIELDS)
        self.run.active(ok)
        self.assertTrue(self.run.ran_pre(ok, 0))
        self.assertFalse(self.run.ran_pre(ok, 3))
        self.assertEqual(red['MainPID'], '0')
        self.assertTrue(self.run.ran_pre(red, 3))
        self.assertFalse(self.run.ran_pre(red, 0))
        self.assertFalse(self.run.ran_pre({**red, 'ExecStartPre': red['ExecStartPre'].replace('ignore_errors=no', 'ignore_errors=yes')}, 3))
        unused = ('{ path=/usr/sbin/sshd ; argv[]=/usr/sbin/sshd -t ; ignore_errors=no ; '
                  'start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }')
        self.assertFalse(self.run.ran_pre({'ExecStartPre': unused}, 0))
        for raw in (red_raw + b'MainPID=123\n', red_raw.replace(b'MainPID=0\n', b'')):
            with self.assertRaises(Refusal):
                parse_show(raw, MANAGER_FIELDS)

    def test_journal_export_systemd_255(self):
        # Selected fields from journalctl --user -o export on the red unit,
        # including the binary-form _SELINUX_CONTEXT. The scanner searches
        # the exported bytes directly, not only the rendered MESSAGE.
        export = (b'__MONOTONIC_TIMESTAMP=2740726100082\n'
                  b'_BOOT_ID=93468418462d4ff3a6fce02bb4e4ee3d\n'
                  b'_SELINUX_CONTEXT\n\x0b\x00\x00\x00\x00\x00\x00\x00unconfined\n\n'
                  b'MESSAGE=Starting qualification-parser-3.service...\n'
                  b'USER_INVOCATION_ID=4329ccb1e5124fa898f6fc8c3ff7dc85\n\n')
        self.assertEqual(stream_hits(BytesIO(export), self.run.secrets), set())
        self.assertEqual(stream_hits(BytesIO(export), {'test': b'unconfined'}), {'test'})
        field = b'DATA\n'
        # Position the marker astride a chunk boundary (the binary length is 8 bytes).
        value = b'\x00' * (256 * 1024 - len(export) - len(field) - 8 - 2) + self.run.secrets['test']
        binary = field + len(value).to_bytes(8, 'little') + value + b'\n\n'
        self.assertEqual(stream_hits(BytesIO(export + binary), self.run.secrets), {'test'})

    def test_journal_boot_witness_on_systemd_255_identifiers(self):
        # systemd --user logged the invocation as USER_INVOCATION_ID,
        # not the trusted payload field _SYSTEMD_INVOCATION_ID.
        self.run.target = 'memory'
        boot = '93468418-462d-4ff3-a6fc-e02bb4e4ee3d'
        invocation = '4329ccb1e5124fa898f6fc8c3ff7dc85'
        row = {'_BOOT_ID': boot.replace('-', ''), 'USER_INVOCATION_ID': invocation, 'USER_UNIT': self.run.unit}

        def command(label, exe, *args):
            self.assertIn('--boot=' + row['_BOOT_ID'], args)  # journalctl 255 only accepts compact boot IDs
            self.assertIn('_SYSTEMD_INVOCATION_ID=' + invocation, args)
            self.assertIn('USER_INVOCATION_ID=' + invocation, args)
            return subprocess.CompletedProcess((exe, *args), 0, json.dumps(row).encode())
        self.run.command = command
        self.run.journal_boot_witness(boot, invocation)
        row['USER_UNIT'] = 'unrelated.service'
        with self.assertRaises(Refusal):
            self.run.journal_boot_witness(boot, invocation)

    def test_login_observers(self):
        self.assertEqual(qual_sessions(b'   1    0 root - pts/0\n c2 1000 qual - -\n'), ['c2'])
        self.assertEqual(qual_sessions(b'c1 1000 qual - -\nc2 1000 qual - -\n'), ['c1', 'c2'])
        with self.assertRaises(Refusal):
            qual_sessions(b'c2 1001 qual - -\n')
        boot = 'a' * 32
        event = {'_BOOT_ID': boot, 'MESSAGE_ID': '8d45620c1a4348dbb17410da57c60c66', '__MONOTONIC_TIMESTAMP': '123'}
        admin = {**event, 'USER_ID': 'root', 'SESSION_ID': 'c3'}
        ended = {**event, 'USER_ID': 'qual', 'SESSION_ID': 'c2'}
        raw = lambda rows: '\n'.join(map(json.dumps, rows)).encode()
        self.assertEqual(SNAPSHOT(raw([admin]), boot, 'c3', 234)['qual_session_starts'], 0)
        self.assertEqual(SNAPSHOT(raw([ended, admin]), boot, 'c3', 234)['qual_session_starts'], 1)
        for rows, admin_id, sample in (([ended], 'c3', 234), ([admin], 'c3', 123), ([admin], 'c9', 234)):
            with self.assertRaises(ValueError):
                SNAPSHOT(raw(rows), boot, admin_id, sample)

    def test_linger_initial_state_is_recorded_even_on_refusal(self):
        self.run.command = lambda *args: subprocess.CompletedProcess(args, 0, b'yes\n')
        with self.assertRaises(Refusal):
            self.run.linger('no')
        path = self.run.attempt / 'linger.json'
        self.assertEqual(json.loads(path.read_text()), {'linger': 'yes', 'expected': 'no'})
        self.run.command = lambda *args: subprocess.CompletedProcess(args, 0, b'no\n')
        self.run.linger('no')
        self.assertEqual(json.loads(path.read_text()), {'linger': 'no', 'expected': 'no'})

    def scan(self, root):
        self.run.runtime = root
        self.run.scan_roots = lambda: [(root, True)]
        self.run.scan_files(set())

    def files(self):
        return json.loads((self.run.attempt / 'files.json').read_bytes())

    def test_placeholder_does_not_exempt_unreadable_files(self):
        self.assertNotEqual(os.getuid(), 0, 'run the file audit tests unprivileged')
        with tempfile.TemporaryDirectory(prefix='kitchen-qual-', dir='/dev/shm') as tmp:
            root = Path(tmp)
            base = root / 'systemd/inaccessible'
            base.mkdir(parents=True)
            empty = base / 'dir'
            empty.mkdir()
            reg = base / 'reg'
            reg.touch(mode=0)
            os.mkfifo(base / 'fifo', 0)
            with socket.socket(socket.AF_UNIX) as sock:
                sock.bind(str(base / 'sock'))
                (base / 'sock').chmod(0)
                try:
                    empty.chmod(0)
                    self.scan(root)
                    self.assertEqual({Path(e['path']).name for e in self.files()['skipped']}, {'dir', 'reg', 'fifo', 'sock'})
                    self.assertTrue(all(e['reason'] for e in self.files()['skipped']))
                    # Exact name, path, type and no-data checks.
                    empty.chmod(0o700)
                    (empty / 'hidden').touch()
                    empty.chmod(0)
                    reg.chmod(0o600)
                    reg.write_bytes(b'nonempty')
                    reg.chmod(0)
                    other = base / 'other'
                    other.touch(mode=0)
                    outside = root / 'reg'
                    outside.touch(mode=0)
                    wrong_type = base / 'chr'
                    wrong_type.touch(mode=0)
                    with self.assertRaises(Refusal):
                        self.scan(root)
                    self.assertEqual(set(self.files()['unreadable_or_raced']), set(map(str, [empty, reg, other, outside, wrong_type])))
                    self.assertEqual({Path(e['path']).name for e in self.files()['skipped']}, {'fifo', 'sock'})
                finally:
                    empty.chmod(0o700)

    def test_real_account_runtime_if_present(self):
        runtime = self.run.runtime
        if not runtime.exists():
            self.skipTest('no real /run/user/<uid> on this test host')
        self.scan(runtime)
        base = runtime / 'systemd/inaccessible'
        seen = {Path(e['path']) for e in self.files()['skipped']}
        self.assertTrue({p for p in (base / 'dir', base / 'reg') if p.exists()} <= seen)
        print('real runtime scan: %d systemd placeholders skipped' % len(seen))


if __name__ == '__main__':
    unittest.main(verbosity=2)
