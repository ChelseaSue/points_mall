#!/usr/bin/env bash
set -euo pipefail

binary=$1
config=$2
project=$(cd -- "$(dirname -- "$0")/.." && pwd)
log="$project/data/frpc.log"
umask 077
mkdir -p -- "$project/data"

exec 9>"$project/data/frpc.lock"
flock --nonblock 9 || exit 0

while true; do
  # Let a manual session with these same arguments finish before taking over.
  if ps -C frpc -o args= | grep -Fx -- "$binary -c $config" >/dev/null; then
    sleep 3
    continue
  fi

  if [[ -f $log ]] && (( $(stat -c %s -- "$log") > 5242880 )); then
    mv -- "$log" "$log.1"
  fi
  "$binary" -c "$config" >>"$log" 2>&1 || true
  sleep 5
done
