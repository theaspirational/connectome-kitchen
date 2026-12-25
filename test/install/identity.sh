#!/bin/bash
# Which program macOS names when the agent, or a command it runs, asks for something that needs the person's permission:
# the attribution that macOS's own permission service logs, for each way of starting Bun. Run on a CI machine.
set -u
work=$HOME/identity-test; mkdir -p "$work"; cd "$work"
bun=$(realpath "$(command -v bun)"); sw_vers
codesign -dv "$bun" 2>&1 | grep -E 'Identifier|Authority|TeamIdentifier|flags|Info.plist'
cat >asks.js <<'J'
const { spawnSync } = require('child_process'), fs = require('fs'), os = require('os');
console.log('pid', process.pid, 'execPath', process.execPath);
const say = (what, f) => { const at = Date.now(); let out; try { out = f(); } catch (e) { out = e.code || e.message; } console.log(what, JSON.stringify(out), Date.now() - at + ' ms'); };
say('own read of Documents', () => fs.readdirSync(os.homedir() + '/Documents').length);
say('ls Desktop from a child', () => { const r = spawnSync('/bin/sh', ['-c', 'ls -la ~/Desktop'], { encoding: 'utf8', timeout: 8000 }); return [r.status, r.signal, (r.stderr || '').slice(0, 120)]; });
say('ls Downloads from a grandchild of its own session', () => { const r = spawnSync('/usr/bin/python3', ['-c', 'import os,subprocess; os.setsid() if os.getpid()!=os.getpgrp() else None; print(subprocess.run(["/bin/ls", os.path.expanduser("~/Downloads")],capture_output=True,text=True,timeout=8))'], { encoding: 'utf8', timeout: 12000 }); return [r.status, r.signal, (r.stdout || '').slice(0, 160)]; });
say('find in Music', () => { const r = spawnSync('/usr/bin/find', [os.homedir() + '/Music'], { encoding: 'utf8', timeout: 8000 }); return [r.status, r.signal, (r.stdout + r.stderr).slice(0, 200)]; });
setTimeout(() => {}, 1000);
J
mkdir -p ~/Music/Music ~/Desktop ~/Documents ~/Downloads
info() { cat <<P
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>$1</string><key>CFBundleName</key><string>Connectome</string><key>CFBundleDisplayName</key><string>Connectome</string>
<key>CFBundleExecutable</key><string>connectome</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleShortVersionString</key><string>1.0</string>
<key>LSUIElement</key><true/><key>LSMinimumSystemVersion</key><string>13.0</string>
</dict></plist>
P
}
app() { sudo mkdir -p "/opt/identity/$1/Connectome.app/Contents/MacOS"; info "$2" | sudo tee "/opt/identity/$1/Connectome.app/Contents/Info.plist" >/dev/null; echo "/opt/identity/$1/Connectome.app/Contents/MacOS/connectome"; }
sudo mkdir -p /opt/identity/plain; sudo cp "$bun" /opt/identity/plain/bun
# inside: Bun as it is signed by its maker, in an app of its own name. signed: the same, signed again without an identity.
inside=$(app inside net.connectome.probe.inside); sudo cp "$bun" "$inside"
signed=$(app signed net.connectome.probe.signed); sudo cp "$bun" "$signed"
codesign -d --entitlements - --xml "$bun" 2>/dev/null >ent.plist; plutil -p ent.plist
sudo codesign -f -s - --identifier net.connectome.probe.signed --entitlements ent.plist "/opt/identity/signed/Connectome.app"; codesign -dvvv /opt/identity/signed/Connectome.app 2>&1 | grep -E 'Identifier|CDHash=|flags|Info.plist|Sealed'
# parent: a small program in the app that starts Bun and stays.
parent=$(app parent net.connectome.probe.parent)
cat >parent.c <<'C'
#include <signal.h>
#include <spawn.h>
#include <stdlib.h>
#include <sys/wait.h>
#include <unistd.h>
extern char **environ;
static pid_t child;
static void pass(int s) { if (child > 0) kill(child, s); }
int main(int argc, char **argv) {
  if (argc < 2) return 64;
  signal(SIGTERM, pass); signal(SIGINT, pass); signal(SIGHUP, pass);
  if (posix_spawn(&child, argv[1], 0, 0, argv + 1, environ)) return 71;
  int s; while (waitpid(child, &s, 0) < 0) {}
  if (WIFSIGNALED(s)) { signal(WTERMSIG(s), SIG_DFL); kill(getpid(), WTERMSIG(s)); }
  return WEXITSTATUS(s);
}
C
cc -O2 -o parent parent.c && sudo cp parent "$parent" && sudo codesign -f -s - --identifier net.connectome.probe.parent /opt/identity/parent/Connectome.app
file "$parent"
job() { # <name> <program> <words>...: a launch agent as connectome-kitchen writes one, through env and sh
  name=$1; shift; words=; for w in /usr/bin/env -u NODE_OPTIONS /bin/sh -c 'exec "$@"' start "$@"; do words="$words<string>$(printf %s "$w" | sed 's/&/\&amp;/g;s/</\&lt;/g')</string>"; done
  [ -z "${direct-}" ] || { words=; for w in "$@"; do words="$words<string>$w</string>"; done; }
  cat >~/Library/LaunchAgents/probe-$name.plist <<P
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Label</key><string>probe-$name</string><key>ProgramArguments</key><array>$words</array>
<key>RunAtLoad</key><true/>${associated:+<key>AssociatedBundleIdentifiers</key><string>$associated</string>}<key>StandardOutPath</key><string>$work/$name.out</string><key>StandardErrorPath</key><string>$work/$name.out</string></dict></plist>
P
  start=$(date '+%Y-%m-%d %H:%M:%S')
  launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/probe-$name.plist
  sleep 9; screencapture -x "$name.png" 2>/dev/null; sleep 30; screencapture -x "$name-2.png" 2>/dev/null
  echo; echo "===== $name"; cat "$name.out"
  sudo log show --start "$start" --info --debug --style compact --predicate 'process == "tccd"' >"$name.tcc" 2>/dev/null
  grep -E 'AUTHREQ_(ATTRIBUTION|PROMPTING|SUBJECT|RESULT)|Prompting|prompt' "$name.tcc" | grep -v 'preflight=yes' | sed 's/^[0-9-]* //' | cut -c1-900 | head -${lines:-14}
  launchctl bootout gui/$(id -u)/probe-$name 2>/dev/null; pkill -f asks.js
  osascript -e 'tell application "System Events" to key code 53' 2>/dev/null
}
job plain /opt/identity/plain/bun "$work/asks.js"
job inside "$inside" "$work/asks.js"
job signed "$signed" "$work/asks.js"
job parent "$parent" /opt/identity/plain/bun "$work/asks.js"
associated=net.connectome.probe.parent direct=yes job direct "$parent" /opt/identity/plain/bun "$work/asks.js"
echo; echo '===== background items'; sudo sfltool dumpbtm 2>/dev/null | grep -B3 -A16 'probe-' | head -150
echo '===== decisions'; sudo sqlite3 "$HOME/Library/Application Support/com.apple.TCC/TCC.db" 'select service,client,client_type,auth_value,auth_reason,hex(csreq) from access' | tail -30
for each in *.png; do sips -Z 900 -s format jpeg -s formatOptions 45 "$each" --out "${each%.png}.jpg" >/dev/null; done; ls -la *.jpg
