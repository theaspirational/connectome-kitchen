#!/bin/bash
# An agent that changes its own program: a change looked at and allowed, kept, carried into the next release, and every way back.
. "${T:-/r/t}/lib.sh" own; gate_up; a=heron f=$(home heron); own=$f/connectome-host/own-code
runs() { ps -axww -o args= | grep '[/]src/index.ts' | grep "/connectome/$a/" | head -1 || true; }
released() { runs | grep 'connectome-host/releases/0[^/]*/' >/dev/null; }
changed() { runs | grep 'own-code/releases/own-[0-9a-f]*/' >/dev/null; }
tool() { rm -f "$gate/got"; chat $a "$1" "CALL own-code--change $2" GOT-AN-ANSWER; until_true 180 '[ -s "$gate/got" ]'; cut -c1-500 "$gate/got"; echo; }
answer() { drive "$1" 100 'May it run this?' "$2" -- sh -c 'stty rows 200 cols 130; exec "$0" code "$1"' "$k" $a || fail 'connectome code'; strip "$1" 22; }
knows() { chat $a "$1" 'DO-YOU-KNOW said the heron' I-KNOW-THAT; }
step 'a new agent that may change its own program'; fresh next $a facts,rules,own_code; grep '"own_code": "on"' "$f/agent.yaml"; fine $a; chat $a hello.log 'I say that I will remember it, said the heron.' MOCK-REPLY-OK; released
step 'a change, looked at and allowed'; tool copy.log '{"action":"copy"}'
printf '%s\n' 'console.error("HERON-ONE");' >"$own/source/host/src/heron.ts"
patch_it() { "$py" - "$own/source/host/src/index.ts" <<'P'
import sys; p=sys.argv[1]; s=open(p).read(); a="import './bun-floor-check.js';\n"; assert a in s; open(p,'w').write(s.replace(a,a+"import './heron.js';\n",1))
P
}; patch_it
tool submit.log '{"action":"submit","why":"The heron says when it starts."}'; answer later.log ''; sleep 4; released || fail 'it runs without a yes'
answer yes.log 1; until_true 90 changed; until_true 40 'grep -l "You run on your own build" "$gate"/*.json >/dev/null'; knows kept.log; tool keep.log '{"action":"keep"}'; grep stays "$gate/got"; fine $a; grep own_code verify-$a.txt
step 'a stop and a start'; quietly "$k" stop $a; quietly "$k" start $a; until_true 40 changed; knows again.log
step 'the next release starts as released, and the change is carried over'; update next2 up.log; strip up.log 5; tell $a; until_true 40 released; knows updated.log; fine $a
build=$("$bun" -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).build)' "$own/last.json"); tool carry.log "{\"action\":\"copy\",\"carry\":\"$build\"}"; grep heron "$own/source/host/src/index.ts" || patch_it
tool submit2.log '{"action":"submit","why":"The heron, for the new release."}'; answer yes2.log 1; until_true 90 changed; sleep 4
step 'back in one command'; "$k" code back | cut -c1-300; until_true 60 released; sleep 3; knows back.log
step 'a build that breaks only in the real place'; printf '%s\n' 'if (process.env.CONNECTOME_INSTALL_ROOT) throw new Error("BROKEN-HERON");' >"$own/source/host/src/heron.ts"
tool submit3.log '{"action":"submit","why":"A heron that breaks."}'; answer yes3.log 1; until_true 120 'grep -l "it ended before it was ready" "$gate"/*.json >/dev/null'; until_true 60 released; sleep 3; knows broke.log
step 'a build that hangs, and the person returns'; printf '%s\n' 'if (process.env.CONNECTOME_INSTALL_ROOT) setTimeout(() => { for (;;); }, 15000);' >"$own/source/host/src/heron.ts"
tool submit4.log '{"action":"submit","why":"A heron that hangs."}'; answer yes4.log 1; until_true 90 changed; sleep 18; "$k" code $a back | cut -c1-300; until_true 60 released; sleep 3; knows freed.log
step 'the release before, over an own build'; printf '%s\n' 'console.error("HERON-TWO");' >"$own/source/host/src/heron.ts"; tool submit5.log '{"action":"submit","why":"Once more."}'; answer yes5.log 1; until_true 90 changed; sleep 3
"$k" update $a back keep | tail -2; until_true 40 released; tell $a; [ "$(version $a)" = 0.33.0-memory.17 ]; knows before.log; fine $a
step 'deleted'; gone $a gone.log; step DONE
