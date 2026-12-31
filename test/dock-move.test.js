// bun test: the Inspector's dock move, on the render harness (test/render-harness.js). e, or the
// dock button, moves the Inspector's pane to the bottom of the tab and back. Herdr moves no pane,
// so a move is a new pane split off where the Inspector is to sit, which closes the old one
// (ledger.js dockStep, dock.js). The harness's run() only records, so world() below plays
// Herdr: a pane.split adds a pane, a pane.close takes one away, and each new pane is started
// with the props its split carried.
import { test, expect } from "bun:test";
import { DOCK_HEAD, DOCK_HOLD_MS, DOCK_RETRY_MS, DOCK_SAVE_MS, dockMode, dockSize, dockSplit, dockStep, dockWeight } from "../mods/agent-threads/ledger.js";
import { keySheet, ledgerKey } from "../mods/agent-threads/ui.js";
import { app, fixture, frame, H, handlerAfterId, keyEv, makeCx, ownOf, pane, settingsWrites, settle, setup, Threads, unsliced } from "./render-harness.js";

setup();
// settings.js imports Herdr: after the stand-in is in place.
const { settingsPath, trajectoryExtra, detailWidthPatch, TRAJ_MIN_H } = await import("../mods/agent-threads/settings.js");

const MOD = "agent-threads";
const CHATS = "threads.byTerminal";
const PINS = "threads.pinnedByTerminal";
const TRAJS = "threads.trajByTerminal";
const MOVES = "threads.dockMove";
const KEEPS = "threads.chatKeep";
const ASKS = "threads.openAsk";
const SETTINGS = settingsPath(app);

// One tab: the terminal t4 in p1 and its Chat in p2, read and registered. more: other panes of
// the tab. settings: the settings file's text.
async function world({ more = [], settings = null } = {}) {
  if (settings != null) { H.recordFiles[SETTINGS] = settings; H.keepSettings = true; }
  const first = await pane(fixture("--extra", "3"));
  const base = { ...H.state.props };
  H.state.panes.push(...more);
  const w = { base, at: H.log.length, n: 10, made: [], views: new Map() };
  // The panes share one props() in the harness: each pane is acted on as itself.
  w.as = (x) => { H.state.props = x.props; return x; };
  w.mount = async (id, props) => {
    H.state.props = props;
    const v = unsliced(new Threads());
    const cx = makeCx();
    v.init(props, cx);
    await settle(v);
    const x = { id, v, cx, props };
    w.views.set(id, x);
    return x;
  };
  // What Herdr would have done with the commands run since the last look: the panes they
  // opened, each { id, from, direction, props }, in order.
  w.herdr = () => {
    const opened = [];
    for (const [kind, name, args] of H.log.slice(w.at)) {
      if (kind !== "run") continue;
      if (name === "pane.split") {
        const from = H.state.panes.find((p) => p.pane === args.pane);
        const id = `n${++w.n}`;
        H.state.panes.push({ pane: id, tab: from?.tab ?? "A", terminal: null, mod: args.mod });
        opened.push({ id, from: args.pane, direction: args.direction, props: args.props });
      } else if (name === "pane.close") {
        H.state.panes = H.state.panes.filter((p) => p.pane !== args.pane);
        const x = w.views.get(args.pane);
        if (x) { w.as(x); x.v.close(); w.views.delete(args.pane); }
      }
    }
    w.at = H.log.length;
    w.made.push(...opened);
    return opened;
  };
  // A pane's poll and the timers it has due within ms, as itself.
  w.turn = (x, ms = 200) => { w.as(x); x.v.poll(x.cx); x.cx.flush(ms); };
  w.key = (x, k) => { w.as(x); x.v.key(keyEv(k), x.cx); };
  w.chat = { id: "p2", v: first.v, cx: first.cx, props: base };
  w.views.set("p2", w.chat);
  first.v.width = 700;
  first.v.paneW = 700;
  w.turn(w.chat);
  expect(H.state.shared[CHATS].t4.pane).toBe("p2");
  return w;
}
// The Inspector's pane beside the Chat (or along the bottom), as y left it: open, read and
// registered.
async function inspector(w, { id = "p3", dock = null, alone = false } = {}) {
  H.state.panes.push({ pane: id, tab: "A", terminal: null, mod: MOD });
  H.state.shared[TRAJS] = { t4: { pane: id, ...(dock ? { dock } : {}), ...(alone ? { alone } : {}) } };
  const x = await w.mount(id, { ...w.base, view: "trajectory", ...(dock ? { dock } : {}), ...(alone ? { alone } : {}) });
  x.v.width = 560;
  x.v.paneW = 560;
  x.v.rootH = 500;
  w.turn(x);
  expect(x.v.myPane).toBe(id);
  return x;
}
const runs = (w, name) => H.log.slice(w.from ?? 0).filter(([k, n]) => k === "run" && n === name).map((x) => x[2]);
const ran = (from) => H.log.slice(from).filter(([k]) => k === "run").map(([, n, a]) => [n, a.pane ?? a.id, a.direction ?? a.px ?? a.weight ?? null]);
const paneIds = () => H.state.panes.map((p) => p.pane);
const file = () => JSON.parse(H.recordFiles[SETTINGS] ?? "{}");
const idle = () => new Promise((r) => setTimeout(r, 0));
// The settings save a key started, written.
async function saved(n) { for (let i = 0; i < 100 && settingsWrites.length < n; i++) await idle(); expect(settingsWrites.length).toBe(n); }

