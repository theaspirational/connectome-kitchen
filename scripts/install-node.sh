#!/bin/sh
# Installs Node.js <x.y.z> for Kitchen and the administrator's package helper: the official binary archive from
# nodejs.org, checked against that release's SHASUMS256.txt, unpacked root-owned into /usr/local (bin/node, npm, npx).
# Ubuntu and Debian on x86-64 only. It shows the commands first and runs them only after a yes at the terminal; as an
# unprivileged account the unpacking runs through sudo, which asks for the password itself.
#   sh install-node.sh <x.y.z>           check nothing, show the commands and offer to run them (needs a terminal)
#   sh install-node.sh --print <x.y.z>   only print the commands for an administrator
# Exit 0 once /usr/local/bin/node is that version (or, with --print, once the commands are printed), 1 otherwise.
set -eu
PATH=/usr/bin:/bin
export PATH
umask 022

say() { printf 'install-node: %s\n' "$*" >&2; }
usage() { say 'usage: sh install-node.sh [--print] <x.y.z>'; exit 2; }
print_only=no
if [ "${1-}" = --print ]; then print_only=yes; shift; fi
[ "$#" = 1 ] || usage
version=$1
case $version in [0-9]*.[0-9]*.[0-9]*) ;; *) usage ;; esac
case $version in *[!0-9.]*|*..*|*.) usage ;; esac

field() { sed -n "s/^$1=//p" /etc/os-release 2>/dev/null | head -n 1 | sed 's/^"\(.*\)"$/\1/'; }
os_id=$(field ID); os_name=$(field PRETTY_NAME)
arch=$(uname -m)
name=node-v$version-linux-x64
archive=$name.tar.gz
base=https://nodejs.org/dist/v$version
sudo=sudo
[ "$(id -u)" != 0 ] || sudo=
members="$name/bin $name/include $name/lib $name/share"
untar="tar -xzf $archive -C /usr/local --strip-components=1 --no-same-owner --no-overwrite-dir $members"

manual() {
  printf '  %s\n' 'cd "$(mktemp -d)"' "curl -fsSLO $base/$archive" "curl -fsSLO $base/SHASUMS256.txt" \
    "grep '  $archive\$' SHASUMS256.txt | sha256sum -c -" "${sudo:+sudo }$untar" >&2
}
case "$os_id:$arch" in
  ubuntu:x86_64|debian:x86_64) ;;
  *) say "Kitchen installs Node.js on Ubuntu or Debian (x86-64) only; this is ${os_name:-an unknown system} ($arch). Install Node.js $version or newer from https://nodejs.org/en/download, owned by root at /usr/local/bin/node or /usr/bin/node."
     exit 1 ;;
esac
if [ "$print_only" = yes ]; then
  say "To install Node.js $version (the official archive from nodejs.org, checked against its SHASUMS256.txt) into /usr/local, run (or have an administrator run):"
  manual
  exit 0
fi
if [ -x /usr/bin/curl ]; then fetch_cmd='curl -fsSL --proto =https --tlsv1.2 -o'
elif [ -x /usr/bin/wget ]; then fetch_cmd='wget -q --https-only -O'
else say "downloading needs curl or wget (sudo apt-get install -y curl). Then run:"; manual; exit 1
fi
if ! [ -t 0 ] || ! [ -t 2 ]; then
  say "no terminal to confirm at. To install Node.js $version into /usr/local, run (or have an administrator run):"
  manual
  exit 1
fi

dir=$(mktemp -d /tmp/kitchen-node.XXXXXX)
trap 'rm -rf "$dir"' EXIT
trap 'exit 1' HUP INT TERM
say "Node.js $version: the official binary archive from nodejs.org, checked against its SHASUMS256.txt, unpacked into /usr/local (root-owned)."
say "Kitchen will run:"
printf '  %s\n' "$fetch_cmd $dir/SHASUMS256.txt $base/SHASUMS256.txt" "$fetch_cmd $dir/$archive $base/$archive" \
  "(cd $dir && grep '  $archive\$' SHASUMS256.txt | sha256sum -c -)   # refused on a mismatch" \
  "${sudo:+sudo }tar -xzf $dir/$archive -C /usr/local --strip-components=1 --no-same-owner --no-overwrite-dir $members" >&2
printf 'install-node: Install Node.js %s with these commands? [y/N] ' "$version" >&2
answer=
read -r answer || answer=
case $answer in y|Y|yes|Yes|YES) ;; *) say 'Not installed. Run the commands above (or have an administrator run them), then start again.'; exit 1 ;; esac
if [ -n "$sudo" ]; then
  [ -x /usr/bin/sudo ] || { say 'sudo is not available here. Have an administrator run:'; manual; exit 1; }
  say "sudo may ask for the password of $(id -un)."
  /usr/bin/sudo -v || { say 'sudo did not grant administrator rights. Have an administrator run:'; manual; exit 1; }
fi
$fetch_cmd "$dir/SHASUMS256.txt" "$base/SHASUMS256.txt" || { say "could not download $base/SHASUMS256.txt; nothing was installed"; exit 1; }
$fetch_cmd "$dir/$archive" "$base/$archive" || { say "could not download $base/$archive; nothing was installed"; exit 1; }
[ "$(grep -c "  $archive\$" "$dir/SHASUMS256.txt")" = 1 ] || { say "SHASUMS256.txt lists no single SHA-256 for $archive; nothing was installed"; exit 1; }
if ! (cd "$dir" && grep "  $archive\$" SHASUMS256.txt | sha256sum -c --status -); then
  say "checksum mismatch: $archive is not the file SHASUMS256.txt lists ($(grep "  $archive\$" "$dir/SHASUMS256.txt" | cut -c1-64)); it was deleted and nothing was installed"
  exit 1
fi
say "checksum OK: $(sha256sum "$dir/$archive" | cut -c1-64)  $archive"
${sudo:+/usr/bin/sudo} /usr/bin/tar -xzf "$dir/$archive" -C /usr/local --strip-components=1 --no-same-owner --no-overwrite-dir $members ||
  { say 'unpacking into /usr/local failed'; exit 1; }
got=$(/usr/local/bin/node -e 'console.log(process.versions.node)') || { say '/usr/local/bin/node does not run'; exit 1; }
[ "$got" = "$version" ] || { say "/usr/local/bin/node is Node $got, not $version"; exit 1; }
say "installed Node.js $got at /usr/local/bin/node"
