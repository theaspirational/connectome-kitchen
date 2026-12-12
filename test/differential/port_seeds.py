"""Deterministic single-field mutations of valid inputs. IDs include the input and JSON key order."""
import base64, copy, hashlib, json

R = '${ROOT}'
BUILD = R + '/build'
RECIPE = b'{"name": "example"}\n'
RECIPE_SHA = hashlib.sha256(RECIPE).hexdigest()
UNIT = b'[Service]\nExecStart=/bin/true\n'
UNIT_SHA = hashlib.sha256(UNIT).hexdigest()


def B(data):
    return {'$bytes': base64.b64encode(data).decode()}


def P(path):
    return {'$path': path}


def J(*parts):
    return {'$join': list(parts)}


def F(text):
    return {'$float': text}


def b64(data):
    return base64.b64encode(data).decode()


def tree(**extra):
    """The build tree every lock vector runs against, plus an operator area outside it."""
    files = {
        'build/run.sh': {'text': '#!/bin/sh\nexit 0\n', 'mode': 0o700},
        'build/example.service': {'file': b64(UNIT)},
        'build/units/nested.service': {'file': b64(UNIT)},
        'build/.service': {'file': b64(UNIT)},
        'build/plain.txt': {'text': 'plain\n'},
        'build/sub': {'dir': 0o755},
        'build/cook-recipe.json': {'file': b64(RECIPE), 'mode': 0o600},
        'build/link.service': {'link': 'example.service'},
        'build/escape.service': {'link': R + '/outside/evil.service'},
        'build/inside': {'link': R + '/build/units'},
        'build/out': {'link': R + '/outside'},
        'build/loop-a': {'link': 'loop-b'},
        'build/loop-b': {'link': 'loop-a'},
        'build/dangling': {'link': 'missing-target'},
        'outside/evil.service': {'file': b64(UNIT)},
        'outside/run.sh': {'text': '#!/bin/sh\nexit 0\n'},
        'alias': {'link': R + '/build'},
        'operator/recipe.json': {'file': b64(RECIPE), 'mode': 0o600},
        'operator/open.json': {'file': b64(RECIPE), 'mode': 0o644},
        'operator/link.json': {'link': 'recipe.json'},
        'operator/dir.json': {'dir': 0o755},
        'operator/array.json': {'text': '[]'},
        'operator/via': {'link': R + '/operator'},
        'closed': {'dir': 0o000},
    }
    files.update(extra)
    return files


def lock(**changes):
    data = {
        'version': 2, 'backend': 'host',
        'cook': {'version': '0.0.1', 'commit': 'e' * 40},
        'recipe': {'path': '/fixture/recipe.json', 'sha256': 'a' * 64},
        'recipePath': '/fixture/recipe.json',
        'createdAt': '2026-11-09T00:00:00.000Z',
        'build': {'id': 'b' * 64, 'dir': BUILD},
        'connectomeHost': {'url': 'https://example.invalid/host.git', 'ref': 'main', 'commit': 'c' * 40, 'path': BUILD + '/app'},
        'components': [
            {'kind': 'git', 'key': 'example', 'role': 'mcp', 'url': '/fixture/repo', 'ref': 'main', 'commit': 'a' * 40, 'path': '/app', 'install': ''},
            {'kind': 'npm', 'key': 'package', 'role': 'extension', 'name': 'example', 'spec': '1.0.0', 'version': '1.0.0', 'integrity': 'sha512-YWJj'},
        ],
        'localExtensions': [{'name': 'example', 'hostDir': '/fixture/extension', 'path': '/app/extension'}],
        'requirements': [{'name': 'EXAMPLE_NAME', 'envName': 'EXAMPLE_NAME', 'origin': 'unresolved'}],
        'credentials': ['EXAMPLE_NAME', 'store/example#field'],
        'outputs': [{'path': 'run.sh', 'mode': 448, 'sha256': 'd' * 64}, {'path': 'env', 'mode': 384, 'sha256Omitted': 'contains-requirement-value'}],
        'launch': {'kind': 'script', 'script': 'run.sh'},
        'state': {'path': '/fixture/state'},
        'engines': {name: {'path': '/fixture/bin/' + name, 'realPath': '/fixture/bin/' + name, 'version': '1.0.0'} for name in ('bun', 'node')},
        'layout': {'schema': 'connectome.host-layout/v1', 'runtime': '/fixture/runtime', 'config': '/fixture/config', 'state': '/fixture/state',
                   'workspace': '/fixture/workspace', 'credentials': '/fixture/credentials', 'connectorState': {'example': {'DATA_DIR': '/fixture/state/example'}}},
        'health': {'command': ['/fixture/bin/health', '--once']},
        'external': [{'name': 'alpha', 'command': '/fixture/bin/alpha'}, {'name': 'beta', 'command': '/fixture/bin/beta'}],
    }
    data.update(changes)
    return data