// ---- the pure layer (ledger.js, settings.js) ----

test("45% of the tab is a weight of 0.818 beside the top row's 1, and a kept height is a px never under 270", () => {
  expect(dockWeight()).toBe(0.818);
  expect(0.818 / 1.818).toBeCloseTo(0.45, 3);
  expect(TRAJ_MIN_H).toBe(270);
  expect(dockSize(null, 270)).toEqual({ weight: 0.818 });
  expect(dockSize(400, 270)).toEqual({ px: 400 });
  expect(dockSize(120, 270)).toEqual({ px: 270 });
  expect(dockSize(NaN, 270)).toEqual({ weight: 0.818 });
});

test("where a bottom pane goes: under the whole tab with one terminal, under the Chat with two, under the terminal with no Chat", () => {
  const term = (id, t, tab = "A") => ({ pane: id, tab, terminal: t });
  const mod = (id, tab = "A") => ({ pane: id, tab, terminal: null, mod: MOD });
  expect(dockMode([term("p1", "t4"), mod("p2")], "t4", "p2")).toEqual({ mode: "tab", term: "p1" });
  expect(dockMode([term("p1", "t4"), term("p9", "t5"), mod("p2")], "t4", "p2")).toEqual({ mode: "chat", term: null });
  // The Chat's terminal in another tab: nothing of this tab is the Chat's to move under.
  expect(dockMode([term("p1", "t4", "B"), mod("p2")], "t4", "p2")).toEqual({ mode: "chat", term: null });
  expect(dockMode([term("p1", "t4"), mod("p3")], "t4", null)).toEqual({ mode: "alone", term: "p1" });
  expect(dockMode([mod("p3")], "t4", null)).toBe(null);
  expect(dockSplit({ to: "bottom", mode: "tab", term: "p1", chat: "p2" })).toEqual({ pane: "p1", direction: "down" });
  expect(dockSplit({ to: "bottom", mode: "chat", term: null, chat: "p2" })).toEqual({ pane: "p2", direction: "down" });
  expect(dockSplit({ to: "bottom", mode: "alone", term: "p1", chat: null })).toEqual({ pane: "p1", direction: "down" });
  expect(dockSplit({ to: "right", mode: "alone", term: "p1" })).toEqual({ pane: "p1", direction: "right" });
});

