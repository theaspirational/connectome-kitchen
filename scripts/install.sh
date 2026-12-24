#!/bin/sh
# Bundle Memory with one command, on macOS with Apple silicon and on Ubuntu 24.04 x86-64:
#   sh -c "$(curl -fsSL <release>/install.sh)"
# It finds out which of the two this is, downloads that release's archive, checks it against the SHA-256 below, and runs
# the archive's own steps: what root installs (asked for once, with sudo), Kitchen for this account, the agent. Run again,
# it resumes an installation that stopped, or offers to update the agent to this release. Any other system is refused
# before anything is written.
#   options, after `sh -c "..." install`:  --dir DIR   the agent's directory (default: ~/bundle-memory)
#                                          --codex     also the Codex CLI, for a ChatGPT (Codex) subscription
#                                          --tui       an agent that runs only in its terminal, with no service
#                                          --prepare   only what needs sudo, for an agent in an account without it: run
#                                                      this in an administrator's account, then the command in the agent's
# CONNECTOME_RELEASE_URL names another place for the same archives (a mirror, or file:///...).
set -eu
umask 022

# Filled in by scripts/build-installer.sh; the archives' names carry the release and the system.
release=UNSET
macos_arm64=UNSET
ubuntu_x86_64=UNSET

die() { printf '\ninstall: %s\n' "$*" >&2; exit 1; }
say() { printf '\n%s\n' "$*"; }
ask() { # <question> <answer when empty>
  printf '\n%s ' "$1"; read -r answer || die 'stopped: no answer'
  case ${answer:-$2} in [Yy]*) ;; *) return 1 ;; esac
}
supported='It runs on macOS 13 or newer with Apple silicon, and on Ubuntu 24.04 x86-64.'

detect() {
  machine="$(uname -s) $(uname -m)"
  case $machine in
    'Darwin arm64')
      [ "$(sw_vers -productVersion | cut -d. -f1)" -ge 13 ] || die "macOS $(sw_vers -productVersion) is too old. $supported"
      platform=macos-arm64 sum=$macos_arm64 system="macOS $(sw_vers -productVersion), Apple silicon" ;;
    'Darwin x86_64')
      [ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" != 1 ] ||
        die 'this terminal runs under Rosetta. Open one that runs natively (Finder > Get Info > clear "Open using Rosetta") and start again.'
      die "this Mac has an Intel processor. $supported" ;;
    'Linux x86_64')
      found=$(. /etc/os-release 2>/dev/null && printf '%s %s' "${ID-}" "${VERSION_ID-}") || found=
      [ "$found" = 'ubuntu 24.04' ] || die "this is ${found:-an unknown Linux}. $supported"
      platform=ubuntu-24.04-x86_64 sum=$ubuntu_x86_64 system='Ubuntu 24.04 x86-64' ;;
    *) die "this is $machine. $supported" ;;
  esac
  [ "$sum" != UNSET ] || die 'this script has not been sealed for a release'
}

# What the system needs before anything is installed; everything else is checked by the archive's own scripts.
ready() {
  for tool in curl git tar; do command -v "$tool" >/dev/null 2>&1 || die "$tool is missing"; done
  service=yes; [ -z "$tui$prepare" ] || service=''
  if [ "$platform" = macos-arm64 ]; then
    xcode-select -p >/dev/null 2>&1 || die 'the Command Line Tools are missing. Run xcode-select --install, finish it, and start again.'
    [ -z "$service" ] || launchctl print "gui/$(id -u)" >/dev/null 2>&1 ||
      die "a background agent needs this account to be logged in at the Mac's screen. Log in there, or use --tui."
  elif [ -n "$service" ]; then
    systemctl --user show-environment >/dev/null 2>&1 ||
      die 'this account has no systemd user session. Log in to it directly (at the console or over SSH, not through su or sudo) and start again.'
  fi
}

