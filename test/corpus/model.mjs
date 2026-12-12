// Build the corpus inputs using the compiled Kitchen modules. No engine call or host mutation.
import fs from 'node:fs';
import { public_catalog, merge_layers } from '../../dist/config.js';
import { dependency_inputs } from '../../dist/archive.js';
import { environment_names, path_like_arg, resolve_pins, secret_names } from '../../dist/deploy.js';
import { collect } from '../../dist/inputs.js';
import { loads } from '../../dist/pylike/pyjson.js';
import { dict, dumps } from '../../dist/pylike/pydump.js';
const request = loads(fs.readFileSync(0));
const raw = request.get('layers');
const layers = [public_catalog(raw.get('defaults'), raw.get('catalog')), raw.get('private'), raw.get('group'), raw.get('agent')];
const effective = merge_layers(layers);
const pins = resolve_pins(effective, request.get('versions'));
const config = new Map([...effective].filter(([key]) => !['activation', 'exclusive_with'].includes(key)));
const result = dict({ layers, effective, spec: dict({ config, pins }) });
if (request.get('fixture')) {
  result.set('names', secret_names(effective));
  result.set('environment', environment_names(effective));
  result.set('archives', dependency_inputs(effective, pins.get('runtime').get('agent-framework')));
  const recipe = effective.get('recipe_file');
  const args = new Map();
  if (recipe) {
    const servers = JSON.parse(fs.readFileSync(recipe.get('path'), 'utf8')).mcpServers ?? {};
    for (const server of Object.values(servers)) for (const arg of server.args ?? []) args.set(arg, path_like_arg(arg));
  }
  result.set('paths', args);
  if (!request.get('wrong_recipe')) result.set('files', collect(effective));
}
process.stdout.write(dumps(result));
