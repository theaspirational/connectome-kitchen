#!/bin/sh
# A whole first installation on a clean Mac with passwordless sudo (a CI runner): build the macOS release from the
# published Linux one, install the prerequisites, install an agent, talk to it through its terminal, look at its memory.
set -eu
here=$(cd "$(dirname "$0")" && pwd -P)
repo=$here/../..
version=${LINUX_RELEASE:-v0.1.0-rc.3}
work=$HOME/macos-e2e
mkdir "$work" && cd "$work"
name=connectome-bundle-memory-$version-ubuntu-24.04-x86_64.tar.gz
curl -fsSLO "https://github.com/theaspirational/connectome-bundle-memory-agent-template/releases/download/$version/$name"
shasum -a 256 "$name"
mkdir linux && tar -xzf "$name" -C linux
bun "$repo/scripts/macos/build-release.mjs" linux/connectome-bundle-memory "$work/mac"
m=$work/mac/connectome-bundle-memory
cat "$m/RELEASE.json"
drive() { python3 -I "$repo/test/kitchen/pty-drive.py" "$@"; }
strip() { sed 's/\x1b\[[0-9;?]*[a-zA-Z]//g' "$1" | tr '\r' '\n' | grep -v '^ *$' | tail -"${2:-60}"; }

echo "== prerequisites"
drive prereq.log 300 'Install the missing prerequisites?' 1 -- sudo sh "$m/install-prerequisites.sh" || { strip prereq.log; exit 1; }
strip prereq.log 25
ls -la /opt/connectome /opt/connectome/bin
echo "== bootstrap"
sh "$m/kitchen-bootstrap.sh" "$HOME/.local/share/connectome"
k=$HOME/.local/bin/kitchen
d=$HOME/bundle-memory/agent.yaml
# The interview exactly as a person sees it: every question at a terminal, nothing prepared.
screen() { strip "$1" 400 | grep -v 'kitchen install: [a-z]*$' | uniq | cut -c1-220; }
echo "== install up to the shared packages"
drive first.log 240 'Trust this pinned template' y 'Agent model' 1 'Agent name' e2e 'Name for the memory' Test 'Email for' test@users.noreply.example \
  'Reasoning effort' '' 'Maximum context' '' 'Model binding' 2 CODEX_GATE_TOKEN placeholder-not-a-real-token CODEX_BASE_URL http://localhost:8765/codex -- \
  "$k" install --from bundle:main --commit "$(cat "$m/COMMIT")" --bundle "$m/agent.bundle" --dir "$HOME/bundle-memory" && { echo 'expected a pause for the packages'; exit 1; }
screen first.log
admin=$(bun -e 'const f=o=>o&&typeof o=="object"?(o.admin_command??Object.values(o).map(f).find(Boolean)):undefined;const c=f(JSON.parse(require("fs").readFileSync("first.log","utf8").split("\n").findLast(l=>l.startsWith("{"))));if(!c)process.exit(1);console.log(c)')
echo "== shared packages"
sh -c "$admin"
echo "== resume"
drive second.log 300 'Trust this pinned template' y 'Agent model' '' 'Agent name' '' 'Name for the memory' '' 'Email for' '' 'Reasoning effort' '' 'Maximum context' '' -- \
  "$k" install --decl "$d" --bundle "$m/agent.bundle" || { screen second.log; exit 1; }
screen second.log | tail -12
"$k" verify --decl "$d" --human > verify.json || { cat verify.json; exit 1; }
echo "== chat"
bun "$here/mock-gate.mjs" "$work/gate.log" 8765 & gate=$!
drive chat.log 60 idle 'hello from macOS' MOCK-REPLY-OK /quit -- sh -c 'stty rows 34 cols 110; exec "$0" "$@"' "$k" chat --decl "$d" || echo "chat exited with $?"
kill "$gate"
strip chat.log 40 | cut -c1-600
cat gate.log || true
grep -q MOCK-REPLY-OK chat.log
pack=$HOME/.local/share/connectome-state/e2e/pack
git -C "$pack" log --oneline
ls "$pack" "$pack/core" "$pack/notes"
