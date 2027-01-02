#!/bin/bash
# Another way to the model with an update: the key of before stays for the release before, and each release uses its own.
. "${T:-/r/t}/lib.sh" keys; gate_up; C=http://localhost:8767
last() { tail -1 "$gate/claude/log" | grep -o '"key":"[^"]*"'; }; through() { grep -c placeholder "$gate/front.log" || true; }
step 'a new agent with a Claude auth token, and then an update that goes over to an API key'
new test; cues=('agent remember' 1 "$mem" '' 'get to its model' 3 'Model' '' '(hidden): ' oauth-placeholder-not-real "${cues[@]:12}"); installer next first.log 'Continue?' '' "${cues[@]}"
own_line() { quietly "$k" stop test; echo "ANTHROPIC_BASE_URL=$C" >>"$(home test)/.env"; quietly "$k" start test; } # in place of api.anthropic.com
own_line; chat test a.log hello STAND-IN-REPLY; last; last | grep -q oauth-placeholder; fine test
installer next2 up.log 'Continue?' '' 'want to do?' '' 'Update it now' '' 'through its settings too' y "$mem" '' 'get to its model' 2 'Model' '' '(hidden): ' sk-ant-placeholder-not-real 'your agent called?' '' 'its memory?' '' 'this chat?' '' 'in tokens [' '' 'in tokens [' '' 'then Enter' '' 'Keep these settings?' '' "$yes" '' 'now? [Y/n]' n
chat test b.log hello STAND-IN-REPLY; last; last | grep -q sk-ant-placeholder || fail 'the key of before is used'; fine test
step 'back: the token again; and over to the Gate, with the same line of the person in .env'
quietly "$k" update test back keep; chat test c.log hello STAND-IN-REPLY; last | grep -q oauth-placeholder || fail 'not its own'
installer next2 gate.log 'Continue?' '' 'want to do?' '' 'Update it now' '' 'through its settings too' y "$mem" '' 'get to its model' 4 'Model' 5 "$gate_at" http://localhost:8765/anthropic '(hidden): ' placeholder-not-a-real-token 'your agent called?' '' 'its memory?' '' 'this chat?' '' 'in tokens [' '' 'in tokens [' '' 'then Enter' '' 'Keep these settings?' '' "$yes" '' 'now? [Y/n]' n
n=$(through); chat test d.log hello STAND-IN-REPLY; [ "$(through)" -gt "$n" ] || fail 'not through the Gate'; fine test
step 'back again: nothing of its own goes to the Gate'; quietly "$k" update test back keep; n=$(wc -l <"$gate/front.log"); chat test e.log hello STAND-IN-REPLY; last | grep -q oauth-placeholder; [ "$(wc -l <"$gate/front.log")" = "$n" ] || fail 'it asked the Gate'
step DONE
