#!/bin/bash
# Several agents of one account, each on a Host of its own, and each way to remember.
. "${T:-/r/t}/lib.sh" many; gate_up
step 'three agents, a way to remember each, and two releases'
fresh next one; new two '' 2; installer next two.log 'Continue?' '' 'want to do?' 2 "${cues[@]}"
new three '' 3; installer next2 three.log 'Continue?' '' 'want to do?' 3 "${cues[@]}"; strip three.log 20
for a in one two three; do tell $a; fine $a; chat $a hi-$a.log "I am with $a." MOCK-REPLY-OK; "$bun" -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1]));console.log(r.agent.strategy.type,Object.keys(r.extensions??{}).join())' "$(home $a)/recipe.json"; done
[ "$(version one) $(version two) $(version three)" = '0.33.0-memory.18 0.33.0-memory.18 0.33.0-memory.19' ] || fail 'not the versions'; [ ! -e "$(home three)/memory" ]
chat one k1.log 'DO-YOU-KNOW I am with two' NEVER-HEARD; "$k" list | head -c 900; echo
step 'one of them is updated, and the others run on'; p2=$(pid two) p3=$(pid three); update next2 up.log; tell one; [ "$(version one) $(version two)" = '0.33.0-memory.19 0.33.0-memory.18' ]; [ "$(pid two) $(pid three)" = "$p2 $p3" ] || fail 'another one was restarted'
step 'the second, by its line in the list'; update next2 up2.log 3 || true; tell two; for a in one two three; do chat $a again-$a.log "DO-YOU-KNOW I am with $a" I-KNOW-THAT; fine $a; done
step 'one is deleted, and the others run on'; p1=$(pid one) p3=$(pid three); gone two gone.log; [ "$(pid one) $(pid three)" = "$p1 $p3" ] || fail 'another one was restarted'; chat one last.log 'DO-YOU-KNOW I am with one' I-KNOW-THAT
step 'everything is uninstalled'; drive un.log 150 'type uninstall' uninstall -- "$k" uninstall || fail uninstall; strip un.log 30
ls -A "$HOME/connectome" "$HOME/.local/bin" "$HOME/.local/share/connectome" /opt/connectome 2>/dev/null || true; [ ! -e "$k" ] && [ ! -e /opt/connectome ] && [ "$(hosts one)" = 0 ] || fail 'something is left'; step DONE
