#!/usr/bin/env bash
# VeriBoard (真源造板) — One-Command Judge Reproduction Script (macOS / Linux)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

echo "=== [1/5] Checking Node.js >= 22.6.0 ==="
NODE_VER="$(node -v)"
NODE_MAJOR="$(echo "$NODE_VER" | sed -E 's/^v([0-9]+)\.([0-9]+).*/\1/')"
NODE_MINOR="$(echo "$NODE_VER" | sed -E 's/^v([0-9]+)\.([0-9]+).*/\2/')"
if [ "$NODE_MAJOR" -lt 22 ] || { [ "$NODE_MAJOR" -eq 22 ] && [ "$NODE_MINOR" -lt 6 ]; }; then
  echo "ERROR: Node.js >= 22.6.0 is required (found $NODE_VER)" >&2
  exit 1
fi
echo "Node.js OK: $NODE_VER"

echo ""
echo "=== [2/5] Running zero-dependency unit tests ==="
node --test "packages/**/test/*.test.ts"

echo ""
echo "=== [3/5] Verifying recorded LLM cache fixtures (SHA-256 + Privacy) ==="
node scripts/verify-llm-cache.ts

echo ""
echo "=== [4/5] Running JLCEDA Pro environment doctor ==="
node apps/cli/src/index.ts doctor

echo ""
echo "=== [5/5] Running B01 -> B02 -> B03 live in headless JLCEDA Pro (--llm=replay) ==="
node apps/cli/src/index.ts bench all --llm=replay

echo ""
echo "=== ALL CHECKS PASSED ==="
echo "Suite Verification Report: $SCRIPT_DIR/evidence-pack/benchmark-suite-report.html"
