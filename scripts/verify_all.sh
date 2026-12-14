#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "[1/6] Formatting check..."
cargo fmt --all -- --check

echo "[2/6] Clippy zero-warnings check..."
cargo clippy --workspace --all-targets -- -D warnings

echo "[3/6] Workspace unit, invariant, and negative-auth tests (--locked)..."
cargo test --workspace --locked

echo "[4/6] Optimized Protocol-30 WASM build (wasm32v1-none <= 65,536 B)..."
stellar contract build --package orbitgate_vault --optimize
WASM_BYTES=$(wc -c < target/wasm32v1-none/release/orbitgate_vault.wasm | tr -d ' ')
echo "  Optimized WASM size: ${WASM_BYTES} bytes"
if [ "$WASM_BYTES" -gt 65536 ]; then
  echo "ERROR: WASM exceeds 65,536 byte ceiling" >&2
  exit 1
fi

echo "[5/6] Compiled WASM contractimport! CPU/memory budget test..."
cargo test --package orbitgate_vault --locked --features wasm-budget --test wasm_budget -- --nocapture
rm -rf contracts/orbitgate_vault/test_snapshots

echo "[6/6] Secret scan (gitleaks + S[A-Z2-7]{55} regex)..."
for target_path in contracts scripts docs README.md Cargo.toml LICENSE; do
  gitleaks detect --no-git --redact --source "$ROOT_DIR/$target_path"
done
if grep -rnE 'S[A-Z2-7]{55}' contracts scripts docs README.md Cargo.toml LICENSE 2>/dev/null; then
  echo "ERROR: Unexpected S[A-Z2-7]{55} pattern found" >&2
  exit 1
fi
echo "ALL_GITLEAKS_AND_REGEX_CLEAN"
echo "ALL_GATES_PASSED"
