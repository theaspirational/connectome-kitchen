#!/bin/sh
# Offline release installer for Linux x64 and macOS arm64. The maintainers fill the Kitchen
# bundle digest at release time. An unsealed source-tree script cannot install.
# Kitchen runs on the machine's own Bun: KITCHEN_BUN if set, else the first
# `bun` on PATH, else /usr/local/bin/bun or /usr/bin/bun, at min_bun or newer.
# The launcher names that Bun by path. The Git form runs Kitchen on Node (its
# archive reader is verified on Node only): KITCHEN_NODE=<absolute path> writes
# a launcher for that Node, at min_node or newer, instead.
set -eu
user_path=${PATH-}
PATH=/usr/bin:/bin
export PATH
umask 077

bundle_sha=UNSET
# One Kitchen looks after every agent of an account, whichever release brought it, so a release never puts its own in place of a
# newer one. Newer is a higher `knows`, raised when Kitchen learns a kind of agent that the ones before cannot look after; and
# of two that know the same, the later commit: `built`, in seconds since 1970, filled at release time (UNSET says nothing).
# So the one that knows more must read every template that is out: a release whose templates say something new is made from it.
knows=3
built=UNSET
min_bun=1.4.4
min_node=24.14.0
bundle=kitchen-0.1.0.mjs

