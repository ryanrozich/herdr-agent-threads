// bun test: the probe's measures of a session held by its end (endwin.js). A page of older
// turns, and the turns let go, give every held turn a new number among those held: each
// measure stays with its turn, so only the parts of the turns that came are measured.
import { afterEach, expect, test } from "bun:test";
import { setup, fakeMachine, probeFrame, H } from "./render-harness.js";
import { claudeOn, cleanup, endServer, idle, pageUntil, paneOn, place, session, waitFor } from "./endwin-harness.js";
import { droppedOf } from "../mods/agent-threads/budget.js";
import { WIN_KEEP } from "../mods/agent-threads/endwin.js";

setup();
afterEach(() => { H.listWindow = null; cleanup(); });

// Frames until the rows are built and the probe has nothing left: [frames, parts measured].
function settle(v, cx) {
  let frames = 0;
  let parts = 0;
  for (let k = 0; k < 2000; k++) {
    parts += probeFrame(v, cx);
    frames++;
    if (!v.rowJob && !v.staleRows?.length && !(v.shapeLeft > 0) && v.probeLeft === 0) break;
  }
  return { frames, parts };
}
// Each measured reply of session 0 by its turn's number in the whole session.
const byTurn = (v, s) => new Map([...v.meas].filter(([k]) => k.startsWith("cmd:0:")).map(([k, m]) => [Number(k.split(":")[2]) + droppedOf(s), m.h]));

test("a page of older turns measures the parts of the turns that came, and none of the turns held before", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(700, { reply: (k) => `reply ${k}\n\nwith a second paragraph for turn ${k}` }));
  endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  Object.assign(v, { width: 600, paneW: 628, rootH: 700 });
  H.listWindow = (n) => ({ start: 0, end: Math.min(n, 40) });
  const first = settle(v, cx);
  expect(first.parts).toBeGreaterThanOrEqual(50);
  const per = [];
  let was = byTurn(v, s);
  expect(was.size).toBe(50);
  const h700 = was.get(700);
  expect(h700).toBeGreaterThan(0);
  for (let i = 0; i < 9; i++) {
    place(v, "0:1", "0:1");
    v.anchor = null;
    v.olderCheck(cx);
    expect(await waitFor(() => idle(v) && s.turns.length === 50 * (i + 2), 10000)).toBe(true);
    // Before a frame is drawn: every measure is still its turn's.
    const now = byTurn(v, s);
    expect(now).toEqual(was);
    per.push(settle(v, cx));
    was = byTurn(v, s);
    expect(was.size).toBe(50 * (i + 2));
  }
  expect(s.turns.length).toBe(500);
  // 50 turns a page, one reply each: the ninth page measures what the first did.
  expect(per.map((p) => p.parts)).toEqual(per.map(() => 50));
  expect(per[8].frames).toBeLessThanOrEqual(per[0].frames + 3);
  // Turn 700's height is the one measured when it was the pane's 50th turn.
  expect(was.get(700)).toBe(h700);
}, 120000);

test("the turns let go take their measures with them, and the turns kept are not measured again", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(700, { reply: (k) => `reply ${k}\n\nwith a second paragraph for turn ${k}` }));
  endServer("m1");
  const { v, cx } = await paneOn("m1/t4");
  const s = v.current();
  Object.assign(v, { width: 600, paneW: 628, rootH: 700 });
  H.listWindow = (n) => ({ start: 0, end: Math.min(n, 40) });
  settle(v, cx);
  expect(await pageUntil(v, cx, () => s.turns.length >= 400, () => { place(v, "0:1", "0:1"); v.anchor = null; })).toBe(true);
  settle(v, cx);
  const was = byTurn(v, s);
  expect(was.size).toBe(400);
  place(v, "0:390", "0:400", true);
  v.olderCheck(cx);
  expect(s.turns.length).toBe(WIN_KEEP);
  const now = byTurn(v, s);
  expect(now.size).toBe(WIN_KEEP);
  for (const [n, h] of now) expect([n, h]).toEqual([n, was.get(n)]);
  expect(Math.min(...now.keys())).toBe(501);
  expect(settle(v, cx).parts).toBe(0);
}, 120000);
