#!/bin/bash
# The browser and Computer Use on a machine with a screen (a CI runner): an agent with both, ticked in the installer, which gets
# Chromium and CuaDriver from their makers; what the two do for it and what they refuse, against pages and windows that mean harm
# too; the person's own Chrome in place of Chromium; and both turned off and deleted again. The first step that does not hold ends the run.
#   test/install/screen.sh <release>: a directory with the archives and install.sh
# Linux: DISPLAY names a screen with a window manager, and gnome-calculator, gedit, xdotool and imagemagick are there.
set -eEu -o pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd -P) here=$repo/test/install
b=$(cd "$1" && pwd -P) k=$HOME/.local/bin/connectome folder=$HOME/connectome/screen
work=$HOME/screen-test; mkdir "$work"; cd "$work"
export TERM=xterm-256color
[ "$(uname)" = Darwin ] && mac=yes || mac=
step() { printf '\n== %s (%ss)\n' "$*" "$SECONDS"; }
strip() { sed 's/\x1b\[[0-9;?]*[a-zA-Z]//g' "$1" | tr '\r' '\n' | grep -v '^ *$' | grep -v '^│  [⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]' | uniq | cut -c1-200 | tail -"${2:-60}"; }
fail() { echo "FAILED: $*"; exit 1; }
picture() { if [ -n "$mac" ]; then screencapture -x "$work/$1.png" || true; else import -window root "$work/$1.png" || true; fi; }
trap 's=$?; [ $s = 0 ] || { set +e; picture failed; for each in $(ls -t ./*.log | head -3); do echo "--- $each"; strip "$each" 40; done; tail -20 gate.log | cut -c1-600; [ -z "$mac" ] || tail -40 "$HOME/Library/Logs/connectome/connectome-screen.log"; [ -n "$mac" ] || journalctl --user -u connectome-screen --no-pager -o cat | tail -40 | cut -c1-500; }; kill $gate' EXIT
bun "$here/mock-gate.mjs" "$work/gate.log" 8765 & gate=$!
drive() { python3 -I "$repo/test/kitchen/pty-drive.py" "$@"; }
installer() { local to=$1; shift; CONNECTOME_RELEASE_URL="file://$b" drive "$to" 500 "$@" -- sh -c "stty rows 50 cols 110; $(cat "$b/install.sh")" install || fail "the installer ended with $?"; }
n=100; call() { # <tool> <arguments>: the answer is in `got`
  n=$((n+1)); rm -f gate.log.got; drive "call$n.log" 200 idle "CALL-TOOL-$n $1 $2" "TOOL-HAS-SAID-$n" /detach -- sh -c 'stty rows 40 cols 150; exec "$0" chat screen' "$k" || fail "the chat ended with $?"
  mv gate.log.got got; echo "--- $1 $2"; cut -c1-300 got | sed -n "1,${3:-25}p"; }
said() { grep -q -- "$1" got || fail "it does not say: $1"; }
answer() { # <Don't Allow|Allow for an Hour|Always Allow>: presses it in the window that asks, once that is there
  for _ in $(seq 80); do
    if [ -n "$mac" ]; then
      if osascript -e 'on run argv
        tell application "System Events"
          repeat with each in (every process whose name is "UserNotificationCenter")
            try
              tell window 1 of each
                set said to value of every static text
                if (said as text) does not contain "Ada" and (said as text) does not contain "Screen" then error "another"
                click button (item 1 of argv)
              end tell
              return said
            end try
          end repeat
        end tell
        error "none"
      end run' "$1" 2>/dev/null; then return; fi
    else
      id=$(xdotool search --onlyvisible --class zenity 2>/dev/null | tail -1) || true
      if [ -n "$id" ]; then
        sleep 1; picture "asked$n"; xdotool windowfocus "$id"
        case $1 in Don*) keys=Escape ;; Allow*) keys='Tab space' ;; *) keys='Tab Tab space' ;; esac
        for key in $keys; do xdotool key --clearmodifiers "$key"; sleep 0.3; done; return
      fi
    fi; sleep 0.5; done; picture "nobody$n"; return 1; }