test("the steps under the whole tab: nothing closes before the Chat kept its place, the Chat opens only once the three are gone, and the move ends only with a Chat registered", () => {
  const plan = { id: "m", to: "bottom", mode: "tab", at: 1000, phase: "save", from: "p3", chat: "p2", pin: "p4", term: "p1", chatPx: 702, before: ["p1", "p2", "p3", "p4"] };
  const all = new Set(["p1", "p2", "p3", "p4", "n1"]);
  // It does not know itself yet: nothing.
  expect(dockStep(plan, null, { alive: all, self: null, now: 1100 })).toEqual({ st: null, cmds: [], done: false });
  // The Chat has not kept its place: it waits, up to DOCK_SAVE_MS.
  let out = dockStep(plan, null, { alive: all, self: "n1", now: 1100 });
  expect(out).toEqual({ st: { stage: "close", at: 1100 }, cmds: [], done: false });
  expect(dockStep(plan, out.st, { alive: all, self: "n1", now: 1000 + DOCK_SAVE_MS - 1 }).cmds).toEqual([]);
  expect(dockStep(plan, out.st, { alive: all, self: "n1", now: 1000 + DOCK_SAVE_MS }).cmds.length).toBe(3);
  // Kept: the old Inspector, the column, then the Chat. Never the terminal.
  out = dockStep({ ...plan, phase: "saved" }, out.st, { alive: all, self: "n1", now: 1200 });
  expect(out.cmds).toEqual([["close", "p3"], ["close", "p4"], ["close", "p2"]]);
  expect(out.st.stage).toBe("gone");
  // One of them still open: no Chat is asked for yet.
  expect(dockStep(plan, out.st, { alive: new Set(["p1", "p2", "n1"]), self: "n1", now: 1300 }).cmds).toEqual([]);
  out = dockStep(plan, out.st, { alive: new Set(["p1", "n1"]), self: "n1", now: 1400 });
  expect(out).toEqual({ st: { stage: "chat", at: 1400, tries: 1 }, cmds: [["chat", "p1"]], done: false });
  // The new Chat's pane is open and not registered: no second ask, however long.
  const chatSt = out.st;
  expect(dockStep(plan, chatSt, { alive: new Set(["p1", "n1", "n2"]), self: "n1", made: true, now: 1400 + DOCK_RETRY_MS + 1 }).cmds).toEqual([]);
  // The registry still names the closed Chat, or names this pane: not a Chat to end on.
  expect(dockStep(plan, chatSt, { alive: new Set(["p1", "n1", "n2"]), self: "n1", chat: "p2", made: true, now: 1500 }).st.stage).toBe("chat");
  expect(dockStep(plan, chatSt, { alive: new Set(["p1", "n1", "n2"]), self: "n1", chat: "n1", made: true, now: 1500 }).st.stage).toBe("chat");
  expect(dockStep(plan, chatSt, { alive: new Set(["p1", "n1"]), self: "n1", chat: "n2", now: 1500 }).st.stage).toBe("chat");
  // No pane came of the ask: asked once more, and only once.
  out = dockStep(plan, chatSt, { alive: new Set(["p1", "n1"]), self: "n1", now: 1400 + DOCK_RETRY_MS });
  expect(out.cmds).toEqual([["chat", "p1"]]);
  expect(dockStep(plan, out.st, { alive: new Set(["p1", "n1"]), self: "n1", now: 1400 + 3 * DOCK_RETRY_MS }).cmds).toEqual([]);
  // The mod was loaded again after the ask: the pane begins the move anew, and asks for no second Chat.
  const again = new Set(["p1", "n1", "n2"]);
  out = dockStep({ ...plan, phase: "saved" }, null, { alive: again, self: "n1", made: true, now: 1500 });
  expect(out).toEqual({ st: { stage: "gone", at: 1500 }, cmds: [], done: false });
  expect(dockStep({ ...plan, asked: true }, out.st, { alive: again, self: "n1", made: true, now: 1550 })).toEqual({ st: { stage: "chat", at: 1550, tries: 1 }, cmds: [], done: false });
  // Registered and open: its width back, then this pane's height and the keyboard.
  out = dockStep(plan, chatSt, { alive: new Set(["p1", "n1", "n2"]), self: "n1", chat: "n2", made: true, now: 1600 });
  expect(out).toEqual({ st: { stage: "size", at: 1600 }, cmds: [["resize", "n2", { px: 702 }]], done: false });
  expect(dockStep(plan, out.st, { alive: new Set(["p1", "n1", "n2"]), self: "n1", chat: "n2", now: 1700 })).toEqual({ st: out.st, cmds: [["size"], ["focus", "n1"]], done: true });
  // Too old with the Chat closed and none back: this pane stays, as an Inspector with no Chat.
  expect(dockStep(plan, chatSt, { alive: new Set(["p1", "n1"]), self: "n1", now: 1000 + DOCK_HOLD_MS })).toEqual({ st: chatSt, cmds: [["alone"]], done: true });
  // Too old before anything closed: nothing closes.
  expect(dockStep(plan, { stage: "close", at: 1100 }, { alive: all, self: "n1", now: 1000 + DOCK_HOLD_MS })).toEqual({ st: { stage: "close", at: 1100 }, cmds: [], done: true });
});

test("the steps under the Chat and its column: only the old Inspector closes, and the column is asked for as the move ends", () => {
  const plan = { id: "m", to: "bottom", mode: "chat", at: 1000, phase: "saved", from: "p3", chat: "p2", pin: "p4", term: null, before: ["p1", "p9", "p2", "p3", "p4"] };
  let out = dockStep(plan, null, { alive: new Set(["p1", "p9", "p2", "p3", "n1"]), self: "n1", chat: "p2", now: 1100 });
  expect(out.cmds).toEqual([["close", "p3"]]);
  expect(dockStep(plan, out.st, { alive: new Set(["p1", "p9", "p2", "p3", "n1"]), self: "n1", chat: "p2", now: 1200 }).cmds).toEqual([]);
  out = dockStep(plan, out.st, { alive: new Set(["p1", "p9", "p2", "n1"]), self: "n1", chat: "p2", now: 1300 });
  expect(out).toEqual({ st: { stage: "size", at: 1300, pin: true }, cmds: [], done: false });
  expect(dockStep(plan, out.st, { alive: new Set(["p1", "p9", "p2", "n1"]), self: "n1", chat: "p2", now: 1400 })).toEqual({ st: out.st, cmds: [["size"], ["focus", "n1"], ["pinned"]], done: true });
  // With no column there is none to ask for.
  out = dockStep({ ...plan, pin: null }, null, { alive: new Set(["p1", "p9", "p2", "p3", "n1"]), self: "n1", chat: "p2", now: 1100 });
  expect(out).toEqual({ st: { stage: "size", at: 1100 }, cmds: [["close", "p3"]], done: false });
});

