import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const start = '8d45620c1a4348dbb17410da57c60c66';
export function snapshot(raw, boot, session, sampled) {
  const rows = raw
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s));
  const qual = (r) => ['qual', '1000'].includes(r.USER_ID);
  if (
    !session ||
    rows.some(
      (r) =>
        r._BOOT_ID !== boot ||
        r.MESSAGE_ID !== start ||
        !['USER_ID', 'SESSION_ID'].every((k) => typeof r[k] === 'string' && r[k]),
    ) ||
    !rows.some(
      (r) =>
        r.SESSION_ID === session &&
        /^\d+$/.test(r.__MONOTONIC_TIMESTAMP) &&
        Number(r.__MONOTONIC_TIMESTAMP) < sampled &&
        !qual(r),
    )
  )
    throw Error('missing PAM witness');
  return {
    boot_id: boot,
    sampled_monotonic_us: sampled,
    logind_session_starts: rows.length,
    qual_session_starts: rows.filter(qual).length,
  };
}
if (import.meta.main) {
  try {
    if (process.getuid() !== 0) throw Error();
    const boot = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim().replaceAll('-', '');
    const sampled = Number(process.hrtime.bigint() / 1000n);
    const journal = (...args) =>
      execFileSync('/usr/bin/journalctl', args, {
        timeout: 30000,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    journal('--sync');
    const raw = journal(
      '-b',
      '--no-pager',
      '--output=json',
      '--output-fields=MESSAGE_ID,USER_ID,SESSION_ID,_BOOT_ID',
      '_SYSTEMD_UNIT=systemd-logind.service',
      '_UID=0',
      'MESSAGE_ID=' + start,
    );
    const result = snapshot(raw, boot, process.env.XDG_SESSION_ID, sampled);
    const fd = fs.openSync('/run/kitchen-qualification-boot.json', 'wx', 0o644);
    try {
      fs.fchmodSync(fd, 0o644);
      fs.writeFileSync(fd, JSON.stringify(result));
    } finally {
      fs.closeSync(fd);
    }
    if (result.qual_session_starts) throw Error();
  } catch {
    console.error('reboot-witness: could not establish a pre-login logind history witness');
    process.exitCode = 1;
  }
}
