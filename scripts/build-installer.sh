#!/bin/sh
# build-installer.sh <release> <directory with both archives>: install.sh for that release, on standard output. The two
# digests in it are of the archives in the directory, so it is made last, from the files that will be published.
set -eu
[ $# = 2 ] || { echo 'usage: build-installer.sh <release> <directory with both archives>' >&2; exit 2; }
case $1 in ''|*[!A-Za-z0-9.-]*) echo 'build-installer: a release name is letters, digits, dots and dashes' >&2; exit 2 ;; esac
sum() { f=$2/connectome-bundle-memory-$1-$3.tar.gz; [ -f "$f" ] || { echo "build-installer: $f is missing" >&2; exit 1; }
  if command -v sha256sum >/dev/null; then sha256sum "$f"; else shasum -a 256 "$f"; fi | cut -c1-64; }
mac=$(sum "$1" "$2" macos-arm64) ubuntu=$(sum "$1" "$2" ubuntu-24.04-x86_64)
sed -e "s/^release=UNSET\$/release=$1/" -e "s/^macos_arm64=UNSET\$/macos_arm64=$mac/" -e "s/^ubuntu_x86_64=UNSET\$/ubuntu_x86_64=$ubuntu/" "$(dirname "$0")/install.sh"
