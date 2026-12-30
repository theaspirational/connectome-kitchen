#!/bin/sh
# Sets up a Connectome agent from this template with one command, on macOS with Apple silicon and on Ubuntu 24.04 x86-64:
#   sh -c "$(curl -fsSL <release>/install.sh)"
# It finds out which of the two this is, says what it will install and why, and asks. Then it downloads that release's
# archive, checks it against the SHA-256 below and runs the archive's own steps: the programs under /opt/connectome (as
# root, asked for once with sudo), connectome-kitchen for this account, and with it the agent. Run again, it goes on with
# an installation that stopped, or offers to update the agent to this release. Any other system, and anything on this one
# that would stop it later, is refused before anything is downloaded or written.
#   options, after `sh -c "..." install`:  --dir DIR   the agent's folder (default: ~/connectome/<name>)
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
  service=yes; [ -z "$tui$prepare" ] || service=''
  if [ "$platform" = macos-arm64 ]; then
    xcode-select -p >/dev/null 2>&1 || die "Apple's Command Line Tools are missing (Git comes with them). Run this, finish it, and start again:
  xcode-select --install"
    [ -z "$service" ] || launchctl print "gui/$(id -u)" >/dev/null 2>&1 ||
      die "An agent in the background needs this account to be logged in at the Mac's screen. Log in there, or add --tui for an agent that runs only in its terminal."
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
  for each in connectome .local .local/bin .local/share .local/share/connectome .local/share/connectome-state .local/state .local/state/connectome .config .config/connectome-secrets; do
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

run_bun() { # <program> <its arguments>...
  if [ "$platform" = macos-arm64 ]; then bun=/opt/connectome/bin/bun
  else for bun in /usr/local/bin/bun /usr/bin/bun; do [ ! -x "$bun" ] || break; done; fi
  program=$1; shift
  "$bun" --no-install --no-env-file --config=/dev/null -e "$program" "$@"
}

