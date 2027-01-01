#!/bin/sh
# Sets up a Connectome agent from this template with one command, on macOS with Apple silicon and on Ubuntu 24.04 x86-64:
#   sh -c "$(curl -fsSL <release>/install.sh)"
# It finds out which of the two this is, says what it will install and why, and asks. Then it downloads that release's
# archive, checks it against the SHA-256 below and runs the archive's own steps: the programs under /opt/connectome (as
# root, asked for once with sudo), connectome-kitchen for this account, and with it the agent. Run again, it goes on with
# an installation that stopped, updates an agent to this release, changes its settings or sets up another one. Any other
# system, and anything on this one that would stop it later, is refused before anything is downloaded or written.
# An agent of a release before this one's kind (v0.1.0-rc.6 and older) is named and left as it is: it can't be updated to this.
#   options, after `sh -c "..." install`:  --dir DIR   the agent's folder (default: ~/connectome/<name>)
#                                          --prepare   only what needs sudo, for an agent in an account without it: run
#                                                      this in an administrator's account, then the command in the agent's
# CONNECTOME_RELEASE_URL names another place for the same archives (a mirror, or file:///...).
set -eu
umask 022

# Filled in by scripts/build-installer.sh; the archives' names carry the release and the system.
release=UNSET
macos_arm64=UNSET
ubuntu_x86_64=UNSET
host=UNSET agent_framework=UNSET context_manager=UNSET membrane=UNSET chronicle=UNSET okfy=UNSET bun_version=UNSET python_version=UNSET

# Left in the shell of someone behind a proxy or with a company's certificate, these change how Bun starts. Nothing here
# is to depend on them: downloads trust the system's certificates, and each is checked against a SHA-256.
unset NODE_EXTRA_CA_CERTS NODE_OPTIONS NODE_USE_ENV_PROXY NODE_USE_SYSTEM_CA BUN_OPTIONS KITCHEN_NODE

