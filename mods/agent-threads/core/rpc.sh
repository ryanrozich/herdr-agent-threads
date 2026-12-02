#!/bin/sh
# agent-threads: one request to this machine's session server (server/rpc.js), as one JSON line.
node=${THREADS_NODE:-node}
command -v "$node" > /dev/null 2>&1 || { echo "no node" >&2; exit 5; }
exec "$node" "$(dirname "$0")/../server/rpc.js" "$@"
