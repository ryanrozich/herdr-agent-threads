// bun test: a jump or a step to a turn taller than the list shows it from its question down, not
// from the middle of its reply (issue #884). On the render harness (test/render-harness.js).
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { draw, H, pane, settleList, setup, simList } from "./render-harness.js";

setup();

const TALL = new Set([1, 5, 6, 12]);
// Twelve made-up turns: those in TALL have a reply longer than the list, the others one line.
function chat() {
  const at = (s) => new Date(Date.UTC(2026, 9, 1, 8, 0, 0) + s * 1000).toISOString();
  const lines = [];
  for (let k = 1; k <= 12; k++) {
    const text = TALL.has(k) ? Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1} of a long reply.`).join("\n\n") : "Done.";
    lines.push({ type: "user", uuid: `u${k}`, timestamp: at(60 * k), sessionId: "s", origin: { kind: "human" }, promptSource: "typed", message: { role: "user", content: `Question ${k}` } });
    lines.push({ type: "assistant", uuid: `a${k}`, timestamp: at(60 * k + 9), sessionId: "s", message: { id: `m${k}`, role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text }] } });
    lines.push({ type: "system", subtype: "turn_duration", durationMs: 9000, uuid: `d${k}`, timestamp: at(60 * k + 9), sessionId: "s" });
  }
  const file = join(mkdtempSync(join(tmpdir(), "threads-tall-")), "t.jsonl");
  writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  return file;
}
async function on() {
  H.drawBetweenAsks = true; // a draw between a landing's asks, as in the window
  const { v, cx } = await pane(chat());
  v.listH = 600;
  // The harness makes up each part's height (fakeH), whatever its text: a tall turn's reply is
  // given the height its text would have.
  const probed = v.probed;
  v.probed = function (key, sig, size, cx) { return probed.call(this, key, sig, TALL.has(Number(/^.*?0:(\d+)/.exec(key)?.[1])) && !/you/.test(key) ? { ...size, height: 1200 } : size, cx); };
  const sim = simList(v);
  settleList(v, cx, sim);
  // Where turn n is in the list's view in the last frame: its top, and its height.
  const at = (n) => {
    const f = sim.last();
    const i = f.keys.indexOf(`0:${n}`);
    return { top: Math.round(f.sizes.slice(0, i).reduce((x, y) => x + y, 0) - f.off), h: f.sizes[i] };
  };
  const go = (name) => { v.action(name, cx); settleList(v, cx, sim); };
  return { v, cx, at, go, sim };
}
// Its question is at the top: under the edge and the floating top, and no further down than
// the first quarter of the list.
const atTop = ({ top, h }) => h > 600 && top >= 0 && top <= 150;

test("Home, a number and the steps up and down show a tall turn from its top", async () => {
  const { v, at, go } = await on();
  const got = {};
  go("first");
  got.home = [v.sel, atTop(at(1))];
  go("search:#6");
  got.number = [v.sel, atTop(at(6))];
  go("prev");
  got.up = [v.sel, atTop(at(5))];
  go("next");
  got.down = [v.sel, atTop(at(6))];
  expect(got).toEqual({ home: ["0:1", true], number: ["0:6", true], up: ["0:5", true], down: ["0:6", true] });
});

test("a turn that fits is centred, as before", async () => {
  const { v, at, go } = await on();
  go("search:#8");
  const { top, h } = at(8);
  expect(v.sel).toBe("0:8");
  expect(h).toBeLessThan(600);
  expect(Math.abs(top + h / 2 - 300)).toBeLessThanOrEqual(1);
});

test("a tall turn stepped onto is there two frames on, and a second key soon after lands right too", async () => {
  const { v, cx, at, go, sim } = await on();
  go("search:#4");
  const n = sim.frames.length;
  v.action("next", cx);
  draw(v, cx);
  draw(v, cx);
  expect(sim.frames.length).toBe(n + 2);
  expect(atTop(at(5))).toBe(true);
  // 6 is tall too, 7 fits: pressed before any timer ran.
  v.action("next", cx);
  draw(v, cx);
  draw(v, cx);
  expect(atTop(at(6))).toBe(true);
  v.action("next", cx);
  settleList(v, cx, sim);
  const { top, h } = at(7);
  expect([v.sel, Math.abs(top + h / 2 - 300) <= 1]).toEqual(["0:7", true]);
});

test("a step onto the newest turn, a tall one, shows its question and not the end of its reply", async () => {
  const { v, at, go } = await on();
  go("search:#11");
  go("next");
  expect([v.sel, atTop(at(12)), v.follow]).toEqual(["0:12", true, false]);
  go("latest");
  expect(v.follow).toBe(true);
});

test("pasted images over a tall turn come along to the top", async () => {
  const { v, at, go } = await on();
  const lead = v.landTop;
  // The row over the turn stands in for its tiles (wtop): the landing goes to that row.
  v.landTop = function (rows, i, how) { return rows[i]?.key === "0:6" ? i - 1 : lead.call(this, rows, i, how); };
  go("search:#6");
  expect(at(5).top).toBeGreaterThanOrEqual(0);
  expect(at(5).top).toBeLessThanOrEqual(150);
});
