// bun test: a side pane whose Chat closed stays while the keyboard is on a side pane
// (mods/agent-threads/sideclose.js). As Herdr does it: the pane with the keyboard closes, and the
// keyboard goes to the pane beside it. A side pane that closed itself then left the next close key
// to the terminal, whose program Herdr ends without asking. Made-up sessions only.
import { expect, test } from "bun:test";
import { fixture, H, makeCx, pane, settle, setup, Threads, unsliced } from "./render-harness.js";

setup();

const MOD = "agent-threads";
const MAPS = { chat: "threads.byTerminal", pinned: "threads.pinnedByTerminal", trajectory: "threads.trajByTerminal" };

// The terminal t4 in p1, its Chat in p2 and the side panes named, left to right: p3, p4. The
// keyboard is on the Chat, and each side pane has seen the Chat.
async function world(...views) {
  const first = await pane(fixture("--extra", "3"));
  const base = { ...H.state.props };
  const w = { side: [] };
  w.tick = (x) => { H.state.props = x.props; x.v.autoPinned(x.cx); };
  // Each side pane's tick, then the closes they asked for.
  w.ticks = () => {
    const at = H.log.length;
    for (const x of w.side) if (w.open().includes(x.id)) w.tick(x);
    const ids = H.log.slice(at).filter(([k, n]) => k === "run" && n === "pane.close").map((x) => x[2].pane);
    for (const id of ids) w.close(id);
    return ids;
  };
  w.open = () => H.state.panes.map((p) => p.pane);
  w.keys = (id) => { H.focusNow = { pane: id, terminal: H.state.panes.find((p) => p.pane === id)?.terminal ?? null }; };
  // Herdr's close: the keyboard, when it was there, goes to the pane that took its place, or to
  // the one before it at the end of the row.
  w.close = (id) => {
    const i = w.open().indexOf(id);
    H.state.panes = H.state.panes.filter((p) => p.pane !== id);
    for (const m of Object.values(MAPS)) if (H.state.shared[m]?.t4?.pane === id) H.state.shared[m] = {};
    if (H.focusNow?.pane === id) w.keys(w.open()[Math.min(i, w.open().length - 1)]);
  };
  // Ctrl+Shift+X: the pane with the keyboard closes.
  w.closeKey = () => { const id = H.focusNow.pane; w.close(id); return id; };
  H.state.panes = [{ pane: "p1", tab: "A", terminal: "t4" }, { pane: "p2", tab: "A", terminal: null, mod: MOD }];
  H.state.shared[MAPS.chat] = { t4: { pane: "p2" } };
  expect(first.v.me()?.pane).toBe("p2");
  for (const [k, view] of views.entries()) {
    const id = `p${3 + k}`;
    H.state.panes.push({ pane: id, tab: "A", terminal: null, mod: MOD });
    H.state.shared[MAPS[view]] = { t4: { pane: id } };
    const props = { ...base, view };
    H.state.props = props;
    const v = unsliced(new Threads());
    const cx = makeCx();
    v.init(props, cx);
    await settle(v);
    w.side.push({ id, v, cx, props });
  }
  w.keys("p2");
  expect(w.ticks()).toEqual([]);
  expect(w.side.map((x) => x.v.mainSeen)).toEqual(views.map(() => true));
  return w;
}

for (const view of ["pinned", "trajectory"]) {
  test(`${view}: the Chat closed by its key leaves it open, and the second press closes it, not the terminal`, async () => {
    const w = await world(view);
    expect(w.closeKey()).toBe("p2");
    expect(H.focusNow.pane).toBe("p3");
    for (let i = 0; i < 5; i++) expect(w.ticks()).toEqual([]);
    expect(w.closeKey()).toBe("p3");
    expect(w.open()).toEqual(["p1"]);
  });
}

test("both side panes: each press closes one pane, and the terminal is left", async () => {
  const w = await world("trajectory", "pinned");
  const pressed = [];
  for (let i = 0; i < 3; i++) { pressed.push(w.closeKey()); expect(w.ticks()).toEqual([]); }
  expect(pressed).toEqual(["p2", "p3", "p4"]);
  expect(w.open()).toEqual(["p1"]);
});

test("the side panes go by themselves once the keyboard is on the terminal", async () => {
  const w = await world("trajectory", "pinned");
  w.closeKey();
  expect(w.ticks()).toEqual([]);
  w.keys("p1");
  expect(w.ticks()).toEqual(["p3", "p4"]);
});

test("the Chat closed while the keyboard is on the terminal takes its side panes along, as before", async () => {
  const w = await world("trajectory", "pinned");
  w.keys("p1");
  w.close("p2");
  expect(w.ticks()).toEqual(["p3", "p4"]);
});

test("a moment in which Herdr names no pane is no reason to go", async () => {
  const w = await world("pinned");
  w.closeKey();
  expect(w.ticks()).toEqual([]);
  for (const none of [null, { pane: null, terminal: "t9" }]) { H.focusNow = none; expect(w.ticks()).toEqual([]); }
  w.keys("p1");
  expect(w.ticks()).toEqual(["p3"]);
});

test("a Chat opened again meanwhile has its side pane back, which goes with it as before", async () => {
  const w = await world("pinned");
  w.closeKey();
  expect(w.ticks()).toEqual([]);
  H.state.panes.splice(1, 0, { pane: "p9", tab: "A", terminal: null, mod: MOD });
  H.state.shared[MAPS.chat] = { t4: { pane: "p9" } };
  w.keys("p1");
  expect(w.ticks()).toEqual([]);
  w.close("p9");
  expect(w.ticks()).toEqual(["p3"]);
});
