// bun test: what the Inspector's reader chose, over an update of the mod (placeside.js): the row, where the list
// was scrolled, the filters, the detail, and whether it follows. With the Chat beside it: neither takes the other
// off its place. How an update replaces the panes: test/place-harness.js.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { draw, fixture, setup, H } from "./render-harness.js";
import { session } from "./endwin-harness.js";
import { sleep } from "./local-harness.js";
import { build, chat, choose, cleanup, endwin, go, held, open, place, stop, turnAt, until, world } from "./place-harness.js";
import { LEDGER_ROW } from "../mods/agent-threads/ledger.js";
import { TEST_LIMIT_MS } from "./limits.js";

setDefaultTimeout(TEST_LIMIT_MS);
setup();
afterEach(cleanup);

const VIEW = 20 * LEDGER_ROW;
// Its list is never laid out: the harness lays out every row at once, so also the end, where it follows again.
function side(Build, props = {}) {
  const p = chat(Build, "t4", { view: "trajectory", ...props });
  const { render } = p.v;
  p.v.render = function (cx) { H.listWindow = () => null; try { return render.call(this, cx); } finally { H.listWindow = null; } };
  Object.assign(p.v, { tlistH: VIEW, rootH: 900 });
  return p;
}
const listed = (p) => p.v.current()?.loaded && !p.v.current().endTail && p.v.ledgerShown && !p.v.ledgerShown.partial && !p.v.ledgerJob && p.v.ledgerShown.shown.length > 0;
async function openSide(Build, props) { const p = side(Build, props); expect(await until(() => listed(p))).toBe(true); return p; }
const rows = (p) => p.v.ledgerShown.shown;
// The row a key names, whichever way this pane names it: its turn's number in the session, and its step.
const named = (p, key) => {
  const r = rows(p).find((x) => x.key === key);
  return r ? `${Number(String(r.turn ? p.v.no(r.turn) : r.no ?? r.n).replace(/,/g, ""))}${r.kind === "trh" ? "" : ` ${r.lk ?? r.kind} ${key.split(":").slice(3).join(":")}`}` : null;
};
const seen = (p) => ({ row: named(p, p.v.tsel), follow: p.v.tfollow !== false });
// Its reader picked the row at index i.
const pick = (p, i) => { p.v.ledgerClick(rows(p)[i].key); return named(p, p.v.tsel); };
// The list as a layout with the row at index i at its top leaves it, after a scroll of the reader's.
const scroll = (p, i) => { p.v.trajMoved(); Object.assign(p.v, { ttop: rows(p)[i].key, tend: false, tscrollTo: null }); };
// The rows the list was asked to bring to its middle.
const asks = (p) => { const list = []; const { tAsk } = p.v; p.v.tAsk = function (j, how) { list.push(named(p, rows(p)[j]?.key)); return tAsk.call(this, j, how); }; return list; };
const both = () => {
  H.state.panes.push({ pane: "p1", tab: "A", terminal: null, mod: "agent-threads" });
  H.state.shared["threads.trajByTerminal"] = { t4: { pane: "p1" } };
};

test("a step picked in the Inspector, its filter and its open detail are there again after an update", async () => {
  world(fixture("--extra", "12"));
  const was = await openSide(await build());
  was.v.tfilter = { ...was.v.tfilter, input: false };
  await until(() => listed(was), 2000);
  const row = pick(was, rows(was).findIndex((r) => r.kind !== "trh" && r.kind !== "sess"));
  was.v.tdetail = true;
  const filter = { ...was.v.tfilter };
  const now = await openSide(await build());
  expect(await until(() => seen(now).row === row)).toBe(true);
  expect([seen(now), now.v.tdetail, now.v.tfilter]).toEqual([{ row, follow: false }, true, filter]);
});

test("a list scrolled away from its row comes back to the same rows", async () => {
  world(session(60));
  const was = await openSide(await build());
  const row = pick(was, 100);
  scroll(was, 30);
  const mid = named(was, rows(was)[40].key);
  const now = side(await build());
  const list = asks(now);
  expect(await until(() => listed(now) && list.includes(mid))).toBe(true);
  expect([seen(now).row, now.v.tmoved]).toEqual([row, true]);
});

