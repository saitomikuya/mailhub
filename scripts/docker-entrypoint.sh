#!/bin/sh
set -eu

DATA_DIR="${DATA_DIR:-/data}"

if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR"
  if [ "$(stat -c '%u:%g' "$DATA_DIR" 2>/dev/null || echo '')" != "$(id -u mailhub):$(id -g mailhub)" ]; then
    chown -R mailhub:mailhub "$DATA_DIR"
  fi
  exec setpriv --reuid=mailhub --regid=mailhub --init-groups "$@"
fi

exec "$@"
