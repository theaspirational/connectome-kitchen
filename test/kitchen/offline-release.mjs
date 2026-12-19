// Two prebuilt Host releases A and B of one agent as release Git bundles (docs/prebuilt-host.md), made from a
// releaseWorld template (test/kitchen/upgrade-world.mjs): real Bun, a packed fixture Host app whose dependency differs
// between A and B, and at B a different seed and template default model. The release repository is removed afterwards:
// only the two bundle files remain.
//
// `model`: the model the fixture Host requires in its runtime recipe (it exits 1 otherwise).
// `install`: the template's install block. `shape({template, repo, recipe})`: a further change to both releases.
// `stable`: the app carries a Host admission CLI (admission.ts, the
//   verdict encoding of test/plugins/admission.mjs) and the plugin names it; the world must be releaseWorld({admission: true}).
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pack } from '../../dist/kitchen/store.js';
import { defaultBun } from '../../dist/kitchen/atomic.js';
import { git } from './world.mjs';
import { commit } from './fetch-world.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
export const DEPENDENCY = 'node_modules/fixture-dependency/index.js';

export async function offlineReleases(w, a, { model = 'mock-model', install = null, stable = false, shape = null } = {}) {
  const source = 'bundle:main', repo = path.join(w.work, 'release'), app = path.join(w.work, 'app');
  fs.mkdirSync(repo);
  git(['init', '-q', '--initial-branch=main'], repo);
  const template = structuredClone(a.template);
  const { node, bun, host, python } = template.pins;
  const binary = defaultBun();
  fs.copyFileSync(binary, path.join(repo, 'bun'));
  template.build.network = 'none';
  template.pins = { node, bun: { ...bun, url: 'https://example.invalid/bun', sha256: hash(fs.readFileSync(binary)) }, ...(python ? { python } : {}) };
  if (install) template.install = install;
  if (stable) template.plugin = { ...template.plugin, config: { script: 'admission.ts' } };
  for (const pin of [template.agent.recipe, template.plugin, template.state.pack.seed])
    fs.writeFileSync(path.join(repo, pin.input), a.files[pin.input]);
  fs.mkdirSync(path.join(app, 'src'), { recursive: true });
  fs.mkdirSync(path.dirname(path.join(app, DEPENDENCY)), { recursive: true });
  fs.writeFileSync(path.join(app, 'src/index.ts'), `
    import version from 'fixture-dependency';
    const recipe = await Bun.file(process.argv[2]).json();
    if (recipe.agent.model !== ${JSON.stringify(model)} || process.argv[3] !== '--headless' ||
        process.cwd() !== process.env.DATA_DIR) process.exit(1);
    if (!(await import(recipe.extensions.example.path)).ok) process.exit(1);
    console.log("loaded fixture dependency " + version);
  `);
  if (stable) fs.writeFileSync(path.join(app, 'admission.ts'), `
    if (process.argv[2] !== '--admission-only' || process.cwd() !== process.env.DATA_DIR) process.exit(2);
    const document = { ok: true, checks: [{ name: 'recipe', ok: true, code: 'ok' },
      { name: 'host-isolation', ok: true, code: 'ok', facts: { connectors: 0 } }] };
    process.stdout.write(JSON.stringify(document, null, 2) + '\\n');
  `);
  async function release(version) {
    fs.writeFileSync(path.join(app, DEPENDENCY), 'export default ' + version + ';');
    const archive = path.join(repo, 'host.gz');
    fs.rmSync(archive, { force: true });
    template.pins.host = { commit: host.commit, ...await pack(app, archive) };
    template.profile.version = version;
    template.agent.model = 'changed-default-' + version;
    const bytes = JSON.stringify(template);
    fs.writeFileSync(path.join(repo, 'template.yaml'), bytes);
    const ref = { source, commit: commit(repo), sha256: hash(bytes) };
    const file = path.join(w.work, 'release-' + version, 'offline.bundle');
    fs.mkdirSync(path.dirname(file));
    git(['bundle', 'create', file, 'main'], repo);
    return { file, ref, tree: template.pins.host.tree_sha256 };
  }
  const recipe = JSON.parse(a.files[template.agent.recipe.input]);
  recipe.extensions = { example: { kind: 'strategy', path: 'extensions/example.ts' } };
  shape?.({ template, repo, recipe });
  const input = JSON.stringify(recipe);
  template.agent.recipe.sha256 = hash(input);
  fs.writeFileSync(path.join(repo, template.agent.recipe.input), input);
  fs.mkdirSync(path.join(app, 'extensions'));
  fs.writeFileSync(path.join(app, 'extensions/example.ts'), 'export const ok = true;');
  const first = await release(1);
  // A different seed at B must not move the already initialized pack.
  const seed = path.join(w.work, 'seed'), bundle = path.join(repo, template.state.pack.seed.input);
  fs.writeFileSync(path.join(seed, 'notes/new.md'), 'new seed only');
  template.state.pack.seed.commit = commit(seed);
  git(['bundle', 'create', bundle, 'main'], seed);
  template.state.pack.seed.sha256 = hash(fs.readFileSync(bundle));
  const second = await release(2);
  fs.rmSync(repo, { recursive: true });
  return { first, second, template };
}
