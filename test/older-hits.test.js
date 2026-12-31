// bun test: a search of a session the pane holds by its end lists its matches in turns the pane does
// not hold, and a step to one brings that turn alone (mods/agent-threads/olderhits.js). Before, the
// list had the matches of the turns held only, and a step loaded every turn from the match on. The
// real session server answers, on a fake machine (test/endwin-harness.js). Made-up sessions only.
import { afterEach, expect, test } from "bun:test";
import { draw, fakeMachine, H, setup } from "./render-harness.js";
import { claudeOn, cleanup, endServer, idle, older, paneOn, secondPane, session, sleep, waitFor } from "./endwin-harness.js";
import { dropApart, droppedOf } from "../mods/agent-threads/budget.js";
import { apartOf } from "../mods/agent-threads/core/held.js";
import { passedBy, reach, winOf } from "../mods/agent-threads/endwin.js";
import { hitsHeld } from "../mods/agent-threads/olderhits.js";
import { newPin } from "../mods/agent-threads/pins.js";

setup();
afterEach(cleanup);

async function searched(n, at, { st = {}, q = "quokka", height = 700, prompt = (k) => `prompt ${k}`, quiet = [], before = null } = {}) {
  const m = fakeMachine("m1");
  const file = claudeOn(m, session(n, { prompt, reply: (k) => (quiet.includes(k) ? " " : at.includes(k) ? `reply ${k} with a quokka` : `reply ${k}`) }));
  endServer("m1", st);
  const { v, cx } = await paneOn("m1/t4");
  const w = { m, st, v, cx, s: v.current(), file };
  Object.assign(v, { width: 600, paneW: 628, rootH: height });
  await before?.(w);
  if (q) { v.setQuery(q, cx); await settle(w); }
  return w;
}
// Draws and checks until nothing more is asked for.
async function settle({ v, cx, s }) {
  let same = 0;
  for (let i = 0, was = ""; i < 400 && same < 4; i++) {
    draw(v, cx);
    cx.flush(0);
    v.olderCheck(cx);
    await sleep(10);
    await waitFor(() => idle(v, s) && !winOf(s).pinOut, 5000);
    const now = `${droppedOf(s)} ${apartOf(s.turns)?.size ?? 0} ${v.sel} ${v.filterCount()} ${v.olderNow()}`;
    same = now === was ? same + 1 : 0;
    was = now;
  }
}
// The list as it reads: each turn by its number in the session, and each line between them.
const list = ({ v }) => v.allRows().map((r) => (r.kind === "turn" || r.kind === "head" ? `#${v.no(r.turn)}` : r.kind === "hidden" ? r.n : r.kind === "note" ? r.text : null)).filter((x) => x != null);
const held = ({ s }) => [s.turns.length, apartOf(s.turns)?.size ?? 0];
const at = ({ v }) => { const t = v.findTurn(v.sel); return t && t.n + droppedOf(v.current()); };
const asked = (st) => st.reqs.filter((r) => r.op === "turn" && !(r.at > 0)).map((r) => r.n);
// A pin as if made while its turn was held: its id has the time and prompt of the session's line.
const START = Date.UTC(2026, 10, 1, 9, 0, 0);
const pinOn = (n) => { const t = { n, ts: START + 2 * n * 1000, prompt: `prompt ${n}`, after: [], sender: { kind: "you" } }; return { ...newPin([t], t, 1), seen: { len: 1e6, fu: 0 } }; };
function setPins(views, s, pins) {
  for (const v of views) { v.pinStore.sessions[v.sessionKey(s)] = { at: 1, pins }; v.pinVer = (v.pinVer ?? 0) + 1; }
}
const step = async (w, name = "olderMatch") => { w.v.action(name, w.cx); await settle(w); };

