#!/bin/bash
# ci.sh <build|service|fresh|connectors>: the steps of .github/workflows/install.yml on a fresh machine of GitHub's, from the
# root of a checkout with telegram-bot-mcpl in ./telegram and the template's repository in ./template.
set -eu
releases=$HOME/releases
case $1 in
  build)
    bun install --frozen-lockfile --ignore-scripts && bun run build
    (cd telegram && npm ci --ignore-scripts --no-audit --no-fund && npm run build)
    sh test/install/releases.sh "$releases" published=v0.1.0-rc.5 before=v0.1.0-rc.6 twelfth=v0.1.0-rc.6 next=v0.1.0-rc.6 ;;
  service|fresh|web|before|twelfth|kinds)
    test=(bash test/install/service.sh "$releases/published" "$releases/next")
    [ "$1" = service ] || test=(bash test/install/fresh.sh "$releases/next")
    [ "$1" != web ] || test=(bash test/install/web.sh "$releases/next")
    [ "$1" != before ] || test=(bash test/install/before.sh "$releases/before" "$releases/next")
    [ "$1" != twelfth ] || test=(bash test/install/before.sh "$releases/twelfth" "$releases/next")
    [ "$1" != kinds ] || test=(bash test/install/kinds.sh "$releases/next")
    [ "$(uname -s)" != Darwin ] || exec "${test[@]}"
    # What a plain Ubuntu has and the image does not: directories that only root can change (the image lets everyone write
    # in them), and a systemd user session.
    sudo setfacl -bk /opt /usr/local /usr/local/bin /usr/local/sbin
    sudo chown root:root /opt /usr/local /usr/local/bin /usr/local/sbin
    sudo chmod 00755 /opt /usr/local /usr/local/bin /usr/local/sbin
    # v0.1.0-rc.5 is on a machine that has Bun and Python's venv already; the new release brings them itself.
    [ "$1" = fresh ] || { sudo install -m 755 "$(realpath "$(command -v bun)")" /usr/local/bin/bun; sudo apt-get install -y -q python3.12-venv >/dev/null; }
    sudo loginctl enable-linger "$(id -un)"
    export XDG_RUNTIME_DIR=/run/user/$(id -u)
    for _ in $(seq 20); do systemctl --user show-environment >/dev/null 2>&1 && break; sleep 1; done
    exec "${test[@]}" ;;
  connectors)
    [ "$(uname -s)" != Darwin ] || export TMPDIR=/private/tmp # the tests refuse a link above their directories
    (cd telegram && npm rebuild esbuild && node --import tsx --test test/media-store.test.ts test/managed-bots.test.ts test/uploads.test.ts test/typing.test.ts test/decisions.test.ts)
    [ "$(uname -s)" != Darwin ] || { bun test/install/launchd-start.mjs; bun test/install/backup-schedule.mjs; }
    bun test/install/connectors.mjs telegram/dist/src "$releases/next/release/agent.bundle" ;;
esac
