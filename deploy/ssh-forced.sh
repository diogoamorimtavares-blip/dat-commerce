#!/usr/bin/env bash
# authorized_keys: command="/opt/dat-commerce/repo/deploy/ssh-forced.sh",restrict ssh-ed25519 AAAA... gh-actions
set -euo pipefail
read -r ENVN REF <<<"${SSH_ORIGINAL_COMMAND:-}"
[[ "$ENVN" =~ ^(staging)$ ]] || { echo "only staging via CI" >&2; exit 1; }
[[ "$REF" =~ ^[A-Za-z0-9._/-]{1,100}$ ]] || { echo "bad ref" >&2; exit 1; }
exec /opt/dat-commerce/repo/deploy/deploy.sh "$ENVN" "$REF"
