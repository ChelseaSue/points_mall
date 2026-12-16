#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")/.."
umask 077
mkdir -p data

if [[ ${1:-} == --stop ]]; then
  if [[ -f data/server.pid ]] && read -r pid < data/server.pid && [[ $pid =~ ^[0-9]+$ ]] \
    && [[ $(readlink "/proc/$pid/cwd" 2>/dev/null) == "$PWD" ]] \
    && [[ $(tr '\0' ' ' < "/proc/$pid/cmdline") == '/usr/bin/node server/index.js ' ]]; then
    kill "$pid"
  fi
  exit 0
fi

exec 9>data/server.lock
flock --nonblock 9 || exit 0
if [[ -f data/server.log ]] && (( $(stat -c %s data/server.log) > 5242880 )); then
  mv -- data/server.log data/server.log.1
fi
printf '%s\n' "$$" > data/server.pid
export POINTS_PORT=8766
export POINTS_HOST=0.0.0.0
exec /usr/bin/node server/index.js >>data/server.log 2>&1
