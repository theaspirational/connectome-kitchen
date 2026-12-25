#!/bin/bash
# What a new person meets on a clean machine with passwordless sudo (a CI runner), from the one installation command to
# removal: Node's variables in their shell, a name in their own language, the chat that the installation offers, one
# folder, short commands without --decl, Shell turned on later, and a deleted folder. The first step that does not hold
# ends the run.
#   test/install/fresh.sh <release>: a directory of test/install/releases.sh
set -eEu -o pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd -P) here=$repo/test/install
b=$1 k=$HOME/.local/bin/kitchen folder=$HOME/connectome/mii-mac
work=$HOME/fresh-test; mkdir "$work"; cd "$work"
# Someone behind a company's proxy has these. The certificate is not there, so that using it would show.
export TERM=xterm-256color
export NODE_EXTRA_CA_CERTS=/nowhere/company.pem NODE_OPTIONS=--max-old-space-size=2048 NODE_USE_ENV_PROXY=1

step() { printf '\n== %s (%ss)\n' "$*" "$SECONDS"; }
strip() { sed 's/\x1b\[[0-9;?]*[a-zA-Z]//g' "$1" | tr '\r' '\n' | grep -v '^ *$' | grep -v '^│  [⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]' | uniq | cut -c1-200 | tail -"${2:-60}"; }
fail() { echo "FAILED: $*"; for each in *.log; do echo "--- $each"; strip "$each" 25; done; exit 1; }
bun "$here/mock-gate.mjs" "$work/gate.log" 8765 & gate=$!
trap 'kill $gate' EXIT
drive() { python3 -I "$repo/test/kitchen/pty-drive.py" "$@"; }
person() { file=$1; shift; drive "$file" 60 -- "$@" || fail "$* ended with $?"; strip "$file"; } # at a terminal, as a person sees it
installer() { # <log> <cues>...
  to=$1; shift
  CONNECTOME_RELEASE_URL=file://$b drive "$to" 200 "$@" -- sh -c "stty rows 40 cols 100; $(cat "$b/install.sh")" install
}
said() { grep -q "$2" "$1" || fail "$1 does not say: $2"; }

step 'the one command, to the first words with the agent'
installer first.log 'Continue?' '' 'then Enter' 4 'then Enter' '' 'your agent called?' 'Мій Mac' 'Enter goes on' '' 'in tokens [160000]' 40000 'in tokens [160000]' '' \
  'Keep these settings?' '' '(hidden): ' placeholder-not-a-real-token '(hidden): ' http://localhost:8765/codex 'now? [Y/n]' '' \
  'idle' 'WHO-ARE-YOU' 'I-AM' '/detach' || fail "it ended with $?"
strip first.log 400 | grep -v '^ *│ *$' | head -150
said first.log 'I-AM Мій Mac'
said first.log 'too small'
said first.log 'kitchen chat mii-mac'
said first.log 'The agent keeps running'
! grep -q '"contract"' first.log || fail 'a receipt for scripts was shown'

step 'one folder, and nothing beside it'
ls -la "$folder"
[ "$(ls "$folder" | tr '\n' ' ')" = 'agent.yaml conversation memory secrets system ' ] || fail 'other things than expected'
git -C "$folder/memory" log --oneline | head -3; [ -f "$folder/memory/core/identity/name.md" ] || fail 'no memory'
for each in kitchen-inputs bundle-memory .config/connectome-secrets .local/share/connectome-state .local/state/connectome .local/share/connectome/mii-mac; do
  [ ! -e "$HOME/$each" ] || fail "~/$each is there"; done

step 'short commands, in words'
person help.log "$k" help
person verify.log "$k" verify; said verify.log 'checks passed'
person none.log sh -c "\"$k\" start nobody || true"; said none.log 'there is no agent called nobody'
drive chat.log 60 idle 'hello again' MOCK-REPLY-OK /detach -- "$k" chat || fail "chat ended with $?"
person stop.log "$k" stop mii-mac; said stop.log 'The agent is stopped'
person start.log "$k" start; said start.log 'The agent is running'

step 'Shell, turned on later with the same command'
installer again.log 'Number [1]' '' 'Continue?' '' 'questions again' y 'then Enter' '' 'then Enter' '' 'your agent called?' '' 'Enter goes on' ' ' 'in tokens [' '' \
  'Keep these settings?' '' 'now? [Y/n]' '' 'idle' 'RUN-SHELL echo "shell $((20+3))"' 'SHELL-SAID' '/detach' || fail "it ended with $?"
strip again.log 45
grep -q 'SHELL-SAID.*shell 23' gate.log || fail 'the command did not run'

step 'stopped, and deleted with its folder'
person stop.log "$k" stop
[ -z "$(ls "$HOME/Library/LaunchAgents" "$HOME/.config/systemd/user" 2>/dev/null | grep '^connectome-mii-mac')" ] || fail 'its service is left'
rm -rf "$folder"
person gone.log sh -c "\"$k\" chat || true"
step done
