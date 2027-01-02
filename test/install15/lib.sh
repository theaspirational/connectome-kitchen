# What the rehearsals share, on Ubuntu (a container) and on a Mac (a runner of GitHub). $T: this folder; $REL: the releases, a folder each.
set -eEu -o pipefail
T=${T:-/r/t} REL=${REL:-/r}; export TERM=xterm-256color
k=$HOME/.local/bin/connectome work=$HOME/w-${1:-x} gate=$HOME/gate; mkdir -p "$work" "$gate"; cd "$work"
[ "$(uname -s)" = Darwin ] && mac=yes || mac=
py=$(command -v python3.12 || command -v python3)
bun=$(command -v bun)
[ -n "$mac" ] && archive=macos-arm64 || archive=ubuntu-24.04-x86_64
step() { printf '\n== %s (%ss)\n' "$*" "$SECONDS"; }
strip() { sed 's/\x1b\[[0-9;?]*[a-zA-Z]//g' "$1" | tr '\r' '\n' | grep -v '^ *$' | grep -v '^│  [⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]' | uniq | cut -c1-200 | tail -"${2:-60}"; }
fail() { trap - ERR; set +e; echo "FAILED: $*"; for each in $(ls -t ./*.log 2>/dev/null | head -2); do echo "--- $each"; strip "$each" 30; done; latest=$(ls -t ./*.log 2>/dev/null | head -1); [ -z "$latest" ] || [ ! -f "$T/screen.py" ] || { echo "--- the screen of $latest"; "$py" -I "$T/screen.py" "$latest" | tail -25 | cut -c1-200; }; for each in "$HOME"/connectome/*/logs/agent.log; do [ -f "$each" ] && { echo "--- $each"; tail -25 "$each" | cut -c1-260; }; done; echo '--- gate'; tail -6 "$gate/log" | cut -c1-400; exit 1; }
trap 'fail "line $LINENO: $BASH_COMMAND"' ERR
gate_up() { "$bun" "$T/${1:-gate.mjs}" "$gate" 8766 >"$work/gate.out" 2>&1 & server=$!; "$bun" "$T/claude.mjs" 8767 "$gate/claude" >"$work/claude.out" 2>&1 & server="$server $!"; "$bun" "$T/front.mjs" 8765 8766 8767 "$gate" >"$work/front.out" 2>&1 & server="$server $!"; trap 'kill $server' EXIT; until_true 20 'curl -s -o /dev/null -m 2 http://localhost:8765/'; }
drive() { "$py" -I "$T/pty-drive.py" "$@"; }
# Where there is a browser, the installer asks whether to open the page.
browser=(); [ -z "$mac" ] || [ -n "${SSH_CONNECTION-}" ] || browser=('in your browser now? [Y/n]' n)
try() { # <release> <log> <cues>... [-- <options>]: the installer, however it ends
  local from=$REL/$1 to=$2 cues=(); shift 2; while [ $# -gt 0 ] && [ "$1" != -- ]; do cues+=("$1"); shift; done; [ $# = 0 ] || shift
  CONNECTOME_RELEASE_URL="file://$from" drive "$to" "${limit:-150}" ${cues[@]+"${cues[@]}"} -- sh -c "stty rows 44 cols 110; $(cat "$from/install.sh")" install "$@"; }
installer() { try "$@" || fail "$2 ended with $?"; }
down=$'\e[B'
tools=(shell files web_pages code subagents quiet_chats chat_rules outage_notes lessons lesson_recall instructions fleet reminders history_search self_manage own_code)
keeps=(facts rules) # asked with Bundle Memory alone, before the model
tools14=("${tools[@]:0:14}" "${keeps[@]}" "${tools[@]:14}")
links=(telegram web browser computer identity)
press() { # <boxes as a,b> <all of the list>...: the keys that change those boxes, from the first one down
  local which=",$1," keys='' each; shift; for each; do case $which in *",$each,"*) keys="$keys " ;; esac; keys="$keys$down"; done; printf %s "$keys"; }
# menu <what to change, with commas> [<way to remember: 1-3>]: the keys through the categories, in `menu`
menu() { menu=(); local line; while IFS= read -r line; do menu+=("$line"); done < <("$py" -I "$T/menu.py" "$T/setup.json" "${2:-1}" "$1"); [ ${#menu[@]} -gt 0 ] || fail "no such thing in the menu: $1"; }
# new <name> [<boxes to change>] [<way to remember: 1-3>] [<more cues>...]: the answers for a new agent, in `cues`
yes='Is all of this right?' back=$'RAW:\e[Z' left=$'RAW:\e[D' gate_at='of the Gate for ' mem='besides its notes?'
new() {
  local name=$1 boxes=${2-} way=${3:-1}; shift; shift || true; shift || true
  local kept=(); [ "$way" != 1 ] || kept=("$mem" "$(press "$boxes" "${keeps[@]}")")
  local rest=",$boxes,"; rest=${rest/,facts,/,}; rest=${rest/,rules,/,}; rest=${rest#,}; menu "${rest%,}" "$way"
  cues=('agent remember' "$way" ${kept[@]+"${kept[@]}"} 'get to its model' 4 'Model' "${model-}" "$gate_at" "${address-http://localhost:8765/codex}" '(hidden): ' placeholder-not-a-real-token
    'your agent called?' "$name" ${menu[@]+"${menu[@]}"} "$@")
  if [ "$way" = 3 ]; then cues+=('at once, in tokens [160000]' '' 'then Enter' ''); else cues+=('in tokens [272000]' "${hard-}" 'in tokens [' "${soft-}" 'then Enter' "${pass-}" 'Keep these settings?' ''); fi
  cues+=(${secrets[@]+"${secrets[@]}"} "$yes" '')
  case ",$boxes," in *,web,*) ;; *) cues+=(${browser[@]+"${browser[@]}"}) ;; esac
  cues+=('now? [Y/n]' n); }
# The same for a release before the fifteenth trial. new14 <name> [<boxes to change>] [<way to remember: 1-3>] [<more cues>...]: the answers for a new agent, in `cues`
new14() {
  local name=$1 boxes=${2-} way=${3:-1}; shift; shift || true; shift || true
  cues=('agent remember' "$way" 'get to its model' 4 'Model' '' 'your agent called?' "$name" 'Enter goes on' "$(press "$boxes" "${tools14[@]}")" 'Enter goes on' "$(press "$boxes" "${links[@]}")" "$@")
  if [ "$way" = 3 ]; then cues+=('at once, in tokens [160000]' '' 'then Enter' ''); else cues+=('in tokens [272000]' "${hard-}" 'in tokens [' "${soft-}" 'then Enter' "${pass-}" 'Keep these settings?' ''); fi
  cues+=('(hidden): ' placeholder-not-a-real-token '(hidden): ' http://localhost:8765/codex ${secrets[@]+"${secrets[@]}"})
  case ",$boxes," in *,web,*) ;; *) cues+=(${browser[@]+"${browser[@]}"}) ;; esac
  cues+=('now? [Y/n]' n); }
# The fifteenth trial has facts and rules among its tools.
# The sixteenth has two lists, tools and connectors.
new16() {
  local name=$1 boxes=${2-} way=${3:-1}; shift; shift || true; shift || true
  local kept=(); [ "$way" != 1 ] || kept=("$mem" "$(press "$boxes" "${keeps[@]}")")
  cues=('agent remember' "$way" ${kept[@]+"${kept[@]}"} 'get to its model' 4 'Model' "${model-}" "$gate_at" "${address-http://localhost:8765/codex}" '(hidden): ' placeholder-not-a-real-token
    'your agent called?' "$name" 'its memory?' "$(press "$boxes" "${tools[@]}")" 'this chat?' "$(press "$boxes" "${links[@]}")" "$@")
  if [ "$way" = 3 ]; then cues+=('at once, in tokens [160000]' '' 'then Enter' ''); else cues+=('in tokens [272000]' "${hard-}" 'in tokens [' "${soft-}" 'then Enter' "${pass-}" 'Keep these settings?' ''); fi
  cues+=(${secrets[@]+"${secrets[@]}"} "$yes" '')
  case ",$boxes," in *,web,*) ;; *) cues+=(${browser[@]+"${browser[@]}"}) ;; esac
  cues+=('now? [Y/n]' n); }
