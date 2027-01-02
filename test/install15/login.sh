#!/bin/bash
# The sign-in to ChatGPT right after the model: once, whatever is gone back to, and written down only when the agent is wanted. OpenAI is stood in for.
. "${T:-/r/t}/lib.sh" login
now='When do you sign in to ChatGPT?'
rest=('What may the agent use?' '' 'in tokens [' '' 'in tokens [' '' 'then Enter' '' 'Keep these settings?' '')
step 'OpenAI cannot be reached: it is said, and asked again; given up'; limit=40 try next off.log 'Continue?' '' 'agent remember' 1 "$mem" '' 'get to its model' 1 'Model' '' "$now" '' 'did not finish' RAW: "$now" $'RAW:\x03' || true; strip off.log 9; [ ! -e "$HOME/connectome/test" ]
"$bun" "$T/auth.mjs" 8443 "$PWD/auth.log" >auth.out 2>&1 & server=$!; trap 'kill $server' EXIT; sleep 1
# What the installer runs at its end, with the stand-in in place of OpenAI.
m=/opt/connectome/releases/v0.1.0-rc.7/connectome-agent; kitchen=$(sed -n 's/.* \(\/.*kitchen\.mjs\) .*/\1/p' "$k")
installer() { local to=$2; shift 2; drive "$to" 150 "$@" -- sh -c 'stty rows 44 cols 110; exec "$@"' sh "$bun" --preload "$T/trust.mjs" --no-install --no-env-file --config=/dev/null "$kitchen" install --from bundle:main --commit "$(cat $m/COMMIT)" --accept-pin --bundle $m/agent.bundle || fail "$to ended with $?"; }
step 'signed in, back to the model and on, another way and this one again: one sign-in'
installer next first.log 'agent remember' 1 "$mem" '' 'get to its model' 1 'Model' '' "$now" '' 'Signed in to ChatGPT' RAW: 'your agent called?' "$back" "$now" "$back" 'Model' 2 'your agent called?' test "${rest[@]}" \
  "$yes" 4 '1) ChatGPT subscription' 2 '2) claude-fable-5-2' '' '(hidden): ' sk-ant-placeholder-not-real "$yes" 4 '1) ChatGPT subscription' 1 '3) gpt-6.1-terra' 2 "$yes" '' ${browser[@]+"${browser[@]}"} 'now? [Y/n]' n
strip first.log 300 | grep -A9 'Open this page' | head -12; sort auth.log | uniq -c; [ "$(grep -c usercode auth.log)" = 1 ] || fail 'more than one sign-in'
auth=$(find "$(home test)" -name auth.json); ls -l "$auth"; grep -q refresh-token-of-the-rehearsal "$auth"; [ "$(ls -l "$auth" | cut -c1-10)" = -rw------- ]; if grep -q 'refresh-token-of\|sk-ant-placeholder' ./*.log "$(home test)/.env" "$(home test)/agent.yaml"; then fail 'a key was shown or kept'; fi
grep -E '"(model|binding)"' "$(home test)/agent.yaml"; grep -o '"credential": *"[a-zA-Z_]*"' "$(home test)/recipe.json"; [ "$(hosts test)" = 1 ]
step 'its settings again: no sign-in is asked for'; installer next set.log 'want to do?' '' 'What do you want to change?' 2 'get to its model' '' 'Model' '' 'your agent called?' '' "${rest[@]}" "$yes" '' 'now? [Y/n]' n; [ "$(grep -c usercode auth.log)" = 1 ]
step 'another agent, signed in at the end'; installer next late.log 'want to do?' 2 'agent remember' 1 "$mem" '' 'get to its model' 1 'Model' '' "$now" 2 'your agent called?' late "${rest[@]}" "$yes" '' ${browser[@]+"${browser[@]}"} 'now? [Y/n]' n; [ "$(grep -c usercode auth.log)" = 2 ]; [ "$(hosts late)" = 1 ]
step DONE