bold='' plain=''
if [ -t 1 ] && [ -z "${NO_COLOR+set}" ] && [ "${TERM:-dumb}" != dumb ]; then bold=$(printf '\033[1m') plain=$(printf '\033[0m'); fi
die() { printf '\n%sNot installed.%s %s\n' "$bold" "$plain" "$*" >&2; exit 1; }
say() { printf '\n%s\n' "$*"; }
ask() { # <question> <answer when empty>
  printf '\n%s ' "$1"; read -r answer || die 'There was no answer.'
  case ${answer:-$2} in [Yy]*) ;; *) return 1 ;; esac
}
short() { case $1 in "$HOME"/*) printf '~/%s' "${1#"$HOME"/}" ;; *) printf %s "$1" ;; esac; }
supported='It runs on macOS 13 or newer with Apple silicon, and on Ubuntu 24.04 x86-64.'

detect() {
  machine="$(uname -s) $(uname -m)"
  case $machine in
    'Darwin arm64')
      [ "$(sw_vers -productVersion | cut -d. -f1)" -ge 13 ] || die "macOS $(sw_vers -productVersion) is too old. $supported"
      platform=macos-arm64 sum=$macos_arm64 here='this Mac' ;;
    'Darwin x86_64')
      [ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" != 1 ] ||
        die 'This terminal runs under Rosetta. Open one that runs natively (Finder > Get Info > clear "Open using Rosetta") and start again.'
      die "This Mac has an Intel processor. $supported" ;;
    'Linux x86_64')
      found=$(. /etc/os-release 2>/dev/null && printf '%s %s' "${ID-}" "${VERSION_ID-}") || found=
      [ "$found" = 'ubuntu 24.04' ] || die "This is ${found:-an unknown Linux}. $supported"
      platform=ubuntu-24.04-x86_64 sum=$ubuntu_x86_64 here='this computer' ;;
    *) die "This is $machine. $supported" ;;
  esac
  [ "$sum" != UNSET ] || die 'This script has not been sealed for a release.'
}

# A directory that is there must be a real one, of root or (with `mine`) of this account, that nobody else can write to.
guarded() { # <directory> [mine]
  { [ -e "$1" ] || [ -L "$1" ]; } || return 0
  if [ "$platform" = macos-arm64 ]; then who=$(stat -f '%u %Lp' "$1"); else who=$(stat -c '%u %a' "$1"); fi
  { [ ! -L "$1" ] && [ -d "$1" ]; } || die "$1 has to be a real directory, not a link or a file."
  case ${who% *}:${2-} in 0:*|"$(id -u)":mine) ;; *) die "$1 belongs to another account." ;; esac
  [ "$((0${who#* } & 022))" = 0 ] || die "Other accounts can write to $1. Take that right away and start again:
  ${2:+}$([ "${who% *}" = 0 ] && echo 'sudo ')chmod go-w $1"
}

# Everything that would stop the installation later, looked for before the first question.
ready() {
  for tool in curl git tar sudo; do command -v "$tool" >/dev/null 2>&1 || die "$tool is missing. Install it and start again."; done
  service=yes; [ -z "$prepare" ] || service=''
  if [ "$platform" = macos-arm64 ]; then
    xcode-select -p >/dev/null 2>&1 || die "Apple's Command Line Tools are missing (Git comes with them). Run this, finish it, and start again:
  xcode-select --install"
    [ -z "$service" ] || launchctl print "gui/$(id -u)" >/dev/null 2>&1 ||
      die "An agent in the background needs this account to be logged in at the Mac's screen. Log in there and start again."
    for each in /opt /opt/connectome; do guarded "$each"; done
  else
    [ -z "$service" ] || systemctl --user show-environment >/dev/null 2>&1 ||
      die 'This account has no systemd user session. Log in to it directly, at the console or over SSH and not through su or sudo, and start again.'
    for each in /opt /opt/connectome /usr/local /usr/local/bin /usr/local/sbin /usr/local/libexec; do guarded "$each"; done
  fi
  # 1 GB: the archive, what it unpacks to, Bun, Python and the agent's own copy of its program.
  for each in /opt "$HOME"; do
    [ ! -d "$each" ] || [ "$(df -Pk "$each" | awk 'NR==2 {print $4}')" -ge 1048576 ] || die "Less than 1 GB is free for $each."
  done
  [ -z "$prepare" ] || return 0
  for each in "$HOME" "${dir:=$HOME/connectome}"; do
    case $each in *[!A-Za-z0-9_./+-]*) die "$each has a space or a special character in it, which the agent's service cannot take.$([ "$each" = "$HOME" ] || echo ' Choose another --dir.')" ;; esac
  done
  [ "$(cd "$HOME" && pwd -P)" = "$HOME" ] || die "The home directory $HOME is reached through a link."
  each=$dir
  while [ "$each" != / ]; do guarded "$each" mine; each=$(dirname "$each"); done
  for each in connectome .local .local/bin .local/share .local/share/connectome; do
    guarded "$HOME/$each" mine
  done
  if [ -e "$k" ] && [ ! -e "$HOME/.local/share/connectome/.kitchen/launcher.json" ]; then
    die "There is another program at $k, where connectome-kitchen puts its command. Move it away and start again."
  fi
}

# Everything that needs root, once per release: the archive, checked, where only root can change it, and what the agent
# runs on. `ready` in the release's directory says that this is complete, and of which archive: another one of the same
# name, as a trial that was built again, replaces it. What an agent runs on is not in there.
administer() {
  [ "$(cat "$opt/ready" 2>/dev/null)" = "$sum" ] && [ -x "$helper" ] && return
  sudo -n true 2>/dev/null || say "Your administrator password, for the programs in /opt/connectome (sudo asks for it, and nothing here sees it):"
  sudo -v || die "This account cannot use sudo. In an administrator's account, run this command followed by: install --prepare   Then run it here again."
  [ "$(cat "$opt/archive" 2>/dev/null)" = "$sum" ] || unpack
  echo
  sudo sh "$media/install-prerequisites.sh" --yes || die 'A program that the agent runs on could not be installed (the reason is above). Run the same command again: it goes on from here.'
  echo "$sum" | sudo tee "$opt/ready" >/dev/null
}

unpack() {
  archive=connectome-agent-$release-$platform.tar.gz
  from=${CONNECTOME_RELEASE_URL:-https://github.com/theaspirational/connectome-bundle-memory-agent-template/releases/download/$release}
  say "Downloading the agent and its parts ($archive)"
  work=$(mktemp -d "${TMPDIR:-/tmp}/connectome-install.XXXXXX")
  trap 'rm -rf "$work"' EXIT
  trap 'exit 1' HUP INT TERM
  # A folder on this computer is read as it is named: a space in it is no part of an address that curl takes. What saved the
  # archive there may have changed its name, so it is known by its SHA-256.
  folder=${from#file://} found=
  if [ "$folder" != "$from" ] && [ -d "$folder" ]; then
    for each in "$folder/$archive" "$folder"/connectome* "$folder"/*.tar.gz "$folder"/*.tgz; do
      [ -f "$each" ] && [ -r "$each" ] || continue
      if [ "$(uname -s)" = Darwin ]; then got=$(shasum -a 256 <"$each"); else got=$(sha256sum <"$each"); fi || continue
      [ "${got%% *}" != "$sum" ] || { found=$each; break; }
    done
    [ -n "$found" ] || [ -f "$folder/$archive" ] || die "The archive of this release is not in $folder: no .tar.gz and no connectome* there has the SHA-256 of $archive."
    cp "${found:-$folder/$archive}" "$work/archive" # one that is not the released one is refused below
  else
    curl -fL --proto =https,file --proto-redir =https --retry 3 --progress-bar -o "$work/archive" "$from/$archive" || die "The download failed: $from/$archive"
  fi
  # Root takes its own copy, checks that one, and publishes the directory whole.
  sudo /bin/sh -c '
    set -eu; umask 022; PATH=/usr/bin:/bin; export PATH
    mkdir -p "$3"; t=$(mktemp -d "$3/.install.XXXXXX"); trap "rm -rf \"$t\"" EXIT
    cat >"$t/archive"
    if [ "$(uname -s)" = Darwin ]; then got=$(shasum -a 256 "$t/archive"); else got=$(sha256sum "$t/archive"); fi
    [ "${got%% *}" = "$1" ] || { echo "Not installed. The archive does not match its SHA-256, so it was thrown away." >&2; exit 1; }
    mkdir "$t/release"; tar -xzf "$t/archive" -C "$t/release" --no-same-owner --no-same-permissions
    echo "$1" >"$t/release/archive"
    [ ! -d "$2" ] || mv "$2" "$t/before"
    mv "$t/release" "$2"' connectome-install "$sum" "$opt" "$(dirname "$opt")" <"$work/archive" || exit 1
  rm -rf "$work"
  echo 'It is the released one: its SHA-256 matches.'
}

# The agents of this template in this account: one folder each in ~/connectome, and the one place of releases up to v0.1.0-rc.5.
# Another template's (their settings name another bundle than this one's, bundle:main) are not this installer's.
agents() {
  for each in "$HOME"/connectome/*/agent.yaml "$HOME/bundle-memory/agent.yaml"; do
    case $each in *[!A-Za-z0-9_./+-]*) continue ;; esac
    [ -f "$each" ] && [ ! -L "$(dirname "$each")" ] || continue
    ! grep -Eq '^[ "]*source"?: *"?bundle:' "$each" || grep -Eq '^[ "]*source"?: *"?bundle:main"?,? *$' "$each" || continue
    echo "$each"
  done
}
# Since this release an agent's own Connectome Host looks after it. An agent of an earlier release is put together in another
# way: its settings say how connectome-kitchen starts it, or it is at the one place of the releases before that.
earlier() { [ "$1" = "$HOME/bundle-memory/agent.yaml" ] || grep -Eq '^[ "]*launch"?: *"?(stable|tui)"?,? *$' "$1"; }