test("an Inspector at the newest turn follows on, also with a turn that came meanwhile", async () => {
  world(session(20));
  const was = await openSide(await build());
  expect(seen(was)).toEqual({ row: "20", follow: true });
  const now = await openSide(await build());
  await until(() => false, 300);
  expect([seen(now), now.v.dockSaw]).toEqual([{ row: "20", follow: true }, null]);
});

test("a row of a turn that no pane holds is found again among the server's rows", async () => {
  world(session(180));
  const was = await openSide(await build());
  const i = rows(was).findIndex((r) => r.key.startsWith("old:") && r.kind !== "trh" && named(was, r.key).startsWith("40 "));
  expect(i).toBeGreaterThan(0);
  const row = named(was, rows(was)[i].key);
  was.v.tsel = rows(was)[i].key;
  was.v.trajMoved();
  const now = side(await build());
  expect(await until(() => listed(now) && seen(now).row === row)).toBe(true);
  expect(seen(now)).toEqual({ row, follow: false });
  // And the turn is loaded back, for its detail.
  expect(await until(() => now.v.tsel.startsWith("tr:"))).toBe(true);
  expect(seen(now).row).toBe(row);
});

test("the wheel over the list while the turn of its row loads back sends the Chat nowhere", async () => {
  world(session(180));
  const was = await openSide(await build());
  was.v.tsel = rows(was).find((r) => r.key.startsWith("old:0:40:")).key;
  was.v.trajMoved();
  const now = side(held(await build()));
  expect(await until(() => now.v.tsel?.startsWith("old:0:40:"))).toBe(true);
  now.v.trajMoved();
  await until(() => false, 200);
  // Loaded back for the Chat, say: the wheel ended the Inspector's own reach.
  const s = now.v.current();
  endwin.reach(s, 40);
  go();
  expect(await until(() => now.v.tsel.startsWith("tr:"))).toBe(true);
  await until(() => false, 300);
  expect(H.state.shared["threads.turnSel"]?.t4?.by === now.v.selId).toBe(false);
});

test("from a server that lists no rows, the row is gone to once its turn is loaded back", async () => {
  world(session(180));
  const was = await openSide(await build());
  const i = rows(was).findIndex((r) => r.key.startsWith("old:") && r.kind !== "trh" && named(was, r.key).startsWith("100 "));
  const row = named(was, rows(was)[i].key);
  was.v.tsel = rows(was)[i].key;
  was.v.trajMoved();
  const Build = await build();
  Build.prototype.fedBy = () => false;
  // Its Chat holds the session by its end.
  await open(Build);
  const now = side(Build);
  // Not before: the list has no such row, and drops what it is asked to show.
  let early = false;
  expect(await until(() => { early ||= Boolean(now.v.tsel?.startsWith("old:")); return listed(now) && seen(now).row === row; })).toBe(true);
  expect(early).toBe(false);
});

test.each([["the window has no room for it", (_p, s) => endwin.unreach(s)], ["it does not come within half a minute", (p) => { p.v.viewFrom -= 30000; }]])("from such a server, and %s: the Inspector stays at the newest turn and asks no more", async (_name, ends) => {
  world(session(180));
  const was = await openSide(await build());
  was.v.tsel = rows(was).find((r) => r.key.startsWith("old:0:40:")).key;
  was.v.trajMoved();
  const Build = held(await build());
  Build.prototype.fedBy = () => false;
  await open(Build);
  const now = side(Build);
  expect(await until(() => now.v.viewAsked)).toBe(true);
  const s = now.v.current();
  expect([endwin.winOf(s).floor, Boolean(now.v.dockSaw)]).toEqual([40, true]);
  ends(now, s);
  expect(await until(() => !now.v.dockSaw)).toBe(true);
  await until(() => false, 300);
  expect([endwin.winOf(s).floor, now.v.tfollow !== false, now.v.tsel?.startsWith("old:") ?? false]).toEqual([0, true, false]);
});

