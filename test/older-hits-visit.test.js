// bun test: what a reader does while the turns load back to an older match (mods/agent-threads/hitview.js
// goBackTo), that is no move of theirs: an Escape with nothing left to close, and a visit to one of the
// session's agents. The Chat is on the match all the same. Made-up sessions only.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { draw, fakeMachine, frame, keyEv, setup } from "./render-harness.js";
import { claudeOn, cleanup, endServer, idle, paneOn, session, sleep, waitFor } from "./endwin-harness.js";
import { click, lines, says, side, user } from "./agents-harness.js";
import { droppedOf } from "../mods/agent-threads/budget.js";
import { apartOf } from "../mods/agent-threads/core/held.js";
import { winOf } from "../mods/agent-threads/endwin.js";

setup();
afterEach(cleanup);

const at = (v) => { const t = v.sel && v.findTurn(v.sel); return t ? v.no(t) : null; };
async function drawn(v, cx, until, n = 600) {
  for (let i = 0; i < n && !until(); i++) { draw(v, cx); cx.flush(0); v.olderCheck(cx); await sleep(5); }
  expect(until()).toBe(true);
}
// A Chat of 400 turns whose search is closed on turn 40, with the turns back to it still to come.
async function leaving() {
  const m = fakeMachine("m1");
  const file = claudeOn(m, session(400, { reply: (k) => (k === 40 ? "reply 40 with a quokka" : `reply ${k}`) }));
  const dir = join(file.replace(/\.jsonl$/, ""), "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "agent-a1.meta.json"), JSON.stringify({ agentType: "Explore", description: "Map the checkout" }));
  writeFileSync(join(dir, "agent-a1.jsonl"), lines(user(2, "Map it all", side), says(3, "Eleven files were mapped.", side)));
  const st = {};
  endServer("m1", st);
  const { v, cx } = await paneOn("m1/t4");
  Object.assign(v, { width: 400, paneW: 400, rootH: 700 });
  const s = v.current();
  // The pane's own clock asks for the agents, once a second.
  v.agentsTick(cx);
  await drawn(v, cx, () => Boolean(v.agv?.all));
  v.setQuery("quokka", cx);
  await drawn(v, cx, () => Boolean(apartOf(s.turns)?.size) && !winOf(s).pinOut);
  v.action("olderMatch", cx);
  expect(at(v)).toBe("40");
  v.setQuery("", cx);
  expect([v.sel, droppedOf(s)]).toEqual([null, 350]);
  return { v, cx, s, st, file };
}
const back = ({ v, cx, s }) => drawn(v, cx, () => droppedOf(s) < 40 && !apartOf(s.turns) && idle(v, s) && !v.rowJob);

test("an Escape with nothing to close, while the turns load back, leaves the Chat on its way to the match", async () => {
  const w = await leaving();
  expect(w.v.key(keyEv("escape"), w.cx)).toBeFalsy();
  await back(w);
  expect([at(w.v), w.v.follow]).toEqual(["40", false]);
}, 60000);

test("a step to another turn meanwhile is the reader's: the match is not gone to", async () => {
  const w = await leaving();
  w.v.action("latest", w.cx);
  for (let i = 0; i < 60; i++) { draw(w.v, w.cx); w.cx.flush(0); w.v.olderCheck(w.cx); await sleep(5); }
  expect([at(w.v) === "40", w.v.follow]).toEqual([false, true]);
}, 60000);

test("an agent opened meanwhile and left again: the Chat goes on to the match", async () => {
  for (const wait of [0, 40]) {
    const w = await leaving();
    const { v, cx, s, file } = w;
    click(w, "th-agents-count");
    click(w, "th-agent-a:a1");
    expect(await waitFor(() => { frame(v, cx); cx.flush(0); return v.current()?.loaded && v.current().file !== file; })).toBe(true);
    for (let i = 0; i < wait; i++) { draw(v, cx); cx.flush(0); await sleep(5); }
    expect(droppedOf(s)).toBe(350);
    click(w, "th-agent-back");
    await drawn(v, cx, () => v.current() === s && idle(v, s));
    v.agentsOut(cx);
    await back(w);
    expect([at(v), v.follow]).toEqual(["40", false]);
    cleanup();
  }
}, 60000);