# The first screen: what this is, what goes where, and why.
introduce() {
  say "${bold}Connectome agent${plain}  $release"
  cat <<TEXT

Connectome is Anima Labs' open-source platform for AI agents that carry on over
time, with one continuous memory: https://animalabs.ai/connectome/

This sets up one such agent for you, from a ready-made template. It is not a
release of Anima Labs: it runs on modified versions of Connectome's packages,
and it remembers in an experimental way that aims to cost fewer tokens.

${bold}What will be installed on $here, for the account $(id -un)${plain}

  Connectome           the agent itself: Host $host, Agent Framework $agent_framework,
                       Context Manager $context_manager, Membrane $membrane (these four
                       are modified) and Chronicle $chronicle
  Bundle Memory        the experimental memory extension (a working name), with
                       OKFy $okfy, which keeps the agent's notes as files
  Shell and Telegram   commands on this computer, and chats in Telegram. You choose
                       later what the agent may use. Shell is ticked there, and
                       Telegram is not
  connectome-kitchen   the tool that installs the agent from its template, and
                       starts, stops and updates it. Its command is $name
  Bun and Python       what all of this runs on. $1

${bold}Where it goes${plain}

  /opt/connectome      the programs. This part needs an administrator password
  $(printf %-20s "$folder") everything of your agent: its settings, its memory, its
                       conversation, and the key or sign-in for its model
  ~/.local             the $name command
$2
Then you choose a model, name the agent, and can start talking to it.
TEXT
}