test("a row is not dropped while it is not known yet what the server can do", async () => {
  world(session(180));
  const was = await openSide(await build());
  const { key } = rows(was).find((r) => r.key.startsWith("old:0:40:"));
  was.v.tsel = key;
  was.v.trajMoved();
  const Build = await build();
  const { fedBy, endOpts } = Build.prototype;
  let known = false;
  Object.assign(Build.prototype, {
    fedBy(s) { return known && fedBy.call(this, s); },
    endOpts(s) { return { ...endOpts.call(this, s), ...(known ? {} : { caps: null }) }; },
  });
  await open(Build);
  const now = side(Build);
  expect(await until(() => now.v.current()?.loaded && !now.v.current().endTail)).toBe(true);
  await until(() => false, 300);
  expect([Boolean(now.v.dockSaw), now.v.tsel?.startsWith("old:") ?? false]).toEqual([true, false]);
  known = true;
  expect(await until(() => now.v.tsel === key || now.v.tsel?.startsWith("tr:"))).toBe(true);
});

test("an Inspector along the bottom, which a move opened long ago, takes its place too", async () => {
  world(session(60));
  const props = { dock: "bottom", move: "m1" };
  const was = await openSide(await build(), props);
  const row = pick(was, 50);
  const now = await openSide(await build(), props);
  expect(await until(() => seen(now).row === row)).toBe(true);
});

test("a row picked by a reader whose list still follows stays picked, until a new turn comes", async () => {
  world(session(60));
  const was = await openSide(await build());
  const row = pick(was, 50);
  was.v.tfollow = true;
  const now = await openSide(await build());
  await until(() => false, 300);
  expect(seen(now)).toEqual({ row, follow: true });
});

test("a session before the current one that was never read whole does not keep the place from being kept", async () => {
  world(session(60));
  const was = await openSide(await build());
  pick(was, 50);
  const s = was.v.current();
  const { row } = was.v.sideView(Date.now());
  expect(row.id).toBe(s.id);
  was.v.sessions = [{ id: "half", loaded: false, turns: [] }, s];
  was.v.tsel = was.v.tsel.replace(/(^|:)0:/, "$11:");
  expect(was.v.sideView(Date.now()).row).toEqual(row);
  was.v.sessions = [s];
});

test("the detail closed while its place is on its way stays closed over one more update", async () => {
  world(session(60));
  const was = await openSide(await build());
  const row = pick(was, 50);
  was.v.tdetail = true;
  const Build = await build();
  const first = side(Build);
  expect(first.v.tdetail).toBe(true);
  first.v.tdetail = false;
  const now = await openSide(await build());
  expect(await until(() => seen(now).row === row)).toBe(true);
  expect(now.v.tdetail).toBe(false);
});

test.each([["copies of the same module", false], ["another update", true]])("replaced while it opens by %s, the row is still the reader's", async (_name, anew) => {
  world(session(60));
  const was = await openSide(await build());
  const row = pick(was, 50);
  let Build = await build();
  const first = side(Build);
  expect(first.v.current()?.loaded ?? false).toBe(false);
  if (anew) Build = await build(); else stop();
  const now = await openSide(Build);
  expect(await until(() => seen(now).row === row)).toBe(true);
});

test("a pick while it waits is the reader's newer word", async () => {
  world(session(60));
  const was = await openSide(await build());
  pick(was, 50);
  const now = side(await build());
  expect(now.v.dockSaw?.over).toBe(true);
  now.v.trajMoved();
  // The ninth turn of the 50 held, of 60.
  now.v.tsel = "0:9";
  expect(await until(() => listed(now) && !now.v.dockSaw)).toBe(true);
  expect(seen(now).row).toBe("19");
});

test("a turn picked in the Chat while it waits goes over it", async () => {
  world(session(60));
  both();
  const was = await openSide(await build());
  pick(was, 50);
  const Build = await build();
  const now = side(Build);
  expect(now.v.dockSaw?.over).toBe(true);
  await sleep(5);
  H.state.shared["threads.turnSel"] = { t4: { key: "0:20", id: null, by: "another", at: Date.now(), pane: "chat" } };
  expect(await until(() => listed(now) && !now.v.dockSaw)).toBe(true);
  expect(seen(now)).toEqual({ row: "60", follow: true });
});

