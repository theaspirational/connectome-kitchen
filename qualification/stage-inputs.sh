#!/bin/sh
# Assemble from local files only. See README.md for the exact input contract.
set +x
set -eu
umask 077
exec /usr/bin/python3 -I "$(dirname "$0")/stage_inputs.py" "$@"
