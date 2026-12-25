#!/bin/bash
# Which program macOS names when the agent, or a command it runs, asks for something that needs the person's permission,
# for each way of starting Bun, and whether the answer outlives a new Bun. Run on a CI machine.
set -u
work=$HOME/identity-test; mkdir -p "$work"; cd "$work"
bun=$(realpath "$(command -v bun)"); sw_vers; csrutil status
curl -fsSL -o old.zip https://github.com/oven-sh/bun/releases/download/bun-v1.4.4/bun-darwin-aarch64.zip && unzip -qo old.zip && old=$work/bun-darwin-aarch64/bun && "$old" --version
cat >ask.m <<'C'
// Asks macOS's permission service as a command of the agent would: ask <service>.
#include <dlfcn.h>
#include <Foundation/Foundation.h>
int main(int argc, char **argv) {
  void *tcc = dlopen("/System/Library/PrivateFrameworks/TCC.framework/TCC", RTLD_LAZY);
  void (*request)(CFStringRef, CFDictionaryRef, void (^)(Boolean)) = dlsym(tcc, "TCCAccessRequest");
  int (*preflight)(CFStringRef, CFDictionaryRef) = dlsym(tcc, "TCCAccessPreflight");
  CFStringRef service = CFStringCreateWithCString(0, argv[1], kCFStringEncodingUTF8);
  printf("%s before: %d\n", argv[1], preflight(service, 0)); fflush(stdout);
  dispatch_semaphore_t done = dispatch_semaphore_create(0);
  request(service, 0, ^(Boolean ok) { printf("%s answer: %s\n", argv[1], ok ? "allowed" : "refused"); fflush(stdout); dispatch_semaphore_signal(done); });
  if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 16 * NSEC_PER_SEC))) puts("no answer in 16 s");
  return 0;
}
C
clang -O1 -framework Foundation -o ask ask.m || exit 1
cat >asks.js <<'J'
const { spawnSync } = require('child_process');
console.log('pid', process.pid, 'Bun', Bun.version, process.execPath);
const r = spawnSync('/bin/sh', ['-c', process.argv[2] + '/ask kTCCServiceMediaLibrary'], { encoding: 'utf8', timeout: 20000 });
console.log(r.status, r.signal, (r.stdout + r.stderr).trim());
setTimeout(() => {}, 1000);
J
info() { cat <<P
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>$1</string><key>CFBundleName</key><string>Connectome $2</string><key>CFBundleDisplayName</key><string>Connectome $2</string>
<key>CFBundleExecutable</key><string>connectome</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleShortVersionString</key><string>1.0</string>
<key>LSUIElement</key><true/><key>LSMinimumSystemVersion</key><string>13.0</string>
<key>NSAppleMusicUsageDescription</key><string>A command that your agent ran reads your music folder. The agent works without it.</string>
</dict></plist>
P
}
app() { sudo mkdir -p "/opt/identity/$1/Connectome.app/Contents/MacOS"; info "net.connectome.probe.$1" "$1" | sudo tee "/opt/identity/$1/Connectome.app/Contents/Info.plist" >/dev/null; echo "/opt/identity/$1/Connectome.app/Contents/MacOS/connectome"; }
sudo mkdir -p /opt/identity/plain; sudo cp "$bun" /opt/identity/plain/bun
codesign -d --entitlements - --xml "$bun" 2>/dev/null >ent.plist
inside=$(app inside); sudo cp "$bun" "$inside"
sign() { sudo codesign -f -s - --identifier "net.connectome.probe.$1" ${2:+--entitlements "$2"} "/opt/identity/$1/Connectome.app"; }
signed=$(app signed); sudo cp "$bun" "$signed"; sign signed ent.plist
parent=$(app parent)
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
cc -O2 -o parent parent.c && sudo cp parent "$parent" && sign parent
codesign -dvv /opt/identity/parent/Connectome.app 2>&1 | grep -E 'CDHash|flags|Sealed'; spctl -a -vv /opt/identity/parent/Connectome.app; xattr -l "$parent"
press() { osascript -e "tell application \"System Events\" to repeat with p in (every process whose name is \"UserNotificationCenter\")
repeat with w in windows of p
set said to value of every static text of w
click button \"$1\" of w
return said
end repeat
end repeat" 2>&1; }
job() { # <name> <Allow|...> <program> <words>...: a launch agent as connectome-kitchen writes one, through env and sh
  name=$1 answer=$2; shift 2; words=; set -- /usr/bin/env -u NODE_OPTIONS /bin/sh -c 'exec "$@"' start "$@"
  [ -z "${direct-}" ] || shift 6
  for w in "$@"; do words="$words<string>$w</string>"; done
  cat >~/Library/LaunchAgents/probe-$name.plist <<P
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Label</key><string>probe-$name</string><key>ProgramArguments</key><array>$words</array>
<key>RunAtLoad</key><true/>${associated:+<key>AssociatedBundleIdentifiers</key><string>$associated</string>}<key>StandardOutPath</key><string>$work/$name.out</string><key>StandardErrorPath</key><string>$work/$name.out</string></dict></plist>
P
  start=$(date '+%Y-%m-%d %H:%M:%S'); rm -f "$name.out"
  launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/probe-$name.plist
  sleep 6; screencapture -x "$name.png"; echo; echo "===== $name"; echo "window: $(press "$answer")"; sleep 3; cat "$name.out"
  sudo log show --start "$start" --info --debug --style compact --predicate 'process == "tccd"' 2>/dev/null | grep -E 'MediaLibrary|AUTHREQ_ATTRIBUTION.*identity-test/ask' | grep -v preflight=yes | sed 's/^[0-9-]* //' | cut -c1-700 | awk 'NR<=9'
  launchctl bootout gui/$(id -u)/probe-$name 2>/dev/null; sleep 1
}
job plain Allow /opt/identity/plain/bun "$work/asks.js" "$work"
job inside Allow "$inside" "$work/asks.js" "$work"
job signed Allow "$signed" "$work/asks.js" "$work"
job parent Allow "$parent" /opt/identity/plain/bun "$work/asks.js" "$work"
echo; echo '##### another Bun in the same places'
sudo cp "$old" /opt/identity/plain/bun; sudo cp "$old" "$inside"; sudo cp "$old" "$signed"; sign signed ent.plist
job plain Allow /opt/identity/plain/bun "$work/asks.js" "$work"
job inside Allow "$inside" "$work/asks.js" "$work"
job signed Allow "$signed" "$work/asks.js" "$work"
job parent Allow "$parent" /opt/identity/plain/bun "$work/asks.js" "$work"
associated=net.connectome.probe.parent direct=yes job direct Allow "$parent" /opt/identity/plain/bun "$work/asks.js" "$work"
echo; echo '===== background items'; sudo sfltool dumpbtm 2>/dev/null | grep -A14 -E 'Name: .*(probe|sh|env|onnectome|bun)' | awk 'NR<=120'
echo '===== decisions'; sudo sqlite3 "$HOME/Library/Application Support/com.apple.TCC/TCC.db" "select service,client,client_type,auth_value,auth_reason,hex(csreq) from access where service like '%Media%'"
for each in *.png; do sips -Z 1100 -s format jpeg -s formatOptions 50 "$each" --out "${each%.png}.jpg" >/dev/null; done
