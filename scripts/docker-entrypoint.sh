#!/bin/sh
set -eu

DATA_DIR="${DATA_DIR:-/data}"

if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR"
  if [ "$(stat -c '%u:%g' "$DATA_DIR" 2>/dev/null || echo '')" != "$(id -u mailhub):$(id -g mailhub)" ]; then
    chown -R mailhub:mailhub "$DATA_DIR"
  fi
  export HOME=/home/mailhub
  export XDG_CONFIG_HOME=/home/mailhub/.config
  export XDG_CACHE_HOME=/home/mailhub/.cache
  mkdir -p "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME"
  chown -R mailhub:mailhub "$HOME"
  exec setpriv --reuid=mailhub --regid=mailhub --init-groups "$@"
fi

exec "$@"
