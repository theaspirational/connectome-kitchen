"""The cook overlay must not change a49b5dc's source evidence."""
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'oracle'))
from frozen_source import COOK_FREEZE_SHA256, COOK_MODULE, OVERLAY_COOK, frozen_bytes

sys.path.insert(0, str(ROOT / 'test/mutants'))
import invisible


class SourceFreezeTests(unittest.TestCase):
    def test_original_archive_still_kills_cook_guard(self):
        # The history map retains the original blobs under oracle/; reconstruct
        # the legacy layout for the same runner used with an external archive.
        manifest = json.loads((ROOT / 'test/mutants/site-manifest.golden').read_text())
        mapping = json.loads((ROOT / 'oracle/commit-map.golden').read_text())
        archive = subprocess.check_output(['git', 'archive', mapping[manifest['freeze']], 'oracle'], cwd=ROOT)
        (ROOT / '.cache').mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=ROOT / '.cache') as directory:
            base = Path(directory)
            with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
                for member in tar:
                    if not member.isfile():
                        continue
                    path = member.name.removeprefix('oracle/')
                    if path.startswith('module_utils/'):
                        path = 'roles/connectome_agent/' + path
                    target = base / path
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_bytes(tar.extractfile(member).read())
            original = (base / 'roles/connectome_agent' / COOK_MODULE).read_bytes()
            self.assertEqual(original, frozen_bytes(ROOT / 'oracle' / COOK_MODULE, require_overlay=True))
            guard = next(a for a in json.loads((ROOT / 'test/mutants/guard-anchors.golden').read_text())
                         if a['id'] == 'cook.L36.4')
            self.assertEqual(guard['source_sha256'], hashlib.sha256(original).hexdigest())
            anchors = base / 'anchor.json'
            anchors.write_text(json.dumps([guard]))
            # Keep output outside the legacy root that extend.py copies.
            with tempfile.TemporaryDirectory(dir=base.parent) as results:
                out = Path(results)
                subprocess.run([sys.executable, '-B', str(ROOT / 'test/mutants/extend.py'),
                                '--source', str(base), '--anchors', str(anchors), '--out', str(out),
                                '--max-trials', '1', '--workers', '1'],
                               check=True, capture_output=True)
                row, = json.loads((out / 'results.golden').read_text())
            self.assertEqual(row['status'], 'killed')
            self.assertEqual(row['trials'][0]['errors'], 0)

    def test_invisible_mutates_only_the_frozen_adapter(self):
        overlay = (ROOT / 'oracle' / COOK_MODULE).read_bytes()
        original = frozen_bytes(ROOT / 'oracle' / COOK_MODULE, require_overlay=True)
        mutant = invisible.MUTANTS[0]
        _, _, file, before, after, _ = mutant
        self.assertEqual(file, Path(COOK_MODULE).name)
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            source = base / 'oracle' / COOK_MODULE
            source.parent.mkdir(parents=True)
            (base / 'test/unit').mkdir(parents=True)
            (base / 'test/mutants').mkdir()
            staged = base / '.cache/invisible-mutants/repo/oracle' / COOK_MODULE
            source.write_bytes(overlay)

            def trial(*args, **kwargs):
                self.assertEqual(staged.read_bytes(), original.replace(before.encode(), after.encode()))
                return subprocess.CompletedProcess(args[0], 1, stderr=b'Ran 1 test\nFAILED (failures=1)\n')

            with (mock.patch.object(invisible, 'ROOT', base),
                  mock.patch.object(invisible, 'MUTANTS', [mutant]),
                  mock.patch.object(invisible.subprocess, 'run', side_effect=trial) as run,
                  mock.patch('sys.stdout', new=io.StringIO())):
                self.assertEqual(invisible.main(), 0)
                run.assert_called_once()
                self.assertEqual(hashlib.sha256(staged.read_bytes()).hexdigest(), COOK_FREEZE_SHA256)
                self.assertEqual(source.read_bytes(), overlay)

                run.reset_mock()
                source.write_bytes(overlay.replace(OVERLAY_COOK.encode(), b'e' * 40))
                with self.assertRaisesRegex(ValueError, 'source freeze mismatch: cook.py'):
                    invisible.main()
                run.assert_not_called()

    def test_only_the_exact_pin_delta_is_allowed(self):
        overlay = (ROOT / 'oracle' / COOK_MODULE).read_bytes()
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / COOK_MODULE
            path.parent.mkdir()
            for bad in (overlay + b'# unrelated edit\n',
                        overlay.replace(OVERLAY_COOK.encode(), b'e' * 40)):
                path.write_bytes(bad)
                with self.assertRaises(ValueError):
                    frozen_bytes(path, require_overlay=True)
