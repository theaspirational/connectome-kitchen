"""Check the environment passed to cook."""
import json, os, shutil, sys, unittest
from pathlib import Path
from unittest.mock import patch
ROOT = Path(__file__).resolve().parents[2]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / 'test/corpus'))
import corpus

SCRATCH = ROOT / '.cache/corpus-environment-test'


class CorpusEnvironment(unittest.TestCase):
    def setUp(self):
        shutil.rmtree(SCRATCH, ignore_errors=True)
        SCRATCH.mkdir(parents=True)

    def tearDown(self):
        shutil.rmtree(SCRATCH, ignore_errors=True)

    def test_the_names_cook_is_handed_do_not_follow_the_caller(self):
        for caller in ({'LC_ALL': 'C', 'TMPDIR': '/tmp', 'LANG': 'en_US.UTF-8', 'PATH': '/usr/bin', 'HOME': '/somewhere'}, {}):
            with patch.dict(os.environ, caller, clear=True):
                corpus.fixture_environment()
                # The five names the adapter passes on (cook.py:23), as a record would name them.
                self.assertEqual(sorted(set(os.environ) & {'PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR'}), ['HOME', 'LANG', 'PATH'], caller)
                self.assertEqual(os.environ['LANG'], 'C.UTF-8')
                self.assertEqual((os.environ['PATH'], os.environ['HOME']) == ('/usr/bin', '/somewhere'), bool(caller))

    def test_a_bare_node_is_the_one_on_the_search_path_and_a_path_stays(self):
        self.assertEqual(corpus.found_node('node'), shutil.which('node'))
        self.assertEqual(corpus.found_node('/opt/elsewhere/node'), '/opt/elsewhere/node')
        self.assertEqual(corpus.found_node('./node'), './node')
        with self.assertRaises(corpus.CorpusError):
            corpus.found_node('no-such-node-on-the-search-path')

    def test_a_cook_call_of_the_port_must_name_the_cache_of_the_builds_own(self):
        (SCRATCH / 'port').mkdir()
        log = SCRATCH / 'port' / 'cook-calls.jsonl'
        call = {'argv': ['runtime'], 'cwd': '/', 'environment_names': ['BUN_INSTALL_CACHE_DIR', 'COOK_PASS_ENV', 'HOME', 'LANG', 'PATH']}
        log.write_text(json.dumps(call, sort_keys=True) + '\n')
        self.assertEqual(corpus.cook_calls(log), [call])
        for names in (['COOK_PASS_ENV', 'HOME'], ['BUN_INSTALL_CACHE_DIR', 'HOME'], ['HOME', 'LANG', 'PATH']):
            log.write_text(json.dumps(dict(call, environment_names=names)) + '\n')
            with self.assertRaises(corpus.CorpusError):
                corpus.cook_calls(log)


if __name__ == '__main__':
    unittest.main()
