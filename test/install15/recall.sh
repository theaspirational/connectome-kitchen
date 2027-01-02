#!/bin/bash
# Facts and rules are asked with Bundle Memory alone: a list of its own before the model, gone back from and changed in the list of answers, and there again for an agent that is installed.
. "${T:-/r/t}/lib.sh" recall; gate_up; has() { sed -nE 's/.*"(facts|rules)": *"(on|off)".*/\1=\2/p' "$(home "$1")/agent.yaml" | sort | tr '\n' ' '; }
on=" $down " # the first box, then the second
new test; rest=("${cues[@]:4}")
# In the menu the two are as they were answered, and a press of Space changes nothing.
up7=$'\e[A\e[A\e[A\e[A\e[A\e[A\e[A'; for i in "${!rest[@]}"; do [ "${rest[$i]}" != 'What may the agent use?' ] || { rest=("${rest[@]:0:$i}" 'What may the agent use?' "$up7" 'Enter or ← goes back' "$down $down " 'Enter opens a part' "$down$down$down$down$down$down$down" "${rest[@]:$((i+2))}"); break; }; done
step 'summaries have no such question; back, and Bundle Memory has; back from it and on again'
installer next first.log 'Continue?' '' 'agent remember' 3 'get to its model' "$back" 'agent remember' 1 "$mem" "$left" 'agent remember' '' "$mem" "$on" 'get to its model' "$back" "$mem" '' "${rest[@]:0:${#rest[@]}-$((4 + ${#browser[@]}))}" \
  "$yes" 3 "$mem" "$down " "$yes" '' ${browser[@]+"${browser[@]}"} 'now? [Y/n]' n
strip first.log 400 | grep -B2 -A7 'besides its notes' | head -60; strip first.log 400 | grep -A12 'Is all of this right' | tail -14; has test; echo; [ "$(has test)" = 'facts=on rules=off ' ] || fail 'not what was answered'
chat test a.log hello MOCK-REPLY; fine test; memory test log --format=%s | head -4; [ "$(memory test log --format=%s | grep -ci 'turn facts')" = 1 ] || fail 'the memory has no facts'
strip first.log 900 | grep 'chosen with its memory' | sort -u; [ "$(strip first.log 900 | grep -c '\[x\] Facts by date.*chosen with its memory')" -gt 0 ] || fail 'the menu does not say where it was chosen'
strip first.log 900 | tr -d '\n│' | tr -s ' ' | grep -q 'May it use\|may the agent use: [^;]*Facts by date' || fail 'the menu has not what was answered before it'
step 'an agent that is there: what it has is ticked, and rules are added'
menu rules; installer next set.log 'Continue?' '' 'want to do?' '' 'What do you want to change?' '' "${menu[@]}" "$yes" '' 'now? [Y/n]' n
has test; echo; [ "$(has test)" = 'facts=on rules=on ' ] || fail 'rules are not on'; chat test b.log hello MOCK-REPLY; fine test; memory test ls-tree --name-only HEAD core/memory/facts-and-rules.md
for way in 2 3; do step "way $way: not asked"; new way$way '' $way; installer next way$way.log 'Continue?' '' 'want to do?' $way "${cues[@]}"; if strip way$way.log 900 | grep -q 'besides its notes\|Facts by date'; then fail 'asked'; fi; [ -z "$(has way$way)" ] || fail "$(has way$way)"; fine way$way; done
step DONE
