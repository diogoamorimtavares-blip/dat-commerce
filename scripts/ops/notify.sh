#!/usr/bin/env bash
# notify.sh <emoji> <message> — Telegram via /etc/dat-commerce/ops.env (TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID). Never fails caller.
[ -r /etc/dat-commerce/ops.env ] && . /etc/dat-commerce/ops.env
[ -n "${TELEGRAM_BOT_TOKEN:-}" ] && [ -n "${TELEGRAM_CHAT_ID:-}" ] || { echo "notify: telegram not configured: $*" >&2; exit 0; }
printf 'url = "https://api.telegram.org/bot%s/sendMessage"\n' "$TELEGRAM_BOT_TOKEN" | \
  curl -K - -fsS --max-time 20 -d "chat_id=$TELEGRAM_CHAT_ID" --data-urlencode "text=$1 DAT Commerce ($(hostname)): ${*:2}" >/dev/null 2>&1 || true
