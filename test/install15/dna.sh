#!/bin/bash
# No DNA and no words of the system in the files of a new agent, whichever way it remembers; a Review writes the first rule, and the next request shows it.
. "${T:-/r/t}/lib.sh" dna; gate_up; touch "$gate/patch"
sent() { "$bun" -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1]));const t=v=>typeof v==="string"?v:Array.isArray(v)?v.map(p=>p.text??t(p.content)).join("\n"):"";process.stdout.write(t(r.instructions)+"\n"+r.input.filter(i=>i.role!=="user"&&i.role!=="assistant"&&i.content).map(i=>t(i.content)).join("\n"))' "$1"; }
last() { ls "$gate"/*.json | sort -V | tail -1; }
files() { memory "$1" ls-tree -r --name-only HEAD; }
for way in 1 2; do a=new$way; step "way to remember $way: a new agent"; hard=100000 soft=50000; new $a '' $way; if [ $way = 1 ]; then installer next first-$a.log 'Continue?' '' "${cues[@]}"; else installer next first-$a.log 'Continue?' '' 'want to do?' 2 "${cues[@]}"; fi
 files $a | tr '\n' ' '; echo; if files $a | grep -q '^dna/'; then fail 'it has DNA'; fi; [ "$(files $a | grep '^core/' | tr '\n' ' ')" = 'core/identity/name.md ' ] || fail 'more than its name in core'; fine $a
 chat $a a.log 'I say that I will remember it, said the heron.' MOCK-REPLY-OK; sent "$(last)" >said.txt; grep -n '^# ' said.txt | head; grep -q '^- Keep going: ' said.txt && grep -q '^# Core memory' said.txt || fail 'the text of the system is not there'; [ "$(grep -c '^- Keep going: ' said.txt)" = 1 ] || fail 'twice'
 step "way $way: stopped and started"; quietly "$k" stop $a; quietly "$k" start $a; chat $a b.log 'DO-YOU-KNOW said the heron' I-KNOW-THAT
 step "way $way: a Review writes the first rule"; n=$(count $a); fill $a f.log 900 880; chat $a g.log 'BIG 860' END-OF-BIG 'Thanks again.' MOCK-REPLY-OK; until_true 120 "memory $a cat-file -e HEAD:core/communication/replies.md"; sleep 3
 if grep REFUSED "$gate/log"; then fail 'a reply of the Review was refused'; fi; memory $a show HEAD:core/communication/replies.md | tail -2; memory $a log -4 --format='%h %an %s'
 chat $a h.log 'hello' MOCK-REPLY-OK; sent "$(last)" >said.txt; grep -A1 'say so in the terminal' said.txt || fail 'the next request does not show the rule'; grep -q 'said the person 2026-12-31' said.txt; fine $a; quietly "$k" stop $a; done
unset hard soft; step 'way to remember 3: a new agent'; new new3 '' 3; installer next first-new3.log 'Continue?' '' 'want to do?' 3 "${cues[@]}"; chat new3 a.log 'I say that I will remember it, said the heron.' MOCK-REPLY-OK; sent "$(last)" >said.txt; grep -o 'our person may be away for hours[^.]*' said.txt | head -2; fine new3
quietly "$k" stop new3; quietly "$k" start new3; chat new3 b.log 'DO-YOU-KNOW said the heron' I-KNOW-THAT; fine new3
step 'a first file in dna/ stops the agent, and says so; without it the agent answers again'; a=new1; quietly "$k" start $a; mkdir "$(home $a)/memory/dna"; echo 'I am Ada.' >"$(home $a)/memory/dna/00-me.md"; memory $a add -A; memory $a -c user.name=o -c user.email=o@example.invalid commit -qm dna
drive stop.log 25 idle 'hello there' NO-SUCH-WORD x -- sh -c 'stty rows 40 cols 130; exec "$0" chat "$1"' "$k" $a || true; strip stop.log 60 | grep -i 'dna' | sed -n 1,4p; if strip stop.log 90 | grep -A30 'hello there' | grep -q MOCK-REPLY; then fail 'it answered'; fi
"$k" verify $a >v.txt 2>&1 && fail 'the check says nothing' || grep -i dna v.txt | cut -c1-300 | head -3
memory $a rm -rq dna; memory $a -c user.name=o -c user.email=o@example.invalid commit -qm 'no dna'; quietly "$k" stop $a; quietly "$k" start $a; chat $a z.log hello MOCK-REPLY-OK; fine $a
step DONE
