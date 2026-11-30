"""Opt-in real Cook Prepare and offline Host isolation/MCP smoke, no systemd."""
import argparse
import json
import os
from pathlib import Path
import pwd
import signal
import socket
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'qualification'))
from qual_steps import Run, Refusal, load, need  # noqa: E402
from stage_inputs import HOST  # noqa: E402

NO_IP = Path(__file__).resolve().with_name('no-ip.py')
# Load the lowered recipe and register the real extension using Host's
# production loader, resolver and registered toolIsolation, not a copy of the check.
ISOLATE = """
import assert from 'node:assert/strict';
const [app, recipePath, store] = process.argv.slice(1);
const {loadRecipe} = await import(app + '/src/recipe.ts');
const {loadExtensions} = await import(app + '/src/extensions.ts');
const {mergeRecipeServers, composeMcplChildEnv} = await import(app + '/src/mcpl-config.ts');
const recipe = await loadRecipe(recipePath);
const {toolIsolation} = await loadExtensions(recipe);
const servers = mergeRecipeServers(recipe.mcpServers, []).map(server => ({
  ...server, env: composeMcplChildEnv(server.env, 'UTC'),
}));
const isolated = toolIsolation(recipe, servers, store);
assert.equal(isolated.servers.length, 1);
const {command, args, toolPrefix} = isolated.servers[0];
assert.equal(toolPrefix, 'memory');
assert.equal(command, process.execPath);
assert.match(args[1], /\\/read-only-stdio\\.ts$/);
assert.deepEqual(args.slice(2), [servers[0].command, servers[0].args[1]]);
assert.ok(isolated.denyToolsAtDispatch.includes('memory--okfy_write'));
assert.throws(() => toolIsolation(recipe, [{...servers[0], args: ['/unused/stdio.py', ...servers[0].args]}], store),
              /operator-pinned legacy stdio launcher/);
"""