main() {
  first='' dir='' prepare=''
  while [ $# -gt 0 ]; do
    case $1 in
      --dir) [ $# -gt 1 ] || die '--dir needs a directory.'; dir=$2; shift ;;
      --tui) die 'Since this release an agent always runs in the background. Leave its chat with /detach, and it goes on without a terminal.' ;;
      --prepare) prepare=yes ;;
      *) die "There is no option $1. There are --dir DIR and --prepare." ;;
    esac
    shift
  done
  case $dir in ''|/*) ;; *) dir=$PWD/$dir ;; esac
  detect
  [ "$(id -u)" != 0 ] || die 'Run it as the account the agent will use, without sudo. It asks for sudo itself.'
  [ -t 0 ] || die 'It asks questions, so it needs a terminal. Run it as: sh -c "$(curl -fsSL ...)"'
  # The command has two names: connectome is a link to kitchen beside it (kitchen-bootstrap.sh), unless another program is there.
  k=$HOME/.local/bin/kitchen given=$dir name=connectome; each=${k%/*}/$name
  { [ ! -e "$each" ] && [ ! -L "$each" ]; } || [ "$(readlink "$each" 2>/dev/null)" = kitchen ] || name=kitchen
  opt=/opt/connectome/releases/$release media=$opt/connectome-agent
  helper=/usr/local/sbin/kitchen-store; [ "$platform" != macos-arm64 ] || helper=/opt/connectome/sbin/kitchen-store
  ready
  if [ "$platform" = macos-arm64 ]; then runtimes="Bun $bun_version and Python $python_version
                       come along. Your own copies and PATH stay as they are"
  else runtimes="Bun $bun_version and Python $python_version are
                       added to the system where they are missing"; fi
  if [ -n "$prepare" ]; then
    say "${bold}Connectome agent${plain}  $release"
    echo "Only the part that needs an administrator, for an agent in another account of $here:
the programs in /opt/connectome, and Bun and Python where they are missing."
  else
    has='' old=''
    if [ -n "$given" ] && [ -e "$given/agent.yaml" ]; then
      ! earlier "$given/agent.yaml" || die "The agent in $(short "$given") was set up by an earlier release, and this one can't update it.
It stays as it is and goes on running. Choose another --dir for a new agent."
      has=yes
    else for each in $(agents); do if earlier "$each"; then old="$old  $(short "$(dirname "$each")")
"; else has=yes; fi; done; fi
    if [ -n "$has" ]; then
      say "${bold}Connectome agent${plain}  $release"
      echo "
This account has an agent already. This downloads the release into /opt/connectome (with an
administrator password). Then it asks what you want to do: update the agent, change its settings,
or set up another one. Nothing of an agent changes before you say yes to that."
      first='Continue? [Y/n]'
    else
      folder='~/connectome/<name>' entry=''
      [ -z "$given" ] || folder=$(short "$given")
      if [ "$platform" = macos-arm64 ]; then entry="  ~/Library            the entry that starts it when you log in
"
      else entry="  ~/.config/systemd    the entry that starts it with this computer
"; fi
      introduce "$runtimes" "$entry"
    fi
    [ -z "$old" ] || printf '\n%sSet up by an earlier release, which this one cannot update:%s\n%sThese stay as they are and go on running. A new agent needs a name of its own.\n' "$bold" "$plain" "$old"
  fi
  [ "$platform" = macos-arm64 ] || [ -z "$service" ] || echo 'The agent will go on running after you log out.'
  ask "${first:-Nothing is installed yet. Continue? [Y/n]}" y || { say 'Stopped. Nothing was changed.'; exit 1; }

  administer
  [ -z "$prepare" ] || { say "Ready. Now run the same command in the agent's account, without --prepare."; return; }
  if [ "$platform" != macos-arm64 ] && [ -n "$service" ] && [ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)" != yes ]; then
    sudo loginctl enable-linger "$(id -un)" || die "An administrator has to run this once, and then you start again:
  sudo loginctl enable-linger $(id -un)"
  fi
  sh "$media/kitchen-bootstrap.sh" "$HOME/.local/share/connectome" >/dev/null || die 'connectome-kitchen could not be installed (the reason is above).'
  [ "$name" = connectome ] || say "There is another program at ~/.local/bin/connectome. It stays as it is, and your command is ~/.local/bin/kitchen."
  echo
  # It asks, sets the agent up, goes on with one that stopped half-way, or updates one: src/kitchen/install.ts.
  "$k" install --from bundle:main --commit "$(cat "$media/COMMIT")" --accept-pin --bundle "$media/agent.bundle" ${given:+--dir "$given"} ||
    { say 'You can also run the install command again: it goes on from here.'; exit 1; }
}
main "$@"
