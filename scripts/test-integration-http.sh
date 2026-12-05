#!/usr/bin/env bash
# Runs each integration spec in its own jest process. Medusa's module loaders keep
# process-global state (Map receivers across vm contexts), so a second
# medusaIntegrationTestRunner suite in the same --runInBand process fails to boot.
set -euo pipefail
cd "$(dirname "$0")/.."
specs=("$@")
[ ${#specs[@]} -eq 0 ] && specs=(integration-tests/http/*.spec.ts)
for f in "${specs[@]}"; do
  echo "=== $f"
  TEST_TYPE=integration:http NODE_OPTIONS=--experimental-vm-modules npx jest --silent=false --runInBand --forceExit "$f"
done
