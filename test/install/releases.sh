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
# The archives name the commit of Kitchen that made them: the one given out, not this branch's.
given=$HOME/kitchen-given; git -C "$repo" fetch -q --depth 1 origin 48dfcb49ccf651a04237e1f3453ddd24c8e5d99a; git -C "$repo" worktree add -q --detach "$given" 48dfcb49ccf651a04237e1f3453ddd24c8e5d99a
ln -s "$repo/node_modules" "$given/node_modules"; echo node_modules >>"$repo/.git/info/exclude"; (cd "$given" && bun run build >/dev/null)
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
    bun "$given/scripts/build-release.mjs" $platform "$out/$name/from/$program" "$out/$name/$platform" \
      --template "$repo/template" --host "$repo/host" --agent-framework "$repo/agent-framework" \
      --context-manager "$repo/context-manager" --okfy "$repo/okfy" \
      --release v0.1.0-rc.7 --profile-step 10
    mv "$out/$name/$platform"/*.tar.gz "$out/$name/"
  done
  mv "$out/$name/$here/connectome-agent" "$out/$name/release"
  cat "$out/$name/release/RELEASE.json" # its tree digests are to be those of a release made elsewhere
  sh "$given/scripts/build-installer.sh" v0.1.0-rc.7 "$out/$name" >"$out/$name/install.sh"
  if command -v sha256sum >/dev/null; then (cd "$out/$name" && sha256sum ./*.tar.gz install.sh); else (cd "$out/$name" && shasum -a 256 ./*.tar.gz install.sh); fi
done
# The build that was given out, byte for byte: what is tested here is that one.
cd "$out/next"; for sum in dfb80fdf7b4c68ed78af17b396cc67e88fe5e4477d9acc5fefae7ea7c3ed268a:macos-arm64 2bec5e70bc9f27b9de2a9a42b3e6a15168b73a7f4e47a1e706ad938ca83fae66:ubuntu-24.04-x86_64; do
  if [ "$(python3 -c 'import hashlib,sys;print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest())' connectome-agent-v0.1.0-rc.7-${sum#*:}.tar.gz)" = "${sum%%:*}" ]; then echo "the same archive: ${sum#*:}"; else echo "NOT the same archive: ${sum#*:}"; fi
done
