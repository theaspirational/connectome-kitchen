#!/bin/bash
# kinds.sh <this release>: on one machine, an agent of each way to remember, one after the other as a person adds them. Each has
# what it is to have and nothing else, answers, comes back after a restart, stays what it is through its questions, and goes.
set -eEu -o pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd -P) here=$repo/test/install
b=$1 k=$HOME/.local/bin/connectome work=$HOME/kinds-test; mkdir "$work"; cd "$work"
export TERM=xterm-256color
step() { printf '\n== %s (%ss)\n' "$*" "$SECONDS"; }
strip() { sed 's/\x1b\[[0-9;?]*[a-zA-Z]//g' "$1" | tr '\r' '\n' | grep -v '^ *$' | uniq | cut -c1-200 | tail -"${2:-60}"; }
fail() { echo "FAILED: $*"; for each in *.log; do echo "--- $each"; strip "$each" 25; done; exit 1; }
bun "$here/mock-gate.mjs" "$work/gate.log" 8765 & gate=$!
trap 'kill $gate' EXIT
drive() { python3 -I "$repo/test/kitchen/pty-drive.py" "$@"; }
installer() { local log=$1; shift; CONNECTOME_RELEASE_URL="file://$b" drive "$log" 280 "$@" -- sh -c "stty rows 44 cols 100; $(cat "$b/install.sh")" install || fail "$log ended with $?"; }
chat() { drive "$1" 90 idle "$3" "$4" /detach -- sh -c 'stty rows 34 cols 150; exec "$0" chat "$1"' "$k" "$2" || fail "$1 ended with $?"; }
recipe() { ls -t $(find "$HOME/connectome/$1" -path '*recipes/cook-recipe.json') | head -1; }
# Its Web UI is offered ticked; where there is a browser, the installer asks whether to open it.
browser=(); [ "$(uname)" != Darwin ] || [ -n "${SSH_CONNECTION-}" ] || browser=('in your browser now? [Y/n]' n)
keys=('(hidden): ' placeholder-not-a-real-token '(hidden): ' http://localhost:8765/codex ${browser[@]+"${browser[@]}"} 'now? [Y/n]' n)
both=('then Enter' 2 'then Enter' 4 'then Enter' '' 'your agent called?' Both 'Enter goes on' '' 'Enter goes on' '' 'in tokens [272000]' '' 'in tokens [160000]' '' 'then Enter' '' 'Keep these settings?' '' "${keys[@]}")
alone=('then Enter' 3 'then Enter' 4 'then Enter' '' 'your agent called?' Alone 'Enter goes on' '' 'Enter goes on' '' 'at once, in tokens [160000]' '' 'then Enter' '' "${keys[@]}")
step 'notes with summaries'
installer both.log 'Continue?' '' "${both[@]}"; strip both.log 40
grep -q 'WARNING: Turning on both memories' both.log || fail 'no warning'
step 'summaries alone, beside it'
installer alone.log 'Number [1]' 2 'Continue?' '' "${alone[@]}"; strip alone.log 40
for name in both alone; do
  step "$name: what it has, an answer, a restart"
  bun -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1]));console.log(r.agent.strategy.type,Object.keys(r.extensions??{}).join())' "$(recipe $name)" | tee $name.kind
  chat $name-name.log $name WHO-ARE-YOU I-AM; "$k" stop $name; "$k" start $name; chat $name-after.log $name 'still there?' MOCK-REPLY-OK; "$k" verify $name | tail -3
done
grep -q '^bundle-memory-autobiographical bundle-memory$' both.kind && grep -q '^autobiographical $' alone.kind || fail 'not the kinds'
[ -f "$HOME/connectome/both/memory/core/identity/name.md" ] && [ ! -e "$HOME/connectome/alone/memory" ] || fail 'not the folders'
grep -q 'I-AM Both' both-name.log && grep -q 'I-AM Alone' alone-name.log || fail 'not their names'
step 'deleted'
for name in both alone; do drive $name-gone.log 120 "type $name" $name -- "$k" delete $name || fail "delete $name"; [ ! -e "$HOME/connectome/$name" ] || fail "$name is left"; done
step done
