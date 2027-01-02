#!/bin/bash
# What the agent may use, in categories: a new agent, `connectome configure`, the install command again, every kind of memory, and the names that the model gets.
. "${T:-/r/t}/lib.sh" tools; gate_up; a=heron f=$(home heron)
categories() { "$bun" -e 'const s=JSON.parse(require("fs").readFileSync(process.argv[1]));console.log(s.install.tools.flatMap(p=>Object.entries(p.tools).filter(([,t])=>t.on!=="windows").map(([n])=>n)).join("\n"))' "$T/setup.json" | sort; }
say() { rm -f "$gate"/*.json; chat "$1" "$2" 'Say something.' MOCK-REPLY-OK; names | sort >"$3"; echo "$1: $(wc -l <"$3") tools"; }
known() { local more; more=$(comm -23 "$1" <(categories)); [ -z "$more" ] || fail "no category has: $(echo $more)"; }
lacks() { local file=$1 each; shift; for each; do ! grep -qx -- "$each" "$file" || fail "$each is there"; done; }
has() { local file=$1 each; shift; for each; do grep -qx -- "$each" "$file" || fail "$each is missing"; done; }
complaints() { { cat "$f"/logs/*.log 2>/dev/null; [ -n "$mac" ] || journalctl --user -u "connectome-$1" --no-pager -o cat; } | grep -iE 'withheldTools|denyTools|no tool of' | cut -c1-300 | sort -u || true; }
# configure <log> <changes> [<more cues>...]
configure() { local log=$1; menu "$2"; shift 2; drive "$log" 150 'What do you want to change?' '' "${menu[@]}" "$@" "$yes" '' 'now? [Y/n]' n -- sh -c 'stty rows 44 cols 110; exec "$0" configure "$1"' "$k" $a || fail "$log ended with $?"; strip "$log" 14; }
step 'a new agent, as Enter alone leaves it'; fresh next $a; grep -n 'tools_off' "$f/agent.yaml" || fail 'no line about single tools'; fine $a
say $a a1.log all.txt; known all.txt; has all.txt think skip_reply journal history--search workspace--grep shell--runCommand memory--search; [ -z "$(complaints $a)" ] || fail "$(complaints $a)"
step 'connectome configure: five single tools off, and Files'; cp "$f/agent.yaml" before.yaml
configure c1.log think,skip_reply,history--search,shell--tailLogs,wake,code; diff before.yaml "$f/agent.yaml" || true
say $a a2.log some.txt; known some.txt; comm -23 all.txt some.txt | tr '\n' ' '; echo; lacks some.txt think skip_reply history--search shell--tailLogs code_execution; has some.txt journal history--stats shell--runCommand
[ "$(comm -23 all.txt some.txt | wc -l | tr -d ' ')" = 5 ] || fail 'not those five'; grep -n -A4 withheld "$f/recipe.json" | head; fine $a
[ -z "$(complaints $a)" ] || fail "$(complaints $a)"
call $a r.log skip_reply '{}'; cut -c1-200 "$gate/got"; echo; grep -q "no tool 'skip_reply'" "$gate/got"
step 'the install command again: think back on, the rest stays'
menu think; installer next again.log 'Continue?' '' 'What do you want to do?' '' 'What do you want to change?' '' "${menu[@]}" "$yes" '' 'now? [Y/n]' n; strip again.log 10
say $a a3.log third.txt; has third.txt think; lacks third.txt skip_reply history--search shell--tailLogs code_execution; grep -q DO-NOT "$f/agent.yaml" || grep 'tools_off\|"code"' "$f/agent.yaml"
step 'nothing changed: nothing restarts'; was=$(pid $a); configure c2.log '' || true; echo "$was $(pid $a)"
step 'without a terminal'; "$k" configure $a </dev/null >plain.txt 2>&1 && fail 'it went on' || tail -3 plain.txt
step 'a name of nobody'; "$k" configure nobody >none.txt 2>&1 && fail 'nobody' || tail -3 none.txt
for way in 2 3; do step "way to remember $way"; b=kind$way; new $b '' $way; installer next first-$b.log 'Continue?' '' 'What do you want to do?' $way "${cues[@]}"; say $b k$way.log kind$way.txt; known kind$way.txt; { grep memory-- kind$way.txt || true; } | tr '\n' ' '; echo
 f=$(home $b); [ -z "$(complaints $b)" ] || fail "$(complaints $b)"; fine $b; done
step DONE
