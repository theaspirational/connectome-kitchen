#!/bin/sh
# Ubuntu 24.04 x86-64. Run only from authenticated, root-owned media. It installs what the agent runs on, where that is
# missing, the kitchen-store helper, and this release's shared packages (PACKAGES) through it.
set -eu
PATH=/usr/bin:/bin
export PATH
umask 022
die() { printf '%s\n' "$*" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || die 'Run this step as administrator.'
unset NODE_OPTIONS NODE_USE_SYSTEM_CA BUN_OPTIONS
# --yes: install what is missing without asking (install.sh has asked); --codex: also the Codex CLI.
yes= codex=no
for each; do case $each in --yes) yes=--yes;; --codex) codex=yes;; *) die 'Usage: install-prerequisites.sh [--yes] [--codex]';; esac; done
cd "$(dirname "$0")"
protected() {
  [ ! -L "$1" ] && [ "$(stat -c %u "$1")" = 0 ] && [ "$((0$(stat -c %a "$1") & 022))" = 0 ] ||
    die "Expected a root-owned path without group or public write permission at $1."
}
here=$(pwd -P)
while [ "$here" != / ]; do protected "$here"; here=$(dirname "$here"); done
for file in SHA256SUMS COMMIT PACKAGES agent.bundle kitchen-store kitchen-store.mjs kitchen-0.1.0.mjs install-bun.sh; do protected "$file"; done
sha256sum --check --quiet SHA256SUMS
for dir in /usr /usr/local /usr/local/bin /usr/local/sbin /usr/local/libexec; do
  if [ -e "$dir" ] || [ -L "$dir" ]; then protected "$dir"; [ -d "$dir" ] || die "Expected a directory at $dir."; fi
done
# Only replace a helper of an earlier release: rc.2, rc.3 and rc.4, then rc.5, then rc.6, then the trial of rc.7.
known='aafea7ef3bd766e4d520e1b45573c3892627fc17be81562ca87c43d2a81ae784 383629537d49535fe83605ee82601d9cd343645d30ad56d398901c686e43f2ab
8ff40ffebc270ec5ce8df389a465f1d4f25ce17f5c5a8cd0458bcea413f3a1da 05c6daa0ddff358a91eb8196709faa77a42d0c615b6695e281771a1eab6b7126
a622a7520064775cea9f1dedf9df12a868591e12b8ee5048978fbec696924115 f374549b498503103f2da2852b07d82304bdd3fb21b4f7421ee1644df2a2763e'
for dest in /usr/local/sbin/kitchen-store /usr/local/libexec/kitchen-store.mjs; do
  if [ -e "$dest" ] || [ -L "$dest" ]; then
    protected "$dest"
    [ -f "$dest" ] || die "Unexpected file at $dest."
    got=$(sha256sum "$dest")
    cmp -s "${dest##*/}" "$dest" || case $known in *"${got%% *}"*) ;; *) die "Unknown helper at $dest. Ask your administrator to review it." ;; esac
  fi
done
find_bun() {
  for n in /usr/local/bin/bun /usr/bin/bun; do
    if [ -x "$n" ] && [ -f "$n" ]; then
      real=$(realpath "$n")
      while [ "$real" != / ]; do protected "$real"; real=$(dirname "$real"); done
      /usr/bin/env -i HOME=/nonexistent PATH=/usr/bin:/bin "$n" --no-install --no-env-file --config=/dev/null -e 'const [a,b]=process.versions.bun.split(".").map(Number);process.exit(a>1||(a===1&&b>=5)?0:1)' || return 1
      return 0
    fi
  done
  return 1
}
if ! find_bun; then sh ./install-bun.sh $yes 1.5.0; find_bun || die 'Need system Bun 1.5.0 or newer.'; fi
set -- $yes --bun 1.5.0 --python 3.12.0:cp312
if [ "$codex" = yes ]; then set -- "$@" --codex 0.177.4; fi
/usr/bin/env -i HOME=/root PATH=/usr/local/bin:/usr/bin:/bin LC_ALL=C TERM="${TERM:-dumb}" "$n" --no-install --no-env-file --config=/dev/null ./kitchen-0.1.0.mjs prerequisites "$@" >/dev/null || die 'prerequisites are missing (see above)'
for dir in /usr/local/sbin /usr/local/libexec; do
  [ -d "$dir" ] || install -d -o root -g root -m 755 "$dir"
done
publish() {
  if cmp -s "$1" "$2" && [ "$(stat -c %a "$2")" = "$3" ]; then return; fi
  temp=$(mktemp "$2.XXXXXXXX")
  install -m "$3" -o root -g root "$1" "$temp"
  mv -fT "$temp" "$2"
}
publish kitchen-store.mjs /usr/local/libexec/kitchen-store.mjs 644
publish kitchen-store /usr/local/sbin/kitchen-store 755
for python in /usr/local/bin/python3.12 /usr/bin/python3.12; do [ ! -x "$python" ] || break; done
# The release's shared packages, by the digests in PACKAGES; one that is there already is only checked.
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
/usr/bin/env -i PATH=/usr/bin:/bin HOME="$work" git clone -q --bare --branch main agent.bundle "$work/media"
commit=$(cat COMMIT)
cut -d' ' -f1 PACKAGES | while read -r name; do /usr/bin/env -i PATH=/usr/bin:/bin HOME="$work" git -C "$work/media" cat-file blob "$commit:$name"; done |
  /usr/local/sbin/kitchen-store install --python "$python" $(cut -d' ' -f2 PACKAGES) >"$work/said" || die 'The shared packages could not be installed.'
if [ -n "$yes" ]; then echo 'OKFy, Shell and Telegram are in /opt/connectome.'; else cat "$work/said"; fi
