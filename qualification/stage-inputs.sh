#!/bin/sh
# Assemble from local files only. See README.md for the exact input contract.
set +x
set -eu
umask 077
exec node "$(dirname "$0")/stage-inputs.mjs" "$@"