test("the settings extra is worked out from the file being written over: it keeps the trajectory object's other keys, and takes a file with none or one that is not an object", () => {
  expect(trajectoryExtra({ dock: "bottom" })({ textSize: 15, trajectory: { height: 400, later: [1] } })).toEqual({ trajectory: { height: 400, later: [1], dock: "bottom" } });
  expect(trajectoryExtra({ height: 320 })({ trajectory: { dock: "bottom" } })).toEqual({ trajectory: { dock: "bottom", height: 320 } });
  for (const f of [{}, { trajectory: 3 }, { trajectory: [1] }, { trajectory: null }]) expect(trajectoryExtra({ dock: "right" })(f)).toEqual({ trajectory: { dock: "right" } });
  // The same extra over two files: each write keeps what its own file holds.
  const extra = trajectoryExtra({ dock: "bottom" });
  expect([extra({ trajectory: { height: 300 } }), extra({ trajectory: { height: 512, detailWidth: { right: 420 } } })])
    .toEqual([{ trajectory: { height: 300, dock: "bottom" } }, { trajectory: { height: 512, detailWidth: { right: 420 }, dock: "bottom" } }]);
});

test("a dock save asked for while another save waits keeps the width that save wrote", async () => {
  const w = await world({ settings: '{"textSize": 15, "trajectory": {"height": 400}}' });
  const insp = await inspector(w);
  w.as(insp);
  // A detail width is saved, and e is pressed before that save has written.
  insp.v.changePrefs({}, insp.cx, detailWidthPatch("right", 420));
  insp.v.saveTraj({ dock: "bottom" }, insp.cx);
  await saved(2);
  expect(file().trajectory).toEqual({ height: 400, detailWidth: { right: 420 }, dock: "bottom" });
});

test("a dock save that finds the file changed writes over the file as it is then, and keeps a height saved meanwhile", async () => {
  const w = await world({ settings: '{"textSize": 15, "trajectory": {"height": 400}}' });
  const insp = await inspector(w);
  w.as(insp);
  // Another pane saved a height and a width since this pane read the file.
  H.recordFiles[SETTINGS] = '{"textSize": 15, "trajectory": {"height": 512, "detailWidth": {"bottom": 600}}}';
  H.settingsStale = true;
  insp.v.saveTraj({ dock: "bottom" }, insp.cx);
  for (let i = 0; i < 200 && file().trajectory?.dock !== "bottom"; i++) await idle();
  expect(file().trajectory).toEqual({ height: 512, detailWidth: { bottom: 600 }, dock: "bottom" });
});

test("e is the Inspector's dock key, and its sheet says which way it moves", () => {
  expect(ledgerKey(keyEv("e"))).toBe("dock");
  const rows = (opts) => keySheet("q", { ledger: true, ...opts }).flatMap(([, r]) => r).filter(([k]) => k.includes("e")).map(([, what]) => what);
  expect(rows({})).toEqual(["Move the Inspector to the bottom of the tab"]);
  expect(rows({ bottom: true })).toEqual(["Move the Inspector back to the right of the Chat"]);
  // Shown in the Chat's own pane it has no pane of its own to move.
  expect(rows({ inPane: true })).toEqual([]);
});

// ---- scenario 1: to the bottom, under the whole tab ----

