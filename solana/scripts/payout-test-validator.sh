#!/usr/bin/env bash
set -euo pipefail
repo_dir="$(cd "$(dirname "$0")/../.." && pwd)"
audit_dir="$repo_dir/solana/target/payout-audit"
mkdir -p "$audit_dir"
mkdir -p /home/rafa/cabezones-build/payout-audit
ledger="$(mktemp -d /home/rafa/cabezones-build/payout-audit/ledger.XXXXXX)"
printf '%s\n' "$ledger" > "$audit_dir/ledger.path"
printf '%s\n' "$$" > "$audit_dir/validator.pid"
exec /home/rafa/.local/share/solana/install/active_release/bin/solana-test-validator \
  --ledger "$ledger" --rpc-port 18999 --faucet-port 19900 --ticks-per-slot 8 \
  --dynamic-port-range 20100-20150 --bind-address 127.0.0.1 \
  --bpf-program 8gbAH18mKiaQwghgDNXDXLKadL3ZiYBbF4ianpftQtn3 \
  "$repo_dir/solana/target/compact/cabezones_escrow_compact.so" \
  --limit-ledger-size 10000 --quiet
