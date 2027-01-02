#!/bin/bash
# An agent that is updated, goes back with what it lived since, is updated again, and goes back to how it was.
. "${T:-/r/t}/lib.sh" update; gate_up
step install; fresh next test; tell test installed; fine test
chat test a.log 'I say that I will remember it, said the heron.' MOCK-REPLY-OK; by_hand test before
step 'an update'; update next2 up.log; strip up.log 14; tell test updated; [ "$(version test)" = 0.33.0-memory.18 ]
chat test b.log 'DO-YOU-KNOW said the heron' I-KNOW-THAT 'The pelican came after the update.' MOCK-REPLY-OK; by_hand test after
step 'back, and keep what was said since'; "$k" update test back keep | tail -4; tell test 'back, kept'; [ "$(version test)" = 0.33.0-memory.17 ]; fine test
chat test c.log 'DO-YOU-KNOW The pelican came' I-KNOW-THAT; [ "$(memory test log -1 --format=%s)" = after ]
step 'the same update once more'; update next2 up2.log; strip up2.log 12; tell test 'up again'; [ "$(version test)" = 0.33.0-memory.18 ]
chat test d.log 'The walrus came last.' MOCK-REPLY-OK; by_hand test third
step 'back to how it was'; "$k" update test back restore | tail -6; tell test 'back, restored'; [ "$(version test)" = 0.33.0-memory.17 ]
chat test e.log 'DO-YOU-KNOW The walrus came' NEVER-HEARD 'DO-YOU-KNOW said the heron' I-KNOW-THAT
[ "$(memory test log -1 --format=%s)" = after ] || fail 'the memory did not go back'; memory test fsck --no-progress; ls -A "$(home test)/memory" "$(home test)/memory/.connectome-update" 2>/dev/null || true; fine test
step 'a restart, a stop and a start'; quietly "$k" stop test; [ "$(hosts test)" = 0 ]; quietly "$k" start test; chat test f.log 'DO-YOU-KNOW said the heron' I-KNOW-THAT
step 'a killed Host comes back'; p=$(pid test); kill -KILL "$p"; until_true 30 '[ "$(pid test)" != 0 ] && [ -n "$(pid test)" ] && [ "$(pid test)" != '"$p"' ]'; sleep 2; chat test g.log 'DO-YOU-KNOW said the heron' I-KNOW-THAT
step deleted; gone test gone.log; [ "$(hosts test)" = 0 ]; step DONE
