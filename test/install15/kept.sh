#!/bin/bash
# Agents of the builds before (the archives themselves) keep their DNA, core and digest over the update and the way back, and answer after each step.
. "${T:-/r/t}/lib.sh" kept; gate_up; from=${1:-b17}
state() { memory "$1" ls-tree -r HEAD dna core | sha256sum | cut -c1-16; }
digest() { { grep -o '"dna_sha256": *"[0-9a-f]*"' "$(home "$1")/agent.yaml" || echo none; } | cut -c1-34; }
list=''; i=0; for way in 1 2 3; do a=old$way; i=$((i + 1)); step "$from, way $way"; if [ $from = b16 ]; then new16 $a '' $way; else new $a '' $way; fi
 if [ $way = 1 ]; then installer $from first-$a.log 'Continue?' '' "${cues[@]}"; else installer $from first-$a.log 'Continue?' '' 'want to do?' $way "${cues[@]}"; fi; chat $a a.log 'I say that I will remember it, said the heron.' MOCK-REPLY-OK; [ $way = 3 ] || tell $a; done
for way in 1 2 3; do a=old$way; step "way $way: updated"; [ $way = 3 ] || { was=$(state $a); memory $a ls-tree -r --name-only HEAD dna core | tr '\n' ' '; echo; }
 update next up-$a.log $way; [ $way = 3 ] || tell $a; digest $a; [ "$(version $a)" = 0.33.0-memory.18 ] || fail 'not the new one'; chat $a b.log 'DO-YOU-KNOW said the heron' I-KNOW-THAT; fine $a; [ $way = 3 ] || [ "$(state $a)" = "$was" ] || fail 'its DNA or core changed'
 step "way $way: back"; quietly "$k" update $a back keep; [ $way = 3 ] || tell $a; digest $a; chat $a c.log 'DO-YOU-KNOW said the heron' I-KNOW-THAT; fine $a; [ $way = 3 ] || [ "$(state $a)" = "$was" ] || fail 'its DNA or core changed'
 step "way $way: forward again, its settings gone through, and a later build"; update next up2-$a.log $way; digest $a; chat $a d.log hello MOCK-REPLY-OK; update next2 up3-$a.log $way; digest $a; [ "$(version $a)" = 0.33.0-memory.19 ]; chat $a e.log 'DO-YOU-KNOW said the heron' I-KNOW-THAT; fine $a; done
step DONE
