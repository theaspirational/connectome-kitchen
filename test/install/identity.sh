#!/bin/bash
# Which name macOS gives a launch agent in Login Items, for each way of naming its program. Run on a CI machine.
set -u
work=$HOME/identity-test; mkdir -p "$work/app/Connectome.app/Contents/MacOS" "$work/link" "$work/script"; cd "$work"; sw_vers
bun=$(realpath "$(command -v bun)")
cat >app/Connectome.app/Contents/Info.plist <<'P'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>connectome-kitchen.connectome-agent</string><key>CFBundleName</key><string>Connectome</string>
<key>CFBundleExecutable</key><string>Connectome</string><key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/></dict></plist>
P
cp "$bun" app/Connectome.app/Contents/MacOS/Connectome
ln -s /usr/bin/env link/Connectome
printf '#!/bin/sh\nexec /usr/bin/env "$@"\n' >script/Connectome; chmod 755 script/Connectome
job() { # <name> <associated or ""> <word>...
  name=$1 associated=$2 words=; shift 2; for w in "$@"; do words="$words<string>$w</string>"; done
  cat >~/Library/LaunchAgents/probe-$name.plist <<P
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Label</key><string>probe-$name</string><key>ProgramArguments</key><array>$words</array>
<key>RunAtLoad</key><true/>${associated:+<key>AssociatedBundleIdentifiers</key><string>$associated</string>}<key>StandardOutPath</key><string>$work/$name.out</string><key>StandardErrorPath</key><string>$work/$name.out</string></dict></plist>
P
  launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/probe-$name.plist; sleep 3; screencapture -x "$name.png"; echo "$name: $(cat "$name.out")"
}
end='console.log(process.pid); setTimeout(() => {}, 20000)'; echo "$end" >end.js
job link '' "$work/link/Connectome" -u NODE_OPTIONS /bin/sh -c 'exec "$@"' start "$work/app/Connectome.app/Contents/MacOS/Connectome" "$work/end.js"
job script '' "$work/script/Connectome" -u NODE_OPTIONS /bin/sh -c 'exec "$@"' start "$work/app/Connectome.app/Contents/MacOS/Connectome" "$work/end.js"
job app '' "$work/app/Connectome.app/Contents/MacOS/Connectome" "$work/end.js"
job unregistered connectome-kitchen.connectome-agent /usr/bin/env "$work/app/Connectome.app/Contents/MacOS/Connectome" "$work/end.js"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$work/app/Connectome.app"; echo "registered: $?"
job registered connectome-kitchen.connectome-agent /usr/bin/env "$work/app/Connectome.app/Contents/MacOS/Connectome" "$work/end.js"
sudo sfltool dumpbtm 2>/dev/null >btm.txt; grep -B12 -A8 'probe-.*plist' btm.txt | cut -c1-200
for each in *.png; do sips -Z 1100 -s format jpeg -s formatOptions 50 "$each" --out "${each%.png}.jpg" >/dev/null; done
