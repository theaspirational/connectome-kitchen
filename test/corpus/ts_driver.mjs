#!/usr/bin/env node
// Test driver for Kitchen deployments with simulated ownership and a stand-in cook.
import fs from 'node:fs';
import * as deploy from '../../dist/deploy.js';
import { ADAPTER_CONTRACT } from '../../dist/cook.js';
import { adapter_command, dispatch } from '../../dist/engine.js';
import { realHost } from '../../dist/io/host.js';
import * as pathio from '../../dist/pylike/pathio.js';
import * as pathlib from '../../dist/pylike/pathlib.js';
import { canonical, dict } from '../../dist/pylike/pydump.js';
import { loads } from '../../dist/pylike/pyjson.js';

const [jobFile, outFile] = process.argv.slice(2);
if (!jobFile || !outFile) { process.stderr.write('usage: ts_driver.mjs <job.json> <outcome.json>\n'); process.exit(2); }
const job = loads(fs.readFileSync(jobFile));
const sandbox = job.get('sandbox'), account = job.get('account');

/** `host_model` of corpus.py: every lstat reaches a real file; what is changed is who owns it. */
function hostModel() {
  const above = new Set(pathio.parents(sandbox));
  const asRoot = job.get('root_owned').map(name => sandbox + '/' + name);
  return {
    ...realHost,
    lstat(path) {
      const info = realHost.lstat(path);
      if (above.has(path)) return { mode: fs.constants.S_IFDIR | 0o755, uid: 0, gid: 0 };
      if (path === sandbox || path === sandbox + '/home' || asRoot.some(top => path === top || pathlib.isRelativeTo(path, top))) return { mode: info.mode, uid: 0, gid: 0 };
      return info;
    },
    home: uid => (uid === process.geteuid() ? sandbox + '/home/' + account : realHost.home(uid)),
  };
}
const host = hostModel();
const seam = job.get('seam');
const started = [];
const throughSeam = (argv, options = {}) => {
  if (options.adapter) started.push(argv.slice(0, 2));
  return deploy.run(options.adapter ? [process.execPath, seam, ...argv.slice(2)] : argv, options);
};
const unexpected = error => { if (process.env.KITCHEN_CORPUS_TRACE) process.stderr.write(String(error?.stack ?? error) + '\n'); };

let outcome;
if (job.get('op') === 'dispatch') {
  const data = dict({ contract: 'connectome.kitchen/v1', command: job.get('command'), request: job.get('request') });
  const [receipt, status] = dispatch(data, job.get('secrets'), { host, run: throughSeam, unexpected });
  outcome = dict({ status: loads(String(status)), core: receipt.get('core') });
  // The first two words of each adapter command the engine asked for, before the seam took the adapter's place.
  if (job.get('tell_adapter') === true) outcome.set('adapter_started', started);
} else if (job.get('op') === 'where') {
  // What this engine names its adapter in a build's identity, and the two words it starts it with: this Node, this install.
  outcome = dict({ contract: ADAPTER_CONTRACT, adapter: adapter_command() });
} else if (job.get('op') === 'role_apply') {
  const role = job.get('role');
  const deployment = new deploy.Deployment({
    root: role.get('root'), unit_dir: role.get('unit_dir'), config: role.get('effective'), versions: role.get('versions'),
    cook_command: role.get('cook_command'), systemctl: role.get('systemctl'), base: role.get('base'),
    operator_files: job.get('files'), host, run: throughSeam,
  });
  deployment.validate_paths();
  deployment.preflight_activation();
  deploy.make_directory(deployment.root);
  outcome = dict({request_id: deployment.request_id, prepare: deployment.prepare(), activate: deployment.activate(job.get('secrets'))});
} else throw new Error('unknown op');
fs.writeFileSync(outFile, canonical(outcome) + '\n');
