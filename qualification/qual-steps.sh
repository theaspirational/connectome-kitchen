#!/bin/sh
# Commands are run as qual. Never forward a terminal or a shell trace of inputs.
set +x
set -eu
umask 077
ulimit -c 0
exec /usr/bin/python3 -I "$(dirname "$0")/qual_steps.py" "$@"
