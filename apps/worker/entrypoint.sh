#!/bin/sh
set -eu

POT_PORT="${POT_PROVIDER_PORT:-4416}"
POT_HOME="${POT_PROVIDER_HOME:-/opt/bgutil-ytdlp-pot-provider/server}"

if [ -f "$POT_HOME/build/main.js" ]; then
  echo "[clipsey-worker] starting PO token provider on 127.0.0.1:${POT_PORT}"
  node "$POT_HOME/build/main.js" --host 127.0.0.1 --port "$POT_PORT" &
  POT_PID=$!

  # Give BotGuard a moment to boot; don't fail the worker if health is slow.
  i=0
  while [ "$i" -lt 20 ]; do
    if curl -sf "http://127.0.0.1:${POT_PORT}/" >/dev/null 2>&1 \
      || curl -sf "http://127.0.0.1:${POT_PORT}/ping" >/dev/null 2>&1; then
      echo "[clipsey-worker] PO token provider ready (pid=${POT_PID})"
      break
    fi
    i=$((i + 1))
    sleep 0.5
  done
  if [ "$i" -ge 20 ]; then
    echo "[clipsey-worker] PO token provider still starting — yt-dlp will retry as needed"
  fi
else
  echo "[clipsey-worker] PO token provider missing at ${POT_HOME} — continuing without it"
fi

exec pnpm --filter @clipsey/worker start
