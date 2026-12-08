#!/usr/bin/env bash
# Tests the Rust core on this machine. Two tests need the network.
set -euo pipefail
. "$(dirname "$0")/env.sh"
need cargo
mkdir -p "$RUST_EVIDENCE"
cd "$RUST_DIR"
cargo test --locked -- --nocapture 2>&1 | tee "$RUST_EVIDENCE/test.txt"
