#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
cargo build-sbf --manifest-path compact/Cargo.toml --tools-version v1.57 --arch v3 --sbf-out-dir target/compact
mkdir -p target/deploy
# This is the production artifact. The Anchor implementation is a reference only.
cp target/compact/cabezones_escrow_compact.so target/deploy/cabezones_escrow.so
node scripts/compact-idl.mjs
wc -c target/deploy/cabezones_escrow.so
sha256sum target/deploy/cabezones_escrow.so
