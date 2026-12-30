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
    Object.assign(v, { sel: keys.at(-1), selSent: null, [wait]: { sessions: [] } });
    w.as(w.chat);
    v.syncSel();
    expect([wait, sent()]).toEqual([wait, null]);
    v[wait] = null;
    v.sel = keys[0];
    v.syncSel();
    expect([wait, sent()?.key]).toEqual([wait, keys[0]]);
  }
});

test("e along the bottom brings the Inspector back to the right of a Chat of 460 px, at the width it was widened to", async () => {
  const w = await tab({ width: 460, dock: "bottom" });
  const { chat, insp } = w;
  H.state.shared["threads.trajWidth"] = { px: 960 };
  let from = H.log.length;
  press(w, insp, "e");
  expect(runs(from, "pane.close")).toEqual([{ pane: "p3" }]);
  H.state.panes = H.state.panes.filter((p) => p.pane !== "p3");
  insp.v.close();
  w.turn(chat);
  w.as(chat);
  chat.cx.flush(200);
  expect(chat.v.traj).toBeFalsy();
  expect(runs(from, "pane.split")).toMatchObject([{ pane: "p2", direction: "right", props: { view: "trajectory" } }]);
  // The new pane is there, and the row's room is measured: 1,500 px beside the Chat.
  H.state.panes.push({ pane: "n1", tab: "A", terminal: null, mod: MOD });
  from = H.log.length;
  w.as(chat);
  chat.v.poll(chat.cx);
  H.state.shared["threads.width"] = { ...H.state.shared["threads.width"], n1: 1500 };
  const real = Date.now;
  try {
    for (const ms of [500, 1000]) { Date.now = () => real() + ms; chat.v.poll(chat.cx); }
  } finally { Date.now = real; }
  expect(runs(from, "layout.resize").filter((r) => r.id === "n1" && r.px)).toEqual([{ id: "n1", px: 960 }]);
  expect(runs(from, "layout.resize").filter((r) => r.id === "p2" && r.px < 460)).toEqual([]);
});

test("y in a Chat of 460 px still shows the Inspector in the Chat's own pane", async () => {
  const { v, cx } = await pane(fixture("--extra", "3"));
  Object.assign(v, { width: 460, paneW: 460 });
  v.poll(cx);
  const from = H.log.length;
  v.key(keyEv("y"), cx);
  expect([v.traj, runs(from, "pane.split").length]).toEqual([true, 0]);
});
