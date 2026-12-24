#!/bin/sh
# releases.sh <directory> <name>=<published Linux release>...: this checkout's release <name> for both systems, made from
# each published one, as <directory>/<name>/ with the two archives, install.sh, and this system's archive unpacked as
# release/. A built checkout of telegram-bot-mcpl is expected at ./telegram.
set -eu
repo=$(cd "$(dirname "$0")/../.." && pwd -P)
out=$1; shift
[ "$(uname -s)" = Darwin ] && here=macos-arm64 || here=ubuntu-24.04-x86_64
mkdir "$out"
for each in "$@"; do
  name=${each%%=*} from=${each#*=}
  mkdir "$out/$name" "$out/$name/from"
  curl -fsSL "https://github.com/theaspirational/connectome-bundle-memory-agent-template/releases/download/$from/connectome-bundle-memory-$from-ubuntu-24.04-x86_64.tar.gz" | tar -xzf - -C "$out/$name/from"
  for platform in macos-arm64 ubuntu-24.04-x86_64; do
    bun "$repo/scripts/build-release.mjs" $platform "$out/$name/from/connectome-bundle-memory" "$out/$name/$platform" --telegram "$repo/telegram" --release "$name"
    mv "$out/$name/$platform"/*.tar.gz "$out/$name/"
  done
  mv "$out/$name/$here/connectome-bundle-memory" "$out/$name/release"
  cat "$out/$name/release/RELEASE.json" # its tree digests are to be those of a release made elsewhere
  sh "$repo/scripts/build-installer.sh" "$name" "$out/$name" >"$out/$name/install.sh"
done
