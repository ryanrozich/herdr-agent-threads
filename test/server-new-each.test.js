// bun test: a transcript that turns up in a session's folder is told to every subscription of the
// session, whatever a follow on it took first (server/index.js). A follow on the same session (a
// pane on another computer) used to empty the one list both read, so a subscription that had no
// credit at that moment never sent its new event.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { copyFileSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../mods/agent-threads/server/index.js";
import { root } from "./server-harness.js";

setDefaultTimeout(60000);

const server = createServer({});
afterAll(() => server.close());
const ask = async (req) => JSON.parse(await server.handle({ id: 1, v: 1, ...req }));
// A session of its own, read, with its address and the cursor at its end.
async function session() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "threads-new-")));
  const file = join(dir, "a.jsonl");
  copyFileSync(join(root, "test/fixtures/session.jsonl"), file);
  const addr = { file, harness: "claude" };
  return { dir, addr, cursor: (await ask({ op: "open", ...addr })).ok.cursor };
}
// What a subscription sends once it has credit: every event it has waiting.
const drain = (sub) => { const out = []; for (let ev = sub.take(); ev; ev = sub.take()) out.push({ kind: ev.kind, ...JSON.parse(ev.ok) }); return out; };

test("a subscription without credit still sends new for a transcript a follow has reported", async () => {
  const s = await session();
  // No credit: the connection does not call take() until it has some.
  const one = server.subscribe({ ...s.addr, cursor: s.cursor }, () => {});
  const two = server.subscribe({ ...s.addr, cursor: s.cursor }, () => {});
  const follow = ask({ op: "follow", ...s.addr, cursor: s.cursor, wait_ms: 10000 });
  const b = join(s.dir, "b.jsonl");
  setTimeout(() => writeFileSync(b, "{}\n"), 100);
  const r = await follow;
  expect([r.ok.woke, r.ok.fresh]).toEqual(["new", [b]]);
  expect(drain(one).map((e) => [e.kind, e.fresh])).toEqual([["new", [b]]]);
  expect(drain(two).map((e) => [e.kind, e.fresh])).toEqual([["new", [b]]]);
  // Told once.
  expect(drain(one)).toEqual([]);
  // One that starts now is not told of what was there before it.
  const three = server.subscribe({ ...s.addr, cursor: s.cursor }, () => {});
  expect(drain(three)).toEqual([]);
  for (const x of [one, two, three]) x.close();
});
