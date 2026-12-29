// agent-threads: one request to this machine's session server. `node server/rpc.js '<json>'`
// connects to the daemon's socket (daemon.js), sends the one line, prints the one reply line and
// exits. It starts no daemon: Herdr's exec ends whatever a call leaves running, so with none
// answering it exits 7 and the mod starts the server as a terminal (core/rpc.sh --daemon).
// `node server/rpc.js --stdio` serves stdio in this process instead (serve.js), for ssh and
// other hosts; nothing uses it yet. `node server/rpc.js --ws` prints the daemon's WebSocket
// host, port and token (its 0600 file, daemon.js writeWs) for the mod on this computer, once the
// daemon's socket has taken a connection (a daemon ended with no time to clean up leaves the
// file), and exits 7 when nothing answers, there is no file or it is not this user's own, 0600.
// Exit codes, as core/rpc.sh documents them: 0 a reply line was printed (an error reply too),
// 2 bad usage, 6 Node older than 22.12, 7 no daemon answers (or it went away before replying).
// Written with no import statement, only import() after the version check, so an older Node
// that reads this file as a plain script still gets that far and exits 6.
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 12)) {
  process.stderr.write(`agent-threads: node ${process.versions.node} is older than 22.12\n`);
  process.exit(6);
}

function fail(code, why) {
  process.stderr.write(`agent-threads: ${why}\n`);
  process.exit(code);
}

async function main() {
  const { dirname, join } = await import("node:path");
  const { pathToFileURL } = await import("node:url");
  const here = dirname(__filename);
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--stdio") {
    const { serveStdio } = await import(pathToFileURL(join(here, "serve.js")).href);
    serveStdio();
    return;
  }
  if (args.length !== 1 || !args[0].trim() || args[0].includes("\n")) fail(2, "usage: rpc.js '<one JSON request>' | --stdio | --ws");
  const net = await import("node:net");
  const { lstatSync, readFileSync } = await import("node:fs");
  const { ours, paths } = await import(pathToFileURL(join(here, "daemon.js")).href);
  const { dir, sock, ws } = paths();
  // The socket only in a run folder that is ours (a real folder, this user's); one not made yet
  // is the daemon's to make, and it refuses one that is not. Its mode is the daemon's to fix.
  const safe = () => { try { lstatSync(dir); } catch { return true; } return ours(dir, false); };
  const connect = () => new Promise((resolve, reject) => {
    const c = net.connect(sock);
    c.once("connect", () => resolve(c));
    c.once("error", reject);
  });
  if (!safe()) fail(7, "the run folder is a link or not ours");
  let conn = null;
  try { conn = await connect(); }
  catch (e) {
    if (e.code === "ENOENT" || e.code === "ECONNREFUSED") fail(7, "no session server is running");
    fail(7, `cannot reach the session server: ${e.code ?? e.message}`);
  }
  if (args[0] === "--ws") {
    conn.destroy();
    let text = null;
    try {
      const st = lstatSync(ws);
      const uid = typeof process.getuid === "function" ? process.getuid() : 0;
      if (st.isFile() && st.uid === uid && (st.mode & 0o777) === 0o600 && ours(dir, false)) text = readFileSync(ws, "utf8").trim();
    } catch { text = null; }
    if (!text || text.includes("\n")) fail(7, "no session server WebSocket is running");
    process.stdout.write(`${text}\n`, () => process.exit(0));
    return;
  }
  let buf = "";
  let printed = false;
  conn.setEncoding("utf8");
  conn.on("data", (d) => {
    buf += d;
    const i = buf.indexOf("\n");
    if (i < 0 || printed) return;
    printed = true;
    process.stdout.write(buf.slice(0, i + 1), () => process.exit(0));
  });
  conn.on("error", (e) => { if (!printed) fail(7, `the session server went away: ${e.code ?? e.message}`); });
  conn.on("close", () => { if (!printed) fail(7, "the session server closed before it answered"); });
  conn.write(`${args[0]}\n`);
}

main().catch((e) => fail(7, String(e?.message ?? e)));
