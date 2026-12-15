import fs from 'node:fs';
import path from 'node:path';
import { git, sha256, splitTemplate } from './world.mjs';

export const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
export const load = file => JSON.parse(fs.readFileSync(file, 'utf8'));
export const mkdir = file => fs.mkdirSync(file, { mode: 0o700, recursive: true });
export const object = (dir, { sha256, input }) => path.join(dir, 'objects', sha256, path.basename(input));
export const pin = (input, content) => ({ input, sha256: sha256(content) });
export const fromDir = (dir, content) => {
  for (const [name, bytes] of Object.entries(content)) {
    const out = path.join(dir, name);
    mkdir(path.dirname(out));
    fs.writeFileSync(out, bytes);
  }
};
export function commit(repo) {
  git(['add', '--all'], repo);
  git(['commit', '-qm', 'fixture snapshot'], repo);
  return git(['rev-parse', 'HEAD'], repo);
}
export function repo(dir, files, objectFormat) {
  mkdir(dir);
  git(['init', '-q', '--initial-branch=main', ...(objectFormat ? ['--object-format=' + objectFormat] : [])], dir);
  fs.chmodSync(path.join(dir, '.git'), 0o700);
  fromDir(dir, files);
  return commit(dir);
}
export function pins(decl) {
  return [decl.pins.bun, decl.pins.cook, ...(decl.pins.host.git ? [] : [decl.pins.host]), ...Object.values(decl.pins.packages), decl.agent.recipe,
    ...Object.values(decl.state ?? {}).flatMap(entry => entry.kind === 'git' ? [entry.seed] : []), ...(decl.plugin ? [decl.plugin] : []),
    ...Object.values(decl.agent.model_bindings ?? {}).flatMap(route => [route.recipe, route.plugin].filter(Boolean))];
}
export function templateRepository(w, change = () => {}, objectFormat) {
  const fixture = splitTemplate(w);
  change(fixture.template);
  const files = Object.fromEntries(pins(fixture.template).map(p => [p.input, fs.readFileSync(object(w.inputs, p))]));
  const directory = path.join(w.work, 'template-source');
  const bytes = Buffer.from(JSON.stringify(fixture.template, null, 2) + '\n');
  const ref = { source: directory, commit: repo(directory, { ...files, 'template.yaml': bytes }, objectFormat), sha256: sha256(bytes) };
  write(w.decl, { ...fixture.instance, extends: ref });
  fs.rmSync(w.inputs, { recursive: true });
  return { ...fixture, files, directory, ref, bytes };
}