// The list of the next pane gets only what cut says of its rows, until it is let go.
function cutList(Build, cut) {
  const { ledgerList } = Build.prototype;
  const on = { cut, draws: 0, partial: true };
  Build.prototype.ledgerList = function (t, all, i, ...rest) {
    if (!on.cut) return ledgerList.call(this, t, all, i, ...rest);
    on.draws++;
    const was = this.ledgerShown, part = on.cut(all);
    this.ledgerShown = { ...was, shown: part, partial: on.partial };
    try { return ledgerList.call(this, t, part, part.length - 1, ...rest); } finally { this.ledgerShown = was; }
  };
  return on;
}
test.each([["no rows yet", () => []], ["only its newest rows yet", (all) => all.slice(-20)]])("a list with %s when the place is taken goes to the same rows once it has them", async (_name, cut) => {
  world(session(60));
  const was = await openSide(await build());
  const row = pick(was, 100);
  scroll(was, 30);
  const mid = named(was, rows(was)[40].key);
  const Build = await build();
  const on = cutList(Build, cut);
  const now = side(Build);
  expect(await until(() => now.v.viewWent && on.draws > 3)).toBe(true);
  const list = asks(now);
  on.cut = null;
  expect(await until(() => list.length > 0)).toBe(true);
  await until(() => false, 200);
  expect([seen(now).row, new Set(list)]).toEqual([row, new Set([mid])]);
});

test("a whole list with the picked row but not the one that was in its middle goes to the picked row", async () => {
  world(session(60));
  const was = await openSide(await build());
  const row = pick(was, 100);
  scroll(was, 30);
  const { turn } = rows(was)[40];
  const mid = named(was, rows(was)[40].key);
  const Build = await build();
  const on = cutList(Build, () => []);
  const now = side(Build);
  expect(await until(() => now.v.viewWent && on.draws > 3)).toBe(true);
  const list = asks(now);
  // Its turn was undone.
  Object.assign(on, { partial: false, cut: (all) => all.filter((r) => r.turn?.prompt !== turn.prompt) });
  expect(await until(() => list.length > 0)).toBe(true);
  expect([list[0], seen(now).row]).toEqual([row, row]);
  expect(row).not.toBe(mid);
});

test("replaced after a while with no rows yet, it hands on the scroll it was given", async () => {
  world(session(60));
  const was = await openSide(await build());
  pick(was, 100);
  scroll(was, 30);
  const mid = named(was, rows(was)[40].key);
  const Build = await build();
  const on = cutList(Build, () => []);
  const now = side(Build);
  expect(await until(() => now.v.viewWent && on.draws > 3)).toBe(true);
  const given = now.v.viewWent.was;
  expect(given.mid).toBeTruthy();
  expect(now.v.sideView(Date.now() + 20000)?.mid).toEqual(given.mid);
  // Once it has gone there, what it shows is the reader's.
  const list = asks(now);
  on.cut = null;
  expect(await until(() => list.length > 0)).toBe(true);
  expect(list).toContain(mid);
  expect(now.v.viewWent.landed).toBe(true);
});

test("the repeat of an ask goes nowhere once another row was asked for, and to its row when the same was", async () => {
  world(session(60));
  const p = await openSide(await build());
  await until(() => false, 200);
  const [one, two] = [rows(p)[40].key, rows(p)[100].key];
  // One draw that asks for this row, and the repeat it leaves for 16 ms later.
  const ask = (key) => {
    p.cx.timers = p.cx.timers.filter((t) => t.ms !== 16);
    p.v.tscrollTo = key;
    draw(p.v, p.cx);
    const mine = p.cx.timers.filter((t) => t.ms === 16);
    expect(mine.length).toBeGreaterThan(0);
    return () => { for (const t of mine) t.fn(p.cx); };
  };
  const list = asks(p);
  const again = ask(one);
  ask(one);
  list.length = 0;
  again();
  expect(list).toEqual([named(p, one)]);
  ask(two);
  list.length = 0;
  again();
  expect(list).toEqual([]);
});

test("a wheel over a list that has no rows yet is the reader's: the place is not gone to after it", async () => {
  world(session(60));
  const was = await openSide(await build());
  pick(was, 100);
  scroll(was, 30);
  const mid = named(was, rows(was)[40].key);
  const Build = await build();
  const on = cutList(Build, () => []);
  const now = side(Build);
  expect(await until(() => now.v.viewWent && on.draws > 3)).toBe(true);
  now.v.trajMoved();
  const list = asks(now);
  on.cut = null;
  await until(() => false, 400);
  expect(list).not.toContain(mid);
});

