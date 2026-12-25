#!/bin/sh
# macOS on Apple silicon. Run once with sudo, from the unpacked release. Everything it installs is under /opt/connectome,
# owned by root: bin/bun, python/ (CPython 3.12, with bin/python3.12 naming it), sbin/kitchen-store with its program in
# libexec/. Nothing is added to PATH, no existing Bun or Python is touched. To undo it: sudo rm -rf /opt/connectome
#
# Bun comes from its official GitHub release, checked against that release's SHASUMS256.txt. Python is checked for and
# offered by Kitchen itself (kitchen prerequisites), which shows the commands and asks before it runs them.
#   sudo sh install-prerequisites.sh [--yes] [--codex]
#     --yes: install what is missing without asking (install.sh has asked); --codex: also the Codex CLI, for the local Codex subscription route
set -eu
PATH=/usr/bin:/bin:/usr/sbin:/sbin
export PATH
umask 022
min_bun=1.4.4 # the build writes the template's minimums here
min_python=3.12.0
min_codex=0.177.4
die() { echo "install-prerequisites: $*" >&2; exit 1; }
[ "$(uname -s) $(uname -m)" = 'Darwin arm64' ] || die 'this release is for macOS on Apple silicon'
[ "$(id -u)" -eq 0 ] || die 'run it with sudo'
unset NODE_OPTIONS NODE_USE_SYSTEM_CA BUN_OPTIONS
yes= codex=
for each; do case $each in --yes) yes=yes ;; --codex) codex=yes ;; *) die 'usage: sudo sh install-prerequisites.sh [--yes] [--codex]' ;; esac; done
cd "$(dirname "$0")"
release=$(pwd -P)
shasum -a 256 --check --status SHA256SUMS || die 'a file of this release does not match SHA256SUMS'
/usr/bin/git --version >/dev/null 2>&1 || die 'the Command Line Tools are missing: run xcode-select --install, then start again'
home=/opt/connectome
for dir in /opt "$home" "$home/bin" "$home/sbin" "$home/libexec"; do
  if [ -e "$dir" ] || [ -L "$dir" ]; then
    [ ! -L "$dir" ] && [ -d "$dir" ] && [ "$(stat -f %u "$dir")" = 0 ] && [ "$((0$(stat -f %Lp "$dir") & 022))" = 0 ] ||
      die "$dir must be a root-owned directory that group and others cannot write to"
  fi
done
install -d -o root -g wheel -m 0755 "$home" "$home/bin" "$home/sbin" "$home/libexec"

run_bun() { (cd / && "$home/bin/bun" --no-install --no-env-file --config=/dev/null "$@"); }
# x.y.z >= x.y.z, numerically
at_least() { [ "$(printf '%s\n%s\n' "$1" "$2" | sort -t. -k1,1n -k2,2n -k3,3n | head -n 1)" = "$2" ]; }
work=$(mktemp -d /private/tmp/connectome-prerequisites.XXXXXX)
trap 'rm -rf "$work"' EXIT
if ! { [ -x "$home/bin/bun" ] && at_least "$(run_bun --version)" "$min_bun"; }; then
  base=https://github.com/oven-sh/bun/releases/download/bun-v$min_bun zip=bun-darwin-aarch64.zip
  [ -n "$yes" ] || echo "Installing Bun $min_bun from $base/$zip as $home/bin/bun"
  curl -fsSL --proto =https --proto-redir =https -o "$work/$zip" "$base/$zip" && curl -fsSL --proto =https --proto-redir =https -o "$work/SHASUMS256.txt" "$base/SHASUMS256.txt" ||
    die 'the download failed; nothing was installed'
  (cd "$work" && grep "  $zip\$" SHASUMS256.txt | shasum -a 256 --check --status) || die "$zip does not match SHASUMS256.txt; nothing was installed"
  unzip -q "$work/$zip" -d "$work"
  install -o root -g wheel -m 0755 "$work/bun-darwin-aarch64/bun" "$home/bin/bun"
fi
run_bun "$release/kitchen-0.1.0.mjs" prerequisites ${yes:+--yes} --bun "$min_bun" --python "$min_python:cp312" ${codex:+--codex "$min_codex"} >/dev/null ||
  die 'prerequisites are missing (see above)'
install -o root -g wheel -m 0644 kitchen-store.mjs "$home/libexec/kitchen-store.mjs"
install -o root -g wheel -m 0755 kitchen-store "$home/sbin/kitchen-store"
python=$home/bin/python3.12
# The release's shared packages, by the digests in PACKAGES; one that is there already is only checked.
/usr/bin/env -i PATH=/usr/bin:/bin HOME="$work" git clone -q --bare --branch main agent.bundle "$work/media"
commit=$(cat COMMIT)
cut -d' ' -f1 PACKAGES | while read -r name; do /usr/bin/env -i PATH=/usr/bin:/bin HOME="$work" git -C "$work/media" cat-file blob "$commit:$name"; done |
  "$home/sbin/kitchen-store" install --python "$python" $(cut -d' ' -f2 PACKAGES) >"$work/said" || die 'the shared packages could not be installed'
[ -z "$yes" ] || { echo 'OKFy, Shell and Telegram are in /opt/connectome.'; exit 0; }
cat "$work/said"
echo "Ready. Next, without sudo: sh kitchen-bootstrap.sh \"\$HOME/.local/share/connectome\""
