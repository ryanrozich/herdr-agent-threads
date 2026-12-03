#!/bin/sh
# agent-threads: one request to this machine's session server (server/rpc.js), as one JSON line.
# With --daemon, the server itself (server/daemon.js) in the foreground: the mod runs that as a
# background terminal on the machine, which Herdr keeps alive, as it does not keep what an exec
# leaves running. With --ws, the server's WebSocket port and token, for the mod on this computer.
node=${THREADS_NODE:-node}
command -v "$node" > /dev/null 2>&1 || { echo "no node" >&2; exit 5; }
[ "$1" = --daemon ] && exec "$node" "$(dirname "$0")/../server/daemon.js"
exec "$node" "$(dirname "$0")/../server/rpc.js" "$@"
