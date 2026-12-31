// bun test: what test/release-walk.js says of a window run, on made-up marks, and its parts that need no
// window: the marks go into the mod as it is now, and the made-up sessions read as they were meant.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { modDir, setup } from "./render-harness.js";
import { refBuild } from "./server-harness.js";
import { marked } from "./walk/marks.js";
import { COPIED, LINK, links as linkSession, session, THOUGHT } from "./walk/sessions.js";
import { compared } from "./release-walk.js";
import { far, LIMITS, links, long, marksOf, update } from "./walk/verdict.js";

setup();
const lines = (...marks) => marksOf(marks.map((m) => `[1mnoise[0m WALK ${JSON.stringify(m)}`).join("\n"));
const END = [{ at: 9e6, step: "end", overlays: [], errors: [] }];
const chat = (at, mark, more) => ({ at, mark, view: "chat", mod: "new1", ...more });
const insp = (at, mark, more) => ({ at, mark, view: "inspector", mod: "new1", ...more });

// The Inspector's key at 30 s; the Chat that takes the old one's place draws its session so much later.
const farRun = (ms, { lost = 30500, end = END, empty = 100 } = {}) => lines(
  chat(1000, "init"), chat(9000, "turns", { n: 300, cover: true }), chat(9500, "turns", { n: 300, cover: false }), { at: 29000, step: "arm" },
  { at: 30000, step: "do", what: "agent-threads.inspector" }, chat(30200, "init"), insp(30200, "init"), chat(30300, "turns", { n: null }),
  ...(ms == null ? [] : [chat(30200 + empty, "turns", { n: 300, cover: true }), chat(30000 + ms, "turns", { n: 300, cover: false }), insp(30000 + ms, "turns", { n: 300 })]), { at: 60000, step: "lost", when: lost }, ...end);

test("far: a Chat that has its turns again soon is right; one that comes late or never is not", () => {
  expect(far(farRun(900))).toMatchObject({ ok: true, ms: { chat: 900, inspector: 900 } });
  expect(far(farRun(LIMITS.far + 1)).ok).toBe(false);
  expect(far(farRun(4000, { empty: LIMITS.empty + 1 })).say).toBe("the Chat lost its turns and was empty for 1.0 s");
  // One that has the turns from its first draw on covers nothing.
  expect(far(farRun(900, { empty: 60 }).map((m) => (m.at === 30260 ? { ...m, cover: false } : m)))).toMatchObject({ ok: true, ms: { chat: 260 } });
  // Turns that are there under "Reading session…" are not shown, and a list that goes again is not either.
  expect(far(farRun(900).map((m) => (m.view === "chat" && m.at === 30900 ? { ...m, cover: true } : m))).ok).toBe(false);
  for (const [v, view] of [[chat, "chat"], [insp, "inspector"]]) for (const m of [{ n: 300, cover: true }, { n: null }]) expect(far([...farRun(900), v(50000, "turns", m)]).say).toBe(`the ${view} showed its session and lost it again`);
  expect(far(farRun(null))).toMatchObject({ ok: false, say: "the Chat has its turns again after never" });
  // "No turns yet" is not the session, and an old Chat that nothing replaced is not a new one.
  expect(far(farRun(900).map((m) => (m.at > 30000 && m.view === "chat" && m.n ? { ...m, n: 0 } : m))).ok).toBe(false);
  expect(far(farRun(900).filter((m) => !(m.view === "chat" && m.at > 30000))).say).toBe("no new Chat came for the old one after the key");
});

test("far: a run in which no answer was lost, or lost before it was to be, proves nothing and says so", () => {
  expect(far(farRun(900, { lost: null }))).toMatchObject({ ok: null, say: "no answer was lost" });
  expect(far(farRun(900, { lost: 12000 })).ok).toBe(null);
  expect(far(farRun(900, { lost: 54500 }))).toMatchObject({ ok: null, say: "the answer was lost 24.5 s after the key, not at it" });
  expect(far(farRun(900).filter((m) => m.at !== 9500)).ok).toBe(null);
});

