#!/bin/sh
# Installs Bun <x.y.z> for Kitchen, the Host and the administrator's package helper: the official release zip from
# github.com/oven-sh/bun (bun-linux-x64, or bun-linux-x64-baseline on a CPU without AVX2), checked against that
# release's SHASUMS256.txt, installed root-owned as /usr/local/bin/bun. Ubuntu and Debian on x86-64 only. It shows the
# commands first and runs them only after a yes at the terminal; as an unprivileged account the install runs through
# sudo, which asks for the password itself.
#   sh install-bun.sh <x.y.z>           show the commands and offer to run them (needs a terminal)
#   sh install-bun.sh --yes <x.y.z>     run them without asking (the caller has asked)
#   sh install-bun.sh --print <x.y.z>   only print the commands for an administrator
# Exit 0 once /usr/local/bin/bun is that version (or, with --print, once the commands are printed), 1 otherwise.
set -eu
PATH=/usr/bin:/bin
export PATH
umask 022

say() { printf 'install-bun: %s\n' "$*" >&2; }
usage() { say 'usage: sh install-bun.sh [--print|--yes] <x.y.z>'; exit 2; }
print_only=no yes=no
case ${1-} in --print) print_only=yes; shift ;; --yes) yes=yes; shift ;; esac
[ "$#" = 1 ] || usage
version=$1
case $version in [0-9]*.[0-9]*.[0-9]*) ;; *) usage ;; esac
case $version in *[!0-9.]*|*..*|*.) usage ;; esac

field() { sed -n "s/^$1=//p" /etc/os-release 2>/dev/null | head -n 1 | sed 's/^"\(.*\)"$/\1/'; }
os_id=$(field ID); os_name=$(field PRETTY_NAME)
arch=$(uname -m)
asset=bun-linux-x64
grep -q '^flags.*\bavx2\b' /proc/cpuinfo 2>/dev/null || asset=bun-linux-x64-baseline
zip=$asset.zip
base=https://github.com/oven-sh/bun/releases/download/bun-v$version
sudo=sudo
[ "$(id -u)" != 0 ] || sudo=
install_line="install -D -o root -g root -m 0755 $asset/bun /usr/local/bin/bun"

manual() {
  printf '  %s\n' 'cd "$(mktemp -d)"' "curl -fsSLO $base/$zip" "curl -fsSLO $base/SHASUMS256.txt" \
    "grep '  $zip\$' SHASUMS256.txt | sha256sum -c -" "unzip -q $zip" "${sudo:+sudo }$install_line" >&2
}
case "$os_id:$arch" in
  ubuntu:x86_64|debian:x86_64) ;;
  *) say "connectome-kitchen installs Bun on Ubuntu or Debian (x86-64) only; this is ${os_name:-an unknown system} ($arch). Install Bun $version or newer from https://bun.com/docs/installation, owned by root at /usr/local/bin/bun or /usr/bin/bun."
     exit 1 ;;
esac
if [ "$print_only" = yes ]; then
  say "To install Bun $version (the official $zip from github.com/oven-sh/bun, checked against its SHASUMS256.txt) as /usr/local/bin/bun, run (or have an administrator run):"
  manual
  exit 0
fi
if [ -x /usr/bin/curl ]; then fetch_cmd='curl -fsSL --proto =https --tlsv1.2 -o'
elif [ -x /usr/bin/wget ]; then fetch_cmd='wget -q --https-only -O'
else say "downloading needs curl or wget (sudo apt-get install -y curl). Then run:"; manual; exit 1
fi
# The zip is unpacked with unzip, or else with the machine's Python (its zipfile module checks each member's CRC-32).
if [ -x /usr/bin/unzip ]; then unzip_cmd=unzip
elif [ -x /usr/bin/python3 ]; then unzip_cmd=python3
else say "unpacking the zip needs unzip or python3 (sudo apt-get install -y unzip). Then run:"; manual; exit 1
fi
if [ "$yes" = no ] && { ! [ -t 0 ] || ! [ -t 2 ]; }; then
  say "no terminal to confirm at. To install Bun $version as /usr/local/bin/bun, run (or have an administrator run):"
  manual
  exit 1
