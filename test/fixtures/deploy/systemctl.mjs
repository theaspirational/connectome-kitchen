// File-backed service manager. An optional --units directory enables detailed show responses.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
const units = args[0] === '--units' ? args.splice(0, 2)[1] : null;
const root = args.shift(),
  parent = path.dirname(root);
const exists = fs.existsSync,
  read = (file) => fs.readFileSync(file, 'utf8');
const flag = (k) => path.join(parent, k);
const words = ['--user', '--system'].includes(args[0]) ? args.slice(1) : args;
const scope = words === args ? 'user' : args[0].slice(2);
const op = words[0],
  name = words.at(-1),
  key = scope + ':' + name;
const statesFile = flag('unit-states.json');
const states = exists(statesFile) ? JSON.parse(read(statesFile)) : {};
const state = states[key] ?? 'inactive';
const log = (file) => fs.appendFileSync(file, JSON.stringify(args) + '\n');
if (units) {
  const props = words[words.indexOf('-p') + 1];
  if (op === 'show' && props?.includes(',')) {
    log(flag('wrapper-calls'));
    const link = path.join(units, name),
      dir = link + '.d',
      foreign = exists(flag('foreign'));
    const files =
      !foreign && exists(dir)
        ? fs
            .readdirSync(dir)
            .filter((x) => x.endsWith('.conf'))
            .sort()
            .map((x) => path.join(dir, x))
        : [];
    const values = {
      ActiveState: state,
      SubState: state === 'active' ? 'running' : 'dead',
      MainPID: state === 'active' ? '4242' : '0',
      LoadState: foreign || exists(link) ? 'loaded' : 'not-found',
      FragmentPath: foreign ? path.join(parent, 'elsewhere', name) : exists(link) ? link : '',
      DropInPaths: files.join(' '),
      NeedDaemonReload: 'no',
    };
    for (const prop of props.split(',')) {
      if (prop === 'EnvironmentFiles') {
        for (const file of files)
          for (const line of read(file).split('\n'))
            if (line.startsWith('EnvironmentFile='))
              console.log('EnvironmentFiles=' + line.slice(16) + ' (ignore_errors=no)');
      } else console.log(prop + '=' + values[prop]);
    }
    process.exit(0);
  }
  const named = (k) => op === 'restart' && exists(flag(k)) && read(flag(k)) === name;
  if (named('foreign-after-restart-of')) fs.writeFileSync(flag('foreign'), '');
  if (named('fail-restart-of')) process.exitCode = 1;
}
log(exists(root) ? path.join(root, 'systemctl-calls') : flag('preflight-systemctl-calls'));
if (exists(flag('forbid-unit-activation'))) assert.ok(!['enable', 'start', 'restart', 'stop', 'disable'].includes(op));
const track = exists(flag('track-unit-state'));
if (track && ['start', 'restart', 'stop'].includes(op)) {
  states[key] = op === 'stop' ? 'inactive' : 'active';
  fs.writeFileSync(statesFile, JSON.stringify(states));
}
const current = () =>
  exists(path.join(root, 'current')) ? fs.realpathSync(path.join(root, 'current')) : path.join(root, 'current');
const matches = (k) => exists(path.join(root, k)) && read(path.join(root, k)) === current();
if (op === 'is-active') {
  if (key in states || track) {
    if (!words.includes('--quiet')) console.log(state);
    process.exitCode = state === 'active' ? 0 : 3;
  } else if (matches('fail-health')) process.exitCode = 3;
}
if (op === 'show') {
  if (words.includes('ActiveState')) console.log(state);
  else if (!matches('reject-env')) {
    const dir = current(),
      spec = path.join(dir, 'deployment.json');
    const config = exists(spec) ? JSON.parse(read(spec)).config : {};
    const env =
      !('recipe_file' in config) && config.catalog
        ? path.join(root, 'state', path.basename(dir) + '.env')
        : path.join(dir, 'secrets.env');
    console.log(env + ' (ignore_errors=no)');
  }
}
