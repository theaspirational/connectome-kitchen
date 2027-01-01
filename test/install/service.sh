#!/bin/bash
# An agent as a background service on a clean machine with passwordless sudo (a CI runner), from the one installation
# command of the published release over this checkout's to removal, with the same steps under launchd and under systemd: chat, Shell, a crash, a second start, a refused
# start, an update cut off half-way, one that is taken back, one that succeeds, removal, and a terminal agent that becomes
# a service. The first step that does not hold ends the run.
#   test/install/service.sh <the published release> <this checkout's>: directories of test/install/releases.sh
set -eEu -o pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd -P) here=$repo/test/install
a=$1 b=$2
work=$HOME/service-test; mkdir "$work"; cd "$work"
name=e2e
export TERM=xterm-256color
k=$HOME/.local/bin/kitchen
d=$HOME/bundle-memory/agent.yaml
root=$HOME/.local/share/connectome/$name
pack=$HOME/.local/share/connectome-state/$name/pack
[ "$(uname -s)" = Darwin ] && mac=yes || mac=

# What differs between the two managers. `label` is the agent's service in both.
label=connectome-$name
if [ -n "$mac" ]; then
  domain=gui/$(id -u)
  unit() { echo "$HOME/Library/LaunchAgents/$label.plist"; }
  shown() { launchctl print "$domain/$label"; }
  pid_of() { shown 2>/dev/null | awk '/^\tpid = /{print $3}'; }
  stop_service() { launchctl bootout "$domain/$label"; for _ in $(seq 140); do shown >/dev/null 2>&1 || return 0; sleep 0.5; done; return 1; }
  start_service() { launchctl bootstrap "$domain" "$(unit)"; }
  log() { cat "$HOME/Library/Logs/connectome/$label.log"; }
  starts() { log | grep -c ' start$'; }