test("e moves the Inspector under the whole tab: a pane split down from the terminal closes the old Inspector and the Chat, opens the Chat again beside the terminal on its turn and place, and takes 45% of the tab", async () => {
  const w = await world({ settings: '{"textSize": 15, "mystery": {"a": 1}, "trajectory": {"later": true}}' });
  const chat = w.chat;
  const keys = chat.v.turnKeys(chat.v.rows());
  const sel = keys[1];
  chat.v.sel = sel;
  chat.v.follow = false;
  chat.v.open.add(sel);
  chat.v.topKey = keys[0];
  const insp = await inspector(w);
  const from = H.log.length;
  w.at = from;
  w.key(insp, "e");
  // One split, down from the terminal's pane, and nothing closed by the key.
  expect(ran(from)).toEqual([["pane.split", "p1", "down"]]);
  const [made] = w.herdr();
  expect(made.props).toMatchObject({ terminal: "t4", view: "trajectory", dock: "bottom", transcript: w.base.transcript });
  expect(typeof made.props.move).toBe("string");
  expect(made.props.alone).toBeUndefined();
  const plan = H.state.shared[MOVES].t4;
  expect(plan).toMatchObject({ id: made.props.move, to: "bottom", mode: "tab", term: "p1", from: "p3", chat: "p2", pin: null, phase: "save" });
  // The file: the dock, with every other key kept, the object's own unknown one included.
  await saved(1);
  expect(file()).toMatchObject({ textSize: 15, mystery: { a: 1 }, trajectory: { later: true, dock: "bottom" } });
  // While the move is under way the keys do nothing: e again, y and v in the Chat.
  w.key(insp, "e");
  w.key(chat, "y");
  w.key(chat, "v");
  w.key(insp, "y");
  expect(ran(from).length).toBe(1);
  // The new pane: it finds itself, though the registry still names the old one, and closes
  // nothing until the Chat has kept its place.
  const bottom = await w.mount(made.id, made.props);
  bottom.v.rootH = 400;
  bottom.cx.flush(200);
  expect([bottom.v.trajDock, bottom.v.myPane]).toEqual(["bottom", made.id]);
  expect(H.state.shared[TRAJS].t4).toEqual({ pane: made.id, dock: "bottom" });
  expect(runs({ from }, "pane.close")).toEqual([]);
  // The Chat keeps its place, from its poll's timer.
  w.turn(chat);
  expect(H.state.shared[MOVES].t4.phase).toBe("saved");
  expect(H.state.shared[KEEPS].t4).toMatchObject({ sel, follow: false, open: [sel], topKey: keys[0], px: 702, pinOpen: false });
  // Then the old Inspector and the Chat close, in that order, and never the terminal.
  w.as(bottom);
  bottom.cx.flush(200);
  expect(runs({ from }, "pane.close")).toEqual([{ pane: "p3" }, { pane: "p2" }]);
  expect(w.herdr()).toEqual([]);
  expect(paneIds()).toEqual(["p1", made.id]);
  // Gone: the Chat again, split right from the terminal, with a Chat's props and the mark that it
  // stands in for the one that closed (takeover.js).
  w.as(bottom);
  bottom.cx.flush(200);
  const [again] = w.herdr();
  expect({ from: again.from, direction: again.direction }).toEqual({ from: "p1", direction: "right" });
  expect(again.props).toEqual({ terminal: "t4", transcript: w.base.transcript, debug: true, stead: true });
  // It is not over until that Chat is registered.
  w.as(bottom);
  bottom.cx.flush(200);
  expect(bottom.v.moveDone).toBeFalsy();
  expect(H.state.shared[MOVES].t4.id).toBe(plan.id);
  const chat2 = await w.mount(again.id, again.props);
  chat2.v.width = 700;
  chat2.v.paneW = 700;
  // The same turn selected, open, not following, and the item it had at its top asked for.
  w.as(chat2);
  chat2.v.poll(chat2.cx);
  expect([chat2.v.sel, chat2.v.follow, chat2.v.open.has(sel)]).toEqual([sel, false, true]);
  expect(chat2.v.scrollTo).toEqual({ key: keys[0], how: "land", or: [sel] });
  w.turn(chat2);
  expect(H.state.shared[CHATS].t4.pane).toBe(again.id);
  // Its width back, then the bottom pane's 45% and the keyboard, and the move is over.
  const at = H.log.length;
  w.as(bottom);
  bottom.cx.flush(200);
  expect(ran(at)).toEqual([["layout.resize", again.id, 702], ["layout.resize", made.id, 0.818], ["pane.focus", made.id, null]]);
  expect(bottom.v.moveDone).toBe(true);
  expect(H.state.shared[MOVES].t4).toBeUndefined();
  expect(paneIds()).toEqual(["p1", made.id, again.id]);
  expect(runs({ from }, "pane.close").some((c) => c.pane === "p1")).toBe(false);
  // The keys work again: e moves it back.
  expect(bottom.v.dockMoving()).toBe(false);
});

test("a bottom pane that 45% left under 270 px is set to 270 px, and one tall enough is left alone", async () => {
  for (const [h, want] of [[200, [{ px: 270 }]], [300, []]]) {
    const w = await world();
    const b = await inspector(w, { dock: "bottom" });
    b.v.rootH = h;
    const at = H.log.length;
    w.as(b);
    b.v.dockHeight(b.cx);
    expect(ran(at)).toEqual([["layout.resize", "p3", 0.818]]);
    b.cx.flush(1500);
    expect([h, H.log.slice(at + 1).filter(([k]) => k === "run").map((x) => ({ px: x[2].px }))]).toEqual([h, want]);
  }
});

test("a move whose pane never comes closes nothing, and holds the keys only for a while", async () => {
  const w = await world();
  const insp = await inspector(w);
  const from = H.log.length;
  w.key(insp, "e");
  w.turn(w.chat);
  w.turn(insp);
  expect(runs({ from }, "pane.close")).toEqual([]);
  expect(insp.v.dockMoving()).toBe(true);
  H.state.shared[MOVES].t4.at -= DOCK_HOLD_MS;
  expect(insp.v.dockMoving()).toBe(false);
  w.key(insp, "e");
  expect(runs({ from }, "pane.split").length).toBe(2);
});

test("a side pane does not close itself for its Chat's absence while a move is under way, and does after", async () => {
  const w = await world();
  const insp = await inspector(w);
  w.as(insp);
  insp.v.autoPinned(insp.cx);
  expect(insp.v.mainSeen).toBe(true);
  H.state.shared[MOVES] = { t4: { id: "m", to: "bottom", mode: "tab", at: Date.now(), before: [] } };
  H.state.shared[CHATS] = {};
  H.focusNow = { pane: "p1", terminal: "t4" };
  const from = H.log.length;
  insp.v.autoPinned(insp.cx);
  expect(runs({ from }, "pane.close")).toEqual([]);
  H.state.shared[MOVES] = {};
  insp.v.autoPinned(insp.cx);
  expect(runs({ from }, "pane.close")).toEqual([{ pane: "p3" }]);
});

