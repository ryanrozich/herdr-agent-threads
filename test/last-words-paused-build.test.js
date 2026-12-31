// bun test: the newest turn's last words come while a build of the rows, which has reached the end,
// waits a draw to size them (mods/agent-threads/main.js buildStep, job.sizing). The build was
// recorded as one of the session as it is now, so nothing built that row again: it stayed without
// the words, and as running. Made-up sessions only.
import { afterEach, expect, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { draw, fakeMachine, keyEv, pane, setup } from "./render-harness.js";
import { claudeOn, cleanup, endServer, idle, paneOn, place, promptLine, replyLine, session, sleep, waitFor } from "./endwin-harness.js";
import { droppedOf } from "../mods/agent-threads/budget.js";
import { reply } from "../mods/agent-threads/core/turns.js";

setup();
afterEach(cleanup);

const part = (n, id, text, stop) => { const o = JSON.parse(replyLine(n, text)); o.message.id = id; o.message.stop_reason = stop; return `${JSON.stringify(o)}\n`; };
const look = (v, cx) => { draw(v, cx); v.rows(); };

// A Chat on 119 turns, the newest still open, with a build of every row that waits to size them.
async function waiting(local) {
  const src = session(119);
  const file = local ? src : claudeOn(fakeMachine("m1"), src);
  if (!local) endServer("m1");
  const { v, cx } = local ? await pane(file) : await paneOn("m1/t4");
  const s = v.current();
  while (droppedOf(s)) { place(v, "0:1", "0:1"); v.olderCheck(cx); await sleep(5); await waitFor(() => idle(v, s)); }
  const add = async (text) => {
    const was = s.version;
    appendFileSync(file, text);
    v.read(cx);
    expect(await waitFor(() => s.version !== was && !v.reading)).toBe(true);
  };
  await add(part(119, "msg_first", "first words", "tool_use"));
  for (let i = 0; i < 6; i++) look(v, cx);
  // A build of every row, stopped at least once on its way: one that never stopped starts over.
  v.dropKept();
  v.rowsKey = null;
  v.rowBuild = null;
  v.buildMax = () => -1;
  for (let i = 0; i < 50 && !(v.rowJob?.from?.own && v.rowJob.from.ti >= 10 && !v.rowJob.sizing); i++) { draw(v, cx); cx.flush(0); }
  expect(v.rowJob?.from?.own).toBe(true);
  // The last slice reaches the end, and one row's height takes longer than the slice has: the
  // rest wait for the next draw.
  const { height } = v;
  v.buildMax = () => 300;
  let n = 0;
  v.height = function (...a) {
    if (++n === 20) { const t = performance.now(); while (performance.now() - t < 320); }
    return height.apply(this, a);
  };
  draw(v, cx);
  v.height = height;
  expect([Boolean(v.rowJob?.sizing), v.rowJob?.sizing?.info.resume ?? null]).toEqual([true, null]);
  return { v, cx, s, add };
}
// What the newest turn's rows say, but for the turn itself, which is compared by its answer.
const newest = (v, s) => v.rows().filter((r) => r.turn && r.turn.n === s.turns.length).map(({ s: _s, turn, ...r }) => `${JSON.stringify(r)} ${reply(turn)} ${turn.done}`);

for (const local of [false, true]) {
  test(`the last words of the newest turn show when they come while its row waits to be sized, ${local ? "in a session on this computer" : "through a server"}`, async () => {
    const { v, cx, s, add } = await waiting(local);
    await add(part(119, "msg_last", "the last words", "end_turn"));
    expect(s.turns.at(-1).done).toBe(true);
    // As Herdr does it: another draw only when the pane asks for one.
    // The frame asked for when the build paused is the one that ends it.
    cx.flush(0);
    let asked = true;
    const { notify } = cx;
    cx.notify = (...a) => { asked = true; return notify.apply(cx, a); };
    let draws = 0;
    for (; asked && draws < 40; draws++) { asked = false; draw(v, cx); cx.flush(0); }
    expect(draws).toBeLessThan(40);
    expect(v.rowJob ?? null).toBe(null);
    const got = newest(v, s);
    expect(got.join()).toContain("the last words");
    v.dropKept();
    v.rowsKey = null;
    v.rowBuild = null;
    v.buildMax = () => 1000;
    look(v, cx);
    expect(got).toEqual(newest(v, s));
  });
}

// Between two draws a key, a click or a read asks for the rows too, and is to get those of now.
test("the End key goes to a turn that came right after a build that ended behind", async () => {
  const { v, cx, s, add } = await waiting(true);
  await add(part(119, "msg_last", "the last words", "end_turn"));
  cx.flush(0);
  v.buildMax = () => 1000;
  draw(v, cx);
  // The build is behind, and the draw that goes on has not come yet.
  expect(v.rowBuild.vers[0]).toBeLessThan(s.version);
  await add(`${promptLine(120, "prompt 120")}\n${replyLine(120, "reply 120")}\n`);
  v.key(keyEv("end"), cx);
  expect(v.rows().filter((r) => r.kind === "turn").at(-1).key).toBe("0:120");
  expect(v.sel).toBe("0:120");
});

for (const key of [false, true]) {
  test(`a turn that comes while the rows wait to be sized is selected in a Chat that follows${key ? ", after the End key" : ""}`, async () => {
    const { v, cx, add } = await waiting(true);
    Object.assign(v, { follow: true, sel: "0:119", scrollTo: null });
    await add(`${promptLine(120, "prompt 120")}\n${replyLine(120, "reply 120")}\n`);
    if (key) v.key(keyEv("end"), cx);
    v.buildMax = () => 1000;
    for (let i = 0; i < 4; i++) { cx.flush(0); draw(v, cx); }
    expect(v.rows().filter((r) => r.kind === "turn").at(-1).key).toBe("0:120");
    expect([v.follow, v.sel]).toEqual([true, "0:120"]);
  });
}

// The search's rows are built before its match is selected: the newest of them was taken for the
// newest turn, the Chat went on following, and the next turn took the reader from the match.
for (const paused of [false, true]) {
  test(`a search ${paused ? "while the rows wait to be sized" : "right after a build that ended behind"} ends the following, so a later turn leaves the reader at the match`, async () => {
    const { v, cx, add } = await waiting(true);
    Object.assign(v, { follow: true, sel: "0:119", scrollTo: null });
    await add(`${promptLine(120, "prompt 120")}\n${replyLine(120, "reply 120")}\n`);
    expect(v.latestDue).toEqual({ sel: "0:119" });
    v.buildMax = () => 1000;
    if (!paused) { cx.flush(0); draw(v, cx); }
    v.setQuery("prompt 7", cx);
    for (let i = 0; i < 4; i++) { cx.flush(0); draw(v, cx); }
    expect([v.follow, v.sel]).toEqual([false, "0:79"]);
    v.setQuery("", cx);
    for (let i = 0; i < 4; i++) { cx.flush(0); draw(v, cx); }
    await add(`${promptLine(121, "another one")}\n${replyLine(121, "reply 121")}\n`);
    for (let i = 0; i < 4; i++) { cx.flush(0); draw(v, cx); }
    expect([v.follow, v.sel]).toEqual([false, "0:79"]);
  });
}
