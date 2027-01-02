#!/bin/bash
# A second conversation with a memory of its own: over an update, the way back in both ways, and delete.
. "${T:-/r/t}/lib.sh" session; gate_up
fresh next test; chat test a.log 'I say that I will remember it, said the heron.' MOCK-REPLY-OK
step 'a new conversation with an empty memory'; chat test new.log '/session new Second' 'with a new, clean memory in' 'The pelican is home.' MOCK-REPLY-OK 'DO-YOU-KNOW said the heron' NEVER-HEARD
two=$(basename "$(ls -d "$(home test)"/memory-*)"); m2() { git -C "$(home test)/$two" "$@"; }; echo "$two"; fine test
page() { echo "$1" >"$(home test)/$two/notes/$1.md"; m2 add -A; m2 -c user.name=o -c user.email=o@example.invalid commit -qm "$1"; }; mkdir -p "$(home test)/$two/notes"; page early; by_hand test early; was=$(m2 rev-parse HEAD) was1=$(memory test rev-parse HEAD)
step 'the update'; update next2 up.log; tell test; fine test; chat test b.log 'DO-YOU-KNOW The pelican is home' I-KNOW-THAT; [ "$(m2 rev-parse HEAD)" = "$was" ]
page late; by_hand test late
step 'back, as it was then'; quietly "$k" update test back restore; tail -3 quiet.txt; [ "$(version test)" = 0.33.0-memory.16 ] && [ "$(m2 rev-parse HEAD)" = "$was" ] && [ "$(memory test rev-parse HEAD)" = "$was1" ] || { m2 log --oneline | head -3; memory test log --oneline | head -3; fail 'a memory is not as it was'; }
[ "$(grep -c 'is kept in' quiet.txt)" = 2 ] || { cat quiet.txt; fail 'not both are named'; }
chat test c.log 'DO-YOU-KNOW The pelican is home' I-KNOW-THAT '/session switch Session 1' 'Session switched' 'DO-YOU-KNOW said the heron' I-KNOW-THAT ; fine test
step 'forward and back with what was written'; update next2 up2.log; page later; quietly "$k" update test back keep; [ "$(m2 log -1 --format=%s)" = later ]; fine test
gone test gone.log; if [ -d "$HOME/connectome" ] && [ -n "$(ls -A "$HOME/connectome")" ]; then ls -la "$HOME/connectome"; fail 'something is left'; fi
step DONE
