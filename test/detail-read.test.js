// bun test: the Trajectory detail's read of its call, on the render harness (test/render-harness.js).
// The frame that draws the detail stores which call it is for (dwant), as one plain assignment;
// the 120 ms timer set up in init reads it once the selection is 150 ms old (detailTick), with
// calls.sh --detail. Stopped draws: Herdr's stop leaves renderOpen set, catches nothing and runs
// no finally (stopped(), as test/stop-calls.test.js models it). Made-up calls only.
import { test, expect } from "bun:test";
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, frame, pane, setup } from "./render-harness.js";

setup();

const STOP = new Error("stopped by Herdr");
function stopped(v, e) { if (e !== STOP) throw e; v.renderOpen = true; return 1; }
const settleCx = async (cx) => { await Promise.all(cx.pending); cx.pending = []; };
const ts = (s) => `2026-11-01T09:00:${String(s).padStart(2, "0")}.000Z`;

// One turn of three calls in a real transcript, in the Trajectory in the Chat's own pane (w px,
// the detail under the list) with the detail open and the first call selected.
async function readPane({ w = 600 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "threads-detail-read-"));
  const file = join(dir, "00000000-0000-4000-8000-00000000000e.jsonl");
  const use = (id, name, input, s) => ({ type: "assistant", timestamp: ts(s), message: { id: `msg_${id}`, role: "assistant", content: [{ type: "tool_use", id, name, input }] } });
  const res = (id, content, s) => ({ type: "user", timestamp: ts(s), message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, is_error: false }] } });
  const lines = [use("toolu_r1", "Bash", { command: "cd /work/demo && bun test cart" }, 1), res("toolu_r1", "12 pass\n0 fail", 3),
    use("toolu_r2", "Read", { file_path: "src/cart.ts" }, 4), res("toolu_r2", "export const total = 1;", 5),
    use("toolu_r3", "Bash", { command: "bun run lint" }, 6), res("toolu_r3", "", 7)];
  writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  const { newSession, apply } = await import("../mods/agent-threads/core/turns.js");
  const { v, cx } = await pane(fixture("--only", "1"));
  v.debug = false;
  const s = newSession("00000000-0000-4000-8000-00000000000e", file);
  for (const e of [{ k: "p", o: "human", t: "Fix the cart total", ts: ts(0) },
    { k: "u", n: "Bash", id: "toolu_r1", in: "cd /work/demo && bun test cart", ts: ts(1) }, { k: "x", id: "toolu_r1", ts: ts(3), f: false },
    { k: "u", n: "Read", id: "toolu_r2", in: "src/cart.ts", ts: ts(4) }, { k: "x", id: "toolu_r2", ts: ts(5), f: false },
    { k: "u", n: "Bash", id: "toolu_r3", in: "bun run lint", ts: ts(6) }, { k: "x", id: "toolu_r3", ts: ts(7), f: false },
    { k: "t", t: "Fixed." }, { k: "d", ms: 9000, ts: ts(9) }]) apply(s, e);
  s.loaded = true;
  v.sessions = [s];
  v.res = { ...v.res, cwd: "/work/demo" };
  v.width = w;
  v.paneW = w;
  v.enterTraj();
  v.trajPane = false;
  v.trajDock = "right";
  v.tdetail = true;
  cx.pending = [];
  frame(v, cx);
  const calls = () => v.ledgerRows().filter((r) => r.tool);
  v.tsel = calls()[0].key;
  const tick = cx.everies.find((x) => x.ms === 120).fn;
  // The read's own runs, by the args it was started with.
  const reads = [];
  const real = v.detailRead;
  v.detailRead = function (cx2, w2, ver, tail) { reads.push({ id: w2.id, ver, tail }); return real.call(this, cx2, w2, ver, tail); };
  return { v, cx, s, file, calls, tick: () => tick(cx), reads, key: (i) => `${file}#${calls()[i].call}` };
}
const aged = (v, ms = 200) => { v.dwant.at -= ms; };