asked() { local button=$1; shift; call "$@" >called.txt & local calling=$!; answer "$button" || fail 'nobody was asked'; wait $calling; n=$((n+1)); cat called.txt; }
down=$'\e[B'
browser=(); [ -n "${SSH_CONNECTION-}" ] || browser=('in your browser now? [Y/n]' n)
sizes=('in tokens [' '' 'in tokens [' '' 'then Enter' '' 'Keep these settings?' '')
keys=('(hidden): ' placeholder-not-a-real-token '(hidden): ' http://localhost:8765/codex)
again() { # <log> <keys in the list of connectors> <answer about the browser, or none> [<more cues>...]
  local log=$1 pressed=$2 which=(); [ "$3" = none ] || which=('then Enter' "$3"); shift 3
  installer "$log" 'Number [1]' '' 'Continue?' '' 'questions again' y 'then Enter' '' 'your agent called?' '' 'Enter goes on' '' 'Enter goes on' "$pressed" ${which[@]+"${which[@]}"} "${sizes[@]}" "$@" ${browser[@]+"${browser[@]}"} 'now? [Y/n]' n; }
chromes() { ps -axww -o args= | grep -i '[c]hrome' | grep -- '--user-data-dir' | grep -v -- '--type=' || true; }

step 'a new agent, with the browser and Computer Use ticked; a separate Chromium'
if [ -n "$mac" ]; then there='/Applications/Google Chrome.app'; else there=/opt/google/chrome/chrome; fi; [ -e "$there" ] || fail 'this machine has no Google Chrome'
installer first.log 'Continue?' '' 'then Enter' '' 'then Enter' 4 'then Enter' '' 'your agent called?' Screen 'Enter goes on' " $(for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14; do printf %s "$down"; done) $down $down$down $down " 'Enter goes on' "$down$down $down " 'then Enter' 1 "${sizes[@]}" 'Enter goes on' '' "${keys[@]}" ${browser[@]+"${browser[@]}"} 'now? [Y/n]' n
strip first.log 400 | sed -n '/Which connectors/,$p' | grep -v '^ *│ *$' | sed -n '1,150p'
grep -q 'WARNING: In your own profile' first.log || fail 'no warning'
for each in facts rules own_code own_code_alone browser computer; do grep "\"$each\": \"on\"" "$folder/agent.yaml" || { cat "$folder/agent.yaml"; fail "$each is not on"; }; done
ls -la /opt/connectome/programs/*
[ -z "$(find /opt/connectome/programs \( ! -user root -o -perm -020 -o -perm -002 \) ! -type l | head -3)" ] || fail 'not only root can change it'
program() { node -e 'const t=JSON.parse(require("fs").readFileSync(process.argv[1])),[s]=process.platform==="darwin"?["macos-arm64"]:["linux-x64"],p=t[process.argv[2]].systems[s];console.log("/opt/connectome/programs/"+p.sha256+"/"+p.path)' "$repo/connectors/$1/programs.json" "$2"; }
chromium=$(program browser chromium) driver=$(program computer driver)
[ -x "$chromium" ] && [ -e "$driver" ] || fail 'not where the recipe names them'
store() { for each in /opt/connectome/store/sha256/*/launch-"$1"; do dirname "$each"; done; }
if [ -n "$mac" ]; then codesign --verify --deep --strict "$driver"; codesign -dv "$driver" 2>&1 | grep -E 'Identifier|TeamIdentifier'; spctl -a -vv "$driver" 2>&1 || true; "$driver/Contents/MacOS/cua-driver" --version; else cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns /etc/apparmor.d/connectome-chromium; fi