test("a search lists its matches in turns the pane does not hold, each under its number", async () => {
  const w = await searched(3000, [40, 900, 2980]);
  expect(list(w)).toEqual([39, "#40", 859, "#900", 2079, "#2980", 20]);
  expect(held(w)).toEqual([50, 2]);
  expect(older(w.st)).toEqual([]);
  expect(asked(w.st)).toEqual([900, 40]);
  expect(w.v.filterCount()).toBe("1 of 3 · newest first");
}, 60000);

test("a step to an older match shows that turn, and no turn between is loaded", async () => {
  const w = await searched(3000, [40, 900, 2980]);
  expect(at(w)).toBe(2980);
  await step(w);
  expect([at(w), w.v.filterCount(), w.v.follow]).toEqual([900, "2 of 3 · newest first", false]);
  await step(w);
  expect([at(w), w.v.filterCount()]).toEqual([40, "3 of 3 · first mention"]);
  await step(w);
  expect(at(w)).toBe(40);
  await step(w, "newerMatch");
  expect(at(w)).toBe(900);
  expect(held(w)).toEqual([50, 2]);
  expect(older(w.st)).toEqual([]);
}, 60000);

test("an older match with no turn running is drawn as a finished turn", async () => {
  const w = await searched(300, [100, 101]);
  expect(w.v.allRows().filter((r) => r.kind !== "hidden").map((r) => [r.kind, Boolean(r.live)])).toEqual([["turn", false], ["turn", false]]);
}, 60000);

test("with many matches the newest come first, and more as the reader steps to the oldest listed", async () => {
  const every = Array.from({ length: 60 }, (_, i) => 10 * (i + 1));
  const w = await searched(700, [...every, 690]);
  expect(held(w)).toEqual([50, 20]);
  // The line says that older turns are still to come, and no count of them stands above the list.
  expect(list(w).slice(0, 2)).toEqual(["Showing the newest 50 of 700 turns. Older turns load as you scroll up", "#410"]);
  expect(w.v.filterCount()).toBe("1 of 61 · newest first");
  const seen = [at(w)];
  for (let i = 0; i < 60; i++) { await step(w); seen.push(at(w)); }
  expect(seen).toEqual([690, ...every.toReversed()]);
  expect(w.v.filterCount()).toBe("61 of 61 · first mention");
  expect(held(w)).toEqual([50, 60]);
  expect(asked(w.st)).toEqual(every.toReversed());
  expect(older(w.st)).toEqual([]);
}, 120000);

// A search whose first older match is held back on its way; go() lets it come.
async function heldBack({ at: hits = [40, 90, 380], q = "quokka", plain = false, ...more } = {}) {
  const w = await searched(400, hits, { ...more, q: "" });
  const { v, cx } = w;
  const real = H.rpcHook;
  H.rpcHook = async (on, req) => { const r = await real(on, req); if (plain && req.op === "search") for (const m of r.ok?.matches ?? []) delete m.hidden; if (req.op === "turn" && !w.go) await new Promise((done) => { w.go = done; }); return r; };
  v.setQuery(q, cx);
  expect(await waitFor(() => { draw(v, cx); cx.flush(0); v.olderCheck(cx); return Boolean(w.go); })).toBe(true);
  expect([at(w), held(w)[1]]).toEqual([380, 0]);
  v.action("olderMatch", cx);
  expect(at(w)).toBe(380);
  return w;
}
test("a step to a match that is still on its way goes there once it is here", async () => {
  const w = await heldBack();
  w.go();
  await settle(w);
  expect([at(w), w.v.filterCount()]).toEqual([90, "2 of 3 · newest first"]);
}, 60000);

test("a reader who moved on meanwhile is not taken there", async () => {
  const w = await heldBack();
  w.v.action("latest", w.cx);
  const was = w.v.sel;
  w.go();
  await settle(w);
  expect(w.v.sel).toBe(was);
  expect(held(w)).toEqual([50, 2]);
}, 60000);