test("the frame stores the detail's call as a want, and the 120 ms timer reads it only once it is 150 ms old", async () => {
  const { v, cx, tick, reads, key } = await readPane();
  frame(v, cx);
  expect(v.dwant).toMatchObject({ key: key(0), id: "toolu_r1", shell: true });
  // The draw read nothing and marked nothing. (Other parts of the pane may start their own work
  // in a frame, so the test asks for no read of the detail's, not for no work at all.)
  expect(v.calls.has(key(0))).toBe(false);
  expect(reads).toEqual([]);
  tick();
  expect(reads).toEqual([]);
  aged(v);
  tick();
  expect(reads.map((r) => r.id)).toEqual(["toolu_r1"]);
  expect(v.calls.get(key(0)).st).toBe("wait");
  // Asked again while it reads: no second run.
  tick();
  expect(reads.length).toBe(1);
  const ver = v.callVer;
  await settleCx(cx);
  const c = v.calls.get(key(0));
  expect(c).toMatchObject({ st: "ok", whole: "cd /work/demo && bun test cart", out: "12 pass\n0 fail", lines: 2 });
  // The cut texts were made as the read landed, and the Chat's rows key did not move.
  expect(c.view.result).toMatchObject({ text: "12 pass\n0 fail", total: 2 });
  expect(v.callVer).toBe(ver);
  // Read, final: the timer does not read it again, at this version or a later one.
  tick();
  v.sessions[0].version += 1;
  tick();
  expect(reads.length).toBe(1);
});

test("holding j starts no read: each selection's want starts its own 150 ms", async () => {
  const { v, cx, calls, tick, reads } = await readPane();
  for (let i = 0; i < 3; i++) {
    v.tsel = calls()[i].key;
    frame(v, cx);
    tick();
  }
  expect(reads).toEqual([]);
  // The same call drawn again keeps its want and its time.
  const w = v.dwant;
  frame(v, cx);
  expect(v.dwant).toBe(w);
  aged(v);
  tick();
  expect(reads.map((r) => r.id)).toEqual(["toolu_r3"]);
});

test("a read that lands after the selection moved is kept in the cache and not drawn as the new call's", async () => {
  const { v, cx, calls, tick, key } = await readPane();
  frame(v, cx);
  aged(v);
  tick();
  v.tsel = calls()[1].key;
  frame(v, cx);
  await settleCx(cx);
  // The first call's entry landed; the detail is the second call's, still unread.
  expect(v.calls.get(key(0)).st).toBe("ok");
  expect(v.dwant.key).toBe(key(1));
  expect(v.trajReport().call).toMatchObject({ id: "toolu_r2", st: null });
});

test("closing the detail, Esc and a heading row clear the want, and the timer then reads nothing", async () => {
  const { v, cx, tick, reads } = await readPane();
  frame(v, cx);
  v.tdetail = false;
  frame(v, cx);
  expect(v.dwant).toBe(null);
  tick();
  v.tdetail = true;
  frame(v, cx);
  v.ledgerAction("escape", cx);
  frame(v, cx);
  expect(v.dwant).toBe(null);
  v.tdetail = true;
  v.tsel = v.ledgerRows().find((r) => r.kind === "trh").key;
  frame(v, cx);
  expect(v.dwant).toBe(null);
  tick();
  expect(reads).toEqual([]);
});

test("a read marked waiting for over 10 s with no answer is asked again", async () => {
  const { v, cx, tick, reads, key } = await readPane();
  frame(v, cx);
  aged(v);
  // As a read whose process never returned leaves it.
  v.calls.set(key(0), { st: "wait", tok: -1, waitAt: performance.now() - 9000 });
  tick();
  expect(reads).toEqual([]);
  v.calls.set(key(0), { st: "wait", tok: -1, waitAt: performance.now() - 10001 });
  tick();
  expect(reads.map((r) => r.id)).toEqual(["toolu_r1"]);
  await settleCx(cx);
  expect(v.calls.get(key(0)).st).toBe("ok");
});