# The settings of an agent that is not running yet as a service, pointed at this release: one whose installation stopped
# in an earlier release, or (with `service`) one that ran only in its terminal. Whatever else is in them stays, byte for byte.
follow_release() { # <commit> [service]
  [ -z "${2-}" ] || [ -e "$decl.terminal" ] || cp -p "$decl" "$decl.terminal"
  (cd "$media" && run_bun '
    const fs = require("fs"), [file, commit, service] = process.argv.slice(1), text = fs.readFileSync(file, "utf8");
    const { extends: from, launch } = Bun.YAML.parse(text), sha256 = JSON.parse(fs.readFileSync("RELEASE.json", "utf8")).template_sha256;
    if (from.source !== "bundle:main" || service && launch !== "tui") process.exit(1);
    let next = text.replace(from.commit, commit).replace(from.sha256, sha256);
    if (service) next = next.replace(/^( *"?launch"?: *"?)tui\b/m, "$1stable");
    const got = Bun.YAML.parse(next);
    if (got.launch !== (service ? "stable" : launch) || got.extends.commit !== commit || got.extends.sha256 !== sha256) process.exit(1);
    fs.writeFileSync(file, next);' "$decl" "$@")
}

# The agents of this account: one folder each in ~/connectome, and the one place of releases up to v0.1.0-rc.5. The ones that
# another template's installer set up (their settings name another bundle than this one's, bundle:main) are not its to update.
others() { grep -Eq '^[ "]*source"?: *"?bundle:' "$1" && ! grep -Eq '^[ "]*source"?: *"?bundle:main"?,? *$' "$1"; }
agents() {
  for each in "$HOME"/connectome/*/agent.yaml "$HOME/bundle-memory/agent.yaml"; do
    case $each in *[!A-Za-z0-9_./+-]*) ;; *) [ ! -f "$each" ] || [ -L "$(dirname "$each")" ] || others "$each" || echo "$each" ;; esac
  done
}
# An agent that is elsewhere stays there, and a link in ~/connectome lets the connectome command find it by its name.
link_agent() {
  each=$(dirname "$decl"); known=$HOME/connectome/$(basename "$each")
  case $each in "$HOME"/connectome/*) return ;; esac
  case $(basename "$each") in [!a-z0-9]*|*[!a-z0-9-]*) return ;; esac
  [ ! -e "$known" ] && [ ! -L "$known" ] || return 0
  mkdir -p -m 700 "$HOME/connectome" && ln -s "$each" "$known"
}
agent_command() { # <operation>: as this person types it, for this agent
  each=$(basename "$(dirname "$decl")")
  [ "$(cd "$HOME/connectome/$each" 2>/dev/null && pwd -P)" = "$(dirname "$decl")" ] || each="--decl $(short "$decl")"
  printf '%s %s %s' "$(short "${k%/*}/$name")" "$1" "$each"
}

# Starts the agent, and leaves in `done` what was said. One that runs, but was prepared by another build of connectome-kitchen
# (a trial of the same release), is prepared by this one first: that writes what starts it, and builds nothing.
begin() {
  if done=$("$k" start --decl "$decl" --human 2>&1); then return; fi
  case $done in *'"built":true'*) ;; *) return 1 ;; esac
  done=$("$k" prepare --decl "$decl" 2>&1 && "$k" start --decl "$decl" --human 2>&1)
}

# Which agent: the one there is, one of several, or a new one (`decl` is empty).
choose() {
  decl=''
  if [ -n "$given" ]; then [ ! -e "$given/agent.yaml" ] || decl=$given/agent.yaml; return; fi
  found=$(agents); [ -n "$found" ] || return 0
  say "${bold}Connectome agent${plain}  $release"
  printf '\nThis account has %s already. What would you like to do?\n\n' "$([ "$(echo "$found" | wc -l)" -eq 1 ] && echo an agent || echo agents)"
  count=0
  for each in $found; do count=$((count + 1)); echo "  $count) Update or change the agent in $(short "$(dirname "$each")")"; done
  echo "  $((count + 1))) Set up another agent"
  while :; do
    printf '\nNumber [1]: '; read -r answer || die 'There was no answer.'
    case ${answer:=1} in *[!0-9]*|????*) ;; *) [ "$answer" -lt 1 ] || [ "$answer" -gt $((count + 1)) ] || break ;; esac
    echo "Type a number from 1 to $((count + 1))."
  done
  [ "$answer" -gt "$count" ] || decl=$(echo "$found" | sed -n "${answer}p")
}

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
  first='' dir='' tui='' prepare=''
  while [ $# -gt 0 ]; do
    case $1 in
      --dir) [ $# -gt 1 ] || die '--dir needs a directory.'; dir=$2; shift ;;
      --tui) tui=--tui ;;
      --prepare) prepare=yes ;;
      *) die "There is no option $1. There are --dir DIR, --tui and --prepare." ;;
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
    choose
    if [ -n "$decl" ]; then
      say "${bold}Connectome agent${plain}  $release, for the agent in $(short "$(dirname "$decl")")"
      echo "This downloads the release into /opt/connectome (with an administrator password) and
shows what would change. The agent is changed only after you say yes to that."
      first='Continue? [Y/n]'
    else
      folder='~/connectome/<name>' entry=''
      [ -z "$given" ] || folder=$(short "$given")
      if [ -n "$service" ]; then
        if [ "$platform" = macos-arm64 ]; then entry="  ~/Library            the entry that starts it when you log in, and its log
"
        else entry="  ~/.config/systemd    the entry that starts it with this computer
"; fi
      fi
      introduce "$runtimes" "$entry"
    fi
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
  commit=$(cat "$media/COMMIT") bundle=$media/agent.bundle
  again='You can also run the install command again: it goes on from here.'

  [ -z "$decl" ] || link_agent
  if [ -z "$decl" ]; then
    echo
    "$k" install --from bundle:main --commit "$commit" --accept-pin --bundle "$bundle" ${given:+--dir "$given"} $tui || { say "$again"; exit 1; }
  elif [ -z "$tui" ] && grep -Eq '^ *"?launch"?: *"?tui' "$decl"; then
    say "This agent runs only while its terminal is open. As a background service it keeps its name, memory and
conversation, is there when the terminal is closed, and can be updated. Its settings of now are kept in
$(short "$decl").terminal"
    ask 'Make it a background service of this release now? [Y/n]' y || { say 'Nothing was changed for the agent.'; return; }
    follow_release "$commit" service || die "$decl was not changed: connectome-kitchen did not write it."
    "$k" install --decl "$decl" --accept-pin --bundle "$bundle" || { say "$again"; exit 1; }
  elif [ -n "$tui" ]; then
    grep -q "$commit" "$decl" || follow_release "$commit" || die "$decl was not changed: connectome-kitchen did not write it."
    say 'This agent runs only in its terminal. Here are its questions again, for this release. Enter keeps an answer.'
    echo
    "$k" install --decl "$decl" --accept-pin --bundle "$bundle" --tui || { say "$again"; exit 1; }
  elif [ ! -L "$(run_bun 'console.log(Bun.YAML.parse(require("fs").readFileSync(process.argv[1], "utf8")).paths.root)' "$decl")/current" ]; then
    say 'The installation stopped half-way last time. Going on from there.'
    grep -q "$commit" "$decl" || follow_release "$commit" || die "$decl was not changed: connectome-kitchen did not write it."
    "$k" install --decl "$decl" --accept-pin --bundle "$bundle" || { say "$again"; exit 1; }
  elif grep -q "$commit" "$decl"; then
    # An update to this release that was cut off is finished here; after one that was not, this changes nothing.
    done=$("$k" update --decl "$decl" --bundle "$bundle" --to "$commit" 2>&1) || { printf '%s\n' "$done"; say "$again"; exit 1; }
    # For the agent that such an update left stopped, or running but held back from its next start. Where it can't start, its
    # questions are the way on: a setting may be what it is refused for, and going through them builds what is missing.
    if begin; then
      say "This agent runs $release."
      ask 'Go through its questions again, to change its settings or what it may use, as Shell, Telegram, files or subagents? [y/N]' n || { say "Its settings stay as they are. Talk to it:
  $(agent_command chat)"; return; }
    else
      printf '%s\n' "$done"
      say "This agent is on $release, but it did not start. The reason is above."
      ask 'Go through its questions again, to correct a setting and finish its installation? [Y/n]' y || { say "Not started. To start it later:
  $(agent_command start)"; exit 1; }
    fi
    echo
    "$k" install --decl "$decl" --accept-pin --bundle "$bundle" || { say "$again"; exit 1; }
  else
    say "${bold}What the update to $release would change${plain}"
    # --interactive: a setting that this release does not take as it is gets asked for, once: the answer goes on to the update below.
    work=$(mktemp -d "${TMPDIR:-/tmp}/connectome-install.XXXXXX")
    trap 'rm -rf "$work"' EXIT
    "$k" update --decl "$decl" --bundle "$bundle" --to "$commit" --plan-only --interactive --answers "$work/answers" || die 'The update was not started, and the agent was not touched.'
    say 'Its memory and conversation stay. But once a newer release has written to them, an earlier one may not be able to
read them. If you want a way back, stop the agent and copy its files first.'
    ask 'Update the agent now? [y/N]' n || { say "Not updated. The agent runs as before. To update it later:
  $(agent_command update) --bundle $bundle --to $commit --interactive"; return; }
    "$k" update --decl "$decl" --bundle "$bundle" --to "$commit" --interactive --answers "$work/answers" || { say "$again"; exit 1; }
    "$k" start --decl "$decl" # an agent that was stopped, or whose earlier update was cut off, is running after this one
  fi
}
main "$@"