new15() { new "$@"; local i; for i in "${!cues[@]}"; do if [ "${cues[$i]-}" = "$mem" ]; then unset "cues[$i]" "cues[$((i + 1))]"; elif [ "${cues[$i]-}" = 'its memory?' ]; then cues[$((i + 1))]=$(press "${2-}" "${tools14[@]}"); fi; done; cues=("${cues[@]}"); }
fresh16() { new16 "${@:2}"; installer "$1" "first-$2.log" 'Continue?' '' "${cues[@]}"; }
fresh() { local release=$1; shift; new "$@"; installer "$release" "first-$1.log" 'Continue?' '' "${cues[@]}"; } # <release> <name>...
# update <release> <log> [<agent's line in the list>]: to that release, its settings as they are
update() { installer "$1" "$2" 'Continue?' '' 'What do you want to do?' "${3-}" 'Update it now' '' 'change its settings too?' '' 'now? [Y/n]' n; }
chat() { local a=$1 file=$2 pairs=(idle); shift 2; while [ $# -gt 0 ]; do pairs+=("$1" "$2"); shift 2; done
  drive "$file" 90 "${pairs[@]}" /detach -- sh -c 'stty rows 40 cols 130; exec "$0" chat "$1"' "$k" "$a" || fail "$file ended with $?"; }
until_true() { for _ in $(seq "$1"); do if (trap - ERR EXIT; set +eE; eval "$2"); then return; fi; sleep 1; done; fail "not within $1 s: $2"; }
home() { echo "$HOME/connectome/$1"; }
version() { basename "$(readlink "$(home "$1")/connectome-host/current")"; }
pid() { if [ -n "$mac" ]; then { pgrep -f "/connectome/$1/connectome-host/.*(start\.js|src/index\.ts)" || true; } | head -1; else systemctl --user show -p MainPID --value "connectome-$1"; fi; }
hosts() { { pgrep -f "/connectome/$1/connectome-host/.*(start\.js|src/index\.ts)" || true; } | wc -l | tr -d ' '; }
memory() { git -C "$(home "$1")/memory" "${@:2}"; }
tell() { local a=$1; shift; echo "-- $* | $(version "$a") | $(ls "$(home "$a")/connectome-host/releases" | tr '\n' ' ') | $(hosts "$a") process(es) | memory $(memory "$a" rev-list --count HEAD 2>/dev/null || echo none) $(memory "$a" status --porcelain 2>/dev/null | wc -l | tr -d ' ')"; }
by_hand() { mkdir -p "$(home "$1")/memory/notes"; echo "$2" >"$(home "$1")/memory/notes/$2.md"; memory "$1" add -A; memory "$1" -c user.name=o -c user.email=o@example.invalid commit -qm "$2"; }
fine() { "$k" verify "$1" >"verify-$1.txt" 2>&1 || { grep '^✗\|problem' "verify-$1.txt" || tail -30 "verify-$1.txt"; fail "verify $1"; }; }
quietly() { "$@" >quiet.txt 2>&1 || { tail -c 2500 quiet.txt; fail "$*"; }; }
names() { until_true 20 'ls "$gate"/*.json >/dev/null 2>&1'; "$bun" -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1]));console.log(r.tools.map(t=>t.name).join("\n"))' "$(ls "$gate"/*.json | sort -V | tail -1)"; }
call() { rm -f "$gate/got"; chat "$1" "$2" "CALL $3 $4" GOT-AN-ANSWER; until_true 60 '[ -s "$gate/got" ]'; sleep 1; } # <agent> <log> <tool> <arguments>
gone() { drive "$2" 120 "type $1" "$1" -- "$k" delete "$1" || fail "delete $1"; [ ! -e "$(home "$1")" ] || fail "$1 is left"; }
b64() { printf '%s' "$1" | base64 | tr -d '\n'; }
count() { memory "$1" rev-list --count HEAD; }
fill() { # <agent> <log> <lines> <lines>: the conversation grows, which brings a Review
  chat "$1" "$2" 'My favourite colour is teal.' MOCK-REPLY-OK "BIG $3" END-OF-BIG "BIG $4" END-OF-BIG 'Thanks.' MOCK-REPLY-OK; }
grown() { # <agent> <log> <spawn|fork> <name> <rounds>: a subagent that outgrows its room
  rm -f "$gate/got"; local own='' asks; [ "$3" = fork ] || own='"systemPrompt":"You are a helper.",' # apart, for the bash of a Mac
  asks='{"name":"'$4'",'$own'"task":"Keep the word MARIGOLD. GROWX '$4' '$5' journal e30=","sync":true}'; chat "$1" "$2" "CALLX subagent--$3 $(b64 "$asks")" GOT-AN-ANSWER; until_true 120 '[ -s "$gate/got" ]'
  grep -q "DONE-GROWING $4" "$gate/got" || { cut -c1-600 "$gate/got"; fail "the $3 did not end"; }; }
page() { curl -s -o "$work/page.html" -w '%{http_code}' -m 10 "$@" || true; }