test("a Threads pane a person opens on another terminal during the move does not cost this terminal its Chat", async () => {
  const w = await world();
  const insp = await inspector(w);
  w.at = H.log.length;
  w.key(insp, "e");
  const [made] = w.herdr();
  const bottom = await w.mount(made.id, made.props);
  bottom.cx.flush(200);
  w.turn(w.chat);
  // In another tab, for another terminal, before the old Chat is gone.
  H.state.panes.push({ pane: "p8", tab: "B", terminal: "t5", program: { key: "claude", name: "Claude Code" } }, { pane: "p7", tab: "B", terminal: null, mod: MOD });
  w.as(bottom);
  bottom.cx.flush(200);
  w.herdr();
  const from = H.log.length;
  w.as(bottom);
  bottom.cx.flush(200);
  bottom.cx.flush(200);
  expect(runs({ from }, "pane.split").length).toBe(1);
});

test("the mod loaded again after the Chat was asked for asks for no second one", async () => {
  const w = await world();
  const insp = await inspector(w);
  w.at = H.log.length;
  w.key(insp, "e");
  const [made] = w.herdr();
  const bottom = await w.mount(made.id, made.props);
  bottom.cx.flush(200);
  w.turn(w.chat);
  w.as(bottom);
  bottom.cx.flush(200);
  w.herdr();
  w.as(bottom);
  const from = H.log.length;
  bottom.cx.flush(200);
  w.herdr();
  // Loaded again: this pane begins anew.
  bottom.v.moveSt = null;
  w.as(bottom);
  for (let i = 0; i < 4; i++) bottom.cx.flush(200);
  expect(runs({ from }, "pane.split").length).toBe(1);
});

test("the new pane left with no Chat after the old one closed stays open, as an Inspector with no Chat", async () => {
  const w = await world();
  const insp = await inspector(w);
  w.at = H.log.length;
  w.key(insp, "e");
  const [made] = w.herdr();
  const bottom = await w.mount(made.id, made.props);
  bottom.cx.flush(200);
  w.turn(w.chat);
  w.as(bottom);
  bottom.cx.flush(200);
  w.herdr();
  w.as(bottom);
  bottom.cx.flush(200);
  // The Chat was asked for; Herdr opened none. Past the move's time:
  expect(bottom.v.moveSt.stage).toBe("chat");
  // (The split is in the log; no pane is added for it.)
  w.at = H.log.length;
  H.state.shared[MOVES].t4.at -= DOCK_HOLD_MS;
  const from = H.log.length;
  bottom.cx.flush(200);
  expect([bottom.v.alone, bottom.v.moveDone]).toEqual([true, true]);
  bottom.v.mainSeen = true;
  H.focusNow = { pane: "p1", terminal: "t4" };
  bottom.v.autoPinned(bottom.cx);
  expect(runs({ from }, "pane.close")).toEqual([]);
});

// ---- scenario 4: two terminals ----

test("with two terminals in the tab the Inspector goes under the Chat and Pinned only: the column closes and is asked for again, the Chat stays, and no terminal closes", async () => {
  const w = await world({ more: [{ pane: "p9", tab: "A", terminal: "t5", program: { key: "claude", name: "Claude Code" } }] });
  H.state.panes.push({ pane: "p4", tab: "A", terminal: null, mod: MOD });
  H.state.shared[PINS] = { t4: { pane: "p4" } };
  const sel = w.chat.v.turnKeys(w.chat.v.rows())[1];
  w.chat.v.sel = sel;
  w.chat.v.follow = false;
  const insp = await inspector(w);
  const from = H.log.length;
  w.at = from;
  w.key(insp, "e");
  // The column first, so the split down runs under the Chat and it; then the split, off the Chat.
  expect(ran(from)).toEqual([["pane.close", "p4", null], ["pane.split", "p2", "down"]]);
  expect(H.state.shared[MOVES].t4).toMatchObject({ mode: "chat", phase: "saved", from: "p3", chat: "p2", pin: "p4", term: null });
  const [made] = w.herdr();
  const bottom = await w.mount(made.id, made.props);
  bottom.cx.flush(200);
  expect(runs({ from }, "pane.close")).toEqual([{ pane: "p4" }, { pane: "p3" }]);
  w.herdr();
  w.as(bottom);
  bottom.cx.flush(200);
  bottom.cx.flush(200);
  expect(bottom.v.moveDone).toBe(true);
  expect(ran(from).slice(3)).toEqual([["layout.resize", made.id, 0.818], ["pane.focus", made.id, null]]);
  // The column is asked for as the move ends, and the Chat was never closed or opened again.
  expect(H.state.shared[ASKS].t4.what).toBe("pinned");
  expect(H.state.shared[MOVES].t4).toBeUndefined();
  expect(paneIds()).toEqual(["p1", "p2", "p9", made.id]);
  expect([w.chat.v.sel, w.chat.v.follow, w.chat.v.forgotten]).toEqual([sel, false, undefined]);
  expect(H.state.shared[KEEPS]).toBeUndefined();
});

// ---- scenario 2: back to the side ----

