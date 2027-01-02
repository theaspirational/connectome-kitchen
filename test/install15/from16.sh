#!/bin/bash
# An agent of the sixteenth trial: the update turns nothing on or off, its tools stay as they were, and there is a way back.
. "${T:-/r/t}/lib.sh" from16; gate_up; a=crow f=$(home crow)
say() { rm -f "$gate"/*.json; chat "$1" "$2" 'Say something.' MOCK-REPLY-OK; names | sort >"$3"; echo "$1: $(wc -l <"$3") tools"; }
step 'an agent of the sixteenth'; fresh16 b16 $a files,lessons; fine $a; say $a a1.log old.txt; cp "$f/agent.yaml" old.yaml
step 'the update, its settings as they are'; update next2 up.log; strip up.log 14; tell $a; diff old.yaml "$f/agent.yaml" || true; say $a a2.log new.txt; diff old.txt new.txt && echo 'the same tools'; fine $a
step 'think off'; menu think,history_search; drive c.log 150 'What do you want to change?' '' "${menu[@]}" "$yes" '' 'now? [Y/n]' n -- sh -c 'stty rows 44 cols 110; exec "$0" configure "$1"' "$k" $a || fail configure; say $a a3.log off.txt; diff new.txt off.txt || true; ! grep -qx think off.txt
step 'the way back keeps what was said'; drive back.log 120 '[Y/n]' y -- "$k" update $a back keep || { strip back.log; fail back; }; strip back.log 8; tell $a; say $a a4.log back.txt; diff old.txt back.txt && echo 'the tools of before'; fine $a
step 'and forward again'; update next2 up2.log; strip up2.log 8; say $a a5.log again.txt; diff off.txt again.txt && echo 'think is off as before'; fine $a
step DONE
