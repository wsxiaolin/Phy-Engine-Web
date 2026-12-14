#!/usr/bin/env bash
# The remote circuit-wasm workflow calls this with a checkout of wasm-source.json's full SHA.
# Requires emsdk 4.0.22 and Node; never downloads or mutates engine sources.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENGINE_DIR="$(realpath "${1:-$HERE/../repo}")"
OUT_DIR="$(realpath -m "${2:-$HERE/../build/wasm}")"
EMXX="${EMXX:-em++}"
command -v "$EMXX" >/dev/null || { echo 'em++ missing' >&2; exit 1; }
EM_VERSION="$("$EMXX" --version)"
[[ "$EM_VERSION" == *' 4.0.22 '* ]] || { echo 'emsdk 4.0.22 is required' >&2; exit 1; }
mkdir -p "$OUT_DIR"

EXPORTS="$(node --input-type=module - "$ENGINE_DIR/src/dll_main.cpp" <<'NODE'
import { readFileSync } from 'node:fs';
const text = readFileSync(process.argv[2], 'utf8');
const symbols = [...new Set([...text.matchAll(/extern "C"[^({;]*\b([A-Za-z_]\w*)\s*\(/g)].map((m) => `_${m[1]}`))].sort();
if (symbols.length < 20) throw new Error('C API export extraction failed');
console.log(['_malloc', '_free', ...symbols].join(','));
NODE
)"
# pe_synth uses vendored Abseil flat hash containers. Headers alone do not link.
# Keep these implementation files from the SAME pinned engine tree (no host libabsl).
ABSL_SOURCES=(
  absl/base/internal/raw_logging.cc
  absl/base/internal/spinlock_wait.cc
  absl/base/internal/throw_delegate.cc
  absl/base/log_severity.cc
  absl/container/internal/raw_hash_set.cc
  absl/container/internal/hashtablez_sampler.cc
  absl/hash/internal/city.cc
  absl/hash/internal/hash.cc
  absl/hash/internal/low_level_hash.cc
)
SOURCES=("$ENGINE_DIR/src/dll_main.cpp")
for source in "${ABSL_SOURCES[@]}"; do
  test -f "$ENGINE_DIR/include/$source"
  SOURCES+=("$ENGINE_DIR/include/$source")
done

# dll_main.cpp contains try/catch even when PHY_ENGINE_ENABLE_EXCEPTIONS is off.
# Enable catching at BOTH compile and link time; do not use -fno-exceptions.
"$EMXX" -std=c++23 -O2 -fexceptions -fno-rtti \
  -ffile-prefix-map="$ENGINE_DIR"=/phy-engine \
  -I"$ENGINE_DIR/include" "${SOURCES[@]}" \
  -s DISABLE_EXCEPTION_CATCHING=0 \
  -s MODULARIZE=1 -s EXPORT_ES6=1 -s ENVIRONMENT=web,node \
  -s ALLOW_MEMORY_GROWTH=1 -s FILESYSTEM=0 \
  -s EXPORTED_RUNTIME_METHODS='["cwrap","getValue","setValue","UTF8ToString","stringToUTF8","lengthBytesUTF8"]' \
  -s EXPORTED_FUNCTIONS="[$EXPORTS]" \
  --post-js "$HERE/wasm-heap-views.js" \
  -o "$OUT_DIR/phy_engine.js"

test -s "$OUT_DIR/phy_engine.js"
test -s "$OUT_DIR/phy_engine.wasm"
echo "built: $OUT_DIR/phy_engine.{js,wasm}"
