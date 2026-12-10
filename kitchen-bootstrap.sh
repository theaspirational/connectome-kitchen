#!/bin/sh
# Offline release installer for Linux x64. The maintainers fill these two
# digests at release time. An unsealed source-tree script cannot install.
set -eu
PATH=/usr/bin:/bin
export PATH
umask 077

node_sha=UNSET
bundle_sha=UNSET
node_dir=node-v24.14.0-linux-x64
archive=$node_dir.tar.xz
bundle=kitchen-0.1.0.mjs

die() { printf 'kitchen-bootstrap: %s\n' "$*" >&2; exit 1; }
digest() { value=$(sha256sum -- "$1") || return 1; printf '%s\n' "${value%% *}"; }
is_digest() { [ "${#1}" -eq 64 ] && case $1 in *[!0-9a-f]*) return 1 ;; esac; }

[ "$(id -u)" != 0 ] || die 'refusing to run as root'
[ "$#" = 1 ] || die 'usage: sh kitchen-bootstrap.sh <absolute base>'
is_digest "$node_sha" && is_digest "$bundle_sha" || die 'this bootstrap has not been sealed for a release'
base=$1
home=${HOME:?HOME is required}
# These paths are written to a shell launcher and a closed JSON record. The
# CLI's systemd drop-in likewise needs paths that are unambiguous words.
for location in "$base" "$home"; do
  case $location in /|*[!A-Za-z0-9_./+-]*) die 'use an absolute base and HOME without spaces or shell metacharacters' ;; /*) ;; *) die 'base and HOME must be absolute' ;; esac
  [ "$(realpath -m -- "$location")" = "$location" ] || die 'base and HOME must be canonical and not traverse symlinks'
done
[ -d "$home" ] || die 'HOME is not a directory'
release=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
store=$base/.kitchen
bindir=$home/.local/bin
launcher=$bindir/kitchen
record=$store/launcher.json
node_target=$store/node/$node_sha
bundle_target=$store/kitchen/$bundle_sha
script=$bundle_target/kitchen.mjs
node=$node_target/bin/node

mkdir -p -- "$base"
safe_dir() {
  [ ! -L "$1" ] || die "refusing symlink directory: $1"
  if [ ! -d "$1" ]; then mkdir -- "$1" || die "cannot create directory: $1"; fi
  [ "$(stat -c %u -- "$1")" = "$(id -u)" ] || die "directory is not owned by this account: $1"
}
safe_dir "$store"
lock=$store/.bootstrap-lock
mkdir -- "$lock" || die "another bootstrap holds $lock (inspect before removing a stale lock)"
scratch=
launcher_tmp=
cleanup() {
  if [ -n "$launcher_tmp" ]; then rm -f -- "$launcher_tmp"; fi
  if [ -n "$scratch" ]; then rm -rf -- "$scratch"; fi
  rmdir -- "$lock"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
scratch=$(mktemp -d "$store/.bootstrap.XXXXXX")

# Authenticate the exact copies we will install, before extracting or publishing.
cp -- "$release/$archive" "$release/$bundle" "$scratch/" || die 'the release files must be beside this script'
(cd "$scratch" && printf '%s  %s\n' "$node_sha" "$archive" "$bundle_sha" "$bundle" | sha256sum -c --status -) || die 'release digest mismatch'
mkdir -- "$scratch/node" "$scratch/node/bin" "$scratch/kitchen"
tar -xOf "$scratch/$archive" "$node_dir/bin/node" >"$scratch/node/bin/node" || die 'Node archive does not contain bin/node'
[ -s "$scratch/node/bin/node" ] || die 'empty Node executable'
chmod 0555 "$scratch/node/bin/node"
mv -- "$scratch/$bundle" "$scratch/kitchen/kitchen.mjs"
chmod 0444 "$scratch/kitchen/kitchen.mjs"

# Refuse before publishing either object if an existing directory is different.
one_leaf() { [ "$(find "$1" -mindepth 1 -maxdepth 1 -printf x)" = x ]; }
regular() { [ ! -L "$1" ] && [ -f "$1" ]; }
present() { [ -e "$1" ] || [ -L "$1" ]; }
safe_dir "$store/node"
safe_dir "$store/kitchen"
node_installed=no
bundle_installed=no
if present "$node_target"; then
  [ ! -L "$node_target" ] && [ -d "$node_target" ] && one_leaf "$node_target" &&
    [ ! -L "$node_target/bin" ] && [ -d "$node_target/bin" ] && one_leaf "$node_target/bin" &&
    regular "$node" && [ "$(stat -c %a -- "$node")" = 555 ] &&
    cmp -s -- "$node" "$scratch/node/bin/node" || die "different bytes or layout at $node_target"
  node_installed=yes
fi
if present "$bundle_target"; then
  [ ! -L "$bundle_target" ] && [ -d "$bundle_target" ] && one_leaf "$bundle_target" &&
    regular "$script" && [ "$(stat -c %a -- "$script")" = 444 ] &&
    cmp -s -- "$script" "$scratch/kitchen/kitchen.mjs" || die "different bytes or layout at $bundle_target"
  bundle_installed=yes
fi
safe_dir "$home/.local"
safe_dir "$bindir"
record_json() { printf '{"path":"%s","sha256":"%s"}\n' "$launcher" "$1"; }
owned_launcher() {
  regular "$launcher" && regular "$record" &&
    digest_now=$(digest "$launcher") && record_json "$digest_now" | cmp -s -- "$record" -
}
launcher_tmp=$(mktemp "$bindir/.kitchen.XXXXXX")
# The heap Kitchen's archive reader requires (HEAP_LIMIT_REQUIRED_MIB, src/pylike/tarfile.ts), on any size of host.
printf '#!/bin/sh\nexec %s --max-old-space-size=2048 %s "$@"\n' "$node" "$script" >"$launcher_tmp"
chmod 0755 "$launcher_tmp"
launcher_sha=$(digest "$launcher_tmp")
record_json "$launcher_sha" >"$scratch/launcher.json"
matching_record() { regular "$record" && cmp -s -- "$record" "$scratch/launcher.json"; }
launcher_action=install
if present "$launcher"; then
  owned_launcher || die 'existing launcher or ownership record is not ours; neither is replaced'
  launcher_action=replace
elif present "$record"; then
  # Nothing to replace: only recreate the exact launcher the record describes.
  matching_record || die 'existing launcher ownership record is not ours for this release; it is not replaced'
  launcher_action=repair
fi

publish_new() {
  # GNU mv on Linux: same-device, no replacement; a concurrent publisher
  # is not permission to overwrite. No success if the source was left.
  mv -T -n -- "$1" "$2"
  [ ! -e "$1" ] || die "destination appeared: $2"
}
[ "$node_installed" = yes ] || publish_new "$scratch/node" "$node_target"
[ "$bundle_installed" = yes ] || publish_new "$scratch/kitchen" "$bundle_target"
case $launcher_action in
  replace)
    owned_launcher || die 'existing launcher changed before replacement'
    mv -T -- "$launcher_tmp" "$launcher"
    mv -T -- "$scratch/launcher.json" "$record" ;;
  repair)
    matching_record || die 'launcher ownership record changed before repair'
    ln -T -- "$launcher_tmp" "$launcher" || die 'launcher appeared before publication' ;;
  install)
    ! present "$record" || die 'launcher ownership record appeared before publication'
    ln -T -- "$launcher_tmp" "$launcher" || die 'launcher appeared before publication'
    publish_new "$scratch/launcher.json" "$record" ;;
esac
printf 'pins.node.sha256: %s\n' "$(digest "$node")"
