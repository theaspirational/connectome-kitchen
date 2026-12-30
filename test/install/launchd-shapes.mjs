/** macOS: what ps(1) says of a job's process from launchd's first moment on, read by several readers at once on a busy machine. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { loginDomain, nameProgram, named, plistText, programArguments, startingBy } from '../../dist/io/launchd.js';
const work = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'shapes-')), launcher = path.join(work, 'launch'), label = 'connectome-shapes-test';
fs.writeFileSync(launcher, '#!/bin/sh\n[ "$1" = check ] && exec sleep 0.1\nexec sleep 9\n', { mode: 0o755 });
const reader = path.join(work, 'reader');
fs.writeFileSync(reader, '#!/bin/sh\nwhile [ ! -e ' + work + '/end ]; do p=$(/bin/launchctl print ' + loginDomain() + '/' + label + ' 2>/dev/null | sed -n "s/^\tpid = //p"); [ -n "$p" ] || continue; i=0; while [ $i -lt 40 ]; do i=$((i+1)); printf "@@%s@@" "$(/bin/ps -ww -o command= -p $p)"; done; done\n', { mode: 0o755 });
const unit = { launcher, args: ['--headless'], seconds: 20 }, plist = path.join(work, label + '.plist'), target = loginDomain() + '/' + label;
const run = (...words) => spawnSync(words[0], words.slice(1), { encoding: 'utf8' }), wait = ms => new Promise(done => setTimeout(done, ms));
let out = ''; const readers = [1, 2, 3, 4, 5].map(() => { const each = spawn(reader); each.stdout.on('data', data => { out += data; }); return each; });
const strange = new Map(); let reads = 0;
for (const [form, program] of [['named', undefined], ['env', '/usr/bin/env']]) {
  if (!program) nameProgram(named(unit));
  fs.writeFileSync(plist, plistText(label, programArguments(unit, path.join(work, 'log'), program), null), { mode: 0o644 });
  for (let round = 0; round < 150; round++) {
    run('/bin/launchctl', 'bootstrap', loginDomain(), plist); await wait(500); run('/bin/launchctl', 'bootout', target);
    while (run('/bin/launchctl', 'print', target).status === 0) await wait(20);
    for (const line of out.split('@@').filter(Boolean)) {
      reads++;
      if (startingBy(line) || line.includes(launcher + ' run') || /^sleep 9/u.test(line)) continue;
      const key = form + ' ' + JSON.stringify(line.slice(0, 140)); strange.set(key, (strange.get(key) ?? 0) + 1);
    }
    out = '';
  }
}
fs.writeFileSync(work + '/end', ''); await Promise.all(readers.map(each => new Promise(done => each.on('close', done))));
console.log(reads + ' reads, not recognised:', Object.fromEntries(strange));
