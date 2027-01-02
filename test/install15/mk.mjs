// the release's template.yaml and recipes as build-release.mjs would make them, over build 16's own, into /home/claude/w/gen/out
import fs from 'node:fs'; import path from 'node:path'; import { createHash } from 'node:crypto';
import { followRepository, releaseRecipe, releaseVariants } from '/home/claude/w/kit/scripts/release-template.mjs';
const from = '/home/claude/w/arch/agent', tpl = '/home/claude/w/tpl', out = '/home/claude/w/gen/out'; fs.mkdirSync(out, { recursive: true });
for (const f of fs.readdirSync(from)) if (/^(seed|recipe)/.test(f)) fs.copyFileSync(path.join(from, f), path.join(out, f));
const sha = b => createHash('sha256').update(b).digest('hex');
const next = JSON.parse(fs.readFileSync(from + '/template.yaml')), kept = JSON.parse(fs.readFileSync(tpl + '/template.yaml')), setup = JSON.parse(fs.readFileSync(tpl + '/setup.json'));
followRepository(next, kept, setup);
for (const [name, { parameters, bindings }] of Object.entries(setup.connectors)) { Object.assign(next.parameters, parameters); next.agent.bindings = [...next.agent.bindings, ...bindings]; }
next.install = setup.install;
const recipe = releaseRecipe(JSON.parse(fs.readFileSync(tpl + '/recipe.json')), setup);
for (const binding of setup.bindings) if (!next.agent.bindings.some(old => old.at === binding.at)) next.agent.bindings.push(binding);
const bytes = JSON.stringify(recipe, null, 2) + '\n'; fs.writeFileSync(path.join(out, next.agent.recipe.input), bytes); next.agent.recipe.sha256 = sha(bytes);
next.variants = releaseVariants(kept, setup, input => fs.readFileSync(path.join(tpl, input)), (input, b) => fs.writeFileSync(path.join(out, input), b));
fs.writeFileSync(path.join(out, 'template.yaml'), JSON.stringify(next, null, 2) + '\n');
