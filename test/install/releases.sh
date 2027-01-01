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
echo node_modules >>"$repo/.git/info/exclude"
kitchen() { git -C "$repo" fetch -q --depth 1 origin "$2"; git -C "$repo" worktree add -q --detach "$1" "$2"; ln -s "$repo/node_modules" "$1/node_modules"; (cd "$1" && bun run build >/dev/null); }
kitchen "$HOME/kitchen-given" b4bc3427a052eae248c8e3245c674a771627ea3d
# The tenth build of rc.7, without the question about the memory: an agent of it is updated.
# The twelfth, as it was given out.
kitchen "$HOME/kitchen-twelfth" 1cc450b92c22ab7515c20d8e7065450802f2bf27
for pair in "template connectome-bundle-memory-agent-template b37053f11ae037215214d06d89e31ed26cf82265" "host connectome-host 130ecec381f252ce9e49cf9943b56fe235e5e325"; do set -- "$@"; what=${pair%% *} rest=${pair#* }; git clone -q "https://github.com/theaspirational/${rest% *}.git" "$HOME/$what-twelfth"; git -C "$HOME/$what-twelfth" checkout -q "${rest#* }"; done
kitchen "$HOME/kitchen-before" 2cc3341356ac688783d1a00a5efd64d43a0c6b6e
git clone -q https://github.com/theaspirational/connectome-bundle-memory-agent-template.git "$HOME/template-before"; git -C "$HOME/template-before" checkout -q 03a983b978de7fcbcfcee9a9109150e6eee810e3
for each in "$@"; do
  name=${each%%=*} from=${each#*=} given=$HOME/kitchen-given template=$repo/template host=$repo/host level=14
  [ "$name" != before ] || { given=$HOME/kitchen-before template=$HOME/template-before level=11; }
  [ "$name" != twelfth ] || { given=$HOME/kitchen-twelfth template=$HOME/template-twelfth host=$HOME/host-twelfth level=13; }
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
      --template "$template" --host "$host" --agent-framework "$repo/agent-framework" \
      --context-manager "$repo/context-manager" --okfy "$repo/okfy" \
      --release v0.1.0-rc.7 --profile-step $level
    mv "$out/$name/$platform"/*.tar.gz "$out/$name/"
  done
  mv "$out/$name/$here/connectome-agent" "$out/$name/release"
  cat "$out/$name/release/RELEASE.json" # its tree digests are to be those of a release made elsewhere
  sh "$given/scripts/build-installer.sh" v0.1.0-rc.7 "$out/$name" >"$out/$name/install.sh"
  if command -v sha256sum >/dev/null; then (cd "$out/$name" && sha256sum ./*.tar.gz install.sh); else (cd "$out/$name" && shasum -a 256 ./*.tar.gz install.sh); fi
done
# The build that was rehearsed on Ubuntu, byte for byte where the machine packs alike.
cd "$out/next"; for sum in 3040749a386d655e5bf1de97d5ad81052f790c21b0b697797e9f186b3a4c6c80:macos-arm64 d046987c487ae560126d27f76a03da212a436643f6722c025feb32f93c90807f:ubuntu-24.04-x86_64; do
  if [ "$(python3 -c 'import hashlib,sys;print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest())' connectome-agent-v0.1.0-rc.7-${sum#*:}.tar.gz)" = "${sum%%:*}" ]; then echo "the same archive: ${sum#*:}"; else echo "NOT the same archive: ${sum#*:}"; fi
done
