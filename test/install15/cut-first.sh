#!/bin/bash
# An installation and an update that are cut off at many moments: the next run goes on, and the agent is whole.
. "${T:-/r/t}/lib.sh" cut; gate_up
cut_at() { # <seconds after 'Build and start it' (or Enter on the update)> <release> <log> <cues>...: the whole tree of the installer is killed
  local after=$1 rel=$2 log=$3; shift 3; (trap - ERR; set +e; try "$rel" "$log" "$@" >/dev/null 2>&1) & local p=$!
  for _ in $(seq 1200); do grep -aq "${mark:-Build and start it}" "$log" 2>/dev/null && break; sleep 0.05; done; sleep "$after"
  pkill -KILL -f 'pty-drive.py' || true; pkill -KILL -f 'kitchen.*mjs install' || true; wait $p 2>/dev/null || true; }
step 'the first installation, cut off three times'
new test; cut_at 0.3 next i1.log 'Continue?' '' "${cues[@]}"; { ls -A "$(home test)" "$(home test)/connectome-host" 2>/dev/null || true; } | tr '\n' ' '; echo
go_on=('Continue?' '' 'then Enter' '' 'now? [Y/n]' n)
for s in 0.9 1.8; do cut_at $s next "i-$s.log" 'Continue?' '' 'What do you want to do?' ''; strip "i-$s.log" 6; { ls -A "$(home test)/connectome-host" 2>/dev/null || true; } | tr '\n' ' '; echo; done
installer next i3.log 'Continue?' '' 'What do you want to do?' '' ${last+"${last[@]}"} 'now? [Y/n]' n; strip i3.log 14; tell test; fine test; chat test a.log 'I say that I will remember it, said the heron.' MOCK-REPLY-OK
step DONE
