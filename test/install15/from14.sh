#!/bin/bash
# An agent of the very fourteenth build, with each way to its model: updated to the fifteenth, its settings gone through, and back.
. "${T:-/r/t}/lib.sh" from14; gate_up
step 'the fourteenth'; new14 test; installer t14 first.log 'Continue?' '' "${cues[@]}"; chat test a.log 'I say that I will remember it, said the heron.' MOCK-REPLY-OK; tell test installed
step 'the fifteenth, its settings as they are'; update next15 up.log; tell test updated; chat test b.log 'DO-YOU-KNOW said the heron' I-KNOW-THAT; fine test
step 'its settings: over to Claude at the same Gate'; installer next15 set.log 'Continue?' '' 'want to do?' '' 'get to its model' '' 'Model' 5 "$gate_at" '' '(hidden): ' '' 'your agent called?' '' 'its memory?' '' 'this chat?' '' 'in tokens [' '' 'in tokens [' '' 'then Enter' '' 'Keep these settings?' '' "$yes" '' 'now? [Y/n]' n
grep -a 'keeps the one' set.log | head -1 | cut -c1-120; chat test c.log hello STAND-IN-REPLY; fine test
step 'back to the fourteenth'; quietly "$k" update test back keep; tell test back; chat test d.log 'DO-YOU-KNOW said the heron' I-KNOW-THAT; fine test; cut -d= -f1 "$(home test)/.env" | tr '\n' ' '; echo
step 'and the fifteenth again'; update next15 up2.log; chat test e.log hello 'REPLY'; fine test
step DONE
