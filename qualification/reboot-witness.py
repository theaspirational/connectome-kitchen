"""Admin-side history check; run the sealed copy over a separate root SSH connection."""
import json
import os
from pathlib import Path
import subprocess
import sys
import time

OUTPUT = Path('/run/kitchen-qualification-boot.json')
SESSION_START = '8d45620c1a4348dbb17410da57c60c66'


def snapshot(raw, boot, admin_session, sampled_us):
    rows = [json.loads(line) for line in raw.splitlines()]
    if (not admin_session or not rows or
            any(row['_BOOT_ID'] != boot or row['MESSAGE_ID'] != SESSION_START or
                not isinstance(row['USER_ID'], str) or not row['USER_ID'] or
                not isinstance(row['SESSION_ID'], str) or not row['SESSION_ID'] for row in rows) or
            not any(row['SESSION_ID'] == admin_session and int(row['__MONOTONIC_TIMESTAMP']) < sampled_us
                    and row['USER_ID'] not in ('qual', '1000') for row in rows)):
        raise ValueError('no usable current-boot logind history / admin PAM witness')
    return {'boot_id': boot, 'sampled_monotonic_us': sampled_us, 'logind_session_starts': len(rows),
            'qual_session_starts': sum(row['USER_ID'] in ('qual', '1000') for row in rows)}


def main():
    if os.getuid() != 0:
        sys.exit('reboot-witness: run as VM admin (root)')
    boot = Path('/proc/sys/kernel/random/boot_id').read_text().strip().replace('-', '')
    sampled = time.monotonic_ns() // 1000
    journal = '/usr/bin/journalctl'
    try:
        subprocess.run([journal, '--sync'], check=True, timeout=30, capture_output=True)
        p = subprocess.run([journal, '-b', '--no-pager', '--output=json',
                            '--output-fields=MESSAGE_ID,USER_ID,SESSION_ID,_BOOT_ID',
                            '_SYSTEMD_UNIT=systemd-logind.service', '_UID=0', 'MESSAGE_ID=' + SESSION_START],
                           check=True, timeout=30, capture_output=True)
        witness = snapshot(p.stdout, boot, os.environ.get('XDG_SESSION_ID'), sampled)
        # Root-owned and outside the qual account; /run removes it at reboot.
        fd = os.open(OUTPUT, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o644)
        with os.fdopen(fd, 'w') as stream:
            os.fchmod(stream.fileno(), 0o644)
            json.dump(witness, stream)
        if witness['qual_session_starts']:
            sys.exit('reboot-witness: qual already logged in this boot')
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        sys.exit('reboot-witness: could not establish or write the logind history witness')


if __name__ == '__main__':
    main()
