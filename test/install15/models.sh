#!/bin/bash
# Each model of the Gate's list, picked in the menu, answers: GPT on one side of it, Claude on the other.
. "${T:-/r/t}/lib.sh" models; gate_up
n=0 more=(); for name in gpt-6.3-astra gpt-6.2-sol gpt-6.1-terra gpt-6-luna claude-opus-5-6 claude-fable-5-2 claude-sonnet-5-6 claude-haiku-5-5; do n=$((n+1)); model=$n address=http://localhost:8765/codex said=MOCK-REPLY-OK; case $name in claude*) address=http://localhost:8765/anthropic said=STAND-IN-REPLY ;; esac; new a$n
  installer next first-$n.log 'Continue?' '' ${more[@]+"${more[@]}"} "${cues[@]}"; more=('What do you want to do?' $((n+1))); grep -q "$name" "$(home a$n)/agent.yaml" || { grep -n model "$(home a$n)/agent.yaml"; fail "not $name"; }
  chat a$n c$n.log hello $said; fine a$n; "$k" stop a$n >/dev/null; echo "$name at $SECONDS s"; done
if [ -s "$gate/claude/refused" ]; then cat "$gate/claude/refused"; fail 'a request was refused'; fi; sort "$gate/front.log" | uniq -c
step DONE