class PrepareProbe(Run):
    def __init__(self, kit, scratch):
        super().__init__(kit, SimpleNamespace(step='prepare', target='memory'))
        self.home = scratch / 'home'
        self.runtime = scratch / 'runtime'
        self.results = self.attempt = scratch / 'results'
        for directory in (self.home, self.runtime, self.results):
            directory.mkdir(mode=0o700)
        self.base = self.home / '.local/share/connectome'
        self.unit_dir = self.home / '.config/systemd/user'
        self.bin = self.home / '.local/bin/kitchen'
        self.env.pop('DBUS_SESSION_BUS_ADDRESS')
        self.env.update(HOME=str(self.home), XDG_RUNTIME_DIR=str(self.runtime),
                        XDG_CONFIG_HOME=str(self.home / '.config'), XDG_DATA_HOME=str(self.home / '.local/share'),
                        XDG_STATE_HOME=str(self.home / '.local/state'), XDG_CACHE_HOME=str(self.home / '.cache'))
        self.scratch = scratch
        self.inputs = load(kit / 'inputs.json')
        self.secrets = {'memory': b'inert-qualification-prepare-canary'}
        self.linger_stub = scratch / 'linger'
        self.linger_stub.write_text('#!/bin/sh\n[ "$1" = show-user ] || exit 99\nprintf "yes\\n"\n')
        self.linger_stub.chmod(0o700)

    @property
    def decl(self):
        return self.scratch / 'instances' / (self.name + '.yaml')

    def edit_doc(self, doc):
        # Use false for the manager: no request can escape to the real one.
        return dict(doc, tools={'loginctl': str(self.linger_stub), 'systemctl': '/usr/bin/false', 'sudo': '/usr/bin/false'})

    def run_probe(self, start_host=False):
        p = self.command('bootstrap', '/bin/sh', self.kit / 'kitchen-bootstrap.sh', self.base)
        need(p.returncode == 0, 'bootstrap failed')
        self.new()
        self.edit()
        self.secrets_file_step()
        self.fetch()
        planned = self.cli_decl('plan', 'plan')
        build = self.root / 'builds' / planned['request_id']
        need(not build.exists(), 'plan unexpectedly built the runtime')
        prepared = self.cli_decl('prepare', 'prepare')
        self.template_proof(prepared)
        need(prepared['request_id'] == build.name and (build / '.prepared').is_file(), 'missing prepared build')
        designed = load(build / 'cook-recipe.json')['extensions']['bundle-memory']
        lock = load(build / 'connectome.lock')
        component = next((row for row in lock['components'] if row['key'] == 'ext:bundle-memory'), {})
        need(component.get('role') == 'extension' and component.get('commit') == designed['source']['ref'],
             'the lock does not pin the memory extension')
        extension = build / 'app/extensions/bundle-memory'
        entry = extension / designed['path']
        recipe_file = Path(lock['layout']['config']) / 'recipes/cook-recipe.json'
        recipe = load(recipe_file)
        need(Path(component['path']) == extension and Path(recipe['extensions']['bundle-memory']['path']) == entry
             and entry.is_file(), 'missing installed memory module')
        host_tree = self.command('host-tree', '/usr/bin/git', '-C', build / 'app',
                                 'rev-parse', 'HEAD:extensions/bundle-memory')
        installed_tree = self.command('extension-tree', '/usr/bin/git', '-C', extension, 'rev-parse', 'HEAD^{tree}')
        need(host_tree.returncode == installed_tree.returncode == 0 and host_tree.stdout == installed_tree.stdout,
             'installed memory extension is not the pinned Host tree')
        host_head = self.command('host-head', '/usr/bin/git', '-C', build / 'app', 'rev-parse', 'HEAD')
        need(host_head.returncode == 0 and host_head.stdout.strip().decode() == HOST, 'Cook did not install pinned Host')
        okfy = self.inputs['okfy']
        server = recipe['mcpServers']['memory']
        pack = recipe['extensions']['bundle-memory']['config']['bundlePath']
        need(server['command'] == okfy['command'] and server['args'] == ['serve', pack] and Path(pack).is_absolute(),
             'Cook did not lower the standalone launcher')
        # Forbid IP even if Prepare ran during a registry window. Run the
        # pinned Bun executable, not a package-runner allowed to install imports.
        pin = self.inputs['bun'][0]
        bun = self.store / 'objects' / pin['sha256'] / pin['input']
        p = self.command('isolation', '/usr/bin/python3', '-I', '-S', NO_IP, bun,
                         '--no-install', '--no-env-file', '-e', ISOLATE, build / 'app',
                         recipe_file, self.scratch / 'store', cwd=build / 'app')
        need(p.returncode == 0, 'pinned Host toolIsolation failed')
        print('real Cook: memory Prepare and pinned Host offline toolIsolation passed', flush=True)
        if start_host:
            self.start_host(bun, build / 'app', recipe)

    def start_host(self, bun, app, recipe):
        # Use the real Host entrypoint and installed OKFy, but no provider and
        # no text/turn requests. Do not change the rendered memory connector.
        recipe['agent'].update(provider='mock', model='mock-model')
        file = self.scratch / 'mock-provider-recipe.json'
        file.write_text(json.dumps(recipe))
        data = self.scratch / 'host-data'
        ipc = data / 'ipc.sock'
        with (self.attempt / 'host.private.log').open('wb') as log:
            with subprocess.Popen(
                ['/usr/bin/python3', '-I', '-S', NO_IP, bun, '--no-install', '--no-env-file',
                 app / 'src/index.ts', file, '--headless'], cwd=app, env=dict(self.env, DATA_DIR=str(data)),
                stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True,
            ) as host:
                try:
                    deadline = time.monotonic() + 35
                    while not ipc.is_socket() and host.poll() is None and time.monotonic() < deadline:
                        time.sleep(0.05)
                    need(ipc.is_socket() and host.poll() is None, 'Host did not finish MCP startup')
                    with socket.socket(socket.AF_UNIX) as client:
                        client.connect(str(ipc))
                        client.settimeout(5)
                        client.sendall(b'{"type":"command","command":"/tools"}\n')
                        with client.makefile('rb') as stream:
                            for _ in range(256):
                                line = stream.readline(8193)
                                need(line and len(line) <= 8192, 'missing Host tool inventory')
                                row = json.loads(line)
                                if row.get('type') == 'command-output' and 'memory--okfy_show' in row.get('text', ''):
                                    break
                            else:
                                raise Refusal('Host did not discover the real memory tool')
                    # Host's normal signal handler drains both stdio clients.
                    # Closing a command socket mid-reply can drop later IPC commands.
                    host.send_signal(signal.SIGTERM)
                    need(host.wait(timeout=15) == 0, 'Host did not shut down cleanly')
                finally:
                    try:
                        os.killpg(host.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
        print('real Host/OKFy: offline MCP discovery passed (mock provider, no turns)', flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('kit', type=Path, help='local kit from qualification/stage-inputs.sh using the build under test')
    parser.add_argument('--start-host', action='store_true', help='also connect to real OKFy in an IP-blocked Host')
    args = parser.parse_args()
    os.umask(0o077)
    try:
        with tempfile.TemporaryDirectory(prefix='.kitchen-qual-prepare-', dir=pwd.getpwuid(os.getuid()).pw_dir) as d:
            probe = PrepareProbe(args.kit.resolve(strict=True), Path(d))
            try:
                probe.run_probe(args.start_host)
            except Refusal as error:
                receipt = probe.attempt / 'prepare.json'
                if receipt.exists():
                    apply = load(receipt).get('core', {}).get('engine', {}).get('apply', {})
                    # Like the qualification runner, do not print raw stderr,
                    # command lines, or the full receipt.
                    print('engine prepare:', *(apply.get(key, '-') for key in ('error_code', 'cook_error_code', 'cook_step')),
                          file=sys.stderr)
                raise error
    except (TimeoutError, subprocess.TimeoutExpired):
        print('offline Host probe timed out', file=sys.stderr)
        return 1
    except Refusal as error:
        print(str(error), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
