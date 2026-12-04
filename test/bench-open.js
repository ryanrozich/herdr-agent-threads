// Times how long a client waits for a session's newest turns from the session server.
// Usage: node test/bench-open.js <transcript.jsonl> [whole|end|held] [harness]
//   whole  asks turns from the top, page by page, until the server has read the file (what the
//          pane does without turns { from: "end" }); the newest turn is in the last page.
//   end    asks turns { from: "end", limit: 50 } once.
//   held   waits until the server has read the file, then times the same request twice: the
//          first adds up every turn's size for rest, the second has them kept.
// Prints one JSON line: the mode, the file's bytes, the ms to the newest turns, and what came.
import { statSync } from "node:fs";
import { createServer } from "../mods/agent-threads/server/index.js";

const [file, mode = "end", harness = "claude"] = process.argv.slice(2);
if (!file) { console.error("usage: node test/bench-open.js <transcript.jsonl> [whole|end] [harness]"); process.exit(2); }
const srv = createServer({ hash: "bench" });
let id = 0;
const ask = async (op, fields) => {
  const r = JSON.parse(await srv.handle({ id: ++id, v: 1, op, file, harness, ...fields }));
  if (r.error) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.ok;
};
const t0 = performance.now();
const out = { mode, bytes: statSync(file).size };
if (mode === "whole") {
  let since = null;
  let pages = 0;
  let bytes = 0;
  for (;;) {
    let next = null;
    let last;
    do {
      last = await ask("turns", { since, next, wait_ms: 2000 });
      pages++;
      bytes += JSON.stringify(last.turns).length;
      next = last.next;
    } while (next);
    since = last.cursor;
    if (last.loaded) { out.count = last.count; break; }
  }
  Object.assign(out, { ms: Math.round(performance.now() - t0), pages, wire: bytes });
} else if (mode === "held") {
  for (;;) { const o = await ask("open", { wait_ms: 20000 }); if (o.loaded) break; }
  out.read = Math.round(performance.now() - t0);
  const t1 = performance.now();
  const a = await ask("turns", { from: "end", limit: 50 });
  const t2 = performance.now();
  await ask("turns", { from: "end", limit: 50 });
  Object.assign(out, { ms: Math.round(t2 - t1), again: Math.round(performance.now() - t2), turns: a.turns.length, count: a.count, rest: a.rest });
} else {
  const r = await ask("turns", { from: "end", limit: 50 });
  Object.assign(out, { ms: Math.round(performance.now() - t0), turns: r.turns.length, first: r.turns[0]?.n ?? null, count: r.count, tail: r.tail ?? null, loaded: r.loaded, wire: JSON.stringify(r.turns).length });
}
console.log(JSON.stringify(out));
srv.close();
process.exit(0);
