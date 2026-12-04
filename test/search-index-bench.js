// Times a search of one session's turns by scan and by index, and the index's build and size.
// Not a test: `node test/search-index-bench.js <session.jsonl> [cache folder] [query...]`.
// It reads the session once with the server's reader, then asks the same turns both ways, so
// neither time holds the read of what is new on disk that every search starts with. The
// numbers in server/searchindex.js and docs/develop.md come from it, on synthetic sessions.
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { matchPlace, newSession, searchTexts } from "../mods/agent-threads/core/turns.js";
import { INDEX_DENSE, INDEX_FIRST, SEARCH_SLICE, readTo, restartSession } from "../mods/agent-threads/server/index.js";
import { createSearchIndex, indexable, listIndexes } from "../mods/agent-threads/server/searchindex.js";

const file = process.argv[2];
if (!file) { process.stderr.write("usage: node test/search-index-bench.js <session.jsonl> [cache folder] [query...]\n"); process.exit(2); }
const dir = process.argv[3] || mkdtempSync(join(tmpdir(), "threads-index-bench-"));
const queries = process.argv.length > 4 ? process.argv.slice(4) : ["quokkafield", "listening on 11754", "okkafie", "tion", "ing", "11754", "kk"];
const ms = (t) => Math.round((performance.now() - t) * 100) / 100;
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const sleep = (n) => new Promise((r) => setTimeout(r, n));

const s = newSession(file, file);
s.senders = null;
const e = { file, harness: "claude", db: null, oid: null, env: process.env, s, base: 0 };
const t = performance.now();
await readTo(e, { restart: restartSession });
const out = { node: process.versions.node, file_bytes: statSync(file).size, read_ms: ms(t), turns: s.turns.length };
out.text_chars = s.turns.reduce((sum, turn) => sum + searchTexts(s.turns, turn).reduce((n, x) => n + x.length, 0), 0);

// The scan, as the server's search runs it (without its pauses), and the index as the server
// asks it: each turn it names checked the same way, and the scan for a query it cannot answer
// or one it names on one turn in 16 or more. limit is the page: all matches, or the first 50.
function scan(q, limit) {
  const hits = [];
  for (const turn of s.turns) { if (matchPlace(s.turns, turn, q)) hits.push(turn.n); if (hits.length >= limit) break; }
  return hits;
}
function viaIndex(index, q, limit) {
  const hits = [];
  let n = 0;
  const cover = index.cover(e);
  let batch = INDEX_FIRST;
  while (indexable(q) && n < cover && hits.length < limit) {
    const got = index.candidates(e, q, n, cover, batch);
    const dense = got.list.length * INDEX_DENSE >= got.end - n;
    batch = SEARCH_SLICE;
    for (const c of got.list) { n = c; if (matchPlace(s.turns, s.turns[c - 1], q)) hits.push(c); if (hits.length >= limit) break; }
    if (hits.length >= limit) break;
    n = got.end;
    if (dense) break;
  }
  for (let i = n; i < s.turns.length && hits.length < limit; i++) if (matchPlace(s.turns, s.turns[i], q)) hits.push(i + 1);
  return hits;
}
const time = (fn) => { const times = []; let hits; for (let k = 0; k < 5; k++) { const t0 = performance.now(); hits = fn(); times.push(ms(t0)); } return { ms: median(times), hits }; };

async function built(label) {
  const index = createSearchIndex({ dir, minBytes: 1 });
  let stall = 0;
  let last = performance.now();
  const tick = setInterval(() => { stall = Math.max(stall, performance.now() - last - 5); last = performance.now(); }, 5);
  const t0 = performance.now();
  index.poke(e);
  for (;;) {
    const st = index.stateOf(e);
    if (st.off) throw new Error(`no index: ${st.off}`);
    if (st.ready && !st.running && st.cover === s.turns.length) break;
    await sleep(10);
  }
  clearInterval(tick);
  const st = index.stateOf(e);
  out[label] = { ms: ms(t0), rows: st.rows, rows_written: st.wrote, not_indexed: st.big.length, longest_stall_ms: Math.round(stall), index_bytes: listIndexes(dir).reduce((sum, g) => sum + g.bytes, 0) };
  return index;
}

out.scan = {};
for (const q of queries) { const all = time(() => scan(q, Infinity)); out.scan[q] = { matches: all.hits.length, all_ms: all.ms, first50_ms: time(() => scan(q, 50)).ms }; }
out.rss_mb_before_index = Math.round(process.memoryUsage().rss / 1048576);
let index = await built("build");
index.close();
index = await built("later_server");
out.index = {};
for (const q of queries) {
  const all = time(() => viaIndex(index, q, Infinity));
  const same = JSON.stringify(all.hits) === JSON.stringify(scan(q, Infinity));
  out.index[q] = { matches: all.hits.length, same_as_scan: same, all_ms: all.ms, first50_ms: time(() => viaIndex(index, q, 50)).ms };
}
out.rss_mb = Math.round(process.memoryUsage().rss / 1048576);
index.close();
out.index_bytes_closed = listIndexes(dir).reduce((sum, g) => sum + g.bytes, 0);
process.stdout.write(`${JSON.stringify(out, null, 1)}\n`);
if (!process.argv[3]) rmSync(dir, { recursive: true, force: true });