def minimal():
    data = lock()
    for key in ('state', 'engines', 'layout', 'health', 'external'):
        del data[key]
    data['cook'] = {'version': '0.0.1'}
    data['components'] = []
    data['localExtensions'] = []
    return data


def edit(value, path, new):
    """Copy of `value` with the node at `path` replaced; `DROP` removes it."""
    result = copy.deepcopy(value)
    target = result
    for key in path[:-1]:
        target = target[key]
    if new is DROP:
        del target[path[-1]]
    else:
        target[path[-1]] = copy.deepcopy(new)
    return result


DROP = object()


def dependency(name='example-package'):
    return {'name': name, 'originalRange': '^1.0.0', 'version': '1.0.0', 'sha256': 'e' * 64, 'size': 1, 'snapshot': 'snapshots/example.tgz',
            'packageJsonDelta': {'direct': {'section': 'dependencies', 'name': name, 'before': '^1.0.0', 'after': 'file:snapshots/example.tgz'},
                                 'override': {'section': 'overrides', 'name': name, 'before': None, 'after': 'file:snapshots/example.tgz'}}}


def declared(name='example-package'):
    return {'name': name, 'archive': '/fixture/archives/' + name + '.tgz', 'sha256': 'e' * 64, 'kind': 'artifact', 'version': '1.0.0'}


def seed_provenance(pin):
    """The three recorded provenance shapes used by these fixed seeds."""
    if pin['kind'] == 'artifact':
        return dict(pin, commit_verifiable=False, payload='operator-supplied prebuilt payload, verified out of band')
    if pin['kind'] == 'git_commit':
        return dict(pin, commit_verifiable=True)
    if pin['kind'] == 'registry_release':
        return dict(pin, commit_verifiable=False, registry_comparison='bytes were not compared against the registry')
    raise ValueError(pin['kind'])


def provenance(name='example-package'):
    return seed_provenance(declared(name))


def dependency_lock():
    record = dependency()
    record['provenance'] = provenance()
    return lock(hostDependencies=[record])


def dependency_config():
    return {'cook': {'host_dependencies': [declared()]}}


def recipe_config(path=R + '/operator/recipe.json'):
    return {'recipe_file': {'path': path, 'sha256': RECIPE_SHA}}


def recipe_lock():
    installed = BUILD + '/cook-recipe.json'
    return lock(recipe={'path': installed, 'sha256': RECIPE_SHA}, recipePath=installed)


def data_arg(**changes):
    record = {'server': 'example', 'command': '/fixture/bin/tool', 'args': ['--data', '/fixture/state/data'], 'path': '/fixture/state/data', 'kind': 'file', 'flag': '--data'}
    record.update(changes)
    return record


def config(**changes):
    data = {'external_data_args': [data_arg(), data_arg(server='second', kind='dir')],
            'activation': 'install_only',
            'exclusive_with': [{'scope': 'user', 'unit': 'other.service'}, {'scope': 'system', 'unit': 'other.service'}],
            'recipe_file': {'path': '/fixture/operator/recipe.json', 'sha256': 'a' * 64},
            'secret_files': [{'secret': 'EXAMPLE_NAME', 'env': 'EXAMPLE_FILE'}, {'secret': 'OTHER_NAME', 'env': 'OTHER_FILE'}]}
    data['external_data_args'][1].pop('flag')
    data.update(changes)
    return data


class Rows:
    def __init__(self):
        self.rows, self.ids = [], set()

    def add(self, ident, function, args, kwargs=None, files=None, **flags):
        if ident in self.ids:
            raise ValueError('duplicate vector id ' + ident)
        self.ids.add(ident)
        row = {'id': ident, 'function': function, 'args': args, 'kwargs': kwargs or {}}
        if files is not None:
            row['tree'] = files
        row.update(flags)
        self.rows.append(row)


FRAMEWORK = '@' + 'animalabs/agent-framework'
PIN = 'f' * 40


def G(*members):
    """A generated archive: `[name, text or None for a directory]` members (see `tgz` in ts_port.py)."""
    return {'$generate': 'tgz', 'members': [list(member) for member in members]}


