// bun test: where the Chat's list ends up when it goes back to its reader's place after an update of the
// mod, in a session whose turns are taller than the pane. Looked at in the list as it is laid out, not in
// what the pane asks for.
import { expect, setDefaultTimeout, test } from "bun:test";
import { draw, scripted, setup, simList } from "./render-harness.js";
import { TEST_LIMIT_MS } from "./limits.js";

setDefaultTimeout(TEST_LIMIT_MS);
setup();

const { keepOver, placeOver } = await import("../mods/agent-threads/place.js");
const LIST_H = 900;
const real = (n) => 1500 + (n * 377) % 1900; // each reply's height, which the pane learns as it draws it
const words = Array.from({ length: 30 }, (_, k) => `Line ${k}: the cart total is checked again after each change of the tax rate.`).join("\n\n");
const turn = (i) => {
  const ts = new Date(Date.UTC(2026, 10, 1, 9) + i * 1000).toISOString();
  return [{ k: "p", o: "human", t: `Step ${i}: check the cart page.`, ts }, { k: "t", t: words }, { k: "e", s: "completed", ts, d: 2000 }];
};
// A Chat just read again, at its end: only the rows it drew have their real height.
async function chat(turns) {
  const { v, cx } = await scripted(Array.from({ length: turns }, (_, i) => turn(i + 1)).flat());
  v.debug = false;
  const { probed } = v;
  v.probed = (key, sig, size, cx) => {
    const n = Number(/^\w+:0:(\d+)$/.exec(key)?.[1]);
    return probed.call(v, key, sig, n ? { ...size, height: real(n) * v.zoom() } : size, cx);
  };
  Object.assign(v, { width: 560, rootH: LIST_H + 100, listH: LIST_H });
  const sim = simList(v);
  return { v, cx, sim };
}
function where(sim, n) {
  const f = sim.last();
  const i = f.keys.indexOf(`0:${n}`);
  return i < 0 ? null : Math.round(f.sizes.slice(0, i).reduce((a, b) => a + b, 0) - f.off);
}
// The draws and timers of so many ms, one draw each 16 ms. A part the pane has drawn to measure has its
// height late draws after that: Herdr tells it from the layout, and a busy computer takes longer.
function run(v, cx, ms, late) {
  const told = [];
  for (let t = 0; t < ms; t += 16) {
    const due = new Map();
    const { probeDue } = v;
    v.probeDue = function () { const d = probeDue.call(this); for (const [p, sig] of d) due.set(p.key, [p, sig]); return d; };
    draw(v, cx);
    v.probeDue = probeDue;
    told.push([...due.values()]);
    while (told.length > late) for (const [p, sig] of told.shift()) v.probed(p.key, sig, { width: 300, height: 40 * v.zoom() }, cx);
    const at = cx.timers.map((x) => ({ ...x, ms: x.ms - 16 }));
    cx.timers = at.filter((x) => x.ms > 0);
    for (const x of at) if (x.ms <= 0) x.fn(cx);
  }
}
const back = (n, y, was = null) => ({ was, sel: `0:${n}`, scrollTo: { key: `0:${n}`, how: "land", at: y } });

test.each([0, 1, 2, 3, 5])("a turn is at its height after an update, though the rows above it get theirs while it lands (%i draws late)", async (late) => {
  const { v, cx, sim } = await chat(1500);
  run(v, cx, 320, 0);
  for (const [n, y] of [[500, 32], [900, 299], [300, 32], [700, 120]]) {
    v.keepAt(back(n, y));
    run(v, cx, 1200, late);
    expect([n, where(sim, n)]).toEqual([n, y]);
  }
});

test("a wheel while it lands is the reader's: the list is not taken back", async () => {
  const { v, cx, sim } = await chat(1500);
  run(v, cx, 320, 0);
  v.keepAt(back(500, 32));
  run(v, cx, 96, 0);
  sim.wheel(-3000);
  v.stickCheck?.(cx);
  const at = where(sim, 500);
  run(v, cx, 1200, 0);
  expect(where(sim, 500)).not.toBe(32);
  expect(at).not.toBe(32);
});

test("another update while the scroll to the place still waits keeps the place, not what the list shows", async () => {
  const { v, cx } = await chat(100);
  run(v, cx, 320, 0);
  const was = { sel: "0:13", topKey: "0:12", anchor: { key: "0:13", y: 299 }, sessions: v.keySessions(), over: true, pane: "p1" };
  v.keepAt(back(13, 299, was));
  const later = Date.now() + 8000;
  const kept = (at) => { keepOver(v, at); return placeOver(v.terminal, at)?.anchor; };
  expect(kept(later)).toEqual(was.anchor);
  // Older turns came in, and the turns have new numbers: it is the same scroll.
  v.scrollTo = { ...v.scrollTo, key: "0:24" };
  expect(kept(later)).toEqual(was.anchor);
  v.scrollTo = { ...v.scrollTo, key: "0:13" };
  // While it lands the turn stands at other heights for a moment.
  v.keepWent.at -= 8000;
  for (let k = 0; k < 10; k++) { run(v, cx, 16, 0); expect(kept(Date.now())).toEqual(was.anchor); }
  // Landed for a while, it is where its reader has it, though they have not moved.
  run(v, cx, 1200, 0);
  expect(kept(later)).toEqual({ key: "0:13", y: 299 });
  // And never once they moved.
  v.keepAt(back(13, 120, { ...was, anchor: { key: "0:13", y: 120 } }));
  expect(kept(Date.now())).toEqual({ key: "0:13", y: 120 });
  v.readerMoved();
  expect(kept(Date.now())).toEqual({ key: "0:13", y: 299 });
});
