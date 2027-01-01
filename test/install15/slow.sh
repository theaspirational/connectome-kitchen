#!/bin/bash
# Commands of the chat on a slow computer, many times
. "${T:-/r/t}/lib.sh" slow; gate_up
fresh next test; chat test a.log 'I say that I will remember it, said the heron.' MOCK-REPLY-OK
for n in 1 2 3 4 5 6; do chat test new$n.log "/session new S$n" 'with a new, clean memory in' "The pelican $n." MOCK-REPLY-OK; chat test sw$n.log "DO-YOU-KNOW The pelican $n" I-KNOW-THAT '/session switch Session 1' 'Session switched' 'DO-YOU-KNOW said the heron' I-KNOW-THAT; echo "$n at $SECONDS"; done
step DONE
