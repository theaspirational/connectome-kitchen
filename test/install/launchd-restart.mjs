/** macOS: Kitchen's own restart of a unit, from every state the job can be in, many times. bun test/install/launchd-restart.mjs [rounds] */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { launchd, loginDomain, unitDirectory } from '../../dist/io/launchd.js';
import { unitText } from '../../dist/stable-launch.js';

const rounds = Number(process.argv[2] ?? 60), work = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'restart-'));
const launcher = path.join(work, 'launch'), refuse = path.join(work, 'refuse'), calls = path.join(work, 'calls'), wrapper = path.join(work, 'launchctl');
fs.writeFileSync(launcher, '#!/bin/sh\nif [ "$1" = check ]; then [ -e ' + refuse + ' ] && exit 78; sleep 0.3; exit 0; fi\nexec sleep 600\n', { mode: 0o755 });
fs.writeFileSync(wrapper, '#!/bin/sh\nout=$(/bin/launchctl "$@" 2>' + work + '/err); s=$?\n{ echo "--- $* -> $s"; cat ' + work + '/err; printf "%s\\n" "$out" | grep -E "^\t(state|pid|runs|last exit code|last terminating signal) =|^[^\t{}]"; } >>' + calls + '\ncat ' + work + '/err >&2\nprintf "%s\\n" "$out"\nexit $s\n', { mode: 0o755 });
const unit = 'connectome-restart-test.service', file = path.join(unitDirectory(), unit), link = path.join(unitDirectory(), 'default.target.wants', unit), target = loginDomain() + '/connectome-restart-test';
fs.mkdirSync(path.dirname(link), { recursive: true });
fs.writeFileSync(file, unitText(launcher, ['--headless'])); fs.rmSync(link, { force: true }); fs.symlinkSync(file, link);
const kitchen = (...words) => launchd(wrapper, ['--user', ...words, unit], unit), ps = pid => spawnSync('/bin/ps', ['-ww', '-o', 'pid=,ppid=,stat=,command=', '-p', pid], { encoding: 'utf8' });
const real = (...words) => spawnSync('/bin/launchctl', words, { encoding: 'utf8' }), wait = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const plist = path.join(os.homedir(), 'Library/LaunchAgents/connectome-restart-test.plist');
console.log('daemon-reload', kitchen('daemon-reload'));
const from = {
  unloaded: () => { kitchen('stop'); },
  refused: () => { kitchen('stop'); fs.writeFileSync(refuse, ''); real('bootstrap', loginDomain(), plist); wait(1200); fs.rmSync(refuse); },
  running: () => { if (kitchen('is-active', '--quiet')) kitchen('restart'); },
};
let wrong = 0;
for (const [state, prepare] of Object.entries(from)) {
  let bad = 0;
  for (let round = 0; round < rounds; round++) {
    prepare(); fs.writeFileSync(calls, '');
    const began = performance.now(), status = kitchen('restart'), took = Math.round(performance.now() - began);
    const pid = /^\tpid = (\d+)$/mu.exec(real('print', target).stdout)?.[1], line = pid ? ps(pid) : null, active = kitchen('is-active', '--quiet');
    if (status !== 0 || active !== 0) {
      bad++; wrong++;
      if (bad <= 4) console.log('== ' + state + ' round ' + round + ': restart ' + status + ' in ' + took + ' ms, is-active ' + active + ', ps ' + JSON.stringify(line && [line.status, line.stdout.slice(0, 160), line.stderr]) + '\n' + fs.readFileSync(calls, 'utf8').slice(-2500));
    }
  }
  console.log(state + ': ' + bad + ' of ' + rounds + ' wrong');
}
kitchen('stop'); for (const each of [file, link, plist]) fs.rmSync(each, { force: true });
process.exit(wrong ? 1 : 0);