die() { printf 'kitchen-bootstrap: %s\n' "$*" >&2; exit 1; }
# What GNU and BSD tools spell differently.
mac=no admin_bin=/usr/local/bin
[ "$(uname -s)" != Darwin ] || { mac=yes admin_bin=/opt/connectome/bin; }
if [ "$mac" = yes ]; then
  digest() { value=$(shasum -a 256 -- "$1") || return 1; printf '%s\n' "${value%% *}"; }
  owner_of() { stat -f %u -- "$1"; }
  mode_of() { stat -f %Lp -- "$1"; }
  # The canonical form of a path whose last components need not exist yet.
  canonical() {
    head=$1 tail=
    while [ ! -e "$head" ] && [ ! -L "$head" ]; do tail=/${head##*/}$tail; head=${head%/*}; [ -n "$head" ] || head=/; done
    head=$(realpath -- "$head") || return 1
    printf '%s\n' "${head%/}$tail"
  }
  existing() { realpath -- "$1"; }
  move() { mv -f -h -- "$1" "$2"; }
  move_new() { ! present "$2" && mv -n -h -- "$1" "$2"; }
  link_new() { ! present "$2" && ln -- "$1" "$2"; }
else
  digest() { value=$(sha256sum -- "$1") || return 1; printf '%s\n' "${value%% *}"; }
  owner_of() { stat -c %u -- "$1"; }
  mode_of() { stat -c %a -- "$1"; }
  canonical() { realpath -m -- "$1"; }
  existing() { realpath -e -- "$1"; }
  move() { mv -T -- "$1" "$2"; }
  # Same device, no replacement; a concurrent publisher is not permission to overwrite.
  move_new() { mv -T -n -- "$1" "$2"; }
  link_new() { ln -T -- "$1" "$2"; }
fi
present() { [ -e "$1" ] || [ -L "$1" ]; }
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
  [ "$(canonical "$location")" = "$location" ] || die 'base and HOME must be canonical and not traverse symlinks'
done
[ -d "$home" ] || die 'HOME is not a directory'
release=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
store=$base/.kitchen
bindir=$home/.local/bin
launcher=$bindir/kitchen
record=$store/launcher.json
bundle_target=$store/kitchen/$bundle_sha
script=$bundle_target/kitchen.mjs

# The system Bun, checked before anything is written. At a terminal, a missing or older Bun is offered for installation
# with install-bun.sh (beside this script): the official release zip from github.com/oven-sh/bun, checksum-checked,
# as /usr/local/bin/bun; without one, the refusal prints the same commands.
need_bun="Bun $min_bun or newer is required to run connectome-kitchen; install it from https://bun.com/docs/installation and put bun on PATH, or set KITCHEN_BUN to its absolute path"
at_least() {
  # x.y.z >= x.y.z, numerically
  old_ifs=$IFS; IFS=.; set -- $1 $2; IFS=$old_ifs
  case "$1$2$3$4$5$6" in ''|*[!0-9]*) return 1 ;; esac
  [ "$1" -gt "$4" ] || { [ "$1" -eq "$4" ] && { [ "$2" -gt "$5" ] || { [ "$2" -eq "$5" ] && [ "$3" -ge "$6" ]; }; }; }
}
# Bun reads .env files and bunfig.toml from the working directory and may install packages on import; Kitchen never does.
bun_flags='--no-install --no-env-file --config=/dev/null'
bun_problem=
inspect_bun() {
  bun_problem=
  case $bun in /*) ;; *) bun_problem='KITCHEN_BUN must be an absolute path'; return 0 ;; esac
  resolved=$(existing "$bun" 2>/dev/null) || { bun_problem="$bun does not exist"; return 0; }
  bun=$resolved
  [ -f "$bun" ] && [ -x "$bun" ] || { bun_problem="$bun is not an executable file"; return 0; }
  case $bun in *[!A-Za-z0-9_./@+-]*) die "the Bun path $bun has spaces or shell metacharacters; set KITCHEN_BUN to a plain path" ;; esac
  bun_version=$(cd / && env -i PATH=/usr/bin:/bin HOME=/nonexistent "$bun" $bun_flags -e 'if (!process.versions.bun) process.exit(1); console.log(process.versions.bun)' 2>/dev/null) ||
    { bun_problem="$bun is not Bun"; return 0; }
  case $bun_version in *.*.*) ;; *) bun_problem="$bun does not report a Bun version"; return 0 ;; esac
  at_least "${bun_version%%[!0-9.]*}" "$min_bun" || bun_problem="$bun is Bun $bun_version"
}
node=${KITCHEN_NODE-}
[ -z "$node" ] || [ -z "${KITCHEN_BUN-}" ] || die 'set KITCHEN_BUN or KITCHEN_NODE, not both'
bun=${KITCHEN_BUN-}
if [ -n "$node" ]; then
  # The Git form: Kitchen on that Node, with the heap its archive reader requires (src/pylike/tarfile.ts).
  need_node="Node $min_node or newer is required to run connectome-kitchen for the Git form (KITCHEN_NODE); install it from https://nodejs.org/en/download"
  case $node in /*) ;; *) die "KITCHEN_NODE must be an absolute path. $need_node" ;; esac
  resolved=$(existing "$node" 2>/dev/null) || die "$node does not exist. $need_node"
  node=$resolved
  [ -f "$node" ] && [ -x "$node" ] || die "$node is not an executable file. $need_node"
  case $node in *[!A-Za-z0-9_./@+-]*) die "the Node path $node has spaces or shell metacharacters; set KITCHEN_NODE to a plain path" ;; esac
  node_version=$(cd / && env -i PATH=/usr/bin:/bin HOME=/nonexistent "$node" -e 'if (process.versions.bun || process.versions.deno) process.exit(1); console.log(process.versions.node)' 2>/dev/null) ||
    die "$node is not Node.js. $need_node"
  case $node_version in *.*.*) ;; *) die "$node does not report a Node version. $need_node" ;; esac
  at_least "${node_version%%[!0-9.]*}" "$min_node" || die "$node is Node $node_version. $need_node"
elif [ -z "$bun" ]; then
  old_ifs=$IFS; IFS=:
  for dir in $([ "$mac" = no ] || echo "$admin_bin") $user_path "$admin_bin" /usr/bin; do
    case $dir in /*) if [ -f "$dir/bun" ] && [ -x "$dir/bun" ]; then bun=$dir/bun; break; fi ;; esac
  done
  IFS=$old_ifs
fi
if [ -n "$node" ]; then :; elif [ -n "$bun" ]; then inspect_bun; else bun_problem='no bun on PATH, at '"$admin_bin"'/bun or at /usr/bin/bun'; fi
if [ -n "$bun_problem" ]; then
  if [ -z "${KITCHEN_BUN-}" ] && [ -t 0 ] && [ -t 2 ] && [ -f "$release/install-bun.sh" ]; then
    printf 'kitchen-bootstrap: %s. %s\n' "$bun_problem" "$need_bun" >&2
    sh "$release/install-bun.sh" "$min_bun" || die "Bun was not installed. $need_bun"
    bun=$admin_bin/bun
    inspect_bun
    [ -z "$bun_problem" ] || die "$bun_problem. $need_bun"
  else
    if [ -f "$release/install-bun.sh" ]; then sh "$release/install-bun.sh" --print "$min_bun" || :; fi
    die "$bun_problem. $need_bun"
  fi
fi

mkdir -p -- "$base"
safe_dir() {
  [ ! -L "$1" ] || die "refusing symlink directory: $1"
  if [ ! -d "$1" ]; then mkdir -- "$1" || die "cannot create directory: $1"; fi
  [ "$(owner_of "$1")" = "$(id -u)" ] || die "directory is not owned by this account: $1"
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
[ "$(digest "$scratch/$bundle")" = "$bundle_sha" ] || die 'release digest mismatch'
mkdir -- "$scratch/kitchen"
mv -- "$scratch/$bundle" "$scratch/kitchen/kitchen.mjs"
chmod 0444 "$scratch/kitchen/kitchen.mjs"

regular() { [ ! -L "$1" ] && [ -f "$1" ]; }
case $built in *[!0-9]*) age= ;; *) age=$((knows * 10000000000 + built)) ;; esac
if [ -n "$age" ] && regular "$store/built" && regular "$launcher"; then
  read -r there whose <"$store/built" || :
  case $there in ''|*[!0-9]*) there=0 ;; esac
  # Only while it is the very command that was written down, and it works.
  if [ "$there" -gt "$age" ] && [ "$whose" = "$(digest "$launcher")" ] && "$launcher" version >/dev/null 2>&1; then
    printf 'command: %s, which is newer than the one of this release and stays\n' "$launcher"
    exit 0
  fi
fi

# Refuse before publishing the object if an existing directory is different.
one_leaf() { [ "$(find "$1" -mindepth 1 -maxdepth 1 -exec printf x \;)" = x ]; }
safe_dir "$store/kitchen"
bundle_installed=no
if present "$bundle_target"; then
  [ ! -L "$bundle_target" ] && [ -d "$bundle_target" ] && one_leaf "$bundle_target" &&
    regular "$script" && [ "$(mode_of "$script")" = 444 ] &&
    [ "$(digest "$script")" = "$bundle_sha" ] || die "different bytes or layout at $bundle_target"
  bundle_installed=yes
fi
safe_dir "$home/.local"
safe_dir "$bindir"
record_json() { printf '{"path":"%s","sha256":"%s"}\n' "$launcher" "$1"; }
owned_launcher() {
  regular "$launcher" && regular "$record" &&
    digest_now=$(digest "$launcher") && [ "$(cat -- "$record")" = "$(record_json "$digest_now")" ]
}
launcher_tmp=$(mktemp "$bindir/.kitchen.XXXXXX")
# These act on the runtime before connectome-kitchen can put its own environment in place, which trusts the system's
# certificates only. A shell that sets them (a proxy, a company's certificate) is not to change or stop it.
unset='unset NODE_EXTRA_CA_CERTS NODE_OPTIONS NODE_USE_ENV_PROXY NODE_USE_SYSTEM_CA BUN_OPTIONS'
if [ -n "$node" ]; then
  printf '#!/bin/sh\n%s\nexec %s --max-old-space-size=2048 %s "$@"\n' "$unset" "$node" "$script" >"$launcher_tmp"
else
  printf '#!/bin/sh\n%s\nexec %s %s %s "$@"\n' "$unset" "$bun" "$bun_flags" "$script" >"$launcher_tmp"
fi
chmod 0755 "$launcher_tmp"
launcher_sha=$(digest "$launcher_tmp")
record_json "$launcher_sha" >"$scratch/launcher.json"
matching_record() { regular "$record" && [ "$(cat -- "$record")" = "$(cat -- "$scratch/launcher.json")" ]; }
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
  # No success if the source was left.
  move_new "$1" "$2" || die "destination appeared: $2"
  [ ! -e "$1" ] || die "destination appeared: $2"
}
[ "$bundle_installed" = yes ] || publish_new "$scratch/kitchen" "$bundle_target"
case $launcher_action in
  replace)
    owned_launcher || die 'existing launcher changed before replacement'
    move "$launcher_tmp" "$launcher"
    move "$scratch/launcher.json" "$record" ;;
  repair)
    matching_record || die 'launcher ownership record changed before repair'
    link_new "$launcher_tmp" "$launcher" || die 'launcher appeared before publication' ;;
  install)
    ! present "$record" || die 'launcher ownership record appeared before publication'
    link_new "$launcher_tmp" "$launcher" || die 'launcher appeared before publication'
    publish_new "$scratch/launcher.json" "$record" ;;
esac
if [ -z "$age" ]; then rm -f -- "$store/built"; else printf '%s %s\n' "$age" "$launcher_sha" >"$scratch/built"; move "$scratch/built" "$store/built"; fi
# The same command by the name that people know: a link beside it, so that it follows every later release. Whatever else has
# that name there stays, as the command of an installation of Anima Labs' own, and then the name is only `kitchen`.
named=$bindir/connectome
present "$named" || ln -s kitchen "$named" 2>/dev/null || :
[ "$(readlink "$named" 2>/dev/null)" = kitchen ] || printf 'command: %s, because %s is another program and stays\n' "$launcher" "$named"
if [ -n "$node" ]; then printf 'node: %s (Node %s, for the Git form)\n' "$node" "$node_version"
else printf 'bun: %s (Bun %s)\n' "$bun" "$bun_version"; fi
