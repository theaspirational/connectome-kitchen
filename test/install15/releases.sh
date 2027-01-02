#!/bin/bash
# releases.sh <out>: three rehearsal builds of both platforms, a folder each: next, next2 (a later Host) and bad (a Host that does
# not come up). From the root of a checkout, with the checkouts that install14.yml makes beside it.
set -eu -o pipefail
repo=$(pwd -P) out=$1 from=v0.1.0-rc.6; mkdir -p "$out" ../from
curl -fsSL "https://github.com/theaspirational/connectome-bundle-memory-agent-template/releases/download/$from/connectome-agent-$from-ubuntu-24.04-x86_64.tar.gz" | tar -xzf - -C ../from
(cd telegram && npm ci --ignore-scripts --no-audit --no-fund >/dev/null && npm run build >/dev/null)
one() { # <folder> <host's checkout> <host build> <platform>
  bun scripts/build-release.mjs $4 ../from/connectome-agent "../work/$1/$4" --release v0.1.0-rc.7 --profile-step 19 --host-build $3 --template "$repo/template" --host "$2" \
    --agent-framework "$repo/agent-framework" --context-manager "$repo/context-manager" --okfy "$repo/okfy" --telegram "$repo/telegram"; }
mkdir -p ../work
for each in "next $repo/host 18" "next2 $repo/host 19" "bad $repo/host-bad 20"; do set -- $each; mkdir -p "../work/$1" "$out/$1"
  one $1 $2 $3 ubuntu-24.04-x86_64 & first=$!; one $1 $2 $3 macos-arm64; wait $first
  mv "../work/$1"/*/*.tar.gz "$out/$1/"; sh scripts/build-installer.sh v0.1.0-rc.7 "$out/$1" >"$out/$1/install.sh"; done
# b17: the build before, by its own scripts, whose agents began with DNA
mkdir -p "$out/b17" ../work/b17; cd "$repo/then"; before() { bun scripts/build-release.mjs $1 "$repo/../from/connectome-agent" "$repo/../work/b17/$1" --release v0.1.0-rc.7 --profile-step 18 --host-build 17 --template "$repo/then-template" --host "$repo/then-host" --agent-framework "$repo/agent-framework" --context-manager "$repo/context-manager" --okfy "$repo/okfy" --telegram "$repo/telegram"; }
before ubuntu-24.04-x86_64; before macos-arm64; mv "$repo/../work/b17"/*/*.tar.gz "$out/b17/"; sh scripts/build-installer.sh v0.1.0-rc.7 "$out/b17" >"$out/b17/install.sh"; cd "$repo"
ls -la "$out"/*