fi

dir=$(mktemp -d /tmp/kitchen-bun.XXXXXX)
trap 'rm -rf "$dir"' EXIT
trap 'exit 1' HUP INT TERM
if [ "$yes" = no ]; then
say "Bun $version: the official $zip from github.com/oven-sh/bun, checked against its SHASUMS256.txt, installed root-owned as /usr/local/bin/bun."
say "It will run:"
printf '  %s\n' "$fetch_cmd $dir/SHASUMS256.txt $base/SHASUMS256.txt" "$fetch_cmd $dir/$zip $base/$zip" \
  "(cd $dir && grep '  $zip\$' SHASUMS256.txt | sha256sum -c -)   # refused on a mismatch" \
  "extract $asset/bun from $dir/$zip ($unzip_cmd)" \
  "${sudo:+sudo }install -D -o root -g root -m 0755 $dir/$asset/bun /usr/local/bin/bun" >&2
printf 'install-bun: Install Bun %s with these commands? [y/N] ' "$version" >&2
answer=
read -r answer || answer=
case $answer in y|Y|yes|Yes|YES) ;; *) say 'Not installed. Run the commands above (or have an administrator run them), then start again.'; exit 1 ;; esac
fi
if [ -n "$sudo" ]; then
  [ -x /usr/bin/sudo ] || { say 'sudo is not available here. Have an administrator run:'; manual; exit 1; }
  say "sudo may ask for the password of $(id -un)."
  /usr/bin/sudo -v || { say 'sudo did not grant administrator rights. Have an administrator run:'; manual; exit 1; }
fi
$fetch_cmd "$dir/SHASUMS256.txt" "$base/SHASUMS256.txt" || { say "could not download $base/SHASUMS256.txt; nothing was installed"; exit 1; }
$fetch_cmd "$dir/$zip" "$base/$zip" || { say "could not download $base/$zip; nothing was installed"; exit 1; }
[ "$(grep -c "  $zip\$" "$dir/SHASUMS256.txt")" = 1 ] || { say "SHASUMS256.txt lists no single SHA-256 for $zip; nothing was installed"; exit 1; }
if ! (cd "$dir" && grep "  $zip\$" SHASUMS256.txt | sha256sum -c --status -); then
  say "checksum mismatch: $zip is not the file SHASUMS256.txt lists ($(grep "  $zip\$" "$dir/SHASUMS256.txt" | cut -c1-64)); it was deleted and nothing was installed"
  exit 1
fi
[ "$yes" = yes ] || say "checksum OK: $(sha256sum "$dir/$zip" | cut -c1-64)  $zip"
if [ "$unzip_cmd" = unzip ]; then
  (cd "$dir" && unzip -q -o "$zip" "$asset/bun") || { say "could not unpack $asset/bun from $zip"; exit 1; }
else
  python3 -I -c 'import sys, zipfile
z = zipfile.ZipFile(sys.argv[1]); m = sys.argv[2]
data = z.read(m)  # checks the CRC-32
open(sys.argv[3], "wb").write(data)' "$dir/$zip" "$asset/bun" "$dir/bun" && mkdir -p "$dir/$asset" && mv "$dir/bun" "$dir/$asset/bun" ||
    { say "could not unpack $asset/bun from $zip"; exit 1; }
fi
chmod 0755 "$dir/$asset/bun"
got=$("$dir/$asset/bun" --version 2>/dev/null) || { say "$asset/bun does not run on this machine"; exit 1; }
[ "$got" = "$version" ] || { say "$asset/bun is Bun $got, not $version; nothing was installed"; exit 1; }
${sudo:+/usr/bin/sudo} /usr/bin/install -D -o root -g root -m 0755 "$dir/$asset/bun" /usr/local/bin/bun ||
  { say 'installing /usr/local/bin/bun failed'; exit 1; }
got=$(/usr/local/bin/bun --version) || { say '/usr/local/bin/bun does not run'; exit 1; }
[ "$got" = "$version" ] || { say "/usr/local/bin/bun is Bun $got, not $version"; exit 1; }
[ "$yes" = yes ] || say "installed Bun $got at /usr/local/bin/bun"
