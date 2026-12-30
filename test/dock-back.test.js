// bun test: e moves the Inspector along the bottom of the tab and back (issue 861): the step
// selected in it stays selected, and a Chat left narrow by a widened Inspector still gets it at
// its right. On the render harness; herdr() plays what Herdr does with the commands run.
import { expect, test } from "bun:test";
import { fixture, frame, H, keyEv, makeCx, pane, settle, setup, Threads, unsliced } from "./render-harness.js";

setup();

const MOD = "agent-threads";
const runs = (from, name) => H.log.slice(from).filter(([k, n]) => k === "run" && n === name).map((x) => x[2]);

// The terminal t4 in p1 with its Chat in p2 (width px wide) and the Inspector in p3, read.
async function tab({ width = 700, dock = null } = {}) {
  const { v, cx } = await pane(fixture("--extra", "3"));
  const base = { ...H.state.props };
  const as = (x) => { H.state.props = x.props; return x; };
  const chat = { v, cx, props: base };
  Object.assign(v, { width, paneW: width });
  const turn = (x, ms = 200) => { as(x); x.v.poll(x.cx); x.cx.flush(ms); };
  const mount = async (id, props) => {
    if (!H.state.panes.some((p) => p.pane === id)) H.state.panes.push({ pane: id, tab: "A", terminal: null, mod: MOD });
    H.state.props = props;
    const x = { id, v: unsliced(new Threads()), cx: makeCx(), props };
    x.v.init(props, x.cx);
    await settle(x.v);
    Object.assign(x.v, { width: 1100, paneW: 1100, rootH: 500, tlistH: 300 });
    return x;
  };
  turn(chat);
  H.state.shared["threads.trajByTerminal"] = { t4: { pane: "p3", ...(dock ? { dock } : {}) } };
  const insp = await mount("p3", { ...base, view: "trajectory", ...(dock ? { dock } : {}) });
  turn(insp);
  frame(insp.v, insp.cx);
  return { as, chat, insp, turn, mount };
}
const press = (w, x, k) => { w.as(x); x.v.key(keyEv(k), x.cx); };

test("the step selected in the Inspector is selected in the pane along the bottom, also when the session is read after the row was handed over", async () => {
  const w = await tab();
  const rows = w.insp.v.ledgerRows();
  const newest = rows.filter((r) => r.kind === "trh").at(-1).key;
  const step = rows.find((r) => r.tool && w.insp.v.turnOfRow(r.key) !== newest).key;
  expect(w.insp.v.tnewest).toBe(newest);
  w.insp.v.tsel = step;
  const from = H.log.length;
  press(w, w.insp, "e");
  const [split] = runs(from, "pane.split");
  const bottom = await w.mount("n1", split.props);
  // The row comes with the move's first step, before the first frame that has the whole list.
  w.as(bottom);
  bottom.cx.flush(200);
  for (let k = 0; k < 3; k++) frame(bottom.v, bottom.cx);
  expect([bottom.v.trajDock, bottom.v.tsel]).toEqual(["bottom", step]);
});

test("a pane along the bottom that does not know its session yet selects the row once it does", async () => {
  const w = await tab();
  const row = w.insp.v.ledgerRows().filter((r) => r.kind === "trh").at(-2).key;
  w.insp.v.tsel = row;
  const from = H.log.length;
  press(w, w.insp, "e");
  const bottom = await w.mount("n1", runs(from, "pane.split")[0].props);
  const { v, cx } = bottom;
  w.as(bottom);
  const sessions = v.sessions;
  v.sessions = [];
  v.dockTick(cx);
  expect(v.tsel ?? null).toBe(null);
  v.sessions = sessions;
  for (let k = 0; k < 3; k++) frame(v, cx);
  expect(v.tsel).toBe(row);
});

