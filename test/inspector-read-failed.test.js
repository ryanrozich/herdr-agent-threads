// bun test: a read that failed shows in the Inspector, with Retry, as it does in the Chat
// (trajview.js readFault, drawn by trajFrame). Made-up turns only.
import { test, expect } from "bun:test";
import { frame, scripted, setup } from "./render-harness.js";

setup();

const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0) + s * 1000).toISOString();
const TURN = [{ k: "p", o: "human", t: "Fix the cart total", ts: at(0) }, { k: "u", n: "Read", id: "toolu_1", in: "src/cart/totals.ts", ts: at(1) },
  { k: "x", id: "toolu_1", ts: at(2), f: false }, { k: "t", t: "Fixed." }, { k: "d", ms: 9000, ts: at(9) }];
const WHY = "The read stopped before it finished.";

async function inspector(events, { w = 700, pane = false } = {}) {
  const { v, cx, s } = await scripted(events);
  v.debug = false;
  v.width = w;
  v.paneW = w;
  v.enterTraj();
  v.trajPane = pane;
  v.rootH = 720;
  return { v, cx, s };
}
// The first click handler set after an element's id (a button sets a dozen styles before it).
function clickOf(c, id) {
  const i = c.findIndex((e) => e[0] === "id" && e[1] === id);
  return i < 0 ? null : c.slice(i + 1).find((e) => e[0] === "on_click")?.at(-1) ?? null;
}
const words = (c) => c.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);

test("An Inspector whose session read failed says so, gives the reader's words and offers Retry", async () => {
  for (const pane of [false, true]) {
    const { v, cx, s } = await inspector(TURN, { pane });
    s.error = WHY;
    const c = frame(v, cx);
    const w = words(c);
    expect([pane, w.includes("Could not read the transcript"), w.includes(WHY), w.includes("Retry")]).toEqual([pane, true, true, true]);
    // The turns read before it failed stay listed under it.
    expect(w).toContain("Read");
    // Retry reads the session again from the top, as the Chat's does.
    let asked = 0;
    v.retryRead = () => { asked++; };
    clickOf(c, "th-retry")({}, { ...cx, stop_propagation() {} });
    expect([pane, asked]).toEqual([pane, 1]);
  }
});

test("A read that failed before any turn was read says the session could not be read", async () => {
  const { v, cx, s } = await inspector([]);
  s.loaded = false;
  s.error = WHY;
  const w = words(frame(v, cx));
  expect([w.includes("Couldn't read this session"), w.includes(WHY), w.includes("Retry")]).toEqual([true, true, true]);
  expect(w).not.toContain("Could not read the transcript");
});

test("An Inspector whose read did not fail shows no failure and no Retry", async () => {
  const { v, cx } = await inspector(TURN);
  const c = frame(v, cx);
  const w = words(c);
  expect([w.includes("Could not read the transcript"), w.includes("Couldn't read this session"), w.includes("Retry")]).toEqual([false, false, false]);
  expect(clickOf(c, "th-retry")).toBeNull();
  expect(v.readFault({})).toBeNull();
});

test("Once a retry clears the failure, the line is gone", async () => {
  const { v, cx, s } = await inspector(TURN);
  s.error = WHY;
  expect(words(frame(v, cx))).toContain("Retry");
  s.error = null;
  expect(words(frame(v, cx))).not.toContain("Retry");
});
