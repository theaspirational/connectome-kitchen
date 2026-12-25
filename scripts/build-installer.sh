#!/bin/sh
# build-installer.sh <release> <directory with both archives>: install.sh for that release, on standard output. The two
# digests in it are of the archives in the directory, so it is made last, from the files that will be published. The
# versions its first screen lists come from the archives too, and have to be the same in both.
set -eu
[ $# = 2 ] || { echo 'usage: build-installer.sh <release> <directory with both archives>' >&2; exit 2; }
case $1 in ''|*[!A-Za-z0-9.-]*) echo 'build-installer: a release name is letters, digits, dots and dashes' >&2; exit 2 ;; esac
sum() { f=$2/connectome-agent-$1-$3.tar.gz; [ -f "$f" ] || { echo "build-installer: $f is missing" >&2; exit 1; }
  if command -v sha256sum >/dev/null; then sha256sum "$f"; else shasum -a 256 "$f"; fi | cut -c1-64; }
# "host": "1.2.3" of RELEASE.json as host=1.2.3
versions() { tar -xzOf "$2/connectome-agent-$1-$3.tar.gz" connectome-agent/RELEASE.json | sed -n '/^  "versions": {/,/^  }/s/^    "\([a-z-]*\)": "\([0-9.]*\)",\{0,1\}$/\1=\2/p'; }
mac=$(sum "$1" "$2" macos-arm64) ubuntu=$(sum "$1" "$2" ubuntu-24.04-x86_64)
all=$(versions "$1" "$2" macos-arm64)
[ "$all" = "$(versions "$1" "$2" ubuntu-24.04-x86_64)" ] || { echo 'build-installer: the archives hold different versions' >&2; exit 1; }
v() { got=$(printf '%s\n' "$all" | sed -n "s/^$1=//p"); [ -n "$got" ] || { echo "build-installer: RELEASE.json names no version of $1" >&2; exit 1; }; printf %s "$got"; }
line="host=$(v host) agent_framework=$(v agent-framework) context_manager=$(v context-manager) membrane=$(v membrane) chronicle=$(v chronicle) okfy=$(v okfy) bun_version=$(v bun) python_version=$(v python)"
sed -e "s/^release=UNSET\$/release=$1/" -e "s/^macos_arm64=UNSET\$/macos_arm64=$mac/" -e "s/^ubuntu_x86_64=UNSET\$/ubuntu_x86_64=$ubuntu/" -e "s/^host=UNSET .*\$/$line/" "$(dirname "$0")/install.sh"
