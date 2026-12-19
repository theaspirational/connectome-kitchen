#!/bin/sh
# Offline release installer for Linux x64. The maintainers fill the Kitchen
# bundle digest at release time. An unsealed source-tree script cannot install.
# Kitchen runs on the machine's own Node: KITCHEN_NODE if set, else the first
# `node` on PATH, at min_node or newer. The launcher names that Node by path.
set -eu
user_path=${PATH-}
PATH=/usr/bin:/bin
export PATH
umask 077

bundle_sha=UNSET
min_node=24.14.0
bundle=kitchen-0.1.0.mjs

die() { printf 'kitchen-bootstrap: %s\n' "$*" >&2; exit 1; }
digest() { value=$(sha256sum -- "$1") || return 1; printf '%s\n' "${value%% *}"; }
is_digest() { [ "${#1}" -eq 64 ] && case $1 in *[!0-9a-f]*) return 1 ;; esac; }

[ "$(id -u)" != 0 ] || die 'refusing to run as root'
[ "$#" = 1 ] || die 'usage: sh kitchen-bootstrap.sh <absolute base>'
is_digest "$bundle_sha" || die 'this bootstrap has not been sealed for a release'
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
bundle_target=$store/kitchen/$bundle_sha
script=$bundle_target/kitchen.mjs

# The system Node, checked before anything is written. At a terminal, a missing or older Node is offered for
# installation with install-node.sh (beside this script): the official nodejs.org archive, checksum-checked, into
# /usr/local; without one, the refusal prints the same commands.
need_node="Node $min_node or newer is required to run Kitchen; install it from https://nodejs.org/en/download and put node on PATH, or set KITCHEN_NODE to its absolute path"
at_least() {
  # x.y.z >= x.y.z, numerically
  old_ifs=$IFS; IFS=.; set -- $1 $2; IFS=$old_ifs
  case "$1$2$3$4$5$6" in ''|*[!0-9]*) return 1 ;; esac
  [ "$1" -gt "$4" ] || { [ "$1" -eq "$4" ] && { [ "$2" -gt "$5" ] || { [ "$2" -eq "$5" ] && [ "$3" -ge "$6" ]; }; }; }
}
node_problem=
inspect_node() {
  node_problem=
  case $node in /*) ;; *) node_problem='KITCHEN_NODE must be an absolute path'; return 0 ;; esac
  resolved=$(realpath -e -- "$node" 2>/dev/null) || { node_problem="$node does not exist"; return 0; }
  node=$resolved
  [ -f "$node" ] && [ -x "$node" ] || { node_problem="$node is not an executable file"; return 0; }
  case $node in *[!A-Za-z0-9_./@+-]*) die "the Node path $node has spaces or shell metacharacters; set KITCHEN_NODE to a plain path" ;; esac
  node_version=$("$node" -e 'if (process.versions.bun || process.versions.deno) process.exit(1); console.log(process.versions.node)' 2>/dev/null) ||
    { node_problem="$node is not Node.js"; return 0; }
  case $node_version in *.*.*) ;; *) node_problem="$node does not report a Node version"; return 0 ;; esac
  at_least "${node_version%%[!0-9.]*}" "$min_node" || node_problem="$node is Node $node_version"
}
node=${KITCHEN_NODE-}
if [ -z "$node" ]; then
  old_ifs=$IFS; IFS=:
  for dir in $user_path; do
    case $dir in /*) if [ -f "$dir/node" ] && [ -x "$dir/node" ]; then node=$dir/node; break; fi ;; esac
  done
  IFS=$old_ifs
fi
if [ -n "$node" ]; then inspect_node; else node_problem='no node on PATH'; fi
if [ -n "$node_problem" ]; then
  if [ -z "${KITCHEN_NODE-}" ] && [ -t 0 ] && [ -t 2 ] && [ -f "$release/install-node.sh" ]; then
    printf 'kitchen-bootstrap: %s. %s\n' "$node_problem" "$need_node" >&2
    sh "$release/install-node.sh" "$min_node" || die "Node.js was not installed. $need_node"
    node=/usr/local/bin/node
    inspect_node
    [ -z "$node_problem" ] || die "$node_problem. $need_node"
  else
    if [ -f "$release/install-node.sh" ]; then sh "$release/install-node.sh" --print "$min_node" || :; fi
    die "$node_problem. $need_node"
  fi
fi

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

# Authenticate the exact copy we will install, before publishing.
cp -- "$release/$bundle" "$scratch/" || die 'the release files must be beside this script'
(cd "$scratch" && printf '%s  %s\n' "$bundle_sha" "$bundle" | sha256sum -c --status -) || die 'release digest mismatch'
mkdir -- "$scratch/kitchen"
mv -- "$scratch/$bundle" "$scratch/kitchen/kitchen.mjs"
chmod 0444 "$scratch/kitchen/kitchen.mjs"

# Refuse before publishing the object if an existing directory is different.
one_leaf() { [ "$(find "$1" -mindepth 1 -maxdepth 1 -printf x)" = x ]; }
regular() { [ ! -L "$1" ] && [ -f "$1" ]; }
present() { [ -e "$1" ] || [ -L "$1" ]; }
safe_dir "$store/kitchen"
bundle_installed=no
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
printf 'node: %s (Node %s)\n' "$node" "$node_version"
