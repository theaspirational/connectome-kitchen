#!/bin/bash
# The way back where the newer release had another way to its model, and where the agent did not run.
. "${T:-/r/t}/lib.sh" route; gate_up
fresh next test; chat test a.log 'I say that I will remember it, said the heron.' MOCK-REPLY-OK
step 'an update that goes over to another provider'
installer next2 up.log 'Continue?' '' 'want to do?' '' 'Update it now' '' 'through its settings too' y "$mem" '' 'get to its model' 2 'Model' '' '(hidden): ' sk-ant-placeholder-not-real 'your agent called?' '' 'Enter goes on' '' 'Enter goes on' '' 'in tokens [' '' 'in tokens [' '' 'then Enter' '' 'Keep these settings?' '' "$yes" '' 'now? [Y/n]' n
tell test moved; cut -d= -f1 "$(home test)/.env" | tr '\n' ' '; echo; grep -o '"provider": *"[a-z-]*"' "$(home test)/recipe.json"
step 'stopped, and then back'
quietly "$k" stop test; [ "$(hosts test)" = 0 ]; "$k" update test back keep >back.txt 2>&1 || { cat back.txt; fail back; }; tail -2 back.txt; tell test back; [ "$(version test)" = 0.33.0-memory.16 ] && [ "$(hosts test)" = 1 ] || fail 'it does not run'
chat test b.log 'DO-YOU-KNOW said the heron' I-KNOW-THAT; fine test
step 'the newer one again, as it was offered'; update next2 up2.log; [ "$(version test)" = 0.33.0-memory.17 ]; chat test c.log 'DO-YOU-KNOW said the heron' I-KNOW-THAT; cut -d= -f1 "$(home test)/.env" | tr '\n' ' '; echo
step DONE
