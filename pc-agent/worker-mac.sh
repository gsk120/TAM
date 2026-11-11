#!/bin/sh
set -eu

if [ "$(uname -s)" != Darwin ]; then
  echo '이 관리 스크립트는 macOS 전용입니다.' >&2
  exit 1
fi

umask 077
worker_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
node_command=${AI_WORKER_NODE:-node}
case "$node_command" in
  /*) ;;
  */*) node_command="$worker_dir/../$node_command" ;;
esac
exec "$node_command" "$worker_dir/index.mjs" "$@"
