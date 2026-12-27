#!/usr/bin/env node
// Restricted linker for first-party, LF tsc ESM output, not a general JS bundler.
// V8 parses and links the original sources without evaluating them. Only the
// small declaration grammar below is lowered, and V8 parses the result again.
import fs from 'node:fs';
import path from 'node:path';
import { isBuiltin } from 'node:module';
import { fileURLToPath } from 'node:url';
import { SourceTextModule, SyntheticModule } from 'node:vm';

const reserved = '__kitchen_link_';
const id = '[A-Za-z_$][\\w$]*';
const specifier = "'([A-Za-z0-9_./:-]+)'";
const imports = new RegExp("^import (" + id + "|\\* as " + id + "|\\{[\\w$\\s,]*\\}) from " + specifier + ";$", 'gmu');
const exports = new RegExp("^export \\{([\\w$\\s,]*)\\}(?: from " + specifier + ")?;$", 'gmu');
const declarations = new RegExp("^export ((?:async )?function\\*?|const|class) (" + id + ")\\b", 'gmu');
const dynamic = /\bimport\s*(?:(?:\/\*[\s\S]*?\*\/|\/\/[^\n\r\u2028\u2029]*[\n\r\u2028\u2029])\s*)*\(/u;

function bindings(list) {
  const result = list.trim().replace(/,$/u, '').split(',').filter(word => word.trim()).map(word => {
    const m = word.trim().match(new RegExp('^(' + id + ')(?:\\s+as\\s+(' + id + '))?$', 'u'));
    if (!m) throw new Error('unsupported binding list');
    return [m[1], m[2] ?? m[1]];
  });
  return result;
}

export async function bundle(root, entry) {
  root = fs.realpathSync(root);
  const modules = new Map(), builtins = new Map();
  const output = [];
  const refuse = (file, detail) => { throw new Error(path.relative(root, file) + ': ' + detail); };
  async function dependency(file, spec, stack) {
    if (spec.startsWith('node:') && isBuiltin(spec)) {
      if (!builtins.has(spec)) {
        const names = Object.keys(await import(spec));
        const mod = new SyntheticModule(names, () => {}, { identifier: spec });
        builtins.set(spec, { mod, names: new Set(names), ref: reserved + 'builtin_' + builtins.size });
      }
      return builtins.get(spec);
    }
    if (!/^\.\.?\/(?:[A-Za-z0-9_$.-]+\/)*[A-Za-z0-9_$.-]+\.js$/u.test(spec))
      return refuse(file, 'only static relative .js and node: imports are supported');
    return visit(path.resolve(path.dirname(file), spec), stack);
  }
  async function visit(file, stack = []) {
    if (!file.startsWith(root + path.sep) || fs.realpathSync(file) !== file) return refuse(file, 'module escapes the compiler output or is a symlink');
    if (stack.includes(file)) return refuse(file, 'cyclic import');
    if (modules.has(file)) return modules.get(file);
    const source = fs.readFileSync(file, 'utf8').replace(/^#![^\n]*\n/u, '');
    if (source.includes('\r') || source.includes(reserved) || dynamic.test(source))
      return refuse(file, 'unsupported line endings, reserved linker name or dynamic import');

    const mod = new SourceTextModule(source, { identifier: file });
    if (stack.length && mod.hasTopLevelAwait()) return refuse(file, 'await is supported only in the entry');
    const record = { mod, names: new Set(), ref: reserved + 'module_' + modules.size };
    modules.set(file, record);
    const requested = new Map();
    const aliases = new Map(), publicNames = new Map();
    const add = (name, expression) => {
      if (publicNames.has(name)) return refuse(file, 'duplicate export');
      publicNames.set(name, expression);
    };

    const statements = [...source.matchAll(imports)].map(m => ({ m, imported: true }))
      .concat([...source.matchAll(exports)].map(m => ({ m, imported: false }))).sort((a, b) => a.m.index - b.m.index);
    // Directives that merely look like ESM inside a template literal or block
    // comment are not rewritable. Each match must be visible to the JS parser.
    let marked = source;
    for (let i = statements.length - 1; i >= 0; i--) {
      const { m } = statements[i];
      marked = marked.slice(0, m.index) + "import 'kitchen:link-marker-" + i + "';\n" + marked.slice(m.index);
    }
    if (statements.length && new SourceTextModule(marked).moduleRequests.filter(r => r.specifier.startsWith('kitchen:link-marker-')).length !== statements.length)
      return refuse(file, 'non-code text resembles an import or export list');
    const expected = [...new Set(statements.map(({ m }) => m[2]).filter(Boolean))];
    const actual = mod.moduleRequests;
    if (actual.length !== expected.length || actual.some((r, i) => r.specifier !== expected[i] || Object.keys(r.attributes).length))
      return refuse(file, 'unsupported import or re-export declaration');
    for (const spec of expected) requested.set(spec, await dependency(file, spec, [...stack, file]));
    mod.linkRequests(actual.map(request => requested.get(request.specifier).mod));
    mod.instantiate();

    const lookup = (dep, name) => {
      if (!dep.names.has(name)) return refuse(file, 'imported binding does not exist');
      return dep.ref + '[' + JSON.stringify(name) + ']';
    };
    for (const { m, imported } of statements) if (imported) {
      const [, clause, spec] = m, dep = requested.get(spec);
      if (clause.startsWith('{')) for (const [name, local] of bindings(clause.slice(1, -1))) aliases.set(local, lookup(dep, name));
      else if (clause.startsWith('* as ')) aliases.set(clause.slice(5), dep.ref);
      else aliases.set(clause, lookup(dep, 'default'));
    }
    // A local export list may forward a binding from the import block;
    // local declarations use the explicit export declaration syntax.
    for (const { m, imported } of statements) if (!imported) {
      for (const [name, as] of bindings(m[1])) {
        if (!m[2] && !aliases.has(name)) return refuse(file, 'export is not an immutable binding');
        add(as, m[2] ? lookup(requested.get(m[2]), name) : name);
      }
    }
    for (const m of source.matchAll(declarations)) add(m[2], m[2]);
    const names = Object.getOwnPropertyNames(mod.namespace);
    if (names.length !== publicNames.size || names.some(name => !publicNames.has(name)))
      return refuse(file, 'unsupported export declaration');

    const body = source.replace(imports, '').replace(exports, '').replace(declarations, '$1 $2');
    record.names = new Set(names);
    const locals = [...aliases].map(([name, expression]) => 'const ' + name + ' = ' + expression + ';');
    const members = [...publicNames].map(([name, expression]) => '[' + JSON.stringify(name) + ']: ' + expression);
    const awaitEntry = mod.hasTopLevelAwait() ? ['await ', 'async '] : ['', ''];
    output.push('\n// ' + path.relative(root, file) + '\nconst ' + record.ref + ' = ' + awaitEntry[0] + '(' + awaitEntry[1] + '() => {\n' +
      locals.join('\n') + '\n' + body + '\nreturn Object.freeze({ __proto__: null, ' + members.join(', ') + ' });\n})();\n');
    return record;
  }
  const top = await visit(path.resolve(root, entry));
  const header = [...builtins].map(([spec, { ref }]) => 'import * as ' + ref + ' from ' + JSON.stringify(spec) + ';');
  const footer = [...top.names].map(name => 'export const ' + name + ' = ' + top.ref + '[' + JSON.stringify(name) + '];');
  // `@bun`: nothing is left to translate, so Bun keeps no translated copy in a cache of its own under the home directory,
  // root's among them. Node takes it for the comment it is.
  const code = ['#!/usr/bin/env node', '// @bun', '// Built by scripts/bundle-esm.mjs. Do not edit.', ...header, ...output, ...footer, ''].join('\n');
  new SourceTextModule(code);
  return code;
}

if (import.meta.main) {
  try {
    const { version } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    const [root = fileURLToPath(new URL('../dist', import.meta.url)), entry = 'cli.js',
      destination = path.join(root, 'kitchen-' + version + '.mjs'), ...extra] = process.argv.slice(2);
    if (extra.length) throw new Error('usage: bundle-esm.mjs [output-directory [entry.js [bundle.mjs]]]');
    const code = await bundle(root, entry);
    fs.writeFileSync(destination, code, { mode: 0o755 });
  } catch (error) {
    process.stderr.write('bundle-esm: ' + error.message + '\n');
    process.exitCode = 1;
  }
}
