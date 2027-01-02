#!/bin/bash
# An agent of the very fifteenth build, with each way to its model: updated to the sixteenth, its settings gone through, and back.
. "${T:-/r/t}/lib.sh" from15; gate_up
step 'the fifteenth'; new15 test facts; installer real15 first.log 'Continue?' '' "${cues[@]}"; chat test a.log 'I say that I will remember it, said the heron.' MOCK-REPLY-OK; tell test installed
step 'the sixteenth, its settings as they are'; update next up.log; tell test updated; chat test b.log 'DO-YOU-KNOW said the heron' I-KNOW-THAT; fine test
step 'its settings: over to Claude at the same Gate'; installer next set.log 'Continue?' '' 'want to do?' '' "$mem" "$down " 'get to its model' '' 'Model' 5 "$gate_at" '' '(hidden): ' '' 'your agent called?' '' 'its memory?' '' 'this chat?' '' 'in tokens [' '' 'in tokens [' '' 'then Enter' '' 'Keep these settings?' '' "$yes" '' 'now? [Y/n]' n
grep -a 'keeps the one' set.log | head -1 | cut -c1-120; chat test c.log hello STAND-IN-REPLY; fine test
step 'back to the fifteenth'; quietly "$k" update test back keep; tell test back; chat test d.log 'DO-YOU-KNOW said the heron' I-KNOW-THAT; fine test; cut -d= -f1 "$(home test)/.env" | tr '\n' ' '; echo
step 'and the sixteenth again'; update next up2.log; chat test e.log hello 'REPLY'; fine test
grep -E '"(facts|rules)": *"on"' "$(home test)/agent.yaml"; [ "$(grep -cE '"(facts|rules)": *"on"' "$(home test)/agent.yaml")" = 2 ]
step DONE