test("the search closed: its turns go, and a reader on one of them is shown it among its neighbours", async () => {
  const w = await searched(400, [40, 300, 380]);
  await step(w);
  expect(at(w)).toBe(300);
  w.v.setQuery("", w.cx);
  await settle(w);
  expect(at(w)).toBe(300);
  expect(apartOf(w.s.turns)).toBe(null);
  expect(w.v.turnKeys(w.v.allRows())).toContain(w.v.sel);
  expect(droppedOf(w.s)).toBeLessThan(300);
  expect(droppedOf(w.s)).toBeGreaterThan(0);
}, 60000);

test("other words let go of the turns of the ones before", async () => {
  const w = await searched(400, [40, 300]);
  expect([...apartOf(w.s.turns).keys()].map((n) => n + droppedOf(w.s))).toEqual([40, 300]);
  w.v.setQuery("reply 77", w.cx);
  await settle(w);
  expect([...apartOf(w.s.turns).keys()].map((n) => n + droppedOf(w.s))).toEqual([77]);
}, 60000);

test("a hidden agent message that matches is not brought, and is once agent messages are shown", async () => {
  // 100 and 200 are agent messages: 100 has a reply of its own, so the list shows it as it is.
  const w = await searched(400, [], { q: "deploy", prompt: (k) => ({ 40: "deploy", 100: '<hc from="qa">deploy</hc>', 200: '<hc from="qa">deploy</hc>', 380: "deploy" })[k] ?? `step ${k}`, quiet: [200] });
  const shown = () => list(w).filter((x) => /^#/.test(x));
  expect(shown()).toEqual(["#40", "#100", "#380"]);
  expect(w.v.filterCount()).toBe("1 of 3 · newest first · 1 hidden");
  expect(asked(w.st)).not.toContain(200);
  w.v.prefs = { ...w.v.prefs, agentTurns: true };
  await settle(w);
  expect(shown()).toEqual(["#40", "#100", "#200", "#380"]);
  expect(w.v.filterCount()).toBe("1 of 4 · newest first");
}, 60000);

test("a server that does not say which matches are hidden: a step passes over one the list does not show", async () => {
  const w = await searched(400, [], { q: "deploy", prompt: (k) => ({ 40: "deploy", 200: '<hc from="qa">deploy</hc>', 380: "deploy" })[k] ?? `step ${k}`, quiet: [200], before: () => {
    const real = H.rpcHook;
    H.rpcHook = async (on, req) => { const r = await real(on, req); if (req.op === "search") for (const m of r.ok?.matches ?? []) delete m.hidden; return r; };
  } });
  // Every match comes at once here, so the ones asked for by the step alone are held back.
  expect(at(w)).toBe(380);
  await step(w);
  expect(at(w)).toBe(40);
  expect(w.v.filterCount()).toBe("2 of 2 · first mention · 1 hidden");
  cleanup();
  const x = await heldBack({ at: [40, 380], quiet: [200], q: "deploy", prompt: (k) => ({ 40: "deploy", 200: '<hc from="qa">deploy</hc>', 380: "deploy" })[k] ?? `step ${k}`, plain: true });
  x.go();
  await settle(x);
  expect(at(x)).toBe(40);
}, 60000);

test("a step to a match among the oldest turns held loads no page before them", async () => {
  const w = await searched(400, [40, 352, 380]);
  await step(w);
  expect(at(w)).toBe(352);
  expect(older(w.st)).toEqual([]);
  expect(held(w)).toEqual([50, 1]);
}, 60000);

test("p on an older match pins it and marks its row, and p again takes the pin off", async () => {
  const w = await searched(400, [40, 90, 380]);
  const { v, cx } = w;
  v.pinColClosed = true;
  await step(w);
  expect(at(w)).toBe(90);
  v.togglePin(v.sel, cx);
  await settle(w);
  expect(v.pinnedAll().map((p) => [p.pin.n, p.key, p.state])).toEqual([[90, v.sel, "quiet"]]);
  // Its number key goes to it in the list.
  await step(w, "newerMatch");
  expect(v.goPin(0, cx)).toBe(true);
  await settle(w);
  expect(at(w)).toBe(90);
  v.togglePin(v.sel, cx);
  await settle(w);
  expect(v.pinnedAll()).toEqual([]);
  expect(v.pinStore.sessions[v.sessionKey(w.s)].pins).toEqual([]);
  // With the search closed the pin is as any pin from before the turns held.
  v.togglePin(v.sel, cx);
  expect(v.pinnedAll().length).toBe(1);
}, 60000);

test("a match whose turn a read brings a change to, while it is on its way, is asked for again", async () => {
  const w = await heldBack();
  passedBy(w.s, 90);
  w.go();
  await settle(w);
  expect(asked(w.st)).toEqual([90, 90, 40]);
  expect(at(w)).toBe(90);
}, 60000);

test("a match whose request fails is asked for again after a pause, and the ones after it come then", async () => {
  let fails = 2;
  let tries = 0;
  const w = await searched(400, [40, 90, 380], { before: ({ v }) => {
    v.olderWait = [400, 400, 400];
    const real = H.rpcHook;
    H.rpcHook = async (on, req) => { if (req.op === "turn") tries++; if (req.op === "turn" && fails > 0) { fails--; return { id: req.id, v: 1, error: { code: "internal", message: "a made-up failure" } }; } return real(on, req); };
  } });
  // Not before the pause is over, however often the pane draws.
  expect([fails, tries]).toEqual([1, 1]);
  await sleep(420);
  await settle(w);
  await sleep(420);
  await settle(w);
  expect(list(w).filter((x) => typeof x === "string")).toEqual(["#40", "#90", "#380"]);
  expect([fails, tries]).toEqual([0, 4]);
}, 60000);

test("a match held already is listed only once every newer one is", async () => {
  const w = await searched(400, [40, 90, 380], { q: "" });
  const side = await secondPane("m1/t4", "pinned");
  setPins([w.v, side.v], w.s, [pinOn(40)]);
  side.v.olderCheck(side.cx);
  expect(await waitFor(() => held(w)[1] === 1)).toBe(true);
  let go;
  const real = H.rpcHook;
  H.rpcHook = async (on, req) => { const r = await real(on, req); if (req.op === "turn" && !go) await new Promise((done) => { go = done; }); return r; };
  w.v.setQuery("quokka", w.cx);
  expect(await waitFor(() => { draw(w.v, w.cx); w.cx.flush(0); w.v.olderCheck(w.cx); return Boolean(go); })).toBe(true);
  expect(list(w).filter((x) => /^#/.test(x))).toEqual(["#380"]);
  expect(w.v.filterCount()).toBe("1 of 3 · newest first");
  go();
  await settle(w);
  expect(list(w).filter((x) => /^#/.test(x))).toEqual(["#40", "#90", "#380"]);
  expect(asked(w.st).filter(Boolean)).toEqual([90]);
}, 60000);

test("a match that does not fit the window's budget is asked for once, and the count stays whole", async () => {
  const w = await searched(400, [40, 90, 380], { prompt: (k) => (k === 90 ? `prompt 90 ${"x".repeat(1000)}` : `prompt ${k}`), before: ({ v }) => {
    // As a window full to its budget does: the turns beside the run go first.
    const real = v.pullGuard.bind(v);
    v.pullGuard = (s, io) => { if (apartOf(s.turns)?.has(90 - droppedOf(s))) dropApart(s); return real(s, io); };
  } });
  expect(asked(w.st)).toEqual([90]);
  expect(held(w)).toEqual([50, 0]);
  await settle(w);
  expect(asked(w.st)).toEqual([90]);
  expect(w.v.filterCount()).toBe("1 of 3 · newest first");
}, 60000);

test("a Pinned pane beside the search: the pins and the matches are held together, and each goes when it is not wanted", async () => {
  const w = await searched(400, [40, 90, 380], { q: "" });
  const side = await secondPane("m1/t4", "pinned");
  const pins = (list) => setPins([w.v, side.v], w.s, list);
  const both = async () => { for (let i = 0; i < 25; i++) { side.v.olderCheck(side.cx); await sleep(10); await settle(w); if (!side.v.olderNow()) break; } };
  const apart = () => [...(apartOf(w.s.turns)?.keys() ?? [])].map((n) => n + droppedOf(w.s));
  pins([pinOn(90), pinOn(200)]);
  await both();
  expect(apart()).toEqual([90, 200]);
  w.v.setQuery("quokka", w.cx);
  await both();
  expect(apart()).toEqual([40, 90, 200]);
  // The pinned turn with no match is not in the search's list.
  expect(list(w).filter((x) => typeof x === "string")).toEqual(["#40", "#90", "#380"]);
  expect(side.v.pinnedAll().map((p) => p.turn?.prompt)).toEqual(["prompt 90", "prompt 200"]);
  pins([]);
  await both();
  expect(apart()).toEqual([40, 90]);
  pins([pinOn(90)]);
  await both();
  w.v.setQuery("", w.cx);
  await both();
  expect(apart()).toEqual([90]);
}, 60000);

test("the Inspector beside the Chat goes along to an older match, and stays on it when the search is closed", async () => {
  const w = await searched(400, [40, 90, 380], { q: "" });
  const side = await secondPane("m1/t4", "trajectory");
  w.v.trajPaneOpen = () => ({ pane: "p-traj" });
  Object.assign(side.v, { width: 600, paneW: 628, rootH: 700 });
  const both = async () => { for (let i = 0; i < 12; i++) { await settle(w); w.v.syncSel(); side.v.syncSel(); draw(side.v, side.cx); side.cx.flush(0); side.v.olderCheck(side.cx); await sleep(10); } };
  const row = () => side.v.ledgerRows().find((r) => r.key === side.v.tsel);
  w.v.setQuery("quokka", w.cx);
  await both();
  await step(w);
  await both();
  expect(at(w)).toBe(90);
  // Its turn is held for the search, and the Inspector has the row the server gives for it.
  expect(side.v.tsel).toBe("old:0:90");
  expect(row()).toBeTruthy();
  w.v.setQuery("", w.cx);
  await both();
  expect(at(w)).toBe(90);
  expect(side.v.tsel).toBe(w.v.sel);
  expect(row()).toBeTruthy();
}, 60000);

test("a server that is lost and comes back leaves the older matches listed, and the reader at one", async () => {
  const w = await searched(400, [40, 90, 380]);
  await step(w);
  await step(w);
  expect(at(w)).toBe(40);
  const real = H.rpcHook;
  H.rpcHook = async () => { throw new Error("lost"); };
  // What the search has is let go of when it cannot be brought up to date (search.js fetch).
  for (const e of w.v.srvSearch.byKey.values()) Object.assign(e, { stamp: "older", at: Number.NEGATIVE_INFINITY });
  w.v.askSearch(w.cx);
  await settle(w);
  expect(w.v.searchView(w.s, "quokka")).toBe(null);
  expect([at(w), list(w).filter((x) => String(x).startsWith("#"))]).toEqual([40, ["#40", "#90", "#380"]]);
  expect(w.v.filterCount()).toBe("3 of 3 · first mention");
  H.rpcHook = real;
  w.v.askSearch(w.cx);
  await settle(w);
  expect([at(w), w.v.filterCount()]).toEqual([40, "3 of 3 · first mention"]);
  // Other words have nothing of it.
  w.v.setQuery("reply 39", w.cx);
  await settle(w);
  expect(list(w).filter((x) => String(x).startsWith("#"))).not.toContain("#40");
}, 60000);

test("a match that comes with another pane's page while the step waits for it is gone to", async () => {
  const w = await heldBack({ at: [40, 340, 380] });
  const other = await secondPane("m1/t4");
  // The other Chat's reader goes to turn 330: the page before has turn 340.
  other.v.sel = "0:1";
  expect(reach(w.s, 330, null, other.v)).toBe(true);
  expect(await waitFor(() => { draw(other.v, other.cx); other.cx.flush(0); other.v.olderCheck(other.cx); return droppedOf(w.s) < 330; })).toBe(true);
  w.go();
  await settle(w);
  expect(at(w)).toBe(340);
}, 60000);

test("the Trajectory opened in the Chat's place from an older match is on that turn, and the Chat comes back to it", async () => {
  const w = await searched(400, [40, 90, 380]);
  await step(w);
  w.v.enterTraj();
  expect(w.v.tsel).toBe("old:0:90");
  await settle(w);
  expect(w.v.no(w.v.findTurn(w.v.turnOfRow(w.v.tsel)))).toBe("90");
  w.v.leaveTraj();
  await settle(w);
  expect([at(w), w.v.follow]).toEqual([90, false]);
  // Left before that turn is there: the Chat loads back to it all the same.
  cleanup();
  const x = await searched(400, [40, 90, 380]);
  await step(x);
  x.v.enterTraj();
  x.v.leaveTraj();
  await settle(x);
  expect([at(x), x.v.follow]).toEqual([90, false]);
}, 60000);

test("a Chat with no turn selected, back from the Trajectory on a turn it does not hold, has none selected until that turn has come", async () => {
  const w = await searched(400, [], { q: "" });
  w.v.enterTraj();
  // Its own turn went meanwhile, and no row has it.
  Object.assign(w.v, { tsel: "old:0:90", sel: null, follow: false, toBottom: false });
  w.v.leaveTraj();
  expect([w.v.sel, w.v.follow, droppedOf(w.s)]).toEqual([null, false, 350]);
  await settle(w);
  expect([at(w), w.v.follow, droppedOf(w.s) < 90]).toEqual([90, false, true]);
}, 60000);

test("with no room for the turns back to an older match, a reader who leaves the search is at the oldest turn held", async () => {
  // Closed from the Chat, and with the Trajectory opened in its place and left again.
  for (const leave of [(w) => w.v.setQuery("", w.cx), (w) => { w.v.enterTraj(); w.v.leaveTraj(); }]) {
    const w = await searched(400, [40, 90, 380]);
    await step(w);
    expect(at(w)).toBe(90);
    const opts = w.v.endOpts.bind(w.v);
    w.v.endOpts = (s) => ({ ...opts(s), room: false });
    leave(w);
    await settle(w);
    expect([droppedOf(w.s), at(w), w.v.follow]).toEqual([350, 351, false]);
    cleanup();
  }
}, 60000);

test("a search with no match among the older turns does not say that more load as the reader scrolls", async () => {
  const w = await searched(400, [380]);
  expect(list(w)).toEqual([29, "#380", 20]);
  expect(w.v.filterCount()).toBe("1 of 1 · only mention");
}, 60000);

test("the matches listed are walked once for a change of them, not at every row", async () => {
  const w = await searched(400, [40, 90, 380]);
  const v = w.v.hitView(w.s);
  const first = hitsHeld(w.s, v);
  expect(first.map((t) => t.n + droppedOf(w.s))).toEqual([40, 90]);
  expect(hitsHeld(w.s, w.v.hitView(w.s))).toBe(first);
  // One of them goes: the list ends at the newest gap.
  dropApart(w.s, (t) => t.n + droppedOf(w.s) === 90);
  expect(hitsHeld(w.s, v)).toEqual([]);
  await settle(w);
  expect(hitsHeld(w.s, w.v.hitView(w.s)).map((t) => t.n + droppedOf(w.s))).toEqual([40, 90]);
}, 60000);