test("a turn that comes in after the move is selected in a list that followed, and not in one whose reader had left its newest", async () => {
  for (const left of [false, true]) {
    const w = await tab();
    const rows = w.insp.v.ledgerRows();
    const heads = rows.filter((r) => r.kind === "trh").map((r) => r.key);
    // What the old pane had seen: the newest turn but one, so the last is new to the pane along the bottom.
    Object.assign(w.insp.v, { tsel: heads.at(-2), tnewest: heads.at(-2), ...(left ? { tfollow: false } : {}) });
    const from = H.log.length;
    press(w, w.insp, "e");
    const bottom = await w.mount("n1", runs(from, "pane.split")[0].props);
    w.as(bottom);
    bottom.cx.flush(200);
    for (let k = 0; k < 3; k++) frame(bottom.v, bottom.cx);
    expect([left, bottom.v.tsel]).toEqual([left, left ? heads.at(-2) : heads.at(-1)]);
  }
});

test("a Chat opened again by the move does not send its newest turn to the Inspector before it is back on its own", async () => {
  const w = await tab();
  const { v } = w.chat;
  const sent = () => H.state.shared["threads.turnSel"]?.t4 ?? null;
  const keys = v.turnKeys(v.rows());
  for (const wait of ["keepBack", "keepPlace"]) {
    delete H.state.shared["threads.turnSel"];
    Object.assign(v, { sel: keys.at(-1), selSent: null, [wait]: { at: Date.now(), sessions: [] } });
    w.as(w.chat);
    v.syncSel();
    expect([wait, sent()]).toEqual([wait, null]);
    v[wait] = null;
    v.sel = keys[0];
    v.syncSel();
    expect([wait, sent()?.key]).toEqual([wait, keys[0]]);
  }
});

test("a Chat opened again by the move sends the turn its reader picks while it still waits for its place, and its newest when that never comes", async () => {
  const w = await tab();
  const { v } = w.chat;
  const sent = () => H.state.shared["threads.turnSel"]?.t4?.key ?? null;
  const keys = v.turnKeys(v.rows());
  w.as(w.chat);
  delete H.state.shared["threads.turnSel"];
  Object.assign(v, { sel: keys[0], follow: false, selSent: null, keepBack: { at: Date.now(), sessions: [] } });
  v.syncSel();
  expect(sent()).toBe(keys[0]);
  Object.assign(v, { sel: keys.at(-1), follow: true, keepBack: { at: Date.now() - 31000, sessions: [] } });
  v.syncSel();
  expect(sent()).toBe(keys.at(-1));
});

test("a row the list's follow selected is still the follow's in the pane along the bottom, so a Chat that follows goes on following", async () => {
  for (const auto of [true, false]) {
    const w = await tab();
    const row = w.insp.v.ledgerRows().filter((r) => r.kind === "trh").at(-2).key;
    Object.assign(w.insp.v, { tsel: row, tselAuto: auto ? row : null });
    delete H.state.shared["threads.turnSel"];
    const from = H.log.length;
    press(w, w.insp, "e");
    const bottom = await w.mount("n1", runs(from, "pane.split")[0].props);
    w.as(bottom);
    bottom.cx.flush(200);
    frame(bottom.v, bottom.cx);
    bottom.v.trajOpen = true;
    bottom.v.syncSel();
    expect([bottom.v.tsel, H.state.shared["threads.turnSel"].t4.auto ?? false]).toEqual([row, auto]);
  }
});

test("a row of a session the new pane does not show is dropped for its newest turn, and one of a session under another number is found", async () => {
  for (const gone of [true, false]) {
    const w = await tab();
    const { v } = w.insp;
    const heads = v.ledgerRows().filter((r) => r.kind === "trh").map((r) => r.key);
    const id = v.sessions[0].id;
    // As after a /clear: the old pane had another session above, or the selected row's own is that one.
    v.keySessions = () => [{ id: "before-clear", dropped: 0 }, { id, dropped: 0 }];
    const own = heads[1];
    Object.assign(v, { tsel: gone ? own : own.replace(/^0:/, "1:"), tnewest: heads.at(-1).replace(/^0:/, "1:"), tfollow: false });
    const from = H.log.length;
    press(w, w.insp, "e");
    const bottom = await w.mount("n1", runs(from, "pane.split")[0].props);
    w.as(bottom);
    bottom.cx.flush(200);
    for (let k = 0; k < 3; k++) frame(bottom.v, bottom.cx);
    expect([gone, bottom.v.tsel]).toEqual([gone, gone ? heads.at(-1) : own]);
  }
});