def manifest(name='example-package', version='1.0.0', **more):
    return json.dumps(dict({'name': name, 'version': version}, **more))


def packed(name='example-package', version='1.0.0', **more):
    return G(['package', None], ['package/package.json', manifest(name, version, **more)], ['package/index.js', 'module.exports = 1;\n'])


def entry(spec, name='example-package', kind='artifact', file='example.tgz', **more):
    """A dependency declaration for the archive `spec`, stored in the tree as archives/<file>."""
    record = {'name': name, 'archive': R + '/archives/' + file, 'sha256': {'$sha256-of': spec}, 'kind': kind, 'version': '1.0.0'}
    record.update(more)
    return record


VALUES = [None, False, True, 0, -1, 2, 10000001, {'$float': '0.5'}, {'$float': '2.0'}, '', 'invalid', '../escape', '/outside', 'a\n', '${UNDECLARED}', '0' * 40, '0' * 64, [], {}, ['duplicate', 'duplicate'], [[]], {'1': 0, 'a': 1}]


def paths(value, path=()):
    yield path, value
    if isinstance(value, dict) and not any(key.startswith('$') for key in value):
        for key in value:
            yield from paths(value[key], path + (key,))
    elif isinstance(value, list):
        for index, item in enumerate(value):
            yield from paths(item, path + (index,))


