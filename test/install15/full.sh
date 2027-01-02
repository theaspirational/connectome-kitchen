#!/bin/bash
# One agent with nearly every box: Shell, files, code, subagents, facts and rules, the page, Telegram, Reviews, a backup, a change of settings, an update with all of it.
. "${T:-/r/t}/lib.sh" full; touch "$gate/patch"; gate_up
good=123456789:AAplaceholder-not-a-real-token-xxxxx
telegram=,telegram asked=('Telegram user ID' 123456789) secrets=('(hidden): ' "$good")
if [ -n "$mac" ]; then telegram='' asked=() secrets=(); tg() { :; }; else # the stand-in for Telegram is made for Linux
sudo sh -c 'printf "127.0.0.1 localhost api.telegram.org\n" >/etc/hosts'; sudo "$bun" "$T/../telegram/server.mjs" "$gate" "$good" >tg.out 2>&1 & sleep 1; sudo chmod 666 "$gate/tg-in"
export NODE_EXTRA_CA_CERTS=$REL/telegram/ca.pem; systemctl --user set-environment NODE_EXTRA_CA_CERTS="$NODE_EXTRA_CA_CERTS"
tg() { sudo sh -c ": > $gate/tg.log"; echo "$1" >>"$gate/tg-in"; until_true 60 "grep -q '$2' $gate/tg.log"; }; fi
step 'nearly every box'; hard=100000 soft=40000
fresh next test quiet_chats,chat_rules,outage_notes,lessons,lesson_recall,instructions,fleet,facts,rules,identity$telegram 1 ${asked[@]+"${asked[@]}"}; secrets=(); strip first-test.log 25; fine test
chat test a.log 'I say that I will remember it, said the heron.' MOCK-REPLY-OK; names | tr '\n' ' '; echo
"$bun" -e 'const s=JSON.parse(require("fs").readFileSync(process.argv[1]));console.log(s.install.tools.flatMap(p=>Object.keys(p.tools)).join("\n"))' "$T/setup.json" | sort >known.txt; more=$(comm -23 <(names | sort) known.txt); [ -z "$more" ] || fail "no category has: $more"; echo "$(names | wc -l) tools, all in the categories"; if journalctl --user -u connectome-test --no-pager -o cat 2>/dev/null | grep -iE 'no tool of|withheldTools'; then fail 'a false warning'; fi
step 'Telegram, the page and tools'; [ -n "$mac" ] || until_true 30 'grep -q getMe "$gate/tg.log"'; tg hello MOCK-REPLY-OK; tg 'DO-YOU-KNOW said the heron' I-KNOW-THAT
pw=$(sed -n "s/^WEBUI_PASSWORD=//p" "$(home test)/.env" | tr -d "\"'"); [ "$(page http://127.0.0.1:7340/) $(page -u admin:wrong http://127.0.0.1:7340/) $(page -u "admin:$pw" http://127.0.0.1:7340/)" = '401 401 200' ] || fail 'the page'
"$bun" "$T/page.mjs" http://127.0.0.1:7340 "admin:$pw" 'From the page: DO-YOU-KNOW said the heron' I-KNOW-THAT || fail 'no conversation on the page'
call test s1.log shell--runCommand '{"command":"echo from-the-shell-$((40+2)); pwd; env | cut -d= -f1 | sort | tr \"\\n\" \" \""}'; cut -c1-900 "$gate/got"; grep -q from-the-shell-42 "$gate/got"; if grep -E 'CODEX_GATE_TOKEN|WEBUI_PASSWORD|TELEGRAM' "$gate/got"; then echo 'NOTE: the shell has the names of secrets in its environment'; fi
call test s2.log workspace--write '{"path":"files/a.txt","content":"ahoy"}'; [ "$(cat "$(home test)/conversation/files/a.txt")" = ahoy ]
call test s3.log code_execution '{"code":"return 6*7"}'; grep -q 42 "$gate/got"
call test s4.log memory--rules '{}'; cut -c1-300 "$gate/got"; call test s5.log memory--facts '{}'; cut -c1-300 "$gate/got"
for each in update 'update check' doctor 'update back keep'; do call test sc.log shell--runCommand "{\"command\":\"~/.local/bin/connectome $each\"}"; echo "$each: $(cut -c1-330 "$gate/got")"; done; [ -n "$(pid test)" ] && [ "$(version test)" = 0.33.0-memory.18 ] || fail 'the agent was touched'
grown test g1.log spawn sp 12
step 'Reviews: the conversation fills up'; n=$(count test); fill test f.log 1080 1060; until_true 90 "[ \$(count test) -gt $n ]"; sleep 3; memory test log -5 --format='%h %s'; memory test ls-tree -r --name-only HEAD notes | grep timeline; if grep REFUSED "$gate/log"; then fail 'a reply of the Review was refused'; fi
n=$(count test); for each in 'BIG 860' 'BIG 840' 'Thanks again.'; do heard=$(grep -c ' TALK ' "$gate/log"); chat test h.log "$each" "${each#BIG }"; until_true 120 "[ \$(grep -c ' TALK ' '$gate/log') -gt $heard ]"; sleep 2; done; # one that waits for a Review goes with the next one into one turn
 until_true 150 "[ \$(count test) -gt $n ]"; sleep 2; memory test log -3 --format='%h %s'; until_true 20 '[ "$(memory test status --porcelain | wc -l | tr -d " ")" = 0 ]'
call test s6.log memory--search '{"text":"teal","type":"timeline"}'; grep -q -i teal "$gate/got"; call test s7.log memory--facts '{}'; cut -c1-500 "$gate/got"; fine test
step 'an update with all of it'; update next2 up.log; strip up.log 8; tell test; chat test i.log 'DO-YOU-KNOW colour is teal' I-KNOW-THAT; tg 'after the update?' MOCK-REPLY-OK; [ "$(page -u "admin:$pw" http://127.0.0.1:7340/)" = 200 ]; fine test
step 'its settings: Shell and Telegram off'; sleep 1; menu shell$telegram
installer next2 set.log 'Continue?' '' 'What do you want to do?' '' 'What do you want to change?' 2 'get to its model' '' 'Model' '' "$gate_at" '' '(hidden): ' '' 'your agent called?' '' "${menu[@]}" 'in tokens [' '' 'in tokens [' '' 'then Enter' '' 'Keep these settings?' '' "$yes" '' 'now? [Y/n]' n; strip set.log 12; tell test
rm -f "$gate"/*.json; chat test j.log 'DO-YOU-KNOW colour is teal' I-KNOW-THAT; until_true 40 'ls "$gate"/*.json >/dev/null 2>&1'; sleep 1; if names | grep -E 'shell--|telegram--'; then fail 'still there'; fi; if grep -i telegram "$(home test)/recipe.json"; then fail 'still in its recipe'; fi; ! grep -i telegram "$(home test)/.env" || echo 'NOTE: its token stays for the release before'; fine test
[ -n "$mac" ] || journalctl --user -u connectome-test --no-pager -o cat | grep -iE 'refus|error|unavailable' | cut -c1-240 | sort | uniq -c | head -12 || true
step DONE
