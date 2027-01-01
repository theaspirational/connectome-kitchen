#!/bin/bash
# The agent's page in the browsers of a CI runner: a new agent with its Web UI on, its conversation on the page, a message from
# there and its answer, and the same after the agent started anew. usage: web.sh <release>
set -eEu -o pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd -P) here=$repo/test/install
b=$1 k=$HOME/.local/bin/kitchen folder=$HOME/connectome/pagetest
work=$HOME/web-test; mkdir "$work"; cd "$work"
export TERM=xterm-256color
step() { printf '\n== %s (%ss)\n' "$*" "$SECONDS"; }
strip() { sed 's/\x1b\[[0-9;?]*[a-zA-Z]//g' "$1" | tr '\r' '\n' | grep -v '^ *$' | uniq | cut -c1-200 | tail -"${2:-60}"; }
bun "$here/mock-gate.mjs" "$work/gate.log" 8765 & gate=$!
trap 'kill $gate $(jobs -p) 2>/dev/null || true' EXIT
step 'a new agent with changes on both lists: Identity; no Shell, Lessons, and their recall only after them'
CONNECTOME_RELEASE_URL="file://$b" python3 -I "$repo/test/kitchen/pty-drive.py" first.log 280 'Continue?' '' 'then Enter' '' 'then Enter' 4 'then Enter' '' 'your agent called?' Pagetest 'Enter goes on' $' \e[B\e[B\e[B\e[B\e[B\e[B\e[B\e[B\e[B \e[A \e[B ' 'Enter goes on' $'\e[B\e[B\e[B\e[B ' 'in tokens [272000]' '' 'in tokens [160000]' '' 'then Enter' '' \
  'Keep these settings?' '' '(hidden): ' placeholder-not-a-real-token '(hidden): ' http://localhost:8765/codex 'now? [Y/n]' n 'now? [Y/n]' n \
  -- sh -c "stty rows 40 cols 100; $(cat "$b/install.sh")" install & install=$!
# Over SSH, or without a browser, there is one question less: then the second answer stays unsent.
wait $install || { strip first.log 80; exit 1; }
[ "$(readlink "$HOME/.local/bin/connectome")" = kitchen ] || { echo 'FAILED: no connectome command'; exit 1; }; k=$HOME/.local/bin/connectome
strip first.log 40 | sed 's/\(Password: *\).*/\1(hidden)/'
[ "$(grep -c "\"shell\": *\"off\"" "$folder/agent.yaml")" = 1 ] || { cat "$folder/agent.yaml"; echo "FAILED: shell is not off"; exit 1; }
for box in files web_pages code subagents reminders history_search self_manage web identity lessons lesson_recall; do grep "\"$box\": *\"\?\(on\|true\)" "$folder/agent.yaml" || { cat "$folder/agent.yaml"; echo "FAILED: $box is not on"; exit 1; }; done
password=$(python3 -c 'import json,sys,glob;print(json.load(open(glob.glob(sys.argv[1])[0]))["WEBUI_PASSWORD"])' "$folder/secrets/keys/keys.json*")
step 'a message from the terminal'
python3 -I "$repo/test/kitchen/pty-drive.py" chat.log 90 idle 'said the heron at the pier' MOCK-REPLY-OK /detach -- sh -c 'stty rows 34 cols 150; exec "$0" chat pagetest' "$k"
printf '#!/bin/sh\n"%s" stop pagetest && "%s" start pagetest\n' "$k" "$k" >anew.sh; chmod +x anew.sh
failed=
try() { # <browser> <port> <driver> [args]
  step "$1"; local name=$1 port=$2; shift 2
  "$@" >"$name.driver.log" 2>&1 & local driver=$!; sleep 4
  bun "$here/web-page.mjs" http://127.0.0.1:$port "$name" http://127.0.0.1:7340 "admin:$password" 'said the heron at the pier' "$work/anew.sh" || { failed="$failed $name"; tail -5 "$name.driver.log"; }
  kill $driver || true
}
# Safari's own driver cannot answer its question for a password, and what it is given in the address it uses for nothing but
# the page itself. So its engine is asked, in a window of its own.
if [ "$(uname -s)" = Darwin ]; then
  step "Safari's engine"; swiftc -swift-version 5 -parse-as-library -o webkit "$here/webkit.swift"
  ./webkit http://127.0.0.1:7340/ admin "$password" 'said the heron at the pier' "$work/anew.sh" & wk=$!; (sleep 200; kill $wk 2>/dev/null) &
  wait $wk || failed="$failed webkit"
fi
[ -z "${CHROMEWEBDRIVER-}" ] || try chrome 9515 "$CHROMEWEBDRIVER/chromedriver" --port=9515
[ -z "${GECKOWEBDRIVER-}" ] || try firefox 4445 "$GECKOWEBDRIVER/geckodriver" --port 4445
[ -z "$failed" ] || { echo "FAILED:$failed"; exit 1; }
