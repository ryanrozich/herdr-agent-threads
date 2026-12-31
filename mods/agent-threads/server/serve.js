// agent-threads session server over stdio: `node server/serve.js`. One JSON request per stdin
// line, one reply per stdout line, written as each finishes (match them by id). Exits 0 once
// stdin ends and every reply is written. A developer's command, and what `rpc.js --stdio` runs.
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { createServer } from "./index.js";
import { hashOf } from "./daemon.js";
import { appHomeOf } from "./pins.js";

export function serveStdio({ input = process.stdin, output = process.stdout, hash = hashOf(import.meta.url) } = {}) {
  const server = createServer({ hash, appHome: appHomeOf() });
  let pending = 0;
  let ended = false;
  const done = () => {
    if (!ended || pending) return;
    Promise.resolve(server.close()).then(() => output.write("", () => process.exit(0)));
  };
  const rl = createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    pending++;
    server.handle(line).then((out) => {
      output.write(`${out}\n`);
      pending--;
      done();
    });
  });
  rl.on("close", () => { ended = true; done(); });
  const quit = () => { Promise.resolve(server.close({ mute: true })).then(() => process.exit(1)); };
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, quit);
  // Nobody reads the replies any more.
  output.on("error", quit);
  return server;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) serveStdio();
