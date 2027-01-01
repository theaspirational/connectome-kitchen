/** `connectome list`: every agent of this account, the Host that it has for itself, and whether it runs. It changes nothing. */
import fs from 'node:fs';
import path from 'node:path';
import { MAC } from '../io/platform.js';
import { isHostAgent, running, serviceRuns } from './host-agent.js';
import { loadCaller, type OpOptions, type Outcome } from './ops.js';
import { agents } from './typed.js';

export interface Listed { name: string; host: string | null; template: string | null; runs: boolean | null }
const versionOf = (file: string): string | null => { try { const { version } = JSON.parse(fs.readFileSync(file, 'utf8')) as { version?: unknown }; return typeof version === 'string' ? version : null; } catch { return null; } };

export function listAgents(options: OpOptions): Outcome {
  const found = [...agents()].map(([name, file]): Listed => {
    try {
      const caller = loadCaller(file, options, true), { layer } = caller, work = path.dirname(file), template = 'extends' in layer ? layer.extends.source : null;
      return isHostAgent(caller) ? { name, template, host: versionOf(path.join(work, 'connectome-host/current/node_modules/@animalabs/connectome-host/package.json')), runs: running(work) }
        : { name, template, host: versionOf(path.join(layer.paths.root, 'current/app/package.json')), runs: layer.launch === 'tui' ? null : serviceRuns(MAC ? caller.unit.replace(/\.service$/u, '') : caller.unit) };
    } catch { return { name, host: null, template: null, runs: null }; } // its settings cannot be read: verify says why
  });
  return { status: 0, core: { agents: found } };
}
