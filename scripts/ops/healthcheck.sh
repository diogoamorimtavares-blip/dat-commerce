#!/usr/bin/env bash
# Every 5 min (systemd timer): /health on each running env + disk usage. Alerts after 2 consecutive failures; recovery notice.
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
STATE=/var/lib/dat-commerce; mkdir -p "$STATE" 2>/dev/null
fails=0
for e in staging production; do
  [ -r "$DC_ROOT/env/$e.env" ] || continue
  cid="$(dcx "$e" ps -q server 2>/dev/null)"; [ -n "$cid" ] || continue   # env not deployed
  f="$STATE/fail-$e"; n=$(cat "$f" 2>/dev/null || echo 0)
  if docker exec "$cid" node -e "fetch('http://127.0.0.1:9000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"; then
    [ "$n" -ge 2 ] && notify "✅" "$e /health recovered"; echo 0 > "$f"
    [ -n "${UPTIME_HEARTBEAT_URL:-}" ] && [ "$e" = "${HEARTBEAT_ENV:-production}" ] && heartbeat "$UPTIME_HEARTBEAT_URL"
  else n=$((n+1)); echo $n > "$f"; fails=1; [ "$n" -eq 2 ] && notify "🛑" "$e /health FAILING ($n checks)"; fi
done
pct="$(df --output=pcent / | tail -1 | tr -dc 0-9)"
if [ "$pct" -ge "${DISK_ALERT_PCT:-85}" ]; then [ -e "$STATE/disk-alerted" ] || { notify "⚠️" "disk ${pct}% used"; touch "$STATE/disk-alerted"; }; else rm -f "$STATE/disk-alerted"; fi
exit $fails
