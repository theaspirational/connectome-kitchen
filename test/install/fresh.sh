#!/bin/bash
# What a new person meets on a clean machine with passwordless sudo (a CI runner), from the one installation command to
# removal: Node's variables in their shell, a name in their own language, the chat that the installation offers, one
# folder, short commands without --decl, Shell turned on later, and an agent and a kitchen that leave nothing behind. The first step that does not hold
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
drive chat.log 60 idle 'hello again' MOCK-REPLY-OK /detach -- sh -c 'stty rows 40 cols 100; exec "$0" chat' "$k" || fail "chat ended with $?"
person stop.log "$k" stop mii-mac; said stop.log 'The agent is stopped'
person start.log "$k" start; said start.log 'The agent is running'

step 'Shell, turned on later with the same command'
installer again.log 'Number [1]' '' 'Continue?' '' 'questions again' y 'then Enter' '' 'your agent called?' '' 'Enter goes on' ' ' 'in tokens [' '' \
  'Keep these settings?' '' 'now? [Y/n]' '' 'idle' 'RUN-SHELL echo "shell $((20+3))"' 'SHELL-SAID' '/detach' || fail "it ended with $?"
strip again.log 45
grep -q 'SHELL-SAID.*shell 23' gate.log || fail 'the command did not run'
! grep -q 'dna-missing' ./*.log || fail 'a red alert, on the third message'

if [ "$(uname)" = Darwin ]; then
  step 'what macOS asks when a command of the agent wants the music library'
  cat >ask.m <<'C'
// Asks macOS's permission service as such a command does.
#include <dlfcn.h>
#include <Foundation/Foundation.h>
int main(void) {
  void (*request)(CFStringRef, CFDictionaryRef, void (^)(Boolean)) = dlsym(dlopen("/System/Library/PrivateFrameworks/TCC.framework/TCC", RTLD_LAZY), "TCCAccessRequest");
  dispatch_semaphore_t done = dispatch_semaphore_create(0);
  request(CFSTR("kTCCServiceMediaLibrary"), 0, ^(Boolean ok) { puts(ok ? "music allowed" : "music refused"); fflush(stdout); dispatch_semaphore_signal(done); });
  return dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 40 * NSEC_PER_SEC)) != 0;
}
C
  clang -framework Foundation -o ask ask.m
  drive window.log 70 idle "RUN-SHELL $work/ask" 'music refused' /detach -- sh -c 'stty rows 40 cols 100; exec "$0" chat' "$k" & asking=$!
  asked=
  for _ in $(seq 25); do
    asked=$(osascript -e 'tell application "System Events" to repeat with p in (every process whose name is "UserNotificationCenter")
repeat with w in windows of p
set said to value of every static text of w
click (first button of w whose name starts with "Don")
return said
end repeat
end repeat' 2>&1) || true
    case $asked in *'would like'*) break;; esac; sleep 2
  done
  echo "$asked"; wait $asking || fail "asking ended with $?"
  case $asked in '“Connectome” would like to access Apple Music'*'the agent works without it'*) ;; *) fail 'macOS does not name Connectome';; esac
  step 'the answer stays for the next build, in another place on the disk'
  was=$(readlink "$folder/system/program/mii-mac/current")
  installer more.log 'Number [1]' '' 'Continue?' '' 'questions again' y 'then Enter' '' 'your agent called?' '' 'Enter goes on' '' 'in tokens [' 170000 \
    'Keep these settings?' '' 'now? [Y/n]' '' 'idle' "RUN-SHELL $work/ask | sed s/music/still/" 'still refused' '/detach' || fail "it ended with $?"
  [ "$(readlink "$folder/system/program/mii-mac/current")" != "$was" ] || fail 'the same build'
  said more.log 'its memory stays'
  step 'the scheduled backup of the memory'
  git init -q --bare "$work/copy.git"; git -C "$folder/memory" config remote.origin.url "file://$work/copy.git"
  bun -e 'const [repo, home, root, memory, url] = process.argv.slice(1), fs = require("fs");
    const { backupAgent } = await import(repo + "/dist/kitchen/backup.js"), { nameProgram } = await import(repo + "/dist/io/launchd.js");
    const program = root + "/Connectome memory backup", { name, text } = backupAgent(home, memory, url, "/usr/bin/git", program);
    nameProgram(program); fs.writeFileSync(home + "/Library/LaunchAgents/" + name + ".plist", text, { mode: 0o600 }); fs.writeFileSync("backup.name", name);' \
    "$repo" "$HOME" "$folder/system/program/mii-mac" "$folder/memory" "file://$work/copy.git"
  launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/$(cat backup.name).plist"
  for _ in $(seq 20); do [ "$(git -C copy.git rev-parse -q --verify main || true)" = "$(git -C "$folder/memory" rev-parse main)" ] && break; sleep 1; done
  git -C copy.git log --oneline main | head -2; [ "$(git -C copy.git rev-parse main)" = "$(git -C "$folder/memory" rev-parse main)" ] || fail 'the memory was not pushed'
  launchctl bootout "gui/$(id -u)/$(cat backup.name)"
  sudo sfltool dumpbtm 2>/dev/null | grep -B6 'Identifier: .*connectome-mii-mac' >item.log || true; cat item.log; said item.log 'Name: Connectome'
fi

step 'deleted, with its service, backup and logs, once its name is typed'
echo 'mine' >"$folder/letter.txt"
if drive wrong.log 60 'there too' '' 'type mii-mac' somebody -- "$k" delete mii-mac; then fail 'it said yes to another name'; fi
strip wrong.log 60; [ -d "$folder/memory/.git" ] || fail 'a wrong name deleted something'
drive delete.log 120 'there too' y 'type mii-mac' mii-mac -- "$k" delete mii-mac || fail "delete ended with $?"
strip delete.log 25
[ ! -e "$HOME/connectome" ] || fail 'its folder is left'
[ -z "$(ls "$HOME/Library/LaunchAgents" "$HOME/Library/Logs/connectome" "$HOME/.config/systemd/user" 2>/dev/null | grep '^connectome-mii-mac\|^kitchen-backup')" ] || fail 'its service is left'
if [ "$(uname)" = Darwin ] && launchctl print "gui/$(id -u)/connectome-mii-mac" >/dev/null 2>&1; then fail 'its job is left'; fi

if [ "$(uname)" = Darwin ]; then
  step 'what tccutil takes'
  lsr=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister id=connectome-kitchen.connectome-agent
  mkapp() { mkdir -p "$1/Contents/MacOS"; printf '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>%s</string><key>CFBundleName</key><string>Connectome</string><key>CFBundleExecutable</key><string>Connectome</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>' $id >"$1/Contents/Info.plist"; cp /usr/bin/true "$1/Contents/MacOS/Connectome"; }
  tccutil reset All $id 2>&1 || echo "bare: $?"
  for at in /private/tmp/diag "$HOME/Applications" "$HOME/diag"; do
    mkapp "$at/Connectome.app"; $lsr -f -v "$at/Connectome.app" 2>&1 | tail -4; echo "lsregister: $?"; tccutil reset All $id 2>&1 || echo "$at: $?"; sleep 3; tccutil reset All $id 2>&1 || echo "$at, later: $?"
    tccutil reset MediaLibrary $id 2>&1 || echo "$at, one service: $?"; $lsr -u "$at/Connectome.app" || true; rm -rf "$at/Connectome.app"
  done
fi

step 'uninstalled, and nothing left'
drive uninstall.log 120 'type uninstall' uninstall -- "$k" uninstall || fail "uninstall ended with $?"
strip uninstall.log 60
! grep -q 'did not let go' uninstall.log || fail 'macOS keeps its answers'
for each in "$HOME/connectome" "$HOME/.local/share/connectome" "$k" "$HOME/Library/Logs/connectome" /opt/connectome /usr/local/sbin/kitchen-store /usr/local/libexec/kitchen-store.mjs; do
  [ ! -e "$each" ] || fail "$each is left"; done
if ps -axo args= | grep '[/]opt/connectome/\|[/]connectome/mii-mac/'; then fail 'a process is left'; fi
step done