test("an entry with no result is read again with --tail when the session grows, and keeps what it had meanwhile", async () => {
  const { v, cx, s, tick, reads, key } = await readPane();
  frame(v, cx);
  aged(v);
  v.calls.set(key(0), { st: "ok", input: "cd /work/demo && bun test cart", whole: "cd /work/demo && bun test cart", ver: s.version });
  tick();
  expect(reads).toEqual([]);
  s.version += 1;
  tick();
  expect(reads).toEqual([{ id: "toolu_r1", ver: s.version, tail: true }]);
  expect(v.calls.get(key(0))).toMatchObject({ st: "wait", input: "cd /work/demo && bun test cart" });
  await settleCx(cx);
  expect(v.calls.get(key(0)).out).toBe("12 pass\n0 fail");
});

test("an entry the Chat read (no whole input) is read again for the detail; its cut texts are made outside the draw", async () => {
  const { v, cx, s, tick, reads, key } = await readPane();
  frame(v, cx);
  aged(v);
  v.calls.set(key(0), { st: "ok", input: "cd /work/demo && bun test cart", out: "12 pass", lines: 1, ver: s.version });
  tick();
  expect(reads.length).toBe(1);
  await settleCx(cx);
  expect(v.calls.get(key(0)).whole).toBe("cd /work/demo && bun test cart");
  // A landing by the Chat drops the old cut texts; the timer makes them again, not the draw.
  v.calls.set(key(0), { ...v.calls.get(key(0)), view: null });
  frame(v, cx);
  expect(v.calls.get(key(0)).view).toBe(null);
  tick();
  expect(v.calls.get(key(0)).view.result.text).toBe("12 pass\n0 fail");
  expect(reads.length).toBe(1);
});

test("a draw stopped before the want is stored leaves the old want, and the next draw stores the new one", async () => {
  const { v, cx, calls, tick, reads, key } = await readPane();
  frame(v, cx);
  const old = v.dwant;
  v.tsel = calls()[1].key;
  const real = v.detailWant;
  v.detailWant = () => { throw STOP; };
  let stops = 0;
  try { v.render(cx); } catch (e) { stops += stopped(v, e); }
  v.detailWant = real;
  expect(stops).toBe(1);
  expect(v.dwant).toBe(old);
  // No timer of the read's was asked for in either draw: there is none to lose.
  expect(cx.timers.filter((x) => /detail/i.test(String(x.fn)))).toEqual([]);
  frame(v, cx);
  expect(v.dwant.key).toBe(key(1));
  aged(v);
  tick();
  expect(reads.map((r) => r.id)).toEqual(["toolu_r2"]);
});

test("a draw stopped inside the detail leaves no mark: the want stays and the read starts", async () => {
  const { v, cx, tick, reads } = await readPane();
  frame(v, cx);
  const real = v.callDetail;
  v.callDetail = () => { throw STOP; };
  let stops = 0;
  try { v.render(cx); } catch (e) { stops += stopped(v, e); }
  v.callDetail = real;
  expect(stops).toBe(1);
  expect(v.calls.size).toBe(0);
  aged(v);
  tick();
  expect(reads.length).toBe(1);
});

test("a full read cache keeps the call the detail shows", async () => {
  const { v, cx, tick, key } = await readPane();
  frame(v, cx);
  aged(v);
  tick();
  await settleCx(cx);
  const mine = v.calls.get(key(0));
  // The detail's call is the oldest entry, then over 800 others.
  const rest = [...v.calls].filter(([k]) => k !== key(0));
  v.calls.clear();
  v.calls.set(key(0), mine);
  for (const [k, c] of rest) v.calls.set(k, c);
  for (let i = 0; i < 820; i++) v.calls.set(`/other.jsonl#toolu_${i}`, { st: "ok", out: "x" });
  v.pruneCalls();
  expect(v.calls.size).toBe(800);
  expect(v.calls.get(key(0))).toBe(mine);
});

test("Cursor records no call ids: its rows have no want", async () => {
  const { v, cx } = await readPane();
  v.sessions[0].file = "/home/dev/.cursor/projects/demo/agent-transcripts/abc/abc.jsonl";
  frame(v, cx);
  expect(v.dwant).toBe(null);
});