test("any run: an error, something over the window, work that Herdr stopped or no end is not right", () => {
  expect(far(farRun(900, { end: [{ at: 9e6, step: "end", overlays: [], errors: ["mod failed"] }] })).say).toContain("mod failed");
  expect(far(farRun(900, { end: [{ at: 9e6, step: "end", overlays: ["card"], errors: [] }] })).ok).toBe(false);
  expect(far(farRun(900, { end: [END[0], { stopped: "interrupted at 1" }, { stopped: "interrupted at 2" }] })).say).toContain("for taking too long: interrupted at 1");
  expect(far(farRun(900, { end: [] }))).toMatchObject({ ok: false, say: "the run did not come to its end" });
});

const longRun = (ms, { look = 200, last = true } = {}) => lines(
  chat(9000, "turns", { n: 3000 }), insp(30000, "turns", { n: 3000 }), { at: 40000, step: "look", what: "a", ms: look },
  ...[1, 2].flatMap((i) => [{ at: 50000 * i, step: "add", what: `long.${i}` }, chat(50000 * i + 100, "turns", { n: 3000 + i }), ...(i === 2 && !last ? [] : [insp(50000 * i + ms, "turns", { n: 3000 + i })])]), ...END);

test("long: each new turn comes to both panes in time, and the window goes on", () => {
  expect(long(longRun(700))).toMatchObject({ ok: true, ms: { turn: 700, picture: 200 } });
  expect(long(longRun(LIMITS.turn + 1)).ok).toBe(false);
  expect(long(longRun(700, { look: LIMITS.picture + 1 })).say).toContain("stood still");
  expect(long(longRun(700, { last: false })).say).toBe("new turn 2 never came to the Inspector");
  expect(long(longRun(700).filter((m) => m.at !== 30000)).ok).toBe(null);
  // Two turns that come in one draw are both there; one too many, or a list that is gone at the end, is not right.
  expect(long(longRun(700).filter((m) => !(m.view === "inspector" && m.n === 3001))).ok).toBe(false);
  expect(long(longRun(700).filter((m) => !(m.view === "inspector" && m.n === 3001)).map((m) => (m.at === 100000 ? { ...m, at: 53000 } : m.at > 100000 && m.at < 9e6 ? { ...m, at: m.at - 47000 } : m))).ok).toBe(true);
  expect(long([...longRun(700), chat(200000, "turns", { n: 3003 })]).say).toBe("at the end the chat has 3003 turns, not 3002");
  expect(long([...longRun(700), insp(200000, "turns", { n: 3002, cover: true })]).say).toBe("at the end the inspector does not show its session");
});

const VIEWS = ["chat", "inspector", "pinned"];
const updateRun = (ms, { views = VIEWS, taken = true } = {}) => lines(
  ...views.flatMap((view) => [{ at: 4000, mark: "turns", view, mod: "old1", n: 300, calls: 0, done: true }, { at: 5000, mark: "turns", view, mod: "old1", n: 300, calls: 0, done: true, cover: false }]),
  ...["new1", "old2"].flatMap((mod, i) => { const t = 20000 * (i + 1); return [{ at: t, step: "swap", what: mod }, ...(taken ? VIEWS.flatMap((view) => [{ at: t + 100, mark: "init", view, mod }, { at: t + 500, mark: "init", view, mod }, { at: t + 500 + (view === "pinned" ? ms[mod] : 10), mark: "turns", view, mod, n: 300, done: true }]) : [])]; }), ...END);

