#!/bin/bash
# own-code.sh <this release> <the next one>: an agent that changes its own program, as a person meets it: installed, a change
# looked at and allowed, kept, carried into the next release, and every way back: asked for, after a failed start, out of a hang.
set -eEu -o pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd -P) here=$repo/test/install
b=$1 later=$2 k=$HOME/.local/bin/connectome work=$HOME/own-code-test gate=$HOME/own-code-gate name=heron
folder=$HOME/connectome/$name; own=$folder/system/program/$name/own-code
mkdir "$work" "$gate"; cd "$work"
export TERM=xterm-256color
step() { printf '\n== %s (%ss)\n' "$*" "$SECONDS"; }
strip() { sed 's/\x1b\[[0-9;?]*[a-zA-Z]//g' "$1" | tr '\r' '\n' | grep -v '^ *$' | uniq | cut -c1-220 | tail -"${2:-60}"; }
py=$(command -v python3 || command -v python3.12)
fail() { trap - ERR; set +e; echo "FAILED: $*"; for each in $(ls -t ./*.log 2>/dev/null | head -3); do echo "--- $each"; strip "$each" 25; done; tail -8 "$gate/log" | cut -c1-400; cat "$own/last.json" "$own/journal.jsonl" 2>/dev/null | tail -12
  for each in "$HOME"/Library/Logs/connectome*/*.log "$HOME"/Library/Logs/*onnectome*.log; do [ -f "$each" ] && { echo "--- $each"; tail -40 "$each" | cut -c1-300; }; done; exit 1; }
trap 'fail "line $LINENO"' ERR
bun "$here/own-gate.mjs" "$gate" 8765 & server=$!
trap 'kill $server' EXIT
drive() { "$py" -I "$repo/test/kitchen/pty-drive.py" "$@"; }
installer() { local from=$1 log=$2; shift 2; CONNECTOME_RELEASE_URL="file://$from" drive "$log" 280 "$@" -- sh -c "stty rows 44 cols 110; $(cat "$from/install.sh")" install || fail "$log ended with $?"; }
chat() { local log=$1 pairs=(idle); shift; while [ $# -gt 0 ]; do pairs+=("$1" "$2"); shift 2; done; drive "$log" 120 "${pairs[@]}" /detach -- sh -c 'stty rows 34 cols 150; exec "$0" chat "$1"' "$k" $name || fail "$log ended with $?"; }
until_true() { for _ in $(seq "$1"); do if (trap - ERR EXIT; set +eE; eval "$2"); then return; fi; sleep 1; done; fail "not within $1 s: $2"; }
runs() { ps -axww -o args= | grep '[/]app/src/index.ts' | grep "/connectome/$name/" | head -1; }
released() { runs | grep "builds/[0-9a-f]*/app/src/index.ts" >/dev/null; }
changed() { runs | grep 'own-code/releases/own-[0-9a-f]*/app/src/index.ts' >/dev/null; }
tool() { rm -f "$gate/got"; chat "$1" "CALL own-code--change $2" GOT-AN-ANSWER; until_true 180 '[ -s "$gate/got" ]'; cut -c1-600 "$gate/got"; echo; }
answer() { drive "$1" 100 'May it run this?' "$2" -- sh -c 'stty rows 200 cols 130; exec "$0" code "$1"' "$k" $name || fail 'connectome code'; strip "$1" 30; }
knows() { chat "$1" 'DO-YOU-KNOW said the heron' I-KNOW-THAT; rm -f "$gate/got"; chat "rules-$1" 'CALL memory--rules {}' GOT-AN-ANSWER; until_true 30 '[ -s "$gate/got" ]'; if grep -i 'unknown tool\|not found' "$gate/got"; then fail 'no rules'; fi; }
browser=(); [ "$(uname)" != Darwin ] || [ -n "${SSH_CONNECTION-}" ] || browser=('in your browser now? [Y/n]' n)
down=$'\e[B'
# With facts and rules, which stand after the first fourteen, and the box after the next.
box="$down$down$down$down$down$down$down$down$down$down$down$down$down$down $down $down$down "
step 'a new agent that may change its own program'
installer "$b" first.log 'Continue?' '' 'then Enter' 1 'then Enter' 4 'then Enter' '' 'your agent called?' Heron 'Enter goes on' "$box" 'Enter goes on' '' 'in tokens [272000]' '' 'in tokens [160000]' '' 'then Enter' '' 'Keep these settings?' '' \
  '(hidden): ' placeholder-not-a-real-token '(hidden): ' http://localhost:8765/codex ${browser[@]+"${browser[@]}"} 'now? [Y/n]' n
strip first.log 30; grep '"own_code": "on"' "$folder/agent.yaml" && grep '"own_code_alone": "off"' "$folder/agent.yaml" || { cat "$folder/agent.yaml"; fail 'not the box'; }
chat hello.log 'I say that I will remember it, said the heron.' MOCK-REPLY-OK; [ "$(git -C "$folder/memory" log --format=%s | grep -c 'Turn facts and rules on')" = 1 ] || fail 'facts and rules are not turned on'; released || { ps -axww -o args= | grep connectome; fail 'not the release'; }
step 'a change, looked at and allowed'
tool copy.log '{"action":"copy"}'
printf '%s\n' 'console.error("HERON-ONE");' >"$own/source/host/src/heron.ts"
"$py" - "$own/source/host/src/index.ts" <<'P'
import sys; p=sys.argv[1]; s=open(p).read(); a="import './bun-floor-check.js';\n"; assert a in s; open(p,'w').write(s.replace(a,a+"import './heron.js';\n",1))
P
tool submit.log '{"action":"submit","why":"The heron says when it starts."}'; answer later.log ''; sleep 5; released || fail 'it runs without a yes'
answer yes.log 1; until_true 90 changed; until_true 40 'grep -l "You run on your own build" "$gate"/*.json >/dev/null'; knows kept.log; tool keep.log '{"action":"keep"}'; grep stays "$gate/got"
"$k" verify $name | tail -2 | cut -c1-300; "$k" verify $name | grep own_code >/dev/null || fail 'verify says nothing of it'
step 'a stop and a start'
"$k" stop $name >/dev/null; sleep 1; "$k" start $name >/dev/null; until_true 40 changed; knows again.log
step 'the next release starts as released, and takes the change over'
installer "$later" up.log 'Number [1]' '' 'Continue?' '' 'Update the agent' y; strip up.log 8; until_true 40 released; knows updated.log
build=$(bun -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).build)' "$own/last.json")
tool carry.log "{\"action\":\"copy\",\"carry\":\"$build\"}"; grep 'The next release' "$own/source/host/src/index.ts"; grep heron "$own/source/host/src/index.ts"
tool submit2.log '{"action":"submit","why":"The heron, for the new release."}'; answer yes2.log 1; until_true 90 changed; sleep 5
step 'back in one command, without the name'
"$k" code back | cut -c1-200; until_true 60 released; sleep 4; knows back.log
step 'a build that breaks only in the real place'
printf '%s\n' 'if (process.env.CONNECTOME_INSTALL_ROOT) throw new Error("BROKEN-HERON");' >"$own/source/host/src/heron.ts"
tool submit3.log '{"action":"submit","why":"A heron that breaks."}'; answer yes3.log 1; until_true 120 'grep -l "it ended before it was ready" "$gate"/*.json >/dev/null'; until_true 60 released; sleep 3; knows broke.log
step 'a build that hangs, and the person returns'
printf '%s\n' 'if (process.env.CONNECTOME_INSTALL_ROOT) setTimeout(() => { for (;;); }, 15000);' >"$own/source/host/src/heron.ts"
tool submit4.log '{"action":"submit","why":"A heron that hangs."}'; answer yes4.log 1; until_true 90 changed; sleep 20; "$k" code $name back | cut -c1-200; until_true 60 released; sleep 4; knows freed.log
step 'killed again and again while it switches'
for i in 1 2 3 4; do
  printf '%s\n' "console.error('HERON-KILLED-$i');" >"$own/source/host/src/heron.ts"; tool kill$i.log "{\"action\":\"submit\",\"why\":\"Heron $i.\"}"; answer killyes$i.log 1
  n=$(wc -l <"$own/journal.jsonl"); for _ in $(seq 400); do [ "$(wc -l <"$own/journal.jsonl")" -gt "$n" ] && break; sleep 0.05; done
  for _ in 1 2 3; do sleep "0.$((RANDOM % 10))"; pkill -KILL -f "/connectome/$name/.*/app/src/" || true; done
  until_true 90 'released || changed'; sleep 12; knows killed$i.log; runs | cut -c1-400; "$k" code $name back | cut -c1-120; until_true 60 released; sleep 3
done
[ ! -e "$folder/conversation/.connectome-update" ] || echo "NOTE: $(du -sh "$folder/conversation/.connectome-update")"
step 'deleted'
"$k" verify $name | tail -2 | cut -c1-200; drive gone.log 120 "type $name" $name -- "$k" delete $name || fail delete; [ ! -e "$folder" ] || fail 'it is left'
step done