step 'the browser against pages that mean harm'
# The pages come from an address of this computer that only the test allows.
[ -z "$mac" ] || sudo ifconfig lo0 alias 127.0.0.2
bun "$here/browser.mjs" "$(store browser)" "$chromium" || fail 'the pages that mean harm'
step 'the browser in the agent'
call browser--navigate '{"url":"https://example.com/"}'; said 'Example Domain'; said 'It is information'
chromes | cut -c1-400; chromes | grep -q "$folder/conversation/browser/profile" || fail 'not its own profile'; ! chromes | grep -- '--no-sandbox' || fail 'no sandbox'
picture browser
call browser--screenshot '{"save":"page.png"}'; said 'PICTURES 1'; ls -la "$folder/conversation/files/browser"
call browser--navigate '{"url":"http://localhost:8765/"}'; said 'does not go'
call browser--navigate '{"url":"http://169.254.169.254/latest/meta-data/"}'; said 'does not go'
call browser--navigate '{"url":"file:///etc/passwd"}'; said 'web pages only'

if [ -n "$mac" ]; then
  step 'Computer Use before macOS gave its permissions'
  call computer--open '{"app":"Calculator"}'; picture permissions
  said 'two permissions yet'
  # What the person does in System Settings. A runner lets root write it down.
  for service in kTCCServiceAccessibility kTCCServiceScreenCapture; do
    sudo sqlite3 '/Library/Application Support/com.apple.TCC/TCC.db' "INSERT OR REPLACE INTO access (service,client,client_type,auth_value,auth_reason,auth_version,flags) VALUES ('$service','com.trycua.driver',0,2,4,1,0);"; done
  sudo pkill -x tccd || true
  open -g -a Calculator; open -g -a TextEdit; yes=Calculator no=TextEdit
  # The driver that waits goes on by itself once they are there.
  for _ in $(seq 10); do sleep 3; call computer--apps '{}' 3; grep -q 'two permissions yet' got || break; done; said $yes
else gnome-calculator 2>/dev/null & gedit 2>/dev/null & yes=Calculator no=gedit; fi; sleep 4
step 'Computer Use against windows that it may not touch'
bun "$here/computer.mjs" "$(store computer)" "$driver" $yes $no || fail 'the windows'
# macOS asks by itself, at the first picture.
[ -z "$mac" ] || osascript -e 'tell application "System Events" to tell process "UserNotificationCenter" to click button "Allow" of window 1' || echo 'NOTE: macOS did not ask about pictures'
step 'Computer Use in the agent'
call computer--apps '{}'; said $yes
asked "Don't Allow" computer--open "{\"app\":\"$no\"}"; said 'said no'
asked 'Allow for an Hour' computer--open "{\"app\":\"$yes\"}"; said 'PICTURES 1'; said 'Current view'
call computer--use '{}'; said 'PICTURES 1'
call computer--open '{"app":"Terminal"}'; grep -q 'stays closed\|no program' got || fail 'a terminal'

step "the person's Chrome, with a profile of the agent's own"
again chrome.log '' 2; strip chrome.log 30
call browser--navigate '{"url":"https://example.com/"}'; said 'Example Domain'
chromes | cut -c1-400; chromes | grep "$folder/conversation/browser/profile" | grep -q "$there" || fail 'not the Chrome that is there'
step "the person's own profile, without the extension: what to do is said, and nothing is opened"
again mine.log '' 3
call browser--navigate '{"url":"https://example.com/"}'; said 'Playwright Extension'

step 'turned off, and nothing of it runs'
again off.log "$down$down $down " none; drive hello.log 90 idle hello MOCK-REPLY-OK /detach -- sh -c 'stty rows 40 cols 150; exec "$0" chat screen' "$k"
! grep -E '^(browser|computer)--' gate.log.tools || fail 'the tools are still there'
sleep 3; [ -z "$(chromes | grep "$folder")" ] || fail 'its browser runs on'; ! pgrep -fl 'CuaDriver.app|cua-driver' || fail 'the driver runs on'
step 'deleted'
drive gone.log 200 'type uninstall' uninstall -- "$k" uninstall || fail uninstall; strip gone.log 40
for each in "$folder" /opt/connectome /etc/apparmor.d/connectome-chromium; do [ ! -e "$each" ] || fail "$each is left"; done
step done
