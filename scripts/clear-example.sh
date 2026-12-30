#!/usr/bin/env bash
set -euo pipefail
export PATH="$PATH:$HOME/.local/bin"
exec node --experimental-strip-types "$(dirname "$0")/example-kv.mjs" clear "$@"