test("update: the slowest pane counts, from its last reload; only updates to this version are judged", () => {
  expect(update(updateRun({ new1: 4000, old2: 14000 }))).toMatchObject({ ok: true, seen: 1, say: expect.stringContaining("no fault seen in 1 updates"), ms: { update: 4000 } });
  expect(update(updateRun({ new1: 4000, old2: 14000 }), "old")).toMatchObject({ ok: false, ms: { update: 14000 } });
  expect(update(updateRun({ new1: 14000, old2: 10 })).ok).toBe(false);
  // Reloads that go on and on: each opens fast, but from the update on it is long.
  expect(update(updateRun({ new1: 10, old2: 10 }).map((m) => (m.mod === "new1" ? { ...m, at: m.at + LIMITS.all } : m))).say).toContain("from the update on");
  expect(update([...updateRun({ new1: 10, old2: 10 }), { at: 30000, mark: "turns", view: "chat", mod: "new1", n: 300, cover: true }].sort((a, b) => a.at - b.at)).say).toContain("lost it again");
  // An update that the next one follows within seconds is not judged.
  const quick = updateRun({ new1: 10, old2: 10 }).filter((m) => m.mod !== "new1").map((m) => (m.what === "new1" ? { ...m, at: 38000 } : m));
  expect([update(quick).say, update(quick, "old").ok]).toEqual(["no update to a new copy", true]);
  // Work that Herdr stopped in the other version's copy is not this one's.
  const stop = (mod, at) => { const marks = [...updateRun({ new1: 10, old2: 10 }), { stopped: "interrupted", after: { mod, at } }]; return [update(marks).ok, update(marks, "old").ok]; };
  expect(stop("old2", 41000)).toEqual([true, false]);
  // Between the last word of one copy and the first of the next it is unclear whose it was.
  expect(stop("new1", 21000)).toEqual([null, null]);
  expect(update(updateRun({ new1: 10, old2: 10 }, { taken: false })).say).toContain("not taken up");
  expect(update(updateRun({ new1: 10, old2: 10 }, { views: ["chat"] })).ok).toBe(null);
});

test("update: what is written on the way is in every pane, once", () => {
  const run = (parts, { grow, mods = ["new1"] } = {}) => update(lines(
    ...VIEWS.flatMap((view) => [{ at: 4000, mark: "turns", view, mod: "old1", n: 300, calls: 0, done: true }, { at: 5000, mark: "turns", view, mod: "old1", n: 300, calls: 0, done: true, cover: false }]),
    ...mods.map((mod) => ({ at: 20000, step: "swap", what: mod })), ...VIEWS.flatMap((view) => [{ at: 20100, mark: "init", view, mod: "new1" }, { at: 22000, mark: "turns", view, mod: "new1", n: 300, calls: 0, done: true }]),
    ...[1, 2, 3].map((i) => ({ at: 20000 + 3000 * i, step: "add", what: `run.${i}` })),
    ...VIEWS.flatMap((view) => parts(view).map(([n, calls, done], i) => ({ at: 20500 + 3000 * (i + 1), mark: "turns", view, mod: "new1", n, calls, done }))), ...END), "new", { grow });
  expect(run(() => [[301, 0, true], [302, 0, true], [303, 0, true]])).toMatchObject({ ok: true, ms: { turn: 500 } });
  expect(run((v) => [[301, 0, true], [302, 0, true], ...(v === "pinned" ? [] : [[303, 0, true]])]).say).toBe("after the update to new1 run.3 never came to the pinned");
  expect(run(() => [[301, 0, true], [302, 0, true], [304, 0, true]]).say).toContain("has 304 turns, not 303");
  // The parts of one turn: its question, a call, its answer.
  expect(run(() => [[301, 0, false], [301, 1, false], [301, 1, true]], { grow: true }).ok).toBe(true);
  expect(run(() => [[301, 0, false], [301, 1, false], [301, 1, false]], { grow: true }).say).toContain("the last one running");
  expect(run(() => [[301, 0, false], [301, 0, false], [301, 0, true]], { grow: true }).ok).toBe(false);
});

test("a pane that showed its session and then goes empty for a time is not right, though it comes back", () => {
  const put = (marks, ...more) => [...marks, ...more].sort((a, b) => a.at - b.at);
  const gone = (say, from, ms) => [say(from, "turns", { n: null }), say(from + ms, "turns", { n: 300, cover: false })];
  for (const [say, view] of [[chat, "chat"], [insp, "inspector"]]) {
    expect(far(put(farRun(900), ...gone(say, 33000, LIMITS.away))).ok).toBe(true);
    expect(far(put(farRun(900), ...gone(say, 33000, 20000))).say).toBe(`the ${view} showed its session, and then not for 20.0 s`);
  }
  const back = (ms) => put(updateRun({ new1: 10, old2: 10 }), ...gone(chat, 22000, ms));
  expect(update(back(LIMITS.away)).ok).toBe(true);
  expect(update(back(15000)).say).toBe("after the update to new1 the chat showed its session, and then not for 15.0 s");
  // The other copy's time is not this one's.
  expect(update(back(15000), "old").ok).toBe(true);
  const l = (ms) => long(put(longRun(700), { ...chat(60000, "turns"), n: null }, chat(60000 + ms, "turns", { n: 3001 })));
  expect([l(LIMITS.away).ok, l(9000).say]).toEqual([true, "the chat did not show its session for 9.0 s"]);
});

