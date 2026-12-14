#!/usr/bin/env bash
# Portable implementation lives in Node (also used by npm predev/prebuild).
set -euo pipefail
SCRIPT_DIR="$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
exec node "${SCRIPT_DIR}/sync-electromagnetism-engine.mjs" "$@"
