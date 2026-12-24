#!/bin/bash
# ci.sh <build|service|connectors|published RELEASE>: the steps of .github/workflows/install.yml on a fresh machine of GitHub's, from the
# root of a checkout with a checkout of telegram-bot-mcpl in ./telegram.
set -eu
releases=$HOME/releases
case $1 in
  build)
    bun install --frozen-lockfile --ignore-scripts && bun run build
    (cd telegram && npm ci --ignore-scripts --no-audit --no-fund && npm run build)
    sh test/install/releases.sh "$releases" a=v0.1.0-rc.3 b=v0.1.0-rc.4 ;;
  service|published)
    if [ "$(uname -s)" = Darwin ]; then
      [ "$1" = service ] || exec bash test/install/published.sh "$2"
      exec bash test/install/service.sh "$releases/a" "$releases/b"
    fi
    # What the README asks for on Ubuntu: directories only root can change (the image lets everyone write in them), Bun
    # and Python, and a systemd user session. The agent comes from the published release.
    sudo setfacl -bk /opt /usr/local /usr/local/bin /usr/local/sbin
    sudo chown root:root /opt /usr/local /usr/local/bin /usr/local/sbin
    sudo chmod 00755 /opt /usr/local /usr/local/bin /usr/local/sbin
    sudo install -m 755 "$(realpath "$(command -v bun)")" /usr/local/bin/bun
    sudo apt-get install -y -q python3.12-venv >/dev/null
    sudo loginctl enable-linger "$(id -un)"
    export XDG_RUNTIME_DIR=/run/user/$(id -u)
    for _ in $(seq 20); do systemctl --user show-environment >/dev/null 2>&1 && break; sleep 1; done
    [ "$1" = service ] || exec bash test/install/published.sh "$2"
    exec bash test/install/service.sh "$releases/b/from/connectome-bundle-memory" "$releases/b" ;;
  connectors)
    [ "$(uname -s)" != Darwin ] || export TMPDIR=/private/tmp # the tests refuse a link above their directories
    (cd telegram && npm rebuild esbuild && node --import tsx --test test/media-store.test.ts test/managed-bots.test.ts test/uploads.test.ts test/typing.test.ts test/decisions.test.ts)
    bun test/install/connectors.mjs telegram/dist/src "$releases/b/release/agent.bundle" ;;
esac
