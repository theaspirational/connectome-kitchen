/** Effective recipe slots are filled from the resolved declaration, never from the environment. */
import path from 'node:path';
import { createHash } from 'node:crypto';
import { canonical } from '../pylike/pydump.js';
import { loads } from '../pylike/pyjson.js';
import { resourcePath, toolNames } from './decl.js';
import type { Declaration } from './decl.js';
import { boundProgram } from './programs.js';
import { KitchenError } from './errors.js';
import type { Json } from './yaml.js';

export type Obj = Record<string, Json>;
export const isObj = (value: Json | undefined): value is Obj => value !== null && typeof value === 'object' && !Array.isArray(value);
export const canonicalJson = (value: unknown): string => canonical(loads(JSON.stringify(value)));
export const sha256 = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');

export function pruneConnectors(recipe: Obj, decl: Declaration): void {
  for (const [key, parameter] of Object.entries(decl.parameters ?? {})) {
    const value = decl.settings?.[key] ?? parameter.default;
    if (parameter.module && value === 'off' && isObj(recipe.modules)) recipe.modules[parameter.module] = false;
    if (parameter.connector && value === 'off' && isObj(recipe.mcpServers)) {
      delete recipe.mcpServers[parameter.connector];
      if (isObj(recipe.extensions)) for (const ext of Object.values(recipe.extensions)) {
        if (isObj(ext) && isObj(ext.config) && isObj(ext.config.ordinaryConnectors))
          delete ext.config.ordinaryConnectors[parameter.connector];
      }
    }
  }
}

export function renderRecipe(recipe: Obj, decl: Declaration): void {
  const sources = new Map<string, Json>([
    // A model whose limit nobody has written down has none in the recipe.
    ['agent.model_limit', decl.agent.model_limit ?? null],
    ['name', decl.name], ['agent.provider', decl.agent.provider], ['agent.model', decl.agent.model],
    ['paths.data_dir', decl.paths.data_dir],
  ]);
  for (const key of Object.keys(decl.state ?? {})) sources.set('state.' + key, resourcePath(decl, key));
  for (const [key, pin] of Object.entries(decl.externals ?? {})) {
    sources.set('externals.' + key + '.command', pin.command);
    if (pin.script !== undefined) sources.set('externals.' + key + '.script', pin.script);
    for (const [name, program] of Object.entries(pin.programs ?? {})) sources.set('externals.' + key + '.programs.' + name, boundProgram(program, decl));
  }
  for (const [key, parameter] of Object.entries(decl.parameters ?? {})) {
    const value = decl.settings?.[key] ?? parameter.default;
    if (value === undefined) throw new KitchenError('E_RECIPE', 'a declared parameter needs a setting or a default');
    sources.set('parameters.' + key, parameter.kind === 'tools' ? toolNames(value) : parameter.kind === 'integer' || parameter.kind === 'port' ? Number(value) : value);
  }
  pruneConnectors(recipe, decl);
  if (!isObj(recipe.agent)) throw new KitchenError('E_RECIPE', 'the recipe has no agent');
  if (decl.agent.auth === 'api-key') delete recipe.agent.codex;
  // An explicit binding's parameters replace top-level agent fields, not the routing slots.
  if (decl.agent.params) Object.assign(recipe.agent, structuredClone(decl.agent.params));
  const seen = new Set(['/agent/provider', '/agent/model']);
  for (const member of ['provider', 'model'] as const) {
    if (recipe.agent[member] !== undefined && recipe.agent[member] !== null)
      throw new KitchenError('E_RECIPE', 'the recipe agent.provider and agent.model slots must be absent or null');
    recipe.agent[member] = decl.agent[member];
  }
  for (const { at, value, map, filename, folder, text } of decl.agent.bindings ?? []) {
    if (decl.agent.auth === 'api-key' && (at === '/agent/codex' || at.startsWith('/agent/codex/'))) continue;
    if (seen.has(at)) throw new KitchenError('E_RECIPE', 'a recipe slot is bound twice');
    seen.add(at);
    let replacement: Json | undefined = sources.get(value);
    if (replacement === undefined) throw new KitchenError('E_RECIPE', 'a recipe binding references an undeclared source');
    if (map) {
      if (!Object.hasOwn(map, String(replacement))) throw new KitchenError('E_RECIPE', 'unsupported setting for ' + at);
      replacement = map[String(replacement)]!;
    }
    if (text !== undefined) replacement = text.replace('{}', () => String(replacement));
    if (filename ?? folder) replacement = path.join(decl.paths.data_dir, (filename ?? folder)!);
    const segments = at === '' ? [] : at.slice(1).split('/').map(s => s.replaceAll('~1', '/').replaceAll('~0', '~'));
    let target: Json | undefined = recipe;
    const key = segments.pop();
    for (const part of segments) target = slot(target, part);
    if (key === undefined || slot(target, key) !== null)
      throw new KitchenError('E_RECIPE', 'a recipe binding must name an existing null slot');
    if (Array.isArray(target)) target[Number(key)] = replacement;
    else (target as Obj)[key] = replacement;
  }
}

/** JSON pointers traverse own object keys or array indices in their canonical decimal spelling. */
function slot(target: Json | undefined, key: string): Json | undefined {
  if (Array.isArray(target)) return /^(?:0|[1-9][0-9]*)$/u.test(key) ? target[Number(key)] : undefined;
  return isObj(target) && Object.hasOwn(target, key) ? target[key] : undefined;
}
