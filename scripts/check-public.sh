#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
# Forward policy options, including --deny-file and --require-denylist, unchanged.
exec node scripts/check-public.mjs "$@"
