// node test/search-index-node.js <mode> <cache folder> <session.jsonl> [<folder size in bytes>]
// Not a test by itself: test/server-search-index.test.js runs it under Node, which is what the
// daemon runs under (bun test has Bun's own node:sqlite). It prints one line of JSON.
//   probe  whether this Node can hold a trigram index
//   build  a server with an index over the session: whether its matches are a scan's for
//          QUERIES, and what it wrote
//   hold   the same, then keeps the index open until a line arrives on stdin
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "../mods/agent-threads/server/index.js";
import { probe } from "../mods/agent-threads/server/searchindex.js";

const [mode, dir, file, cap] = process.argv.slice(2);
const QUERIES = ["cart", "CART", "refund", "step 17.", "checkout page", "nothing here", 'said "ship', "οδος", "İstanbul", "istanbul", "café", "東京タワー", "C:\\shop", "11754", "t.\n", "ca", "a\u0000b", 'cart" OR "step', "cart*", "😀 cart"];
const say = (x) => process.stdout.write(`${JSON.stringify(x)}\n`);
let rid = 0;
const ask = async (srv, op, fields) => JSON.parse(await srv.handle({ id: ++rid, v: 1, op, file, harness: "claude", ...fields }));
async function all(srv, q) {
  const seq = ++rid;
  const ns = [];
  for (let after; ; ) {
    const r = await ask(srv, "search", { q, stream: "node", seq, after, limit: 7 });
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    for (const m of r.ok.matches) ns.push(`${m.n}${m.in}`);
    if (r.ok.next == null) return ns.join(" ");
    after = r.ok.next;
  }
}

if (mode === "probe") {
  say({ node: process.versions.node, sqlite: process.versions.sqlite ?? null, can: Boolean(await probe()) });
} else {
  const srv = createServer({ hash: "node", searchIndex: { dir, minBytes: 1, ...(cap ? { capBytes: Number(cap) } : {}) } });
  const scan = createServer({ hash: "node" });
  await all(srv, "cart");
  let st = srv.searchIndexOf(file);
  for (let i = 0; i < 3000 && !st.off && !(st.ready && !st.running); i++) {
    await srv.sleep(5);
    st = srv.searchIndexOf(file);
  }
  const differ = [];
  for (const q of QUERIES) if ((await all(srv, q)) !== (await all(scan, q))) differ.push(q);
  st = srv.searchIndexOf(file);
  const turns = (await ask(srv, "open", {})).ok.count;
  say({ off: st.off, ready: st.ready, rows: st.rows, wrote: st.wrote, cover: st.cover, turns, name: st.name, differ, there: Boolean(st.name) && existsSync(join(dir, st.name)) });
  if (mode === "hold") await new Promise((r) => process.stdin.once("data", r));
  srv.close();
  scan.close();
  process.exit(0);
}
