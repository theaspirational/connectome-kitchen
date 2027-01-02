#!/bin/bash
# An installation and an update that are cut off at many moments: the next run goes on, and the agent is whole.
. "${T:-/r/t}/lib.sh" cut; gate_up
cut_at() { # <seconds after 'Build and start it' (or Enter on the update)> <release> <log> <cues>...: the whole tree of the installer is killed
  local after=$1 rel=$2 log=$3; shift 3; (trap - ERR; set +e; try "$rel" "$log" "$@" >/dev/null 2>&1) & local p=$!
  for _ in $(seq 1200); do grep -aq "${mark:-Build and start it}" "$log" 2>/dev/null && break; sleep 0.05; done; sleep "$after"
  pkill -KILL -f 'pty-drive.py' || true; pkill -KILL -f 'kitchen.*mjs install' || true; wait $p 2>/dev/null || true; }
# Each moment in a machine of its own: the name of this script ends with the seconds.
s=${S:-${0##*-}}; s=${s%.sh}
fresh next test; chat test a.log 'I say that I will remember it, said the heron.' MOCK-REPLY-OK; by_hand test before
step "an update, cut off after $s s"
cut_at $s next2 "u-$s.log" 'Continue?' '' 'What do you want to do?' '' 'Update it now' '' 'change its settings too?' ''; strip "u-$s.log" 4; sleep 1
tell test 'after the cut'; chat test c.log 'DO-YOU-KNOW said the heron' I-KNOW-THAT
commit=$(tar -xzOf "$REL"/next2/connectome-agent-*$archive.tar.gz connectome-agent/COMMIT)
if grep -q "$commit" "$(home test)/agent.yaml"; then echo 'it was done'; else
  try next2 r.log 'Continue?' '' 'What do you want to do?' '' 'Update it now' '' 'change its settings too?' '' 'now? [Y/n]' n || { strip r.log 30; fail 'going on'; }; fi
tell test 'gone on'; [ "$(version test)" = 0.33.0-memory.18 ] || fail 'not the new one'; fine test; chat test d.log 'DO-YOU-KNOW said the heron' I-KNOW-THAT 'The pelican.' MOCK-REPLY-OK
"$k" update test back keep | tail -1; tell test back; [ "$(version test)" = 0.33.0-memory.17 ]; fine test; chat test e.log 'DO-YOU-KNOW The pelican' I-KNOW-THAT; [ "$(memory test log -1 --format=%s)" = before ]
step DONE