test("one replaced after it went to its row, before the list was laid out, hands on the scroll it was given", async () => {
  world(session(60));
  const was = await openSide(await build());
  pick(was, 100);
  scroll(was, 30);
  const mid = named(was, rows(was)[40].key);
  const first = side(await build());
  expect(await until(() => listed(first) && first.v.viewWent)).toBe(true);
  // What it shows until then is not the reader's place.
  Object.assign(first.v, { ttop: rows(first)[0].key, tend: false });
  const now = side(await build());
  const list = asks(now);
  expect(await until(() => listed(now) && list.includes(mid))).toBe(true);
});

test("a /clear while it waits: the Inspector stays on its row, as with no update", async () => {
  const cleared = async (p) => {
    p.v.pinned = session(7, { id: "00000000-0000-4000-8000-0000000000b7" });
    p.v.resolve(p.cx);
    expect(await until(() => p.v.sessions.length === 2 && listed(p))).toBe(true);
  };
  world(session(60));
  const was = await openSide(await build());
  const row = pick(was, 50);
  const now = side(await build());
  const kept = now.v.dockSaw;
  expect(await until(() => listed(now) && !now.v.dockSaw)).toBe(true);
  await cleared(now);
  expect(seen(now)).toEqual({ row, follow: false });
  // The same with the place still to come.
  Object.assign(now.v, { dockSaw: kept, tsel: null, tfollow: true });
  expect(await until(() => !now.v.dockSaw)).toBe(true);
  expect(seen(now)).toEqual({ row, follow: false });
});

test("the Chat keeps its place and the Inspector its step, and neither sends the other anywhere", async () => {
  world(session(180));
  both();
  let Build = await build();
  let [c, i] = [await open(Build), await openSide(Build)];
  c.v.reachFor(c.v.current(), 60, c.cx);
  expect(await until(() => turnAt(c, "0:1") <= 60 && listed(i))).toBe(true);
  choose(c, 120);
  expect(await until(() => seen(i).row === "60")).toBe(true);
  // A step of the same turn, picked in the Inspector.
  const row = pick(i, rows(i).findIndex((r) => r.key === i.v.tsel) + 2);
  expect(row).toStartWith("60 ");
  await until(() => false, 300);
  expect(place(c)).toEqual({ turn: 60, follow: false });
  Build = held(await build());
  [c, i] = [chat(Build), side(Build)];
  const centred = [];
  const { readerMoved } = c.v;
  c.v.readerMoved = function () { centred.push(this.keepBack ? "early" : "place"); return readerMoved.call(this); };
  // The Inspector is there first, by the turn's number: its rows, like the Chat's turns, are still to come.
  expect(await until(() => i.v.tsel?.startsWith("old:0:60:"))).toBe(true);
  await until(() => false, 300);
  expect(place(c)).toEqual({ turn: 180, follow: true });
  go();
  expect(await until(() => !c.v.follow)).toBe(true);
  expect(await until(() => listed(i) && seen(i).row === row)).toBe(true);
  await until(() => false, 1500);
  expect([place(c), seen(i), centred]).toEqual([{ turn: 60, follow: false }, { row, follow: false }, ["place"]]);
  expect(endwin.winOf(c.v.current()).floor).toBe(0);
});

test("a turn picked in the Chat after the update still takes the Inspector to it", async () => {
  world(session(40));
  both();
  let Build = await build();
  let [c, i] = [await open(Build), await openSide(Build)];
  choose(c, 20);
  expect(await until(() => seen(i).row === "20")).toBe(true);
  const row = pick(i, rows(i).findIndex((r) => r.key === i.v.tsel) + 1);
  Build = await build();
  [c, i] = [await open(Build), await openSide(Build)];
  expect(await until(() => !c.v.follow && seen(i).row === row)).toBe(true);
  await until(() => false, 300);
  choose(c, 30);
  expect(await until(() => seen(i).row === "10")).toBe(true);
  // And a pick in the Inspector the Chat.
  pick(i, rows(i).findIndex((r) => r.kind === "trh" && named(i, r.key) === "15"));
  expect(await until(() => place(c).turn === 15)).toBe(true);
});