// e in the Inspector along the bottom, with a Chat of width px and a kept width of kept px; room:
// what the new pane measures at the Chat's right. The px the two panes got, and where it shows.
// first: a width it measures before that, as the split left it, at the first two of times (ms).
async function wayBack(width, room, first = null, times = [first ? 100 : 400, 420, 800, 1200], kept = 960) {
  const w = await tab({ width, dock: "bottom" });
  const { chat, insp } = w;
  H.state.shared["threads.trajWidth"] = kept ? { px: kept } : {};
  let from = H.log.length;
  press(w, insp, "e");
  expect(runs(from, "pane.close")).toEqual([{ pane: "p3" }]);
  H.state.panes = H.state.panes.filter((p) => p.pane !== "p3");
  insp.v.close();
  w.turn(chat);
  w.as(chat);
  chat.cx.flush(200);
  expect(runs(from, "pane.split")).toMatchObject([{ pane: "p2", direction: "right", props: { view: "trajectory" } }]);
  H.state.panes.push({ pane: "n1", tab: "A", terminal: null, mod: MOD });
  from = H.log.length;
  w.as(chat);
  chat.v.poll(chat.cx);
  const real = Date.now;
  try {
    for (const ms of times) {
      Date.now = () => real() + ms;
      H.state.shared["threads.width"] = { ...H.state.shared["threads.width"], n1: first && times.indexOf(ms) < 2 ? first : room };
      chat.v.poll(chat.cx);
    }
  } finally { Date.now = real; }
  const px = (id) => runs(from, "layout.resize").filter((r) => r.id === id && r.px).map((r) => r.px);
  return { own: Boolean(chat.v.traj), insp: px("n1"), chat: px("p2") };
}

test("e along the bottom brings the Inspector back to the right of a Chat of 460 px, at the width it was widened to", async () => {
  const got = await wayBack(460, 1500);
  expect([got.own, got.insp]).toEqual([false, [960]]);
  expect(got.chat.filter((px) => px < 460)).toEqual([]);
});

test("on the way back the width the new pane was split at, measured first, is not taken for the room beside the Chat", async () => {
  expect(await wayBack(460, 1157, 385)).toMatchObject({ own: false, insp: [959] });
});

test("the pane at the right of the Chat selects the step the one along the bottom had, with its filters, and only the one that opens then", async () => {
  const w = await tab({ dock: "bottom" });
  const rows = w.insp.v.ledgerRows();
  const newest = rows.filter((r) => r.kind === "trh").at(-1).key;
  const step = rows.find((r) => r.tool && w.insp.v.turnOfRow(r.key) !== newest).key;
  Object.assign(w.insp.v, { tsel: step, tfollow: false });
  w.insp.v.tfilter = { ...w.insp.v.tfilter, user: true };
  press(w, w.insp, "e");
  const { dock: _d, ...props } = w.insp.props;
  const seen = [];
  for (const id of ["n1", "n2"]) {
    const side = await w.mount(id, props);
    w.turn(side);
    for (let k = 0; k < 3; k++) frame(side.v, side.cx);
    seen.push([side.v.tsel, side.v.tfilter.user ?? false]);
  }
  expect(seen).toEqual([[step, true], [newest, false]]);
});

test("on the way back a first width that comes only as the wait ends is not taken either, and a few px too little still open it beside the Chat", async () => {
  // Measured first 1,400 ms after the split, and the row's room 200 ms later.
  expect(await wayBack(463, 1435, 385, [1400, 1550, 1600, 1900])).toMatchObject({ own: false, insp: [960] });
  expect(await wayBack(438, 657, null, undefined, 460)).toMatchObject({ own: false, insp: [459] });
});