test("e along the bottom moves the Inspector back to the right of the Chat: it asks the Chat, closes, and the Chat splits it off on the right whatever the file says by then", async () => {
  const w = await world({ settings: '{"textSize": 15, "trajectory": {"dock": "bottom", "height": 400}}' });
  const chat = w.chat;
  const sel = chat.v.turnKeys(chat.v.rows())[1];
  chat.v.sel = sel;
  chat.v.follow = false;
  const b = await inspector(w, { dock: "bottom" });
  expect(chat.v.trajPrefs).toEqual({ dock: "bottom", height: 400 });
  const from = H.log.length;
  w.at = from;
  w.key(b, "e");
  expect(ran(from)).toEqual([["pane.focus", "p2", null], ["pane.close", "p3", null]]);
  expect(H.state.shared[ASKS].t4).toMatchObject({ dock: "right" });
  await saved(1);
  // The height stays for the next time it is along the bottom.
  expect(file()).toEqual({ ...file(), textSize: 15, trajectory: { dock: "right", height: 400 } });
  w.herdr();
  // The Chat has not read the file again: it still says bottom, and the Inspector opens right.
  chat.v.trajPrefs = { dock: "bottom", height: 400 };
  w.turn(chat, 200);
  w.as(chat);
  chat.cx.flush(200);
  const [side] = w.herdr();
  expect({ from: side.from, direction: side.direction }).toEqual({ from: "p2", direction: "right" });
  expect(side.props).toMatchObject({ terminal: "t4", view: "trajectory" });
  expect([side.props.dock, side.props.move]).toEqual([undefined, undefined]);
  expect(runs({ from }, "pane.close")).toEqual([{ pane: "p3" }]);
  expect([chat.v.sel, chat.v.follow, chat.v.forgotten]).toEqual([sel, false, undefined]);
});

// ---- scenario 3: it opens where it was left ----

test("y in the Chat opens the Inspector along the bottom at the height it was left at, when the file says so", async () => {
  const w = await world({ settings: '{"trajectory": {"dock": "bottom", "height": 400}}' });
  const chat = w.chat;
  expect(chat.v.trajPrefs).toEqual({ dock: "bottom", height: 400 });
  const keys = chat.v.turnKeys(chat.v.rows());
  chat.v.sel = keys[1];
  chat.v.follow = false;
  const from = H.log.length;
  w.at = from;
  w.key(chat, "y");
  expect(ran(from)).toEqual([["pane.split", "p1", "down"]]);
  // The Chat kept its place at the press, and the press wrote nothing to the file.
  expect(H.state.shared[MOVES].t4).toMatchObject({ mode: "tab", phase: "saved", from: null, chat: "p2" });
  expect(H.state.shared[KEEPS].t4.sel).toBe(keys[1]);
  await idle();
  expect(settingsWrites).toEqual([]);
  const [made] = w.herdr();
  expect(made.props).toMatchObject({ view: "trajectory", dock: "bottom" });
  const bottom = await w.mount(made.id, made.props);
  bottom.cx.flush(200);
  expect(runs({ from }, "pane.close")).toEqual([{ pane: "p2" }]);
  w.herdr();
  w.as(bottom);
  bottom.cx.flush(200);
  const [again] = w.herdr();
  const chat2 = await w.mount(again.id, again.props);
  w.turn(chat2);
  expect([chat2.v.sel, chat2.v.follow]).toEqual([keys[1], false]);
  const at = H.log.length;
  w.as(bottom);
  bottom.cx.flush(200);
  // 400 px, as it was left: not the share.
  expect(ran(at)).toEqual([["layout.resize", again.id, 702], ["layout.resize", made.id, 400], ["pane.focus", made.id, null]]);
  expect(bottom.v.moveDone).toBe(true);
});

test("y opens the Inspector on the right when the file says right, whatever height it holds", async () => {
  const w = await world({ settings: '{"trajectory": {"dock": "right", "height": 400}}' });
  const from = H.log.length;
  w.key(w.chat, "y");
  expect(ran(from).filter(([n]) => n === "pane.split")).toEqual([["pane.split", "p2", "right"]]);
  expect(H.state.shared[MOVES]).toBeUndefined();
});

test("a drag of the bottom pane's height is written once it has held still, from a timer, with every other key kept; the heights of its own sizing are not a drag", async () => {
  const w = await world({ settings: '{"textSize": 15, "mystery": 7, "trajectory": {"dock": "bottom", "later": 1}}' });
  const b = await inspector(w, { dock: "bottom" });
  const size = (h) => { w.as(b); handlerAfterId(frame(b.v, b.cx), "threads-root", "on_size_change")({ width: 900, height: h }, b.cx); };
  // The first height it sees is not a drag, nor one right after it sized itself.
  size(300);
  b.v.dockSetAt = Date.now();
  size(340);
  expect(b.v.dragH ?? null).toBe(null);
  // Later: the reader's. Noted in the pane only.
  b.v.dockSetAt = Date.now() - 5000;
  const mine = () => JSON.stringify([MOVES, KEEPS, ASKS, CHATS, PINS, TRAJS].map((k) => H.state.shared[k]));
  const sharedWas = mine();
  size(368);
  expect(b.v.dragH.px).toBe(368 + DOCK_HEAD);
  // Not while it is still moving: draws and polls write nothing.
  for (let i = 0; i < 3; i++) { w.as(b); frame(b.v, b.cx); }
  w.turn(b);
  await idle();
  expect(settingsWrites).toEqual([]);
  expect(mine()).toBe(sharedWas);
  // Held still: the poll asks a timer, and the timer writes.
  b.v.dragH.at -= 2000;
  w.as(b);
  b.v.poll(b.cx);
  await idle();
  expect(settingsWrites).toEqual([]);
  b.cx.flush(0);
  await saved(1);
  expect(file()).toMatchObject({ textSize: 15, mystery: 7, trajectory: { dock: "bottom", later: 1, height: 400 } });
  expect(b.v.trajPrefs.height).toBe(400);
  // A drag under the floor is kept as the floor.
  b.v.dockSetAt = Date.now() - 5000;
  size(100);
  expect(b.v.dragH.px).toBe(TRAJ_MIN_H);
});