test("a call calls.sh does not find is read once a session version, not on every tick", async () => {
  const { v, cx, s, tick, reads } = await readPane();
  frame(v, cx);
  aged(v);
  // As if the transcript had no such call: the read lands with nothing.
  v.dwant = { ...v.dwant, id: "toolu_gone", key: `${v.dwant.file}#toolu_gone` };
  tick();
  await settleCx(cx);
  expect(v.calls.get(v.dwant.key).st).toBe("none");
  for (let k = 0; k < 5; k++) tick();
  expect(reads.length).toBe(1);
  // The session grows: one read again.
  s.version += 1;
  tick();
  expect(reads.length).toBe(2);
});

test("a call the Chat read before the transcript's last 4 MB is read whole for the detail, not with --tail", async () => {
  const { v, cx, s, file, tick, reads, key } = await readPane();
  // Over 4 MB of later lines: the calls are out of a tail read's reach.
  const pad = `${JSON.stringify({ type: "user", timestamp: ts(8), message: { role: "user", content: "x".repeat(1000) } })}\n`;
  appendFileSync(file, pad.repeat(4400));
  frame(v, cx);
  aged(v);
  // As the Chat's read leaves it: a summary input and the result, no whole input.
  v.calls.set(key(0), { st: "ok", input: "cd /work/demo && bun test cart", out: "12 pass\n0 fail", lines: 2, ver: s.version });
  tick();
  expect(reads).toEqual([{ id: "toolu_r1", ver: s.version, tail: false }]);
  await settleCx(cx);
  expect(v.calls.get(key(0))).toMatchObject({ st: "ok", whole: "cd /work/demo && bun test cart", out: "12 pass\n0 fail" });
  // Its whole input known, a later read of an entry with no result is a tail read again.
  v.calls.set(key(0), { ...v.calls.get(key(0)), out: null });
  s.version += 1;
  tick();
  expect(reads.at(-1)).toEqual({ id: "toolu_r1", ver: s.version, tail: true });
});

test("a detail read the Chat asked for while it waited moves the Chat's rows key as it lands; one it did not ask for leaves it", async () => {
  const { v, cx, s, tick, key } = await readPane();
  frame(v, cx);
  aged(v);
  tick();
  expect(v.calls.get(key(0)).st).toBe("wait");
  // The Chat's rows ask for the call while the detail's read waits: no read of its own.
  v.wantCalls(0, ["toolu_r1"]);
  expect(v.callDue ?? []).toEqual([]);
  const ver = v.callVer ?? 0;
  await settleCx(cx);
  expect(v.calls.get(key(0))).toMatchObject({ st: "ok", out: "12 pass\n0 fail" });
  expect(v.calls.get(key(0)).chat).toBe(undefined);
  expect(v.callVer).toBe(ver + 1);
  // The next read of the same call, which the Chat did not ask for, leaves the key.
  v.calls.set(key(0), { ...v.calls.get(key(0)), out: null });
  s.version += 1;
  tick();
  await settleCx(cx);
  expect(v.callVer).toBe(ver + 1);
});

test("back in the Chat, the detail's want reads nothing as the session grows, and the way back reads it again", async () => {
  const { v, cx, s, tick, reads, key } = await readPane();
  frame(v, cx);
  aged(v);
  // An entry with no result yet: read again each time the session grows while the detail shows.
  v.calls.set(key(0), { st: "ok", input: "cd /work/demo && bun test cart", whole: "cd /work/demo && bun test cart", ver: s.version });
  v.leaveTraj();
  for (let k = 0; k < 3; k++) {
    s.version += 1;
    tick();
  }
  expect(reads).toEqual([]);
  // The want and its entry are kept for the way back.
  expect(v.dwant?.key).toBe(key(0));
  v.enterTraj();
  v.tsel = v.ledgerRows().find((r) => r.call === "toolu_r1").key;
  v.tdetail = true;
  frame(v, cx);
  aged(v);
  tick();
  expect(reads.map((r) => r.id)).toEqual(["toolu_r1"]);
});
