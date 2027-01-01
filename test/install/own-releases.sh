#!/bin/bash
# own-releases.sh <directory> <commit of Kitchen>: this build as <directory>/next, and one with a later Host as <directory>/later.
set -eu
repo=$(pwd -P) out=$1 given=$HOME/kitchen-given name=connectome-agent from=v0.1.0-rc.6
bun install --frozen-lockfile --ignore-scripts && echo node_modules >>.git/info/exclude
git worktree add -q --detach "$given" HEAD; git -C "$given" fetch -q --depth 1 origin "$2"; git -C "$given" checkout -q --detach "$2"; ln -s "$repo/node_modules" "$given/node_modules"; (cd "$given" && bun run build >/dev/null)
git clone -q host "$HOME/host-later"; echo '// The next release.' >>"$HOME/host-later/src/index.ts"; git -C "$HOME/host-later" -c user.name=ci -c user.email=ci@localhost commit -qam next
mkdir "$out" "$out/from"; curl -fsSL "https://github.com/theaspirational/connectome-bundle-memory-agent-template/releases/download/$from/$name-$from-ubuntu-24.04-x86_64.tar.gz" | tar -xzf - -C "$out/from"
for each in "next $repo/host 14" "later $HOME/host-later 15"; do set -- $each; mkdir "$out/$1"
  for platform in macos-arm64 ubuntu-24.04-x86_64; do
    bun "$given/scripts/build-release.mjs" $platform "$out/from/$name" "$out/$1/$platform" --template "$repo/template" --host "$2" --agent-framework "$repo/agent-framework" --context-manager "$repo/context-manager" --okfy "$repo/okfy" --release v0.1.0-rc.7 --profile-step $3
    mv "$out/$1/$platform"/*.tar.gz "$out/$1/"
  done
  sh "$given/scripts/build-installer.sh" v0.1.0-rc.7 "$out/$1" >"$out/$1/install.sh"
done
