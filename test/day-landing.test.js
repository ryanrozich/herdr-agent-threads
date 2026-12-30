// bun test: where "[" lands in a long session while the turns before are loading (issue #865). The
// list is the simulated one, drawn a frame at a time, and the page comes before a given frame.
import { afterEach, expect, spyOn, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { draw, fakeMachine, openAt, setup, simList } from "./render-harness.js";
import { claudeOn, cleanup, endServer, paneOn, promptLine, replyLine, session, sleep } from "./endwin-harness.js";

setup();
let spy = null;
afterEach(() => { spy?.mockRestore(); spy = null; cleanup(); });

const FRAME = 16;
const words = (i, k, max) => "word ".repeat((i * k) % max);

// 130 turns, the newest 50 held (#81 on), over three days: the second starts at turn `first`.
// "[" is pressed, and the page before the turns held comes before frame `page`, or for
// "ask" right after the landing's last ask. Returns the turn
// gone to and each place its top was drawn at, in px below the list's top.
async function press(first, page) {
  let go;
  const src = session(1);
  const day = (i) => (i < first ? 0 : i <= 100 ? 1 : 2);
  const turn = (i) => [promptLine(i, `prompt ${i} ${words(i, 37, 120)}`, undefined, day(i)), replyLine(i, `reply ${i} ${words(i, 53, 200)}`, undefined, day(i))];
  writeFileSync(src, `${Array.from({ length: 130 }, (_, i) => turn(i + 1)).flat().join("\n")}\n`);
  const m = fakeMachine("m1");
  claudeOn(m, src);
  endServer("m1", { gate: new Promise((r) => { go = r; }) });
  const { v, cx } = await paneOn("m1/t4");
  Object.assign(v, { debug: false, width: 560, rootH: 1100, listH: 1000 });
  const sim = simList(v);
  openAt(v, cx, sim, 562);
  cx.timers = [];
  const base = Date.now();
  let t = 0;
  spy = spyOn(Date, "now").mockImplementation(() => base + t);
  let due = [];
  const tops = [];
  v.action("prevDay", cx);
  for (let f = 0; f < 40; f++) {
    if (f === page) { go(); await sleep(150); }
    // Drawn after each group of timers, as the window does.
    const shown = () => { draw(v, cx); due.push(...cx.timers.map((e) => ({ ...e, at: t + e.ms }))); cx.timers = []; };
    shown();
    const end = t + FRAME;
    for (let at = Math.min(...due.map((e) => e.at)); at <= end; at = Math.min(...due.map((e) => e.at))) {
      t = Math.max(t, at);
      const now = due.filter((e) => e.at === at);
      due = due.filter((e) => e.at !== at);
      for (const e of now) e.fn(cx);
      // Between the landing's last ask and the draw that carries it out.
      if (page === "ask" && at === 48) { go(); await sleep(150); }
      shown();
    }
    t = end;
    const s = sim.last();
    const i = s.keys.indexOf(v.sel);
    const top = Math.round(s.sizes.slice(0, i).reduce((a, h) => a + h, 0) - s.off);
    if (top !== tops.at(-1)) tops.push(top);
    await sleep(0);
  }
  return { text: v.findTurn(v.sel)?.prompt?.split(" ")[1], tops };
}

// #81: the oldest turn held, which is the day's first already. #41: a turn of that page.
for (const first of [81, 41]) {
  for (const page of [0, 1, 2, "ask", 3, 30]) {
    test(`the day's first turn, #${first}, is shown clear of the floating top, the page at frame ${page}`, async () => {
      const { text, tops } = await press(first, page);
      expect([text, tops.at(-1)]).toEqual([String(first), 46]);
    }, 60000);
  }
}

test("a page that comes once the turn is shown does not move the list", async () => {
  const { tops } = await press(81, 10);
  expect(tops.filter((y) => y === 46).length).toBe(1);
}, 60000);
