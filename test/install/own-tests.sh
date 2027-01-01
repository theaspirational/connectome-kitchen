#!/bin/bash
# own-tests.sh <release>: the Host's tests of an agent's own code on this machine, over the packages of the release.
set -eu
cd host; bun install --frozen-lockfile --ignore-scripts >/dev/null
app=$(ls -d /opt/connectome/store/sha256/*/src/index.ts 2>/dev/null | head -1); echo "the release's app: $app"
for each in agent-framework context-manager; do rm -rf node_modules/@animalabs/$each/src; cp -R ../$each/src node_modules/@animalabs/$each/src; done
[ -z "$app" ] || { from=$(dirname "$(dirname "$app")")/node_modules/@animalabs/membrane; [ ! -d "$from/src" ] || { rm -rf node_modules/@animalabs/membrane/src; cp -R "$from/src" node_modules/@animalabs/membrane/src; }; }
bun test test/own-code-store.test.ts test/own-code-module.test.ts test/own-code-e2e.test.ts 2>&1 | grep -v '^\[20'
exit "${PIPESTATUS[0]}"
