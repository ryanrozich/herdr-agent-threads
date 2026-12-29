// bun test: the place a search says on a session that goes on. The field counts from the newest
// match it has taken in, so a match that comes in moves no one's place: it is said apart
// ("2 new") until the reader goes to it. On the render harness (test/render-harness.js).
import { expect, test } from "bun:test";

import { draw, H, rec, scripted, settleRows, setup } from "./render-harness.js";
import { afterId, at } from "./render-shared.js";
import { apply } from "../mods/agent-threads/core/turns.js";
import { newSince } from "../mods/agent-threads/search.js";

setup();

const turn = (n, words) => [
  { k: "p", o: "human", t: `${words}, take ${n}`, ts: at(2 * n) },
  { k: "t", t: `Done with take ${n}.` }, { k: "d", ms: 1000, ts: at(2 * n + 1) },
];
// Twenty turns: the ten with an even number hold "settings". come() brings one more turn in.
async function livePane(turns = 20) {
  const ev = [];
  for (let n = 1; n <= turns; n++) ev.push(...turn(n, n % 2 ? "Tidy the cart page" : "Look at the settings"));
  const r = await scripted(ev);
  r.v.width = 900;
  let n = turns;
  r.come = (words = "Look at the settings") => { for (const e of turn(++n, words)) apply(r.s, e); };
  r.search = (q = "settings") => { r.v.setQuery(q, r.cx); settleRows(r.v, r.cx); };
  // One press, and what the field and the list say in the next draw.
  r.step = (name) => { expect(r.v.action(name, r.cx)).toBe(true); return r.now(); };
  r.now = () => { settleRows(r.v, r.cx); return [r.v.sel, r.v.filterCount()]; };
  return r;
}

test("a step to the older match moves one place after matches came in, and the field says how many are new", async () => {
  const { v, come, search, step, now } = await livePane();
  search();
  step("olderMatch");
  expect(step("olderMatch")).toEqual(["0:16", "3 of 10 · newest first"]);
  // Two more come in after that draw: the press is on a field that still says 3 of 10.
  come(); come();
  expect(step("olderMatch")).toEqual(["0:14", "4 of 10 · newest first · 2 new"]);
  // Drawn with no press, the place holds too, and a turn that does not match is not new.
  come("Tidy the cart page"); come();
  expect(now()).toEqual(["0:14", "4 of 10 · newest first · 3 new"]);
  expect(step("newerMatch")).toEqual(["0:16", "3 of 10 · newest first · 3 new"]);
  // The oldest is still the first mention, and nothing wraps.
  for (let i = 0; i < 9; i++) step("olderMatch");
  expect(now()).toEqual(["0:2", "10 of 10 · first mention · 3 new"]);
  // Where both would crowd out the words searched for, what is new takes the end's place.
  v.width = 519;
  expect(now()[1]).toBe("10 of 10 · 3 new");
  v.width = 520;
  expect(now()[1]).toBe("10 of 10 · first mention · 3 new");
  // A narrow pane has the place and what is new.
  v.width = 400;
  expect(now()[1]).toBe("10 of 10 · 3 new");
});

test("the newer step at the newest counted match goes to the first that came in, and counts them all", async () => {
  const { v, cx, come, search, step, now } = await livePane();
  search();
  expect(now()).toEqual(["0:20", "1 of 10 · newest first"]);
  come(); come();
  expect(now()).toEqual(["0:20", "1 of 10 · newest first · 2 new"]);
  // The arrow down is not dimmed on place 1: there is a match that way.
  H.rec = [];
  draw(v, cx);
  const newer = afterId(rec, "th-match-newer");
  H.rec = null;
  expect(newer).toContainEqual(["tooltip", "Newer match (Shift n)"]);
  expect(newer.some((e) => e[0] === "on_click")).toBe(true);
  expect(step("newerMatch")).toEqual(["0:21", "2 of 12 · newest first"]);
  expect(step("newerMatch")).toEqual(["0:22", "1 of 12 · newest first"]);
  // They stay counted, and the next one to come is new again.
  expect(step("olderMatch")).toEqual(["0:21", "2 of 12 · newest first"]);
  come();
  expect(now()).toEqual(["0:21", "2 of 12 · newest first · 1 new"]);
});

