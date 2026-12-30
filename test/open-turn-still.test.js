// bun test: opening a turn moves the text once. Its parts' heights are known once the probe has
// drawn them, and the scroll that shows the whole card needs them: the closed rows stay until
// then, and the card comes in at its place in one layout. Before, it came in at its estimates, its
// measures moved it, and the scroll went to its last part and then to its top.
// Made-up sessions only, on Herdr's list as simList stands in for it.
import { afterEach, expect, test } from "bun:test";
import { H, fakeMachine, openAt, probeFrame, setup, simList } from "./render-harness.js";
import { claudeOn, cleanup, endServer, paneOn, session } from "./endwin-harness.js";

setup();
afterEach(() => { H.listWindow = null; H.drawBetweenAsks = false; cleanup(); });

const LIST_H = 600;
const reply = (k) => Array.from({ length: 1 + (k % 9) }, (_, i) => `Paragraph ${i} of reply ${k}. ${"words that wrap over the line ".repeat(2 + ((k * 7 + i) % 11))}`).join("\n\n");
const topOf = (f, key) => Math.round(f.sizes.slice(0, f.keys.indexOf(key)).reduce((a, b) => a + b, 0) - f.off);

test("opening a turn moves the text once, to where the whole card or its top shows", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(60, { reply }));
  endServer("m1", {});
  const { v, cx } = await paneOn("m1/t4");
  v.debug = false;
  v.listH = LIST_H;
  const sim = simList(v);
  // Every part takes a line less than its estimate, as one whose text wraps no sooner.
  const { probed } = v;
  v.probed = function (key, sig, size, cx) {
    const r = this.baseRows?.[this.baseIndex?.get(key.replace(/^(cmd|wyou):/, ""))];
    const part = r && (key.startsWith("cmd:") ? this.cmdFor(r) : r);
    probed.call(this, key, sig, part ? { ...size, height: Math.max(20, this.estimate(part) - 22) * this.zoom() } : size, cx);
  };
  openAt(v, cx, sim, 650);
  H.drawBetweenAsks = true;
  const got = [];
  for (let n = 0; n < 8; n++) {
    sim.wheel(n % 2 ? 500 : 900);
    for (let i = 0; i < 6; i++) probeFrame(v, cx);
    const f0 = sim.last();
    // The turns whose rows are on screen: the first or the last of them, by turns.
    const on = f0.keys.filter((k) => /^\d+:\d+$/.test(k) && !v.open.has(k) && topOf(f0, k) > -200 && topOf(f0, k) < LIST_H - 40);
    const key = n % 3 === 0 ? on.at(-1) : on[0];
    if (!key) continue;
    const from = sim.frames.length - 1;
    v.toggle(key, cx);
    for (let i = 0; i < 8; i++) probeFrame(v, cx);
    const fs = sim.frames.slice(from);
    // Where the row above the turn is, frame by frame: it stays, or goes once.
    const above = f0.keys[f0.keys.indexOf(key) - 1];
    const tops = fs.map((f) => topOf(f, above));
    // The card's rows, from its head to the last one before the next turn.
    const f = sim.last();
    const a = f.keys.indexOf(key);
    const b = f.keys.findIndex((k, i) => i > a && /^\d+:\d+$/.test(k));
    const top = topOf(f, key);
    const bottom = b < 0 ? Math.round(f.sizes.reduce((x, y) => x + y, 0) - f.off) : topOf(f, f.keys[b]);
    const more = f.keys.length - f0.keys.length;
    got.push({ moves: tops.slice(1).filter((y, i) => y !== tops[i]).length > 1 ? tops : "once", whole: top >= 0 && (bottom <= LIST_H || top === 0), grew: more > 0 });
  }
  expect(got.length).toBeGreaterThan(5);
  expect(got).toEqual(got.map(() => ({ moves: "once", whole: true, grew: true })));
}, 60000);
