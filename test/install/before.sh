#!/bin/bash
# before.sh <the build before> <this release>: an agent of the tenth build of rc.7, taken as it was offered there. The update to this release,
# which asks a new agent how it is to remember, does not ask it, and Enter through its questions changes nothing.
set -eEu -o pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd -P) here=$repo/test/install
k=$HOME/.local/bin/connectome folder=$HOME/connectome/before
work=$HOME/before-test; mkdir "$work"; cd "$work"
export TERM=xterm-256color
step() { printf '\n== %s (%ss)\n' "$*" "$SECONDS"; }
strip() { sed 's/\x1b\[[0-9;?]*[a-zA-Z]//g' "$1" | tr '\r' '\n' | grep -v '^ *$' | uniq | cut -c1-200 | tail -"${2:-60}"; }
bun "$here/mock-gate.mjs" "$work/gate.log" 8765 & gate=$!
trap 'kill $gate' EXIT
installer() { local b=$1 log=$2; shift 2; CONNECTOME_RELEASE_URL="file://$b" python3 -I "$repo/test/kitchen/pty-drive.py" "$log" 280 "$@" -- sh -c "stty rows 40 cols 100; $(cat "$b/install.sh")" install || { strip "$log" 60; echo "FAILED: $log"; exit 1; }; }
settings() { python3 -c 'import json,sys;print(json.dumps(json.load(open(sys.argv[1]))["settings"],indent=1,sort_keys=True))' "$folder/agent.yaml"; }
chat() { python3 -I "$repo/test/kitchen/pty-drive.py" "$1" 90 idle "$2" MOCK-REPLY-OK /detach -- sh -c 'stty rows 34 cols 150; exec "$0" chat before' "$k"; }
# Where there is a browser, the installer asks whether to open its page there.
browser=(); [ "$(uname)" != Darwin ] || [ -n "${SSH_CONNECTION-}" ] || browser=('in your browser now? [Y/n]' n)
sizes=('in tokens [' '' 'in tokens [' '' 'then Enter' '')
step 'an agent of the build before, Enter alone'
kind=(); [ "$(basename "$1")" != twelfth ] || kind=('then Enter' '')
installer "$1" first.log 'Continue?' '' ${kind[@]+"${kind[@]}"} 'then Enter' 4 'then Enter' '' 'your agent called?' Before 'Enter goes on' '' 'Enter goes on' '' "${sizes[@]}" 'Keep these settings?' '' '(hidden): ' placeholder-not-a-real-token '(hidden): ' http://localhost:8765/codex ${browser[@]+"${browser[@]}"} 'now? [Y/n]' n
settings >was.txt; cat was.txt; chat hello.log 'said the heron'
step 'the update'
installer "$2" up.log 'Number [1]' '' 'Continue?' '' 'Update the agent' y; strip up.log 20
settings | diff was.txt - || { echo 'FAILED: the update changed a setting'; exit 1; }; git -C "$folder/memory" log --format='%h %s' | cat; if grep -E '"(facts|rules|own_code|own_code_alone|browser|computer)": "on"' "$folder/agent.yaml"; then echo 'FAILED: something new is on'; exit 1; fi; chat up-hello.log 'and after the update'
step 'Enter through its questions'
installer "$2" again.log 'Number [1]' '' 'Continue?' '' 'questions again' y 'then Enter' '' 'your agent called?' '' 'Enter goes on' '' 'Enter goes on' '' "${sizes[@]}" 'Keep these settings?' '' ${browser[@]+"${browser[@]}"} 'now? [Y/n]' n
# What is new is written down as what it was without an answer: off.
settings | grep -v '"\(browser\|computer\|facts\|rules\|own_code\|own_code_alone\)": "off"\|"browser_profile": "chromium"' | diff was.txt - || { echo 'FAILED: Enter changed a setting'; exit 1; }; chat again-hello.log 'and after the questions'
"$k" verify before | head -c 300
