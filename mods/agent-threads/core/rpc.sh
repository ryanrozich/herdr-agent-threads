#!/bin/sh
# agent-threads: one request to this machine's session server (server/rpc.js), as one JSON line.
# With --daemon, the server itself (server/daemon.js) in the foreground: the mod runs that as a
# background terminal on the machine, which Herdr keeps alive, as it does not keep what an exec
# leaves running. With --ws, the server's WebSocket port and token, for the mod on this computer.
# XDG_RUNTIME_DIR is left out on both sides, so the run folder is the one under the home (or
# its /tmp form): on this computer the server runs in a Herdr terminal, which on macOS has an
# XDG_RUNTIME_DIR the app's own calls do not, and each side would look in another folder.
# This holds on another machine too, where it moves the socket and lock. No running daemon is
# left unreachable by that: this file is part of the hash that names the socket and the
# server's terminal, so a daemon started by an older copy is another version's, which is never
# asked again and ends after its idle time, as after any update.
unset XDG_RUNTIME_DIR
node=${THREADS_NODE:-node}
command -v "$node" > /dev/null 2>&1 || { echo "no node" >&2; exit 5; }
[ "$1" = --daemon ] && exec "$node" "$(dirname "$0")/../server/daemon.js"
exec "$node" "$(dirname "$0")/../server/rpc.js" "$@"
