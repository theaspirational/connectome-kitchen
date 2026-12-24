#!/bin/bash
# published.sh <release>: the command of the release's README, as published, on a clean machine with passwordless sudo:
# the agent runs as a service, answers in chat and is removed. Nothing here comes from this checkout but the stand-in model.
set -eu -o pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd -P)
work=$HOME/published-test; mkdir "$work"; cd "$work"
curl -fsSL "https://raw.githubusercontent.com/theaspirational/connectome-bundle-memory-agent-template/$1/README.md" >README.md
command=$(grep -m1 '^sh -c "\$(curl ' README.md); echo "README: $command"
case $command in *"/releases/download/$1/install.sh)\"") ;; *) echo 'the README names another release'; exit 1 ;; esac
strip() { sed 's/\x1b\[[0-9;?]*[a-zA-Z]//g' "$1" | tr '\r' '\n' | grep -v '^ *$' | uniq | cut -c1-240 | tail -"${2:-60}"; }
drive() { file=$1; python3 -I "$repo/test/kitchen/pty-drive.py" "$@" || { s=$?; strip "$file" 80; return $s; }; }
bun "$repo/test/install/mock-gate.mjs" "$work/gate.log" 8765 & gate=$!; trap 'kill $gate' EXIT
missing=(); [ "$(uname -s)" != Darwin ] || missing=('Install the missing prerequisites?' 1)
drive install.log 280 'Continue?' y ${missing[@]+"${missing[@]}"} 'Trust this pinned template' y 'Agent model' 1 'Agent name' first 'Name for the memory' Test \
  'Email for' test@users.noreply.example 'Reasoning effort' '' 'Maximum context' '' 'Shell access' '' 'nable telegram?' '' 'Model binding' 2 \
  CODEX_GATE_TOKEN placeholder-not-a-real-token CODEX_BASE_URL http://localhost:8765/codex 'Private repository' '' 'Open chat now?' n -- sh -c "$command"
strip install.log 200 | grep -E '^Bundle Memory|SHA-256|started|Template commit'
decl=$HOME/bundle-memory/agent.yaml k=$HOME/.local/bin/kitchen
for _ in $(seq 60); do "$k" verify --decl "$decl" --local >/dev/null 2>&1 && break; sleep 1; done
drive chat.log 90 idle 'hello from the published release' MOCK-REPLY-OK /detach -- sh -c 'stty rows 34 cols 150; exec "$0" "$@"' "$k" chat --decl "$decl"
grep -q MOCK-REPLY-OK chat.log && echo 'chat ok'
"$k" remove --decl "$decl" >remove.json || { cat remove.json; exit 1; }
echo 'published release ok'
