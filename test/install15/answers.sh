#!/bin/bash
# Without a terminal: another program answers the questions, for a new agent and for a change.
. "${T:-/r/t}/lib.sh" answers; gate_up
fresh next test
m=/opt/connectome/releases/v0.1.0-rc.7/connectome-agent
quiet() { local out=$1; shift; "$@" </dev/null >"$out" 2>err.txt || { head -c 1500 "$out"; tail -5 err.txt; fail "$*"; }; head -c 400 "$out"; echo; }
"$bun" -e 'const fs=require("fs"),keys=new Set(JSON.parse(fs.readFileSync(process.argv[2]))),d=JSON.parse(fs.readFileSync(process.argv[1]));const a=Object.fromEntries(Object.entries(d.settings).map(([k,v])=>["settings."+k,v]).filter(([k])=>keys.has(k)));a["agent.model"]=d.agent.model;a["agent.binding"]=d.agent.binding;a.name=d.name;a["git.name"]=d.git.name;a["git.email"]=d.git.email;a["settings.context_hard_limit"]="200000";a["settings.context_soft_limit"]="110000";a["settings.shell"]="off";fs.writeFileSync("change.json",JSON.stringify(a));fs.writeFileSync("new.json",JSON.stringify({...a,"settings.display_name":"Second",name:"second"}))' "$(home test)/agent.yaml" "$T/prompts.json"
step 'a change, by another program'; quiet change.out "$k" install --decl "$(home test)/agent.yaml" --bundle $m/agent.bundle --answers "$PWD/change.json" --yes --accept-pin
grep -n "hard_limit\|\"shell\"" "$(home test)/agent.yaml"; fine test; chat test b.log hello MOCK-REPLY-OK; ! names | grep shell--
step 'a new agent, by another program'; printf '{"CODEX_GATE_TOKEN":"placeholder-not-a-real-token","CODEX_BASE_URL":"http://localhost:8765/codex","WEBUI_PASSWORD":"placeholder-page-password"}' >keys.json; chmod 600 keys.json
(exec 3<keys.json; quiet new.out "$k" install --from bundle:main --commit "$(cat $m/COMMIT)" --bundle $m/agent.bundle --dir "$HOME/connectome/second" --answers "$PWD/new.json" --secrets-fd 3 --yes --accept-pin)
"$k" list; fine second; chat second c.log hello MOCK-REPLY-OK
step DONE