# Everything that needs root, once per release: the archive, checked, where only root can change it, and what the agent
# runs on. `ready` in the release's directory says that this is complete.
administer() {
  [ -z "$codex" ] && [ -e "$opt/ready" ] && [ -x "$helper" ] && return
  sudo -v || die "this account cannot use sudo. In an administrator's account, run this command followed by: install --prepare   Then run it here again."
  [ -d "$opt" ] || unpack
  sudo sh "$media/install-prerequisites.sh" ${codex:+"$codex"} || die 'the prerequisites are not complete (see above). Start again once they are.'
  sudo touch "$opt/ready"
}

unpack() {
  archive=connectome-bundle-memory-$release-$platform.tar.gz
  url=${CONNECTOME_RELEASE_URL:-https://github.com/theaspirational/connectome-bundle-memory-agent-template/releases/download/$release}/$archive
  say "Downloading $url"
  work=$(mktemp -d "${TMPDIR:-/tmp}/connectome-install.XXXXXX")
  trap 'rm -rf "$work"' EXIT
  trap 'exit 1' HUP INT TERM
  curl -fL --proto =https,file --proto-redir =https --retry 3 --progress-bar -o "$work/archive" "$url" || die 'the download failed; nothing was installed'
  # Root takes its own copy, checks that one, and publishes the directory whole.
  sudo /bin/sh -c '
    set -eu; umask 022; PATH=/usr/bin:/bin; export PATH
    mkdir -p /opt; cd /opt; t=$(mktemp -d /opt/.connectome-install.XXXXXX); trap "rm -rf \"$t\"" EXIT
    cat >"$t/archive"
    if [ "$(uname -s)" = Darwin ]; then got=$(shasum -a 256 "$t/archive"); else got=$(sha256sum "$t/archive"); fi
    [ "${got%% *}" = "$1" ] || { echo "install: the archive does not match its SHA-256; nothing was installed" >&2; exit 1; }
    mkdir "$t/release"; tar -xzf "$t/archive" -C "$t/release" --no-same-owner --no-same-permissions
    mv "$t/release" "$2"' connectome-install "$sum" "$opt" <"$work/archive" || exit 1
  rm -rf "$work"
}

run_bun() { # <program> <its arguments>...
  if [ "$platform" = macos-arm64 ]; then bun=/opt/connectome/bin/bun
  else for bun in /usr/local/bin/bun /usr/bin/bun; do [ ! -x "$bun" ] || break; done; fi
  program=$1; shift
  "$bun" --no-install --no-env-file --config=/dev/null -e "$program" "$@"
}

# A terminal agent's declaration, changed to a service of this release. Whatever else is in it stays, byte for byte.
to_service() {
  [ -e "$decl.terminal" ] || cp -p "$decl" "$decl.terminal"
  (cd "$media" && run_bun '
    const fs = require("fs"), [file, commit] = process.argv.slice(1), text = fs.readFileSync(file, "utf8");
    const { extends: from, launch } = Bun.YAML.parse(text), sha256 = JSON.parse(fs.readFileSync("RELEASE.json", "utf8")).template_sha256;
    if (from.source !== "bundle:main" || launch !== "tui") process.exit(1);
    const next = text.replace(from.commit, commit).replace(from.sha256, sha256).replace(/^( *"?launch"?: *"?)tui\b/m, "$1stable");
    const got = Bun.YAML.parse(next);
    if (got.launch !== "stable" || got.extends.commit !== commit || got.extends.sha256 !== sha256) process.exit(1);
    fs.writeFileSync(file, next);' "$decl" "$1")
}

main() {
  dir=$HOME/bundle-memory codex='' tui='' prepare=''
  while [ $# -gt 0 ]; do
    case $1 in
      --dir) [ $# -gt 1 ] || die '--dir needs a directory'; dir=$2; shift ;;
      --codex) codex=--codex ;;
      --tui) tui=--tui ;;
      --prepare) prepare=yes ;;
      *) die "unknown option $1 (there are --dir DIR, --codex, --tui and --prepare)" ;;
    esac
    shift
  done
  case $dir in /*) ;; *) dir=$PWD/$dir ;; esac
  detect
  [ "$(id -u)" != 0 ] || die 'run it as the account the agent will use, without sudo'
  [ -t 0 ] || die 'it asks questions, so it needs a terminal. Run it as: sh -c "$(curl -fsSL ...)"'
  ready
  decl=$dir/agent.yaml k=$HOME/.local/bin/kitchen
  opt=/opt/connectome-bundle-memory-$release media=$opt/connectome-bundle-memory
  helper=/usr/local/sbin/kitchen-store; [ "$platform" != macos-arm64 ] || helper=/opt/connectome/sbin/kitchen-store
  say "Bundle Memory $release for $system"
  if [ -n "$prepare" ]; then echo '  Only what needs an administrator, for an agent in another account of this computer.'
  elif [ -e "$decl" ]; then echo "  There is an agent at $dir already."; else echo "  A new agent of the account $(id -un), in $dir"; fi
  echo "  With an administrator password: the release in $opt, and what the agent runs on"
  if [ "$platform" = macos-arm64 ]; then echo '    (Bun, Python 3.12, the package helper) under /opt/connectome. No Bun, Python or PATH of yours is changed.'
  else echo '    (Bun, Python 3.12, the package helper) where it is missing, and services of this account kept running after logout.'; fi
  [ -n "$prepare" ] || echo '  Without it: Kitchen under ~/.local, and the agent.'
  ask 'Continue? [Y/n]' y || die 'stopped; nothing was installed'

  administer
  [ -z "$prepare" ] || { say "Ready. Now run the same command, without --prepare, in the agent's account."; return; }
  if [ "$platform" != macos-arm64 ] && [ -n "$service" ] && [ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)" != yes ]; then
    sudo loginctl enable-linger "$(id -un)" || die "an administrator has to run: sudo loginctl enable-linger $(id -un)   Then start again."
  fi
  unset KITCHEN_NODE
  sh "$media/kitchen-bootstrap.sh" "$HOME/.local/share/connectome"
  commit=$(cat "$media/COMMIT") bundle=$media/agent.bundle

  if [ ! -e "$decl" ]; then
    "$k" install --from bundle:main --commit "$commit" --bundle "$bundle" --dir "$dir" $tui
  elif [ -z "$tui" ] && grep -Eq '^ *"?launch"?: *"?tui' "$decl"; then
    say "The agent at $dir runs only in its terminal. As a background service it keeps its name, memory and conversation,
can be updated, and is there while its terminal is closed. Its declaration is kept as $decl.terminal."
    ask 'Make it a background service of this release now? [Y/n]' y || { say 'Nothing was changed for the agent.'; return; }
    to_service "$commit" || die "$decl was not changed: it is not a declaration Kitchen wrote"
    "$k" install --decl "$decl" --bundle "$bundle"
  elif [ ! -L "$(run_bun 'console.log(Bun.YAML.parse(require("fs").readFileSync(process.argv[1], "utf8")).paths.root)' "$decl")/current" ]; then
    say 'Going on with the installation, which has not come to a running agent yet.'
    "$k" install --decl "$decl" --bundle "$bundle"
  else
    say "What the update to $release would change:"
    "$k" update --decl "$decl" --bundle "$bundle" --to "$commit" --plan-only
    say 'An earlier release may not be able to read the memory and the conversation once a newer one has run on them.
Stop the agent and copy its directories first if you want a way back.'
    ask "Update the agent at $dir now? [y/N]" n || { say "Not updated. Later: $k update --decl $decl --bundle $bundle --to $commit"; return; }
    "$k" update --decl "$decl" --bundle "$bundle" --to "$commit"
    "$k" start --decl "$decl" # an agent that was stopped, or whose earlier update was cut off, is running after this one
  fi
  say "To talk to it: $k chat --decl $decl"
}
main "$@"
