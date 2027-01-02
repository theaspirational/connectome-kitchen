#!/bin/bash
# The memory goes back with the conversation on a branch of its own, and every such branch is in the backup, which connectome
# remote sets up; over an update and the way back. Then a new conversation with a memory of its own, and delete.
. "${T:-/r/t}/lib.sh" fork; gate_up
on() { memory test symbolic-ref --short HEAD; }
clean() { for _ in $(seq 20); do [ -n "$(memory test status --porcelain)" ] || return 0; sleep 1; done; memory test status --short; fail 'the memory has uncommitted changes'; }
screen() { "$py" -I "$T/screen.py" "$1"; }; show() { screen "$1" | tail -"${2:-12}" | cut -c1-200; }
# The server is this account: git asks ssh to run its own command there.
mkdir -p "$HOME/bin" "$HOME/test"; git init -q --bare -b main "$HOME/test/backup.git"; git init -q --bare -b main "$HOME/test/second.git"
printf '%s\n' '#!/bin/sh' 'for last; do :; done; cd "$HOME" && eval "$last"' >"$HOME/bin/ssh"; chmod 755 "$HOME/bin/ssh"
url=git@backup.example:test/backup.git
if [ -n "$mac" ]; then # a real server: this Mac's own
  url=$(id -un)@backup.example:test/backup.git; mkdir -p "$HOME/.ssh"; chmod 700 "$HOME/.ssh"; rm "$HOME/bin/ssh"
  sudo launchctl load -w /System/Library/LaunchDaemons/ssh.plist 2>/dev/null || true; for _ in $(seq 20); do nc -z 127.0.0.1 22 && break; sleep 1; done
  ssh-keygen -q -t ed25519 -N '' -f "$HOME/.ssh/backup"; cat "$HOME/.ssh/backup.pub" >>"$HOME/.ssh/authorized_keys"; chmod 600 "$HOME/.ssh/authorized_keys"
  printf 'Host backup.example\n  HostName 127.0.0.1\n  IdentityFile ~/.ssh/backup\n' >>"$HOME/.ssh/config"; ssh-keyscan 127.0.0.1 2>/dev/null | sed 's/^127.0.0.1/backup.example/' >>"$HOME/.ssh/known_hosts"
  sed 's/^backup.example/127.0.0.1/' "$HOME/.ssh/known_hosts" >"$work/also"; cat "$work/also" >>"$HOME/.ssh/known_hosts"
  ssh -o BatchMode=yes -o StrictHostKeyChecking=yes "$(id -un)@backup.example" 'git --version; pwd'
else sudo cp "$HOME/bin/ssh" /usr/local/bin/ssh; fi
saved() { git -C "$HOME/test/${1:-backup}.git" for-each-ref --format='%(refname:short) %(objectname:short)'; }
unit() { if [ -n "$mac" ]; then ls "$HOME/Library/LaunchAgents" | grep kitchen-backup | sed 's/\.plist$//'; else ls "$HOME/.config/systemd/user" | grep 'kitchen-backup.*service$' | sed 's/\.service$//'; fi; }
send() { # every schedule there is, now
  for each in $(unit); do if [ -n "$mac" ]; then launchctl kickstart "gui/$(id -u)/$each"; sleep 5; else systemctl --user start "$each.service"; [ "$(systemctl --user show -p Result --value "$each.service")" = success ] || fail 'the push failed'; fi; done; }
all_saved() { local ref now= # launchd starts a job again after ten seconds at the earliest
  for ref in $(memory test for-each-ref --format='%(refname:short)' refs/heads/main 'refs/heads/memory-*'); do
    for now in $(seq 12); do [ "$(git -C "$HOME/test/backup.git" rev-parse -q --verify "refs/heads/$ref" || true)" = "$(memory test rev-parse "$ref")" ] && { echo "in the backup: $ref"; continue 2; }; send; [ -z "$mac" ] || sleep 2; done
    saved; memory test for-each-ref; fail "$ref is not in the backup"; done; }
backup() { drive "$1" 60 'Private repository' "$2" 'Enable automatic Git push?' y -- "$k" remote test || { strip "$1" 20; fail remote; }; strip "$1" 5; }

step 'an agent, a Review, and the backup through its own questions'
hard=160000 soft=60000; fresh next test
chat test old.log 'My first word is heron.' MOCK-REPLY-OK 'The lantern is lit.' MOCK-REPLY-OK
chat test find.log '/find lantern' 'msgs ---' ' ' ''
early=$(screen find.log | grep -o '\[[^] ]*\] [^ ]*: .*lantern' | head -1 | sed 's/^\[\([^]]*\)\].*/\1/'); [ -n "$early" ] || { show find.log 20; fail 'no message to go back to'; }
before=$(count test); fill test big.log 1000 1000; until_true 90 "[ \$(count test) -gt $before ]"; sleep 5; clean
backup remote.log "$url"; all_saved
step 'back to a message before the Review: a memory of its own, in the backup too'
first=$(on) at=$(memory test rev-parse HEAD)
chat test back.log "/branchto $early" 'on the old branch' 'DO-YOU-KNOW favourite colour is teal' NEVER-HEARD; second=$(on); echo "on $second"; clean
[ "$second" != "$first" ] && [ "$(memory test rev-parse "$first")" = "$at" ] || fail 'the memory did not go back'
before=$(count test); chat test big2.log 'The harbour is closed.' MOCK-REPLY-OK 'BIG 1000' END-OF-BIG 'BIG 1000' END-OF-BIG 'Thanks.' MOCK-REPLY-OK; until_true 90 "[ \$(count test) -gt $before ]"; sleep 5; clean; all_saved
step 'the update, and the way back'
chat test said.log 'The pelican is home.' MOCK-REPLY-OK
refs() { memory test for-each-ref --format='%(refname) %(objectname)' refs/heads; }
then=$(refs); update next2 update.log || { strip update.log 20; fail update; }; fine test
[ "$(refs)" = "$then" ] && [ "$(on)" = "$second" ] || fail 'the update moved the memory'; clean
chat test u.log 'DO-YOU-KNOW The pelican is home' I-KNOW-THAT '/checkout main' 'one of this branch again' 'DO-YOU-KNOW favourite colour is teal' I-KNOW-THAT; [ "$(on)" = "$first" ] || fail 'not its first memory'; clean
by_hand test later; all_saved
newer=$(memory test rev-parse main); "$k" update test back restore >back.txt 2>&1 || { cat back.txt; fail 'back restore'; }; tail -4 back.txt; grep -q 'is kept in' back.txt && grep -q 'goes on from the memory as it is now' back.txt || { cat back.txt; fail 'nothing is said of what was written since'; }
 [ "$(version test)" = 0.33.0-memory.17 ]; [ "$(refs)" = "$then" ] && [ "$(on)" = "$second" ] || { refs; echo "$then"; fail 'the memory is not as before the update'; }; clean
all_saved; [ "$(git -C "$HOME/test/backup.git" for-each-ref --format='%(objectname)' refs/heads/set-aside | head -1)" = "$newer" ] || { saved; fail 'the backup lost the newer memory'; }
chat test r.log 'DO-YOU-KNOW The pelican is home' I-KNOW-THAT; fine test; "$k" readback test >rb.txt 2>&1 || true; grep 'backup\..*went through' rb.txt || { tail -c 1500 rb.txt; fail 'readback does not name the backup'; }
step DONE