test("no draw writes shared state or the file: with a move asked for, the Chat's and the Inspector's draws change nothing", async () => {
  const w = await world({ settings: '{"trajectory": {"dock": "right"}}' });
  const insp = await inspector(w);
  w.at = H.log.length;
  w.key(insp, "e");
  await saved(1);
  const [made] = w.herdr();
  const bottom = await w.mount(made.id, made.props);
  // The move's own state, the registries and the asks (the selected turn is the panes' own
  // to share, and not the move's).
  const mine = () => JSON.stringify([MOVES, KEEPS, ASKS, CHATS, PINS, TRAJS].map((k) => H.state.shared[k]));
  const was = mine();
  const from = H.log.length;
  for (const x of [w.chat, insp, bottom]) { w.as(x); for (let i = 0; i < 3; i++) frame(x.v, x.cx); }
  expect(mine()).toBe(was);
  expect(ran(from)).toEqual([]);
  await idle();
  expect(settingsWrites.length).toBe(1);
});

// ---- the Inspector with no Chat ----

test("an Inspector with no Chat moves under its terminal and back: a new pane each way, which closes the old one, and still alone", async () => {
  const w = await world();
  // No Chat: its pane and its entry gone.
  H.state.panes = H.state.panes.filter((p) => p.pane !== "p2");
  H.state.shared[CHATS] = {};
  w.views.delete("p2");
  const insp = await inspector(w, { alone: true });
  let from = H.log.length;
  w.at = from;
  w.key(insp, "e");
  expect(ran(from)).toEqual([["pane.split", "p1", "down"]]);
  const [made] = w.herdr();
  expect(made.props).toMatchObject({ view: "trajectory", dock: "bottom", alone: true });
  expect(H.state.shared[MOVES].t4).toMatchObject({ mode: "alone", from: "p3", chat: null });
  const bottom = await w.mount(made.id, made.props);
  bottom.v.rootH = 400;
  bottom.cx.flush(200);
  bottom.cx.flush(200);
  expect(ran(from).slice(1)).toEqual([["pane.close", "p3", null], ["layout.resize", made.id, 0.818], ["pane.focus", made.id, null]]);
  expect([bottom.v.alone, bottom.v.moveDone]).toEqual([true, true]);
  w.herdr();
  expect(H.state.shared[TRAJS].t4).toEqual({ pane: made.id, dock: "bottom", alone: true });
  // And back: split right from the terminal, alone, and the new pane closes the bottom one.
  from = H.log.length;
  w.key(bottom, "e");
  expect(ran(from)).toEqual([["pane.split", "p1", "right"]]);
  const [side] = w.herdr();
  expect(side.props).toMatchObject({ view: "trajectory", alone: true });
  expect(side.props.dock).toBeUndefined();
  const right = await w.mount(side.id, side.props);
  right.cx.flush(200);
  expect(ran(from).slice(1)).toEqual([["pane.close", made.id, null]]);
  expect([right.v.alone, right.v.trajDock, right.v.moveDone, right.v.aloneFit]).toEqual([true, "right", true, true]);
  expect(paneIds().includes("p1")).toBe(true);
});

test("the dock button is in the Inspector's own pane, names where it goes, and does what e does", async () => {
  const w = await world();
  const insp = await inspector(w);
  w.as(insp);
  const c = frame(insp.v, insp.cx);
  expect(c.some((e) => e[0] === "id" && e[1] === "th-traj-dock")).toBe(true);
  expect(c.filter((e) => e[0] === "tooltip").map((e) => e[1])).toContain("Move to the bottom of the tab (e)");
  const from = H.log.length;
  ownOf(c, "th-traj-dock").find((e) => e[0] === "on_click").at(-1)({}, insp.cx);
  expect(ran(from)).toEqual([["pane.split", "p1", "down"]]);
  // In the Chat's own pane there is no pane to move, and no button.
  const solo = await world();
  solo.chat.v.paneW = 300;
  solo.chat.v.width = 300;
  solo.key(solo.chat, "y");
  expect(solo.chat.v.traj).toBe(true);
  expect(frame(solo.chat.v, solo.chat.cx).some((e) => e[0] === "id" && e[1] === "th-traj-dock")).toBe(false);
  const f2 = H.log.length;
  solo.key(solo.chat, "e");
  expect(ran(f2)).toEqual([]);
});
