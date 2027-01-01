#!/bin/bash
# An agent of the thirteenth trial: first beside a new one, then deleted with the new command; and, with S=first, deleted before.
. "${T:-/r/t}/lib.sh" macr; gate_up
step 'an agent of the thirteenth'; new macr; installer t13 old.log 'Continue?' '' "${cues[@]}"; chat macr a.log 'I say that I will remember it, said the heron.' MOCK-REPLY-OK
was=$(pid macr); sum=$(sha256sum "$(home macr)/agent.yaml")
if [ "${0##*-}" = first.sh ]; then
  step 'deleted with its own command, and then the new installer'; gone macr gone.log; fresh next test; ls -A "$HOME/connectome"
else
  step 'the new installer: it is named, and stays as it is'; new test; installer next new.log 'Continue?' '' "${cues[@]}"; strip new.log 4000 | grep -A4 'earlier release'
  [ "$(sha256sum "$(home macr)/agent.yaml")" = "$sum" ] && [ "$(pid macr)" = "$was" ] || fail 'it was touched'; chat macr b.log 'DO-YOU-KNOW said the heron' I-KNOW-THAT
  step 'deleted with the new command'; gone macr gone.log; strip gone.log 14
fi
chat test c.log hello MOCK-REPLY-OK; fine test; [ "$("$k" list | grep -o '"name"' | wc -l)" = 1 ]; if ls "$HOME/.config/systemd/user" | grep macr; then fail 'its service is left'; fi
step DONE