test("work that stopped between two copies hides no fault that is clear", () => {
  const stop = { stopped: "interrupted", after: { mod: "new1", at: 21000 } };
  const run = updateRun({ new1: 10, old2: 10 });
  expect(update([...run, stop]).ok).toBe(null);
  expect(update([...run.filter((m) => !(m.mod === "new1" && m.view === "chat" && m.mark === "turns")), stop])).toMatchObject({ ok: false, say: "after the update to new1 the chat never showed its session" });
});

test("a draw that Herdr stopped is a fault of its own copy when its red bar stays, and is said when it does not", () => {
  const run = updateRun({ new1: 10, old2: 10 });
  const cut = (mod, ms = LIMITS.bar + 500) => [...run, { at: 30000, mark: "cut", view: "chat", mod, ms }];
  expect(update(cut("new1")).say).toBe("Herdr stopped a draw of the chat and showed a red bar for 1.5 s");
  expect([update(cut("old2")).ok, update(cut("old2"), "old").ok]).toEqual([true, false]);
  expect(update(cut("new1", LIMITS.bar))).toMatchObject({ ok: true, seen: 1, say: expect.stringContaining("; Herdr stopped a draw, a red bar for 1.0 s at the most") });
  expect(update(cut("old2", 100)).say).toBe(update(run).say);
  // The longest one counts, wherever it stands.
  expect(far([...farRun(900), chat(50000, "cut", { ms: 80 }), chat(51000, "cut", { ms: 300 })]).say).toContain("2 draws, a red bar for 0.3 s");
  expect(far([...farRun(900), chat(50000, "cut", { ms: 80 }), chat(51000, "cut", { ms: 3000 })]).ok).toBe(false);
  // Another fault is said as it is, so that it is still the same one in both versions.
  expect(far([...farRun(null), chat(50000, "cut", { ms: 80 })]).say).toBe("the Chat has its turns again after never");
});