test("a reader who follows the newest turn, itself a match, still follows while searching and after", async () => {
  const { v, cx, come, search, now } = await livePane();
  v.sel = "0:20";
  v.follow = true;
  search();
  expect(now()).toEqual(["0:20", "1 of 10 · newest first"]);
  // What a read that brought a turn does.
  come();
  if (v.follow) v.followNewest();
  expect(now()).toEqual(["0:21", "1 of 11 · newest first"]);
  v.action("escape", cx);
  expect(v.query).toBe("");
  expect(v.follow).toBe(true);
});

test("the only match is the only mention until another comes in, and then the first", async () => {
  const { come, search, now } = await livePane();
  search("take 20");
  expect(now()).toEqual(["0:20", "1 of 1 · only mention"]);
  come("Again take 20");
  expect(now()).toEqual(["0:20", "1 of 1 · first mention · 1 new"]);
});

test("a match selected any other way than a step, and none selected, count every match", async () => {
  const { v, come, search, now } = await livePane();
  search();
  come(); come();
  now();
  // A click on the newest.
  v.sel = "0:22";
  expect(now()).toEqual(["0:22", "1 of 12 · newest first"]);
  come();
  now();
  v.sel = "0:1";
  expect(v.filterCount()).toBe("13 matches");
});

test("other words, and the same words typed again, start with nothing new", async () => {
  const { v, cx, come, search, now } = await livePane();
  search();
  come(); come();
  expect(now()[1]).toBe("1 of 10 · newest first · 2 new");
  search("the settings");
  expect(now()).toEqual(["0:20", "3 of 12 · newest first"]);
  come();
  expect(now()[1]).toBe("3 of 12 · newest first · 1 new");
  v.setQuery("", cx);
  search("the settings");
  expect(now()).toEqual(["0:20", "4 of 13 · newest first"]);
});

test("agent messages shown or hidden are matches the reader brought in, not new ones", async () => {
  const { v, cx, s, search, step, now } = await livePane();
  for (const n of [18, 20]) { const t = s.turns[n - 1]; t.agent = true; t.finals = []; t.after = []; t.v = ++s.version; }
  search();
  expect(now()).toEqual(["0:16", "1 of 8 · newest first · 2 hidden"]);
  expect(step("olderMatch")).toEqual(["0:14", "2 of 8 · newest first · 2 hidden"]);
  v.setAgents(true, cx);
  expect(now()).toEqual(["0:14", "4 of 10 · newest first"]);
});

test("the place holds when the oldest turns are let go of and every turn has a new number", async () => {
  const { v, come, search, step, now, s } = await livePane();
  search();
  step("olderMatch");
  come();
  expect(now()).toEqual(["0:18", "2 of 10 · newest first · 1 new"]);
  // What a trim does to the keys (shiftKeys), as if four turns had come before these.
  expect(v.matchTop.key).toBe("0:20");
  v.shiftKeys(0, 4);
  expect(v.matchTop.key).toBe("0:16");
  v.shiftKeys(0, -4);
  expect(v.matchTop.key).toBe("0:20");
  // A session that starts over has other turns under those numbers.
  v.restartView(s);
  expect(v.matchTop).toBeNull();
});

test("newSince counts the keys after one, by session and then by number, with that key there or not", () => {
  const keys = ["0:2", "0:9", "0:10", "1:1", "1:3"];
  expect(newSince(keys, "0:9")).toBe(3);
  expect(newSince(keys, "0:11")).toBe(2);
  expect(newSince(keys, "1:3")).toBe(0);
  expect(newSince(keys, "0:1")).toBe(5);
  expect(newSince([], "0:1")).toBe(0);
});