def generated():
    """Systematic single-node perturbations of valid inputs. Deterministic; ids are content hashes."""
    T = tree()
    seeds = [
        ('connectome_lock.map_lock', [lock(), BUILD], {}, T),
        ('connectome_lock.map_lock', [lock(units=[{'path': 'example.service', 'sha256': UNIT_SHA}]), BUILD], {'host_pin': 'c' * 40, 'required_names': ['EXAMPLE_NAME']}, T),
        ('connectome_lock.map_lock', [lock(launch={'kind': 'script', 'script': 'run.sh', 'userUnit': 'example.service'}), BUILD], {}, T),
        ('connectome_lock.map_lock', [dependency_lock(), BUILD], {}, T),
        ('connectome_lock.map_lock', [dependency_lock(), BUILD], {'config': dependency_config(), 'framework_pin': 'f' * 40}, T),
        ('connectome_lock.map_lock', [recipe_lock(), BUILD], {'config': recipe_config()}, T),
        ('connectome_inputs.validate', [config()], {}, None),
        ('connectome_inputs.validate_external_data_args', [[data_arg(), data_arg(server='other')]], {}, None),
        ('connectome_inputs.payloads', [{'recipe_file': {'path': '/fixture/operator/recipe.json', 'sha256': RECIPE_SHA}}, {'cook-recipe.json': b64(RECIPE)}], {}, None),
        ('connectome_inputs.verify_bytes', [B(RECIPE), {'sha256': RECIPE_SHA}], {}, None),
        ('connectome_inputs.installed', [BUILD, {'recipe_file': {'path': '/fixture/operator/recipe.json', 'sha256': RECIPE_SHA}}], {}, T),
        ('connectome_inputs.collect', [recipe_config()], {}, T),
        ('connectome_errors.diagnostic', ['E_COOK_FAILED', 'E_HOST_UNIT'], {}, None),
        ('connectome_lock.names_only', [lock()], {}, None),
    ]
    dep = {'name': 'example-package', 'archive': '/fixture/archives/example.tgz', 'sha256': 'e' * 64, 'kind': 'artifact', 'version': '1.0.0'}
    git = dict(dep, name='git-package', kind='git_commit', commit='a' * 40)
    registry = dict(dep, name='registry-package', kind='registry_release', registry_url='https://registry.example.invalid',
                    registry_integrity='sha512-' + base64.b64encode(hashlib.sha512(b'example').digest()).decode())
    plain = {'path': '/fixture/archives/framework.tgz', 'sha256': 'e' * 64}
    marked = dict(plain, registry_release=True, name=FRAMEWORK, version='1.2.3')
    locked = [{'name': d['name'], 'version': '1.0.0', 'sha256': d['sha256'], 'provenance': seed_provenance(d)} for d in (dep, git, registry)]
    sidecar = {'schema': 'connectome.framework-archive/v1', 'sha256': plain['sha256'], 'name': FRAMEWORK, 'version': '1.2.3', 'requested_commit': PIN, 'registry_release': True, 'commit_verifiable': False}
    base = packed()
    fw = packed(FRAMEWORK, '1.2.3', gitHead=PIN)
    A = {'archives/example.tgz': base, 'archives/framework.tgz': fw}
    layers = [{'name': 'example', 'agent': {'tools': ['a']}, 'connectors': {'alpha': {'enabled': True, 'x': {'y': 1}}, 'beta': {'enabled': False}}, 'modules': {'m': {}}, 'catalog': {'node': {'kind': 'runtime'}}},
              {'connectors': {'alpha': {'x': {'y': None, 'z': 2}}}}, {'agent': None}, {'modules': {'m': {'enabled': True}}}]
    seeds += [
        ('connectome_archive.validate_dependency', [dep], {}, None), ('connectome_archive.validate_dependency', [git], {}, None), ('connectome_archive.validate_dependency', [registry], {}, None),
        ('connectome_archive.dependency_inputs', [{'cook': {'framework_archive': plain, 'host_dependencies': [dep, git, registry]}}, PIN], {}, None),
        ('connectome_archive.legacy_dependency', [{'cook': {'framework_archive': marked}}, PIN], {}, None),
        ('connectome_archive.validate_dependency_record', [seed_provenance(registry)], {}, None),
        ('connectome_archive.check_dependencies', [{'hostDependencies': locked}, {'cook': {'host_dependencies': [dep, git, registry]}}, PIN], {}, None),
        ('connectome_archive.check_dependencies', [{'hostDependencies': [{'name': FRAMEWORK, 'version': '1.2.3', 'sha256': plain['sha256']}]}, {'cook': {'framework_archive': plain}}, PIN, {'version': '1.2.3'}], {}, None),
        ('connectome_archive.validate_provenance', [sidecar, {'cook': {'framework_archive': marked}}, PIN], {}, None),
        ('connectome_archive.records_metadata', [{'cook': {'framework_archive': marked}}], {}, None),
        ('connectome_archive.provenance_record', [registry], {}, None),
        ('connectome_archive.archive_manifest', [entry(base)], {}, A),
        ('connectome_archive.dependency_provenance', [{'cook': {'framework_archive': {'path': R + '/archives/framework.tgz', 'sha256': {'$sha256-of': fw}}, 'host_dependencies': [entry(base)]}}, PIN], {}, A),
        ('connectome_archive.framework_provenance', [{'cook': {'framework_archive': {'path': R + '/archives/framework.tgz', 'sha256': {'$sha256-of': fw}}}}, PIN], {}, A),
        ('connectome_config.merge_layers', [layers], {}, None),
        ('connectome_config.public_catalog', [{'agent': {'name': 'x'}}, {'slack': {'kind': 'connector'}, 'plain': {}, 'node': {'kind': 'runtime'}}], {}, None),
        ('connectome_config.required_names', [{'required_secrets': ['B', 'A'], 'secret_files': [{'secret': 'C', 'env': 'C_FILE'}], 'connectors': {'x': {'required_secrets': ['D']}}, 'modules': {'y': {}}}], {}, None),
    ]
    rows, seen = [], set()

    def emit(function, args, kwargs, files):
        row = {'function': function, 'args': args, 'kwargs': kwargs}
        if files is not None:
            row['tree'] = files
        text = json.dumps(row)  # key order is part of the input
        ident = 'gen.' + hashlib.sha256(text.encode()).hexdigest()[:16]
        if ident not in seen:
            seen.add(ident)
            rows.append(dict(row, id=ident))
    for function, args, kwargs, files in seeds:
        bundle = [args, kwargs]
        emit(function, args, kwargs, files)
        for path, value in paths(bundle):
            if len(path) < 2:
                continue
            choices = list(VALUES)
            if isinstance(value, str):
                choices += [value + '\n', value + '/', value + '/..', value + '\x00', value * 2, value.upper(), 'x' + value, value[:-1], ' ' + value, value + '\u00e9']
            elif isinstance(value, bool):
                choices += [not value]
            elif isinstance(value, int):
                choices += [value + 1, value - 1, {'$float': repr(float(value))}, str(value)]
            elif isinstance(value, dict) and not any(key.startswith('$') for key in value):
                choices += [{k: v for k, v in value.items() if k != drop} for drop in value]
                choices += [dict(value, unexpected='extra'), dict({'0': 'first'}, **value), dict(reversed(list(value.items())))]
            elif isinstance(value, list) and value:
                choices += [value + value[:1], value[1:], value[::-1], value + [None]]
            for choice in choices:
                changed = edit(bundle, list(path), choice)
                emit(function, changed[0], changed[1], files)
    return rows


if __name__ == '__main__':
    h, g = hand(), generated()
    print(json.dumps({'hand': len(h), 'generated': len(g)}))