test("a row the reader goes to in the new pane before it knows its session is not undone by the row the move left", async () => {
  const w = await tab();
  const heads = w.insp.v.ledgerRows().filter((r) => r.kind === "trh").map((r) => r.key);
  w.insp.v.tsel = heads[1];
  const from = H.log.length;
  press(w, w.insp, "e");
  const { v, cx } = await w.mount("n1", runs(from, "pane.split")[0].props);
  const sessions = v.sessions;
  v.sessions = [];
  v.dockTick(cx);
  v.sessions = sessions;
  Object.assign(v, { tsel: heads[0], tnewest: heads.at(-1), tmoved: true });
  for (let k = 0; k < 3; k++) frame(v, cx);
  expect(v.tsel).toBe(heads[0]);
});

test("a turn picked in the Chat before the new pane knows its session is not undone by the row the move left", async () => {
  const w = await tab({ dock: "bottom" });
  const rows = w.insp.v.ledgerRows();
  const step = rows.find((r) => r.tool).key;
  const picked = w.insp.v.turnOfRow(rows.filter((r) => r.kind === "trh").at(-2).key);
  expect(w.insp.v.turnOfRow(step)).not.toBe(picked);
  Object.assign(w.insp.v, { tsel: step, tfollow: false });
  press(w, w.insp, "e");
  const { dock: _d, ...props } = w.insp.props;
  const side = await w.mount("n1", props);
  const { v } = side;
  const sessions = v.sessions;
  v.sessions = [];
  w.turn(side);
  w.as(w.chat);
  Object.assign(w.chat.v, { sel: picked, follow: false, trajOpen: true });
  w.chat.v.syncSel();
  w.as(side);
  v.sessions = sessions;
  for (let k = 0; k < 3; k++) { v.poll(side.cx); frame(v, side.cx); }
  expect(v.turnOfRow(v.tsel)).toBe(picked);
});

test("on the way back a Chat gives no more than it does for any Inspector, and one of 460 px with no room beside it shows it in its own pane", async () => {
  const wide = await wayBack(700, 700);
  expect(wide.own).toBe(false);
  expect(wide.chat.filter((px) => px < 700)).toEqual([]);
  expect(wide.insp.length).toBe(1);
  expect((await wayBack(460, 300)).own).toBe(true);
  // One kept narrow takes nothing from such a Chat either.
  expect((await wayBack(463, 300, null, undefined, 220)).own).toBe(true);
  // A wide Chat gives what it gives to y.
  const tight = await wayBack(900, 300);
  expect([tight.own, tight.chat.at(-1) < 900]).toEqual([false, true]);
});

test("an Inspector that was never widened comes back beside a Chat of 700 px at the width y gives it, and beside one of 460 px at 560 px", async () => {
  expect(await wayBack(700, 1100, null, undefined, null)).toMatchObject({ own: false, insp: [462] });
  expect(await wayBack(460, 1100, null, undefined, null)).toMatchObject({ own: false, insp: [560] });
});

test("a Chat of 460 px with its Pinned column under it shows the Inspector in its own pane", async () => {
  const w = await tab({ width: 460, dock: "bottom" });
  w.chat.v.stacked = () => true;
  const from = H.log.length;
  press(w, w.insp, "e");
  H.state.panes = H.state.panes.filter((p) => p.pane !== "p3");
  w.insp.v.close();
  w.turn(w.chat);
  w.chat.cx.flush(200);
  expect([w.chat.v.traj, runs(from, "pane.split").length]).toEqual([true, 0]);
});

test("y in a Chat of 460 px still shows the Inspector in the Chat's own pane", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  Object.assign(v, { width: 460, paneW: 460 });
  v.poll(cx);
  const from = H.log.length;
  v.key(keyEv("y"), cx);
  expect([v.traj, runs(from, "pane.split").length]).toEqual([true, 0]);
});
