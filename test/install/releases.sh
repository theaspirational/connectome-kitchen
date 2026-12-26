#!/bin/sh
# releases.sh <directory> <name>=<published release>...: releases of the agent as <directory>/<name>/ with the archives,
# install.sh, and this system's archive unpacked as release/. `published=v0.1.0-rc.5` is that release as it was published.
# Any other name is this checkout's release of that name, for both systems, made from the published one. A built checkout
# of telegram-bot-mcpl is expected at ./telegram, checkouts of connectome-host, agent-framework, context-manager and okfy
# at ./host, ./agent-framework, ./context-manager and ./okfy, and one of the template's repository at ./template.
set -eu
repo=$(cd "$(dirname "$0")/../.." && pwd -P)
out=$1; shift
[ "$(uname -s)" = Darwin ] && here=macos-arm64 || here=ubuntu-24.04-x86_64
mkdir "$out"
for each in "$@"; do
  name=${each%%=*} from=${each#*=}
  mkdir "$out/$name"
  case $from in v0.1.0-rc.[3-5]) program=connectome-bundle-memory ;; *) program=connectome-agent ;; esac
  url=https://github.com/theaspirational/connectome-bundle-memory-agent-template/releases/download/$from
  if [ "$name" = published ]; then
    curl -fsSL -o "$out/$name/install.sh" "$url/install.sh"
    curl -fsSL -o "$out/$name/$program-$from-$here.tar.gz" "$url/$program-$from-$here.tar.gz"
    mkdir "$out/$name/unpacked"; tar -xzf "$out/$name/$program-$from-$here.tar.gz" -C "$out/$name/unpacked"
    mv "$out/$name/unpacked/$program" "$out/$name/release"
    continue
  fi
  mkdir "$out/$name/from"
  curl -fsSL "$url/$program-$from-ubuntu-24.04-x86_64.tar.gz" | tar -xzf - -C "$out/$name/from"
  for platform in macos-arm64 ubuntu-24.04-x86_64; do
    bun "$repo/scripts/build-release.mjs" $platform "$out/$name/from/$program" "$out/$name/$platform" \
      --template "$repo/template" --host "$repo/host" --agent-framework "$repo/agent-framework" \
      --context-manager "$repo/context-manager" --okfy "$repo/okfy" \
      --telegram "$repo/telegram" --release "$name"
    mv "$out/$name/$platform"/*.tar.gz "$out/$name/"
  done
  mv "$out/$name/$here/connectome-agent" "$out/$name/release"
  cat "$out/$name/release/RELEASE.json" # its tree digests are to be those of a release made elsewhere
  sh "$repo/scripts/build-installer.sh" "$name" "$out/$name" >"$out/$name/install.sh"
  if command -v sha256sum >/dev/null; then (cd "$out/$name" && sha256sum ./*.tar.gz install.sh); else (cd "$out/$name" && shasum -a 256 ./*.tar.gz install.sh); fi
done
