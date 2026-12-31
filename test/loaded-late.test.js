// bun test: a running turn drawn just before its session counts as read (s.loaded). Until then the
// Chat draws it as ended, since its end may be in a part not read yet. When only that mark changes,
// no turn and no version does, and the rows drawn before stayed: "Worked, No reply" under a header
// that said "Working", until the agent wrote again. Made-up sessions only.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newSession, apply } from "../mods/agent-threads/core/turns.js";
import { TEST_LIMIT_MS } from "./limits.js";
import { frame, pane, settleRows, setup, state } from "./render-harness.js";

setup();
setDefaultTimeout(TEST_LIMIT_MS);

const ID = "00000000-0000-4000-8000-0000000000fa";
const at = (s) => new Date(Date.now() - 600000 + s * 1000).toISOString();

// A pane on a session of n turns whose last one runs, drawn while the session is still being read.
// older: the sessions before it in the pane.
async function reading(n, older = []) {
  const file = join(mkdtempSync(join(tmpdir(), "threads-loaded-late-")), `${ID}.jsonl`);
  writeFileSync(file, "");
  const { v, cx } = await pane(file);
  const s = newSession(ID, file);
  for (let i = 0; i < n; i++) {
    apply(s, { k: "p", o: "human", t: `Check part ${i}`, ts: at(i * 10) });
    apply(s, { k: "u", n: "Bash", id: `t${i}`, in: "bun test cart", ts: at(i * 10 + 1) });
    if (i === n - 1) break;
    apply(s, { k: "x", id: `t${i}`, ts: at(i * 10 + 2) });
    apply(s, { k: "t", t: `Part ${i} is in order.`, ts: at(i * 10 + 3) });
    apply(s, { k: "d", ms: 3000, ts: at(i * 10 + 3) });
  }
  state.terminals[0].status = "working";
  s.loaded = false;
  v.sessions = [...older, s];
  v.quiet = null;
  v.rowsKey = null;
  settleRows(v, cx);
  return { v, cx, s };
}
const live = (v) => v.baseRows.filter((r) => r.live).length;

for (const n of [1, 2, 40]) test(`the running turn of a session of ${n} reads as running once the session is read`, async () => {
  const { v, cx, s } = await reading(n);
  expect(v.rowJob ?? null).toBe(null);
  expect(live(v)).toBe(0);
  const { version } = s;
  s.loaded = true;
  settleRows(v, cx);
  expect(s.version).toBe(version);
  expect(live(v)).toBeGreaterThan(0);

  // The rows are then those of the session as it is: no draw after builds them again, and a turn
  // opened is put in its place (spliceRows), as before.
  const rows = v.baseRows;
  const built = v.rowBuild;
  for (let i = 0; i < 3; i++) frame(v, cx);
  expect(v.rowBuild).toBe(built);
  expect(v.asBuilt()).toBe(true);
  if (n > 1) {
    v.toggle("0:1", cx);
    settleRows(v, cx);
    expect(v.open.has("0:1")).toBe(true);
    expect(v.baseRows).toBe(rows);
  }
});

// After a /clear the pane reads on at the new session, and the one before can stay a part read.
for (const read of [true, false]) test(`the running turn after a /clear reads as running, the session before it ${read ? "read" : "not read"} to its end`, async () => {
  const old = newSession("00000000-0000-4000-8000-0000000000f9", "/tmp/old.jsonl");
  apply(old, { k: "p", o: "human", t: "An older prompt", ts: at(-900) });
  old.loaded = read;
  const { v, cx, s } = await reading(2, [old]);
  expect(live(v)).toBe(0);
  s.loaded = true;
  settleRows(v, cx);
  expect(live(v)).toBeGreaterThan(0);
  const built = v.rowBuild;
  for (let i = 0; i < 3; i++) frame(v, cx);
  expect(v.rowBuild).toBe(built);
});

// A long session's rows are built over several draws, and the last ones can wait for their heights
// (job.sizing). Read to its end in just that wait, the rows are from before: the build's record says
// so (job.of), whatever the session is when the build ends.
test("a long session read to its end while its last rows wait for their heights reads as running", async () => {
  const { v, cx, s } = await reading(400);
  // Every row again, a slice a draw; from the third on all are made and wait for their heights.
  const { buildRows } = v;
  let slices = 0;
  v.buildMax = () => 0;
  v.buildRows = function (status, from) { return buildRows.call(this, status, from, ++slices < 3 ? 1 : 0); };
  v.rowsKey = null;
  v.rowBuild = null;
  for (let i = 0; i < 9 && !v.rowJob?.sizing; i++) frame(v, cx);
  expect(v.rowJob?.sizing).toBeTruthy();
  s.loaded = true;
  delete v.buildMax;
  delete v.buildRows;
  settleRows(v, cx);
  // Those rows are in, and are known to be behind: the pane asks for one more draw by itself.
  expect(v.buildNext).toBeTruthy();
  cx.flush(0);
  settleRows(v, cx);
  expect(live(v)).toBeGreaterThan(0);
  const built = v.rowBuild;
  for (let i = 0; i < 3; i++) frame(v, cx);
  expect(v.rowBuild).toBe(built);
});
