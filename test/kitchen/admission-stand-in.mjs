// The Host admission CLI stand-in (kitchen fixture). The world's Bun stand-in runs it for
// `--admission-only`, as `<tools> <bun flags...> <app>/<script> --admission-only --json <runtime recipe>`.
//
// It answers in the Host's exact encoding of one admission-only verdict (JSON.stringify(document, null, 2) and a
// newline), as <tools>/admission says: absent or `green` admits; `refuse` refuses (connector-tool-prefix); `refuse-once`
// refuses once, then admits; `admit-once` admits once (a prepare), then refuses (the start's launch check); `hang` never
// answers. It appends what it was given to <tools>/admissions.jsonl: the
// working directory, DATA_DIR, the recipe and script, the environment's names, the paths the secret-file names hold,
// and, for each of those paths, whether the file holds the value <tools>/expected-secrets.json expects for that name
// (`binding_match`). Never a value.
import fs from 'node:fs';
import path from 'node:path';

const [tools, ...argv] = process.argv.slice(2);
const at = argv.indexOf('--admission-only');
const script = argv[at - 1], recipe = argv.at(-1);
const control = path.join(tools, 'admission');
const mode = fs.existsSync(control) ? fs.readFileSync(control, 'utf8').trim() : 'green';
const expected = (() => { try { return JSON.parse(fs.readFileSync(path.join(tools, 'expected-secrets.json'), 'utf8')); } catch { return {}; } })();
const files = Object.fromEntries(Object.entries(process.env).filter(([name]) => /_FILE$|_PATH$/u.test(name) && name !== 'PATH'));
const binding = Object.fromEntries(Object.entries(files).map(([name, file]) => {
  let match = false;
  try { match = Object.hasOwn(expected, name) && fs.readFileSync(file, 'utf8') === expected[name]; } catch { /* no file yet */ }
  return [name, match];
}));
fs.appendFileSync(path.join(tools, 'admissions.jsonl'), JSON.stringify({ cwd: process.cwd(), data_dir: process.env.DATA_DIR, recipe, script,
  flags: argv.slice(0, at - 1), names: Object.keys(process.env).sort(), files, binding_match: binding }) + '\n');
if (mode === 'hang') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120_000);
const refuse = mode === 'refuse' || (mode === 'refuse-once' && (fs.writeFileSync(control, 'green\n'), true));
if (mode === 'admit-once') fs.writeFileSync(control, 'refuse\n');
const document = refuse
  ? { ok: false, checks: [{ name: 'recipe', ok: true, code: 'ok' }, { name: 'host-isolation', ok: false, code: 'connector-tool-prefix' }] }
  : { ok: true, checks: [{ name: 'recipe', ok: true, code: 'ok' }, { name: 'host-isolation', ok: true, code: 'ok', facts: { connectors: 4 } }] };
process.stdout.write(JSON.stringify(document, null, 2) + '\n', () => process.exit(refuse ? 1 : 0));
