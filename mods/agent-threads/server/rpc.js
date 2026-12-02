// agent-threads: one request to this machine's session server. `node server/rpc.js '<json>'`
// connects to the daemon's socket (daemon.js), starting the daemon when none answers, sends the
// one line, prints the one reply line and exits. `node server/rpc.js --stdio` serves stdio in
// this process instead (serve.js), for ssh and other hosts; nothing uses it yet.
// Exit codes, as core/rpc.sh documents them: 0 a reply line was printed (an error reply too),
// 2 bad usage, 6 Node older than 22.12, 7 the daemon could not be started or reached in 3 s.
// Written with no import statement, only import() after the version check, so an older Node
// that reads this file as a plain script still gets that far and exits 6.
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 12)) {
  process.stderr.write(`agent-threads: node ${process.versions.node} is older than 22.12\n`);
  process.exit(6);
}

const CONNECT_MS = 3000;
const RETRY_MS = 50;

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
  if (args.length !== 1 || !args[0].trim() || args[0].includes("\n")) fail(2, "usage: rpc.js '<one JSON request>' | --stdio");
  const net = await import("node:net");
  const { spawn } = await import("node:child_process");
  const { lstatSync } = await import("node:fs");
  const { ours, paths } = await import(pathToFileURL(join(here, "daemon.js")).href);
  const { dir, sock } = paths();
  // The socket only in a run folder that is ours (a real folder, this user's); one not made yet
  // is the daemon's to make, and it refuses one that is not. Its mode is the daemon's to fix.
  const safe = () => { try { lstatSync(dir); } catch { return true; } return ours(dir, false); };
  const started = Date.now();
  let spawned = false;
  const connect = () => new Promise((resolve, reject) => {
    const c = net.connect(sock);
    c.once("connect", () => resolve(c));
    c.once("error", reject);
  });
  let conn = null;
  while (!conn) {
    if (!safe()) fail(7, "the run folder is a link or not ours");
    try { conn = await connect(); }
    catch (e) {
      if (e.code !== "ENOENT" && e.code !== "ECONNREFUSED") fail(7, `cannot reach the session server: ${e.code ?? e.message}`);
      if (!spawned) {
        spawned = true;
        try {
          const d = spawn(process.execPath, [join(here, "daemon.js")], { detached: true, stdio: "ignore", cwd: "/" });
          d.on("error", () => {});
          d.unref();
        } catch (err) { fail(7, `cannot start the session server: ${err.message}`); }
      }
      if (Date.now() - started > CONNECT_MS) fail(7, "the session server did not answer within 3 s");
      await new Promise((r) => setTimeout(r, RETRY_MS));
    }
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