test("an error in the log is the copy's that ran at its time", () => {
  const run = updateRun({ new1: 10, old2: 10 });
  const line = (at) => ({ stopped: `${new Date(at).toISOString().replace("Z", "123Z")} ERROR herdr_shell::engine::quickjs: error in virtual list item renderer: no key\n`, after: { mod: "old2", at: 41000 } });
  // The time in the line goes before the mark that stood over it.
  expect(update([...run, line(21000)])).toMatchObject({ ok: null, say: expect.stringContaining("between new1 and old2") });
  expect(update([...run, line(20300)])).toMatchObject({ ok: false, say: expect.stringMatching(/^an error in a pane's code: .*no key$/) });
  expect([update([...run, line(41000)]).ok, update([...run, line(41000)], "old").ok]).toEqual([true, false]);
});

test("a number is read as the pane writes it", () => {
  expect(lines({ at: 2, mark: "turns", n: "3,001" }, { at: 1, mark: "turns", n: null }, { at: 3, mark: "turns", n: "…" }).map((m) => m.n)).toEqual([null, 3001, Number.NaN]);
});

test("links: the link that was pressed opens, once, and the copied text is the text", () => {
  const want = { Chat: { link: LINK, text: COPIED } };
  const made = (opened, text) => lines({ at: 1, step: "press", what: "Chat", opened }, { at: 2, step: "mark", what: "Chat", text }, ...END);
  const run = (opened, text) => links(made(opened, text), want);
  expect(run([LINK], `${COPIED}\n`).ok).toBe(true);
  expect(run([], COPIED).say).toContain("opened nothing");
  expect(run([LINK, LINK], COPIED).ok).toBe(false);
  expect(run([LINK], COPIED.slice(1)).ok).toBe(false);
  // Another tab's link and text, when the one that was to be open is not.
  expect([run([THOUGHT.link], COPIED).ok, run([LINK], THOUGHT.text).ok]).toEqual([false, false]);
  expect(links(lines(...END), want).ok).toBe(null);
  // A place that was left out proves nothing about that place.
  expect(links(made([LINK], COPIED), { ...want, Thinking: THOUGHT })).toMatchObject({ ok: null, say: "not tried: link in Thinking, text in Thinking" });
});

test("beside the last release: a window that broke off alone is a fault, and places missed in both are not", () => {
  const [good, cut, bad] = [{ ok: true, say: "" }, { ok: null, cut: true, say: "no run" }, { ok: false, say: "opened nothing" }];
  expect([compared(cut, good).ok, compared(cut, cut).ok, compared(cut, good, { both: true }).ok]).toEqual([false, null, null]);
  expect([compared(bad, bad, { places: true }).ok, compared(bad, good, { places: true }).ok, compared(bad, bad).ok]).toEqual([null, false, false]);
});

test("the marks go into main.js as it is now, and a place that is gone is named", () => {
  const main = readFileSync(join(modDir, "main.js"), "utf8");
  expect(marked(main, "new1").match(/walk\(\{ mark: /g)).toHaveLength(4);
  expect(() => marked(main.replace("\nreleaseOlder(", "\nnoOlder("), "new1")).toThrow("releaseOlder(");
});

test("a red bar counts from the first draw that was stopped to the next one that ends", () => {
  const text = "\nreleaseOlder(0);\nclass Pane {\n  init(_p) {\n    const p = props() ?? _p ?? {};\n  }\n  render(cx) { return this.draw(cx); }\n}\nreturn new Pane();";
  const said = [];
  let now = 0;
  const pane = new Function("releaseOlder", "props", "Date", "console", marked(text, "new1"))(() => {}, () => null, { now: () => now }, { log: (l) => said.push(l) });
  pane.forgotten = true; // says no turns
  const at = (t, whole) => { now = t; pane.draw = () => { if (!whole) throw new Error("interrupted"); return t; }; try { return pane.render(null); } catch { return null; } };
  expect([at(100, true), at(200), at(300), at(5000), at(6200, true), at(6300, true), at(7000), at(7100, true)]).toEqual([100, null, null, null, 6200, 6300, null, 7100]);
  expect(marksOf(said.join("\n")).filter((m) => m.mark === "cut").map((m) => m.ms)).toEqual([100, 4800, 6000, 100]);
});

test("the made-up sessions have the turns they say, and the one with the link shows it", () => {
  const dir = mkdtempSync(join(tmpdir(), "walk-"));
  const s = refBuild(session(dir, "mid", 40));
  expect([s.turns.length, s.turns.every((t) => t.done), s.turns.some((t) => t.tools > 3)]).toEqual([40, true, true]);
  session(dir, "run", 3, 0, 4);
  let live = readFileSync(join(dir, "run.jsonl"), "utf8");
  const states = [];
  for (let i = 1; i <= 6; i++) { live += readFileSync(join(dir, `run.${i}`), "utf8"); writeFileSync(join(dir, "live.jsonl"), live); const t = refBuild(join(dir, "live.jsonl")).turns; states.push([t.length, t.at(-1).tools, t.at(-1).done]); }
  expect(states).toEqual([[4, 0, false], [4, 1, false], [4, 2, false], [4, 3, false], [4, 4, false], [4, 4, true]]);
  expect(JSON.stringify(refBuild(linkSession(dir)).turns)).toContain(LINK);
});

test("bad arguments are refused before anything starts", () => {
  const r = spawnSync("node", [join(import.meta.dir, "release-walk.js"), "--only", "nope"], { encoding: "utf8" });
  expect([r.status, r.stderr]).toEqual([2, expect.stringContaining("usage: node test/release-walk.js")]);
});