else
  unit() { echo "$HOME/.config/systemd/user/$label.service"; }
  shown() { systemctl --user status --no-pager "$label"; }
  pid_of() { p=$(systemctl --user show -p MainPID --value "$label"); [ "$p" = 0 ] || echo "$p"; }
  stop_service() { systemctl --user stop "$label"; }
  start_service() { systemctl --user start "$label"; }
  log() { journalctl --user -u "$label" --no-pager -o cat 2>/dev/null || true; cat "$root"/logs/* 2>/dev/null || true; }
  starts() { systemctl --user show -p NRestarts --value "$label"; }
fi

step() { printf '\n== %s (%ss)\n' "$*" "$SECONDS"; }
strip() { sed 's/\x1b\[[0-9;?]*[a-zA-Z]//g' "$1" | tr '\r' '\n' | grep -v '^ *$' | uniq | cut -c1-240 | tail -"${2:-60}"; }
diagnose() {
  set +e; trap - ERR
  shown | head -60; head -70 "$(unit)"; log | cut -c1-600 | tail -40; ls -la "$root"; tail -20 "$root/kitchen/systemctl-calls.log"; tail -25 "$root/kitchen/kitchen.log" | cut -c1-1500
  ps -axo pid,ppid,pgid,lstart,command | grep -E 'connectome|kitchen' | grep -v grep | cut -c1-200
}
fail() { echo "FAILED: $*"; exit 1; }
trap 's=$?; [ $s = 113 ] || echo "exit $s at line $LINENO" >&2' ERR # 113: launchd has no such job
trap 'status=$?; [ $status = 0 ] || diagnose; [ -z "${gate-}" ] || kill $gate' EXIT
drive() { file=$1; python3 -I "$repo/test/kitchen/pty-drive.py" "$@" || { s=$?; strip "$file" 80; return $s; }; }
# kitchen <op> with its receipt kept; prints it only when the op refuses
kitchen() { op=$1; shift; "$k" "$op" --decl "$d" "$@" >"$work/$op.json" 2>"$work/$op.err" || { s=$?; grep -oE '"(error_code|msg|failed_step|first_code)":"[^"]*"|\{[^{}]*"ok":false[^{}]*\}' "$work/$op.json" | cut -c1-900 || true; cut -c1-6000 "$work/$op.json"; tail -5 "$work/$op.err"; return $s; }; }
hosts() { pgrep -f "$root/builds/.*/app/src/index.ts" | wc -l | tr -d ' '; }
release() { basename "$(readlink "$root/current")"; }
main_pid() { p=$(pid_of); [ -n "$p" ] && ps -ww -o command= -p "$p" | grep -q "$root/builds/.*/app/src/index.ts" && echo "$p" || true; }
wait_main() { # [not this pid]: the main process, once it is the Host
  for _ in $(seq 240); do p=$(main_pid); [ -n "$p" ] && [ "$p" != "${1-}" ] && { echo "$p"; return; }; sleep 0.5; done; return 1; }
chat() { # <log> <words> <expected> [leave]
  drive "$1" 90 idle "$2" "$3" "${4-/detach}" -- sh -c 'stty rows 34 cols 150; exec "$0" "$@"' "$k" chat --decl "$d" || fail "chat ended with $?"
  grep -q "$3" "$1"
}
installer() { # <release> <log> <cues>... -- <options>...: its install.sh, with the archives of the same directory
  local from=$1 file=$2 cues=(); shift 2
  while [ "$1" != -- ]; do cues+=("$1"); shift; done; shift
  CONNECTOME_RELEASE_URL=file://$from drive "$file" 280 "${cues[@]}" -- sh -c "$(cat "$from/install.sh")" install "$@"
}
# The questions of v0.1.0-rc.5, and below those of this checkout.
missing=(); [ -z "$mac" ] || missing=('Install the missing prerequisites?' 1)
interview=('Trust this pinned template' y 'Agent model' 1 'Agent name' "$name" 'Name for the memory' Test 'Email for' test@users.noreply.example
  'Reasoning effort' '' 'Maximum context' '' 'Shell access' 2 'nable telegram?' '' 'Model binding' 2 CODEX_GATE_TOKEN placeholder-not-a-real-token CODEX_BASE_URL http://localhost:8765/codex)
questions=('then Enter' '' 'then Enter' 4 'then Enter' '' 'your agent called?' "$name" 'Enter goes on' '' 'Enter goes on' '' 'in tokens [272000]' '' 'in tokens [160000]' '' 'then Enter' '' 'Keep these settings?' '' '(hidden): ' placeholder-not-a-real-token '(hidden): ' http://localhost:8765/codex)
again=('then Enter' '' 'then Enter' '' 'your agent called?' '' 'Enter goes on' '' 'Enter goes on' '' 'in tokens [' '' 'in tokens [' '' 'then Enter' '' 'Keep these settings?' '')
# A service with a Web UI on a computer with a browser is asked about once more.
browser=(); [ -z "$mac" ] || [ -n "${SSH_CONNECTION-}" ] || browser=('in your browser now? [Y/n]' n)
bun "$here/mock-gate.mjs" "$work/gate.log" 8765 & gate=$!

step 'an archive that is not the released one is refused'
mkdir bad; cp "$b/install.sh" bad/; for f in "$b"/*.tar.gz; do (cat "$f"; echo) >"bad/${f##*/}"; done
installer "$work/bad" bad.log 'Continue?' y -- && fail 'a changed archive was taken'; grep -q 'does not match its SHA-256' bad.log
[ -z "$(ls -A /opt/connectome/releases)" ] || fail 'something was unpacked'
step 'the published release, with its one command'
installer "$a" first.log 'Continue?' y "${missing[@]}" "${interview[@]}" 'Private repository' '' 'Open chat now?' n -- || exit 1
strip first.log 25
[ -z "$mac" ] || plutil -lint "$(unit)"
first=$(wait_main) || fail 'no running Host'
echo "Host pid $first"; ps -ww -o pid,ppid,pgid,command -p "$first" | cut -c1-300
! grep placeholder-not-a-real-token "$(unit)" || fail 'a secret is in the service file'
! shown | grep placeholder || fail 'a secret is in the job'
kitchen verify --local || fail 'verify --local'
kitchen verify || fail verify

step chat
chat chat.log 'hello from the service' MOCK-REPLY-OK
[ "$(main_pid)" = "$first" ] || fail 'the Host changed under the chat'
step 'Shell through the agent'
chat shell.log 'RUN-SHELL echo "shell $((20+3)) $(uname -s) $(id -un)"; tty; nohup sleep 7777 >/dev/null 2>&1 &' SHELL-SAID
grep SHELL-SAID gate.log | tail -1 | cut -c1-400
grep -q "SHELL-SAID.*shell 23 $(uname -s) $(id -un)" gate.log || fail 'the command did not run'
pgrep -f 'sleep 7777' >/dev/null || fail 'the background job of the shell is not there'

step 'a killed Host comes back through its launch check'
before=$(starts)
kill -KILL "$first"
second=$(wait_main "$first") || fail 'it was not started again'
echo "Host pid $second after $first"; [ "$(starts)" -gt "$before" ]
for _ in $(seq 60); do kitchen verify --local >/dev/null && break; sleep 1; done
chat again.log 'still there?' MOCK-REPLY-OK
[ "$(hosts)" = 1 ] || fail "$(hosts) Hosts"

step 'a second start is no second Host'
start_service || true
[ "$(main_pid)" = "$second" ] && [ "$(hosts)" = 1 ] || fail 'the Host changed'

step 'a changed release is refused before the Host starts'
run=$(readlink "$root/current")/run.sh; cp -p "$run" run.sh.kept; chmod u+w "$run"; echo '# changed' >>"$run"
stop_service || fail 'it does not stop'
# launchd's own stop reaches the service's process group only; Kitchen's (below) reaches everything, as systemd's does.
if [ -n "$mac" ]; then pkill -f 'sleep 7777' || true; else ! pgrep -f 'sleep 7777' || fail 'the background job of the shell outlived the service'; fi
start_service || true; sleep 15
[ -z "$(main_pid)" ] && [ "$(hosts)" = 0 ] || fail 'a refused release runs'
if [ -n "$mac" ]; then log | tail -1; shown | grep -E '^\t(state|runs|last exit code) ='; shown | grep -q '^	runs = 1$' || fail 'a refused start was repeated'; fi
cp -p run.sh.kept "$run"
kitchen start || fail 'start after the repair'
third=$(wait_main) || fail 'no running Host'; [ "$(hosts)" = 1 ]

step 'the next release: the one command shows the update and asks'
history=$(git -C "$pack" log --format=%H | wc -l | tr -d ' ') old=$(release)
installer "$b" plan.log 'Number [1]' '' 'Continue?' y 'Turn it on for this agent?' n 'then Enter' '' 'Update the agent' n -- || fail 'the plan of the update'
strip plan.log 12
[ "$(main_pid)" = "$third" ] || fail 'a plan touched the running agent'
was=$a/release
bn=/opt/connectome/releases/v0.1.0-rc.7/connectome-agent
to=(--bundle "$bn/agent.bundle" --to "$(cat "$bn/COMMIT")")
now() { echo "release $(release), was $old; Host $(main_pid); $(hosts) Hosts"; }
cut_when() { # <condition>: an update that is killed, with everything it started, once the condition holds
  "$k" update --decl "$d" "${to[@]}" >cut.json 2>&1 & u=$!
  until eval "$1" 2>/dev/null || ! kill -0 $u 2>/dev/null; do sleep 0.05; done
  kill -0 $u 2>/dev/null || { cut -c1-2000 cut.json; fail 'the update ended before it was cut off'; }
  pkill -KILL -P $u || true; kill -KILL $u || true; pkill -KILL -f 'kitchen[^ ]*mjs update' || true; wait $u 2>/dev/null || true
}
step 'an update cut off while it builds leaves the running release alone'
cut_when 'ls "$root/builds" | grep -qv "$old"'
now; [ "$(main_pid)" = "$third" ] && [ "$(release)" = "$old" ] || fail 'the running agent was touched'
step 'an update whose Host does not live is stopped, and says so'
others() { trap - ERR; pgrep -f "$root/builds/.*/app/src/index.ts" | while read -r p; do ps -ww -o command= -p "$p" | grep -q "$old" || echo "$p"; done; }
( set +e; trap - ERR; while :; do for p in $(others); do kill -KILL "$p"; done; sleep 0.02; done ) 2>/dev/null & killer=$!
if kitchen update "${to[@]}"; then taken=yes; else taken=no; fi
sleep 12; kill $killer; now
[ $taken = no ] || fail 'the update says it succeeded'
[ "$(hosts)" = 0 ] || fail 'a Host runs after a failed update'
step 'back to the earlier release by hand'
kitchen update --bundle "$was/agent.bundle" --to "$(cat "$was/COMMIT")" || fail 'the way back'
back=$(wait_main) || fail 'the earlier release does not run'; now
[ "$(release)" = "$old" ] && [ "$(hosts)" = 1 ] || fail 'the earlier release is not back'
chat back.log 'on the earlier release' MOCK-REPLY-OK
if [ -n "$mac" ]; then
  # launchd waits ten seconds before each next run of a Host that keeps ending, without a limit: made here, not met by luck.
  waiting() {
    ( set +e; trap - ERR; while :; do pkill -KILL -f "$root/builds/.*/app/src/index.ts"; sleep 0.02; done ) 2>/dev/null & killer=$!
    for _ in $(seq 400); do shown | grep -q 'state = spawn scheduled' && break; sleep 0.1; done
    kill $killer; shown | grep '^	state = spawn scheduled$' || fail 'launchd does not wait'
  }
  step 'between two runs: the agent is stopped, and started again'
  waiting; kitchen remove || fail 'no stop between two runs'
  ! shown >/dev/null 2>&1 && [ "$(hosts)" = 0 ] || fail 'something is left'
  kitchen start || fail 'no start after it'; wait_main >/dev/null || fail 'it does not run'
  step 'between two runs: started, updated, and taken back'
  waiting; kitchen start || fail 'no start between two runs'; wait_main >/dev/null || fail 'it does not run'
  waiting; kitchen update "${to[@]}" || fail 'no update between two runs'; now
  [ "$(release)" != "$old" ] && [ "$(hosts)" = 1 ] || fail 'the new release does not run alone'
  waiting; kitchen update --bundle "$was/agent.bundle" --to "$(cat "$was/COMMIT")" || fail 'no way back between two runs'; now
  [ "$(release)" = "$old" ] && [ "$(hosts)" = 1 ] || fail 'the earlier release is not back alone'
  chat between.log 'after all that' MOCK-REPLY-OK
fi
step 'the one command updates'
installer "$b" whole.log 'Number [1]' '' 'Continue?' y 'Turn it on for this agent?' y 'then Enter' '' 'Update the agent' y -- || fail update
wait_main >/dev/null || fail 'no running Host after the update'; now; strip whole.log 25
[ "$(release)" != "$old" ] && [ "$(hosts)" = 1 ] || fail 'the new release does not run alone'
# The way back is judged from the conversation as it is then: not while a Host that has just started still opens it.
chat next.log 'on the next release' MOCK-REPLY-OK
kitchen update --bundle "$was/agent.bundle" --to "$(cat "$was/COMMIT")" || fail 'the way back'
back=$(wait_main) || fail 'the earlier release does not run'
step 'an update cut off while it exchanges the Hosts'
cut_when '[ "$(pid_of)" != "$back" ]'
next=$(wait_main) || fail 'the manager did not finish what it was asked'; now
[ "$(release)" != "$old" ] && [ "$(hosts)" = 1 ] || fail 'the exchange was not finished'
step 'the one command finishes it'
installer "$b" update.log 'Number [1]' '' 'Continue?' y 'questions again' n -- || fail update
fourth=$(wait_main) || fail 'no running Host after the update'; now
[ "$(release)" != "$old" ] && [ "$(hosts)" = 1 ] || fail 'the new release does not run alone'
kitchen verify || fail 'verify after the update'
grep -q "$(cat "$bn/COMMIT")" "$d" || fail 'the declaration does not name the new release'
[ "$(git -C "$pack" log --format=%H | wc -l | tr -d ' ')" -ge "$history" ] || fail 'the memory lost commits'
strip update.log 14
[ "$(ls "$HOME/connectome")" = bundle-memory ] && [ "$(cd "$HOME/connectome/bundle-memory" && pwd -P)" = "$HOME/bundle-memory" ] || fail 'the agent is not found by its name'
"$k" readback bundle-memory >/dev/null || fail 'readback by its name'
chat updated.log 'DO-YOU-KNOW hello from the service' I-KNOW-THAT

step 'removal ends everything the agent started'
chat job.log 'RUN-SHELL nohup sleep 8888 >/dev/null 2>&1 & echo "job $((40+2))"' 'job 42'
pgrep -f 'sleep 8888' >/dev/null || fail 'the background job of the shell is not there'
kitchen remove || fail remove
[ -z "$(pid_of 2>/dev/null)" ] && [ ! -e "$(unit)" ] && [ "$(hosts)" = 0 ] || fail 'something is left'
! pgrep -fl 'mcp-stdio-server|session.cjs|okfy_mcp|sleep 8888' || fail 'something the agent started is left'
git -C "$pack" log --oneline | head -5
step 'start again after removal, on the same memory'
kitchen start || fail 'start after removal'
wait_main >/dev/null || fail 'no running Host'
chat last.log 'DO-YOU-KNOW hello from the service' I-KNOW-THAT
kitchen remove

name=terminal label=connectome-terminal d=$HOME/terminal/agent.yaml root=$HOME/terminal/system/program/terminal
questions[7]=$name
step 'a new agent that runs only in its terminal'
# Everything of root's is there since the update, so an account without sudo can do this.
mkdir nosudo; printf '#!/bin/sh\necho sudo was called >&2; exit 1\n' >nosudo/sudo; chmod 755 nosudo/sudo
PATH=$work/nosudo:$PATH installer "$b" tui.log 'Continue?' y "${questions[@]}" 'Talk to terminal now?' n -- --tui --dir "$HOME/terminal" || exit 1
[ ! -e "$(unit)" ] || fail 'it has a service'
chat tui-chat.log 'said in the terminal' MOCK-REPLY-OK /quit
[ "$(hosts)" = 0 ] || fail 'its Host outlived the terminal'
step 'the one command makes it a service, with its conversation'
installer "$b" service.log 'Continue?' y 'Make it a background service' y "${again[@]}" ${browser[@]+"${browser[@]}"} 'Talk to terminal now?' n -- --dir "$HOME/terminal" || exit 1
wait_main >/dev/null || fail 'no running Host'
chat service-chat.log 'DO-YOU-KNOW said in the terminal' I-KNOW-THAT
kitchen remove
step done
