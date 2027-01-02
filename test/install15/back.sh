#!/bin/bash
# Back from every kind of question, a wrong answer corrected in the list of all of them, and a Gate for both makers: the token goes nowhere else.
. "${T:-/r/t}/lib.sh" back; gate_up
g=http://localhost:8765 token=placeholder-not-a-real-token; names_of() { cut -d= -f1 "$(home "$1")/.env" | grep -E 'GATE|GATE_URL|BASE_URL|ANTHROPIC|CODEX' | sort | tr '\n' ' '; }
step 'a new agent, with steps back from a list, an address, a key, a name, boxes, a number and a yes-or-no'
menu files; installer next first.log 'Continue?' '' 'agent remember' 1 "$mem" '' 'get to its model' 2 'Model' "$left" 'get to its model' 4 'Model' 5 \
  "$gate_at" "$g/nothing" 'There is no gateway for Claude' RAW: "$gate_at" "$g/on/anthropic" 'sends requests on to another' RAW: "$gate_at" https://api.anthropic.com 'is no gateway' RAW: "$gate_at" "$g/anthropic" \
  '(hidden): ' "$back" "$gate_at" '' '(hidden): ' "$token" 'your agent called?' "$back" 'Enter keeps the one you gave (hidden): ' '' \
  'your agent called?' Tset 'What may the agent use?' "$left" 'called? [Tset]' test "${menu[@]}" 'in tokens [' "$back" 'What may the agent use?' '' \
  'in tokens [' 200000 'in tokens [' "$back" 'in tokens [200000]' 190000 'in tokens [' '' 'then Enter' '' 'Keep these settings?' "$back" 'then Enter' '' 'Keep these settings?' '' \
  "$yes" 5 '3) gpt-6.1-terra' 1 "$gate_at" "$g/codex" "$yes" '' ${browser[@]+"${browser[@]}"} 'now? [Y/n]' n
strip first.log 400 | grep -A14 'Is all of this right\|Look through' | tail -16; grep -E '"(model|binding|files|context_hard_limit)"|^  (model|binding)' "$(home test)/agent.yaml"; names_of test; echo
grep -q gpt-6.3-astra "$(home test)/agent.yaml" && grep -q 190000 "$(home test)/agent.yaml" && [ "$(names_of test)" = 'CODEX_BASE_URL CODEX_GATE_TOKEN ' ] || fail 'not what was answered'
strip first.log 900 | grep 'at its provider\|With no it' | sed -n 1,2p; strip first.log 900 | tr -d '\n│' | tr -s ' ' | grep -q 'provider: 1000000 tokens (1M)' || fail 'how far a yes goes is not said'
if grep -q "$token" ./*.log; then fail 'the token was shown'; fi; [ ! -e "$gate/beyond.log" ] || fail 'a request was sent on'
chat test a.log 'I say that I will remember it, said the heron.' MOCK-REPLY-OK; fine test
step 'its settings: to Claude at the same Gate; the address is offered, and the token stays; a step back at the list of answers'
installer next set.log 'Continue?' '' 'want to do?' '' 'What do you want to change?' 2 'get to its model' '' 'Model' 5 "$gate_at" '' 'Enter keeps the one it has (hidden): ' '' 'your agent called?' '' 'What may the agent use?' '' \
  'in tokens [' '' 'in tokens [' '' 'then Enter' '' 'Keep these settings?' '' "$yes" "$back" 'Keep these settings?' '' "$yes" '' 'now? [Y/n]' n
names_of test; echo; [ "$(names_of test)" = 'CLAUDE_GATE_TOKEN CLAUDE_GATE_URL ' ] || fail 'not over'; chat test b.log hello STAND-IN-REPLY; fine test; "$k" doctor test >doctor.txt 2>&1 || true; tail -4 doctor.txt
step 'given up in the middle: nothing was made'; before=$(ls -A "$HOME/connectome" | tr '\n' ' ')
limit=40 try next gone.log 'Continue?' '' 'want to do?' 2 'agent remember' 1 "$mem" '' 'get to its model' 4 'Model' 1 "$gate_at" "$g/codex" '(hidden): ' "$token" 'your agent called?' second 'What may the agent use?' $'RAW:\x03' && fail 'it went on'; strip gone.log 5; [ "$(ls -A "$HOME/connectome" | tr '\n' ' ')" = "$before" ] || { ls -A "$HOME/connectome"; fail 'something was made'; }; if grep -rq "$token" "$HOME/connectome" --include=*second*; then fail 'the token stayed'; fi
step 'without its address the agent does not start, and the token goes nowhere'; "$k" stop test >/dev/null; asked=$(wc -l <"$gate/front.log"); env=$(home test)/.env; cp "$env" kept.env; grep -v CLAUDE_GATE_URL kept.env >"$env"
"$k" start test >start.txt 2>&1 || true; sleep 3; { if [ -n "$mac" ]; then cat "$(home test)"/logs/*.log "$(home test)"/conversation/headless.log 2>/dev/null; else journalctl --user -u connectome-test --no-pager -o cat; fi; } >said.txt || true; grep refusing said.txt | tail -1; grep -q 'refusing to send a gate token' said.txt || { tail -5 start.txt said.txt; fail 'it did not say why'; }
[ "$(wc -l <"$gate/front.log")" = "$asked" ] || fail 'it asked'; quietly "$k" stop test; cp kept.env "$env"; quietly "$k" start test; chat test c.log hello STAND-IN-REPLY; fine test
[ ! -e "$gate/beyond.log" ] || fail 'a request was sent on'; cut -d' ' -f2,3 "$gate/front.log" | sort | uniq -c
step DONE
