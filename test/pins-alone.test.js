// bun test: a Pinned pane on a long session asks for each pin from before the turns held by its
// stable id, and holds that turn with none of the turns between (mods/agent-threads/pinload.js).
// Before, it brought every turn from its oldest pin on. The real session server answers, on a fake
// machine (test/endwin-harness.js). Made-up sessions only.
import { afterEach, expect, test } from "bun:test";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { allPins, draw, fakeMachine, frameTree, H, keyEv, PINS, saved, setup } from "./render-harness.js";
import { claudeOn, cleanup, endServer, heldRead, ID2, idle, older, paneOn, place, prompts, range, secondPane, session, sleep, turnLines, waitFor } from "./endwin-harness.js";
import { cutHead, dropApart, droppedOf, putApart, sessionBytes } from "../mods/agent-threads/budget.js";
import { apartOf } from "../mods/agent-threads/core/held.js";
import { letGo, letGoNow, passedBy, winOf } from "../mods/agent-threads/endwin.js";
import { parseSenders } from "../mods/agent-threads/core/senders.js";
import { newPin } from "../mods/agent-threads/pins.js";
import { parseSeq } from "../mods/agent-threads/server/protocol.js";

setup();
afterEach(cleanup);

const START = Date.UTC(2026, 10, 1, 9, 0, 0);
// A pin as if made while its turn was held: its id has the time and prompt of the session's line.
function pinOn(n, prompt = `prompt ${n}`, more = {}) {
  const t = { n, ts: START + 2 * n * 1000, prompt, after: [], sender: { kind: "you" } };
  return { ...newPin([t], t, 1), seen: { len: 1e6, fu: 0 }, ...more };
}
function setPins(w, pins, s = w.s) {
  for (const { v } of [w.chat, w.side].filter(Boolean)) {
    v.pinStore.sessions[v.sessionKey(s)] = { at: 1, pins };
    v.pinVer = (v.pinVer ?? 0) + 1;
  }
}
async function chatAndPins(n, st = {}, src = session(n)) {
  const m = fakeMachine("m1");
  const file = claudeOn(m, src);
  endServer("m1", st);
  const chat = await paneOn("m1/t4");
  const side = await secondPane("m1/t4", "pinned");
  const s = chat.v.current();
  expect([side.v.current() === s, side.v.mem.kind]).toEqual([true, "pinned"]);
  return { m, st, s, chat, side, file };
}
// What the panes ask on their own: some draws' worth of checks of both, until nothing is due.
async function settle({ s, chat, side }) {
  let same = 0;
  for (let i = 0, was = ""; i < 80 && same < 3; i++) {
    side.v.olderCheck(side.cx);
    chat.v.olderCheck(chat.cx);
    await sleep(20);
    await waitFor(() => idle(chat.v, s) && !winOf(s).pinOut);
    const now = `${droppedOf(s)} ${[...(apartOf(s.turns)?.keys() ?? [])]} ${side.v.olderNow()}`;
    same = now === was ? same + 1 : 0;
    was = now;
  }
}
const asked = (st) => st.reqs.filter((r) => r.op === "turn" && r.turn_id != null && !(r.at > 0)).map((r) => Number(r.turn_id.split("|")[0]) - START / 1000).map((x) => x / 2);
const shown = (w) => w.side.v.pinnedAll().map((p) => [p.pin.n, p.turn?.prompt ?? null, p.key, p.state]);
// Reads what the file gained, in the Chat, as a push does.
async function read({ s, chat }) {
  const was = s.cursor.seq;
  chat.v.read(chat.cx);
  expect(await waitFor(() => s.cursor.seq !== was && !chat.v.reading)).toBe(true);
}
// A session of n turns whose turn 40 ran a command with no output yet. late() writes it.
function withCall(n, extra = {}) {
  const src = session(n, extra);
  const lines = readFileSync(src, "utf8").trimEnd().split("\n");
  const ask = JSON.parse(lines[78]);
  const say = JSON.parse(lines[79]);
  lines.splice(79, 0, JSON.stringify({ ...say, message: { ...say.message, id: "msg_call", stop_reason: "tool_use", content: [{ type: "tool_use", id: "toolu_a", name: "Bash", input: { command: "ls" } }] } }));
  writeFileSync(src, `${lines.join("\n")}\n`);
  const late = (file) => appendFileSync(file, `${JSON.stringify({ ...ask, timestamp: new Date(START + 9e6).toISOString(), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_a", content: "late words", is_error: true }] } })}\n`);
  return { src, late };
}
const steps = (w) => JSON.stringify(w.side.v.pinnedAll()[0].turn?.steps);

test("old pins come alone: two requests, no page, and none of the turns between", async () => {
  const w = await chatAndPins(3000);
  setPins(w, [pinOn(40), pinOn(900), pinOn(2980)]);
  expect(shown(w).map((x) => x[3])).toEqual(["loading", "loading", "quiet"]);
  await settle(w);
  expect(shown(w)).toEqual([[40, "prompt 40", "0:-2910", "quiet"], [900, "prompt 900", "0:-2050", "quiet"], [2980, "prompt 2980", "0:30", "quiet"]]);
  expect(asked(w.st)).toEqual([40, 900]);
  expect(older(w.st)).toEqual([]);
  expect([w.s.turns.length, apartOf(w.s.turns).size]).toEqual([50, 2]);
  // Both panes count what it takes.
  for (const { v } of [w.chat, w.side]) expect(v.mem.bytes).toBe(v.heldBytes());
  // Its row is drawn under its number in the session.
  const text = JSON.stringify(w.side.v.rows().map((r) => [r.kind, r.turn ? w.side.v.no(r.turn) : null]));
  for (const n of [40, 900, 2980]) expect(text).toContain(`"${n}"`);
  frameTree(w.side.v, w.side.cx);
  // The Chat does not list them, and offers to load back to them.
  expect(w.chat.v.pinnedAll().map((p) => [p.key, p.state])).toEqual([[null, "beyond"], [null, "beyond"], ["0:30", "quiet"]]);
  await settle(w);
  expect(asked(w.st).length).toBe(2);
});

test("an open pin stays open and selected while the Chat loads back past it and lets the turns go", async () => {
  const w = await chatAndPins(400);
  setPins(w, [pinOn(340)]);
  await settle(w);
  expect(w.side.v.goPin(0, w.side.cx)).toBe(true);
  const at = () => { const { v } = w.side; return [v.sel, [...v.open], v.findTurn(v.sel)?.prompt, w.s.turns.length, apartOf(w.s.turns)?.size ?? 0]; };
  expect(at()).toEqual(["0:-10", ["0:-10"], "prompt 340", 50, 1]);
  place(w.chat.v, "0:1", "0:1");
  w.chat.v.olderCheck(w.chat.cx);
  await waitFor(() => w.s.turns.length > 50 && idle(w.chat.v, w.s));
  expect(at()).toEqual(["0:40", ["0:40"], "prompt 340", 100, 0]);
  expect(asked(w.st)).toEqual([340]);
});

test("a pin's change reaches it, also one that comes while its text is on the way", async () => {
  const { src, late } = withCall(400);
  const w = await chatAndPins(400, {}, src);
  let go;
  const gate = new Promise((r) => { go = r; });
  const real = H.rpcHook;
  let hold = true;
  H.rpcHook = async (on, req) => { const r = await real(on, req); if (hold && req.op === "turn") { hold = false; await gate; } return r; };
  setPins(w, [pinOn(40)]);
  w.side.v.olderCheck(w.side.cx);
  expect(await waitFor(() => !hold)).toBe(true);
  late(w.file);
  await read(w);
  go();
  await settle(w);
  // The first text was from before the change, which the pane's read passed over: asked again.
  expect(asked(w.st)).toEqual([40, 40]);
  const now = steps(w);
  expect(now).toBeTruthy();
  // Without the change its steps are others, and one that comes later is taken from the read itself.
  cleanup();
  const plain = await chatAndPins(400, {}, src);
  setPins(plain, [pinOn(40)]);
  await settle(plain);
  expect(steps(plain)).not.toBe(now);
  late(plain.file);
  await read(plain);
  expect(steps(plain)).toBe(now);
  expect(asked(plain.st)).toEqual([40]);
});

test("a change read while the pin's turn is in the run counts too, when the turn is let go again before its text is here", async () => {
  const { src, late } = withCall(400);
  const w = await chatAndPins(400, {}, src);
  const real = H.rpcHook;
  let go;
  H.rpcHook = async (on, req) => { const r = await real(on, req); if (req.op === "turn" && !go) await new Promise((done) => { go = done; }); return r; };
  setPins(w, [pinOn(40)]);
  w.side.v.olderCheck(w.side.cx);
  await waitFor(() => Boolean(go));
  while (droppedOf(w.s) >= 40) { place(w.chat.v, "0:1", "0:1"); w.chat.v.olderCheck(w.chat.cx); await sleep(10); await waitFor(() => idle(w.chat.v, w.s)); }
  late(w.file);
  await read(w);
  w.side.v.trimmedAll(w.s, cutHead(w.s, 200));
  go();
  await settle(w);
  expect(steps(w)).toContain("late words");
  expect(asked(w.st)).toEqual([40, 40]);
});

for (const [again, name, later, n] of [
  [true, "made before the reply the pane is taking in is asked for again when that reply changed its turn", 5, 40],
  [false, "made before the reply the pane is taking in is taken when that reply was about other turns", 5, 39],
  [false, "that has the change the pane read meanwhile already is taken", 0, 40],
]) test(`a text ${name}`, async () => {
  const w = await chatAndPins(400);
  const real = H.rpcHook;
  let first = true;
  H.rpcHook = async (on, req) => {
    const r = await real(on, req);
    // A reply of a later state is in, and its cursor is not the pane's yet.
    if (req.op === "turn" && first) { first = false; w.s.srvV += later; passedBy(w.s, n); setTimeout(() => { w.s.srvV -= later; }, 60); }
    return r;
  };
  setPins(w, [pinOn(40)]);
  await settle(w);
  expect(asked(w.st).length > 1).toBe(again);
  expect(shown(w)[0][1]).toBe("prompt 40");
});

test("a pin that is gone takes one request, says so, and loads nothing", async () => {
  const w = await chatAndPins(700);
  setPins(w, [pinOn(690, "other words", { n: 40 }), pinOn(300, "never sent")]);
  await settle(w);
  expect(shown(w).map((x) => x[3])).toEqual(["gone", "gone"]);
  expect([asked(w.st).length, older(w.st).length, w.s.turns.length]).toEqual([2, 0, 50]);
  w.side.v.goPin(0, w.side.cx);
  expect(w.side.v.toast.text).toContain("is no longer in this session");
  await settle(w);
  expect([asked(w.st).length, older(w.st).length]).toEqual([2, 0]);
});

test("the list says that a pin is gone once the server said so, with nothing else new in the session", async () => {
  const w = await chatAndPins(700);
  setPins(w, [pinOn(300, "never sent"), pinOn(701, "not yet")]);
  const lines = () => w.side.v.rows().map((r) => r.text);
  expect(lines()).toEqual(["1 · #300 · reading this session…", "2 · #701 · reading this session…"]);
  const was = [w.s.version, w.s.turns.length, w.side.v.pinVer];
  await settle(w);
  expect(lines()).toEqual(["1 · #300 is no longer in this session. Click to unpin it.", "2 · #701 is no longer in this session. Click to unpin it."]);
  // The answer was all that was new: no turn came or changed that would have made the rows anew.
  expect([w.s.version, w.s.turns.length, w.side.v.pinVer]).toEqual(was);
  // Looked at again with nothing new, the rows stay as they are.
  const key = w.side.v.rowsKey;
  await settle(w);
  lines();
  expect(w.side.v.rowsKey).toBe(key);
  // The turn of one of them comes after all: it is shown, and only the other one's line stays.
  appendFileSync(w.file, turnLines(701, 701, { prompt: () => "not yet" }));
  await read(w);
  expect(w.side.v.rows().filter((r) => r.kind === "turn").map((r) => r.turn.prompt)).toEqual(["not yet"]);
  expect(lines().filter(Boolean)).toEqual(["1 · #300 is no longer in this session. Click to unpin it."]);
});

test("a second Pinned pane on the session says that a pin is gone too, when the first one asked", async () => {
  const w = await chatAndPins(700);
  const two = await secondPane("m1/t4", "pinned");
  setPins(w, [pinOn(300, "never sent")]);
  setPins({ s: w.s, side: two }, [pinOn(300, "never sent")]);
  const lines = () => two.v.rows().map((r) => r.text);
  expect(lines()).toEqual(["1 · #300 · reading this session…"]);
  two.v.shareDue = false;
  let draws = 0;
  two.cx.notify = () => { draws++; };
  w.side.v.olderCheck(w.side.cx);
  expect(await waitFor(() => shown(w)[0][3] === "gone")).toBe(true);
  expect([asked(w.st).length, draws]).toEqual([1, 0]);
  // Its own clock asks for the draw: nobody has to touch it.
  for (const e of two.cx.everies) await e.fn(two.cx);
  expect(draws).toBeGreaterThan(0);
  expect(lines()).toEqual(["1 · #300 is no longer in this session. Click to unpin it."]);
});

test("a pin whose number is another turn's by now is found by its id", async () => {
  const w = await chatAndPins(700);
  setPins(w, [pinOn(300, undefined, { n: 9999 }), pinOn(200, undefined, { n: null })]);
  await settle(w);
  expect(shown(w).map((x) => [x[0], x[1]])).toEqual([[200, "prompt 200"], [300, "prompt 300"]]);
  expect(older(w.st)).toEqual([]);
});

test("going to a pin that is on its way goes there once it is held, unless its reader moved", async () => {
  const w = await chatAndPins(700);
  setPins(w, [pinOn(100), pinOn(300)]);
  expect(w.side.v.goPin(1, w.side.cx)).toBe(true);
  await settle(w);
  // It was asked for first.
  expect(asked(w.st)).toEqual([300, 100]);
  expect([w.side.v.sel, [...w.side.v.open]]).toEqual(["0:-350", ["0:-350"]]);
  setPins(w, [pinOn(100), pinOn(300), pinOn(200)]);
  w.side.v.goPin(1, w.side.cx);
  w.side.v.readerMoved();
  await settle(w);
  expect(w.side.v.sel).toBe("0:-350");
  expect(older(w.st)).toEqual([]);
});

test("a pin the reader takes off, and the pins of a pane that closed, are let go", async () => {
  const w = await chatAndPins(700);
  setPins(w, [pinOn(100), pinOn(300)]);
  await settle(w);
  w.side.v.goPin(1, w.side.cx);
  const both = sessionBytes(w.s, 4);
  setPins(w, [pinOn(100)]);
  expect(w.side.v.olderNow()).toBe(true);
  await settle(w);
  expect([...apartOf(w.s.turns).values()].map((t) => t.prompt)).toEqual(["prompt 100"]);
  expect([w.side.v.sel, w.side.v.open.size, sessionBytes(w.s, 4) < both]).toEqual([null, 0, true]);
  // Back again (an undo): asked for again.
  setPins(w, [pinOn(100), pinOn(300)]);
  await settle(w);
  expect(shown(w).map((x) => x[1])).toEqual(["prompt 100", "prompt 300"]);
  w.side.v.close();
  w.chat.v.olderCheck(w.chat.cx);
  expect(apartOf(w.s.turns)).toBe(null);
  expect(w.s.turns.length).toBe(50);
});

test("after Retry the open pin is back, open and in place, with no page loaded for it", async () => {
  const w = await chatAndPins(700);
  setPins(w, [pinOn(100)]);
  await settle(w);
  w.side.v.goPin(0, w.side.cx);
  Object.assign(w.side.v, { toBottom: false, scrollTo: null, topKey: w.side.v.sel });
  const before = older(w.st).length;
  w.chat.v.restart(w.s, true);
  expect(apartOf(w.s.turns)).toBe(null);
  w.chat.v.read(w.chat.cx);
  await waitFor(() => w.s.loaded && idle(w.chat.v, w.s));
  await settle(w);
  expect(shown(w)).toEqual([[100, "prompt 100", "0:-550", "quiet"]]);
  expect([w.side.v.sel, [...w.side.v.open], w.s.turns.length, older(w.st).length]).toEqual(["0:-550", ["0:-550"], 50, before]);
});

test("a server that was replaced is asked once for each pin, and the open pin stays meanwhile", async () => {
  const w = await chatAndPins(700);
  setPins(w, [pinOn(100), pinOn(300)]);
  await settle(w);
  w.side.v.goPin(0, w.side.cx);
  const run = () => parseSeq(w.s.cursor?.seq)?.gen;
  const was = run();
  const seen = new Set();
  const look = () => seen.add(`${w.side.v.sel} ${w.side.v.findTurn(w.side.v.sel)?.prompt}`);
  w.st.replace();
  w.chat.v.read(w.chat.cx);
  expect(await waitFor(() => { look(); return run() !== was && idle(w.chat.v, w.s); })).toBe(true);
  await settle(w);
  look();
  expect([...seen]).toEqual(["0:-550 prompt 100"]);
  expect(asked(w.st)).toEqual([100, 300, 100, 300]);
  expect([older(w.st).length, w.s.turns.length]).toEqual([0, 50]);
});

test("a server replaced after many turns came loads one page of them, not all back to where the old window began", async () => {
  const w = await chatAndPins(400);
  setPins(w, [pinOn(100)]);
  await settle(w);
  // 700 turns came meanwhile: the window opens at the newest, and the pin needs none before.
  appendFileSync(w.file, turnLines(401, 1100));
  const was = older(w.st).length;
  const gen = () => parseSeq(w.s.cursor?.seq)?.gen;
  const run = gen();
  w.st.replace();
  w.chat.v.read(w.chat.cx);
  expect(await waitFor(() => gen() !== run && idle(w.chat.v, w.s))).toBe(true);
  await settle(w);
  expect(older(w.st).length - was).toBeLessThanOrEqual(1);
  expect(shown(w)[0].slice(0, 2)).toEqual([100, "prompt 100"]);
  expect(prompts(w.s).at(-1)).toBe("prompt 1100");
});

test("the turn that has a pin's answer comes with it, and goes with it", async () => {
  const w = await chatAndPins(700);
  const real = H.rpcHook;
  // The server says turn 100 was answered in turn 103.
  H.rpcHook = async (on, req) => {
    const r = await real(on, req);
    if (req.op !== "turn" || !r.ok?.json || r.ok.n !== 100) return r;
    const json = JSON.stringify({ ...JSON.parse(r.ok.json), answeredBy: 103 });
    return { ...r, ok: { ...r.ok, json, of: json.length } };
  };
  setPins(w, [pinOn(100)]);
  await settle(w);
  expect([...apartOf(w.s.turns).values()].map((t) => [t.prompt, t.answeredBy])).toEqual([["prompt 100", -547], ["prompt 103", null]]);
  expect(older(w.st).length).toBe(0);
  // One that is held already, as a pin too, is not asked for again.
  const all = () => w.st.reqs.filter((r) => r.op === "turn").length;
  setPins(w, []);
  await settle(w);
  expect(apartOf(w.s.turns)).toBe(null);
  setPins(w, [pinOn(103)]);
  await settle(w);
  const was = all();
  setPins(w, [pinOn(103), pinOn(100)]);
  await settle(w);
  expect([all() - was, apartOf(w.s.turns).size]).toEqual([1, 2]);
});

test("sender rules mark a pin that comes, and a pin with no time still brings the turns before", async () => {
  const w = await chatAndPins(700);
  w.s.senders = parseSenders([{ prefix: "{name} 100" }]).rules;
  setPins(w, [pinOn(100)]);
  await settle(w);
  expect(w.side.v.pinnedAll()[0].turn.agent).toBe(true);
  setPins(w, [{ ...pinOn(600), id: `-|${pinOn(600).id.split("|")[1]}|1` }]);
  await settle(w);
  expect(asked(w.st)).toEqual([100]);
  expect(older(w.st).length).toBeGreaterThan(0);
});

test("a pin of a file the server cannot read, or has not read to its end, is not called gone", async () => {
  const w = await chatAndPins(700);
  w.side.v.olderWait = [20, 20];
  const real = H.rpcHook;
  const say = [{ loaded: false }, { missing: true }, null];
  H.rpcHook = async (on, req) => {
    const r = await real(on, req);
    const more = req.op === "turn" ? say.shift() : null;
    return more ? { ...r, ok: { ...r.ok, n: null, json: "", at: 0, of: 0, tv: null, ...more } } : r;
  };
  setPins(w, [pinOn(100)]);
  const states = new Set();
  expect(await waitFor(() => { w.side.v.olderCheck(w.side.cx); states.add(shown(w)[0][3]); return shown(w)[0][1]; }, 5000)).toBeTruthy();
  expect([...states]).toEqual(["loading", "quiet"]);
});

// Checks of the Pinned pane alone for ms, with pauses of 20 ms after a failure: what it asks in that time.
async function askFor(w, ms, every = 25, more = () => {}) {
  w.side.v.olderWait = [20, 20];
  for (const end = Date.now() + ms; Date.now() < end; await sleep(every)) { more(); w.side.v.olderCheck(w.side.cx); }
}
const ids = (st) => st.reqs.filter((r) => r.op === "turn" && r.turn_id != null && !(r.at > 0)).length;
// The server is another one from here on, and the Chat has read from it.
async function replaced(w) {
  const gen = () => parseSeq(w.s.cursor?.seq)?.gen;
  const was = gen();
  w.st.replace();
  w.chat.v.read(w.chat.cx);
  expect(await waitFor(() => gen() !== was && idle(w.chat.v, w.s))).toBe(true);
  await settle(w);
}

test("a held pin whose turn went from the file is gone after the server was replaced, and one whose number changed has its new one", async () => {
  const w = await chatAndPins(400);
  setPins(w, [pinOn(100), pinOn(200)]);
  await settle(w);
  w.side.v.open.add("0:-250");
  // Turn 100 has other words now, and turn 150 went; one came after turn 250, so 200 is 199.
  const lines = readFileSync(w.file, "utf8").replace('"prompt 100"', '"other words"').split("\n");
  const two = lines.splice(298, 2);
  const at = JSON.parse(lines[498]).timestamp;
  lines.splice(498, 0, ...two.map((x) => JSON.stringify({ ...JSON.parse(x), timestamp: at }).replace("prompt 150", "a new one")));
  writeFileSync(w.file, lines.join("\n"));
  await replaced(w);
  const cut = droppedOf(w.s);
  expect(shown(w)).toEqual([[100, null, null, "gone"], [199, "prompt 200", `0:${199 - cut}`, "quiet"]]);
  expect([...apartOf(w.s.turns).keys()]).toEqual([199 - cut]);
  expect([100 - cut, [...w.side.v.open]]).toEqual([-250, []]);
});

test("a pin brought to a copy of the session whose prompts have new times is found by its number", async () => {
  const w = await chatAndPins(400);
  w.s.leftFile = "/w/left.jsonl";
  const old = (n) => ({ ...pinOn(n), id: `1000|${pinOn(n).id.split("|")[1]}|1` });
  setPins(w, [old(300), pinOn(320)]);
  await settle(w);
  expect(shown(w).map((x) => [x[0], x[1], x[3]])).toEqual([[300, "prompt 300", "quiet"], [320, "prompt 320", "quiet"]]);
  // By the pages back to it, and no further.
  expect([droppedOf(w.s), w.side.v.olderNow()]).toEqual([299, false]);
});

test("a pin the server cannot answer does not hold up the ones after it, and is asked for more and more seldom", async () => {
  const w = await chatAndPins(400);
  const real = H.rpcHook;
  let tries = 0;
  H.rpcHook = async (on, req) => {
    if (req.op !== "turn" || req.turn_id !== pinOn(40).id) return real(on, req);
    tries++;
    return { id: req.id, v: 1, error: { code: "internal", message: "made up" } };
  };
  setPins(w, [pinOn(40), pinOn(100), pinOn(200)]);
  w.side.v.olderWait = [20, 5000];
  for (let i = 0; i < 40; i++) { w.side.v.olderCheck(w.side.cx); await sleep(20); }
  expect(shown(w).map((x) => [x[0], x[3]])).toEqual([[40, "loading"], [100, "quiet"], [200, "quiet"]]);
  expect(tries).toBe(2);
});

test("a session that goes on while a pin's text is on the way has the pin at its first answer", async () => {
  const w = await chatAndPins(400);
  const real = H.rpcHook;
  H.rpcHook = async (on, req) => { const r = await real(on, req); if (req.op === "turn") await sleep(300); return r; };
  setPins(w, [pinOn(40), pinOn(100)]);
  let n = 400;
  await askFor(w, 1200, 60, () => { n++; appendFileSync(w.file, turnLines(n, n)); w.chat.v.read(w.chat.cx); });
  expect(shown(w).map((x) => x[1])).toEqual(["prompt 40", "prompt 100"]);
  expect(ids(w.st)).toBe(2);
  expect(prompts(w.s).at(-1)).not.toBe("prompt 400");
});

test("old turns are let go with their pins open: the pins stay as they are, and nothing is asked for", async () => {
  const { src, late } = withCall(400);
  const w = await chatAndPins(400, {}, src);
  // The Chat's reader goes back to the first turn, and one in the Pinned pane opens two pins.
  while (droppedOf(w.s)) { place(w.chat.v, "0:1", "0:1"); w.chat.v.olderCheck(w.chat.cx); await sleep(10); await waitFor(() => idle(w.chat.v, w.s)); }
  setPins(w, [pinOn(40), pinOn(150), pinOn(390)]);
  w.side.v.goPin(1, w.side.cx);
  w.side.v.goPin(0, w.side.cx);
  const [one, two] = w.side.v.pinnedAll().map((p) => p.turn);
  const reqs = w.st.reqs.length;
  place(w.chat.v, null, null, true);
  // The Chat lets go of them, for the Pinned pane too.
  w.chat.v.olderCheck(w.chat.cx);
  expect(w.s.turns.length).toBe(200);
  await settle(w);
  const now = () => [w.s.turns.length, w.side.v.sel, [...w.side.v.open].sort(), shown(w).map((x) => [x[0], x[1], x[3]])];
  expect(now()).toEqual([200, "0:-160", ["0:-160", "0:-50"], [[40, "prompt 40", "quiet"], [150, "prompt 150", "quiet"], [390, "prompt 390", "quiet"]]]);
  expect(w.side.v.pinnedAll().slice(0, 2).map((p) => p.turn)).toEqual([one, two]);
  expect([...apartOf(w.s.turns).values()]).toEqual([one, two]);
  expect(w.st.reqs.slice(reqs).filter((r) => r.op === "turn" || r.before != null)).toEqual([]);
  expect(w.side.v.mem.bytes).toBe(w.side.v.heldBytes());
  // A late change reaches it from the read itself.
  late(w.file);
  await read(w);
  expect([steps(w).includes("late words"), asked(w.st)]).toEqual([true, []]);
  // Back in the run with the Chat's pages, and let go again.
  while (droppedOf(w.s) > 100) { place(w.chat.v, "0:1", "0:1"); w.chat.v.olderCheck(w.chat.cx); await sleep(10); await waitFor(() => idle(w.chat.v, w.s)); }
  expect([...apartOf(w.s.turns).values()].map((t) => t.prompt)).toEqual(["prompt 40"]);
  place(w.chat.v, null, null, true);
  await settle(w);
  expect([w.s.turns.length, shown(w).map((x) => x[1])]).toEqual([200, ["prompt 40", "prompt 150", "prompt 390"]]);
  // Both go with their pins, and with the pane.
  setPins(w, [pinOn(40)]);
  await settle(w);
  expect([...apartOf(w.s.turns).values()].map((t) => t.prompt)).toEqual(["prompt 40"]);
  w.side.v.close();
  w.chat.v.olderCheck(w.chat.cx);
  expect([apartOf(w.s.turns), asked(w.st)]).toEqual([null, []]);
});

test("a Chat's selected turn that goes, pinned or not, leaves the newest turn selected, and p pins that one", async () => {
  const w = await chatAndPins(400);
  const { v, cx } = w.chat;
  while (droppedOf(w.s)) { place(v, "0:1", "0:1"); v.olderCheck(cx); await sleep(10); await waitFor(() => idle(v, w.s)); }
  setPins(w, [newPin(w.s.turns, w.s.turns[39], 1)]);
  place(v, null, null, true);
  v.sel = "0:40";
  v.open.add("0:40");
  v.olderCheck(cx);
  expect([w.s.turns.length, [...apartOf(w.s.turns).keys()]]).toEqual([200, [-160]]);
  for (let i = 0; i < 5; i++) { draw(v, cx); cx.flush(100); }
  // The turn is held for the Pinned pane, and the Chat has no row for it.
  expect([v.sel, [...v.open]]).toEqual(["0:200", []]);
  v.key(keyEv("p"), cx);
  expect(v.pinsIn(w.s).map((x) => x.n)).toEqual([40, 400]);
});

test("a Chat back from its own Inspector, whose turn went with the old server's window, has no turn selected that it has no row for", async () => {
  const w = await chatAndPins(400, {}, session(400, { reply: (k) => `reply ${k} ${"x".repeat(500)}` }));
  const { v, cx } = w.chat;
  Object.assign(v, { width: 900, paneW: 900, rootH: 700, listH: 600 });
  while (droppedOf(w.s)) { place(v, "0:1", "0:1"); v.olderCheck(cx); await sleep(10); await waitFor(() => idle(v, w.s)); }
  setPins(w, [newPin(w.s.turns, w.s.turns[39], 1)]);
  Object.assign(v, { follow: false, sel: "0:40", topKey: "0:38", toBottom: false, bottomShown: false, scrollTo: null });
  v.enterTraj();
  for (let i = 0; i < 4; i++) { draw(v, cx); await sleep(5); }
  // The new server's first answer does not reach back to the pin, and the pages before fail.
  Object.assign(w.st, { failOlder: 1e9, max: 65536 });
  appendFileSync(w.file, turnLines(401, 402));
  w.st.replace();
  v.read(cx);
  expect(await waitFor(() => droppedOf(w.s) > 40 && w.s.turns.length + droppedOf(w.s) === 402, 4000)).toBe(true);
  for (let i = 0; i < 6; i++) { for (const p of [w.chat, w.side]) p.v.olderCheck(p.cx); await sleep(10); }
  v.leaveTraj();
  for (let i = 0; i < 5; i++) { draw(v, cx); cx.flush(100); }
  expect(v.sel == null || v.turnKeys(v.allRows()).includes(v.sel)).toBe(true);
  v.key(keyEv("p"), cx);
  expect(v.pinsIn(w.s).filter((x) => x.n === 40).length).toBe(1);
});

test("a pin and its answer, both in the turns that go, both stay", async () => {
  const w = await chatAndPins(400);
  while (droppedOf(w.s)) { place(w.chat.v, "0:1", "0:1"); w.chat.v.olderCheck(w.chat.cx); await sleep(10); await waitFor(() => idle(w.chat.v, w.s)); }
  w.s.turns[99].answeredBy = 103;
  setPins(w, [pinOn(100)]);
  place(w.chat.v, null, null, true);
  await settle(w);
  expect([...apartOf(w.s.turns).values()].map((t) => [t.prompt, t.n, t.answeredBy ?? null])).toEqual([["prompt 100", -100, -97], ["prompt 103", -97, null]]);
  expect([w.s.turns.length, w.st.reqs.filter((r) => r.op === "turn").length]).toEqual([200, 0]);
});

test("an open pin stays on screen while a replaced server's window takes the place of a longer one", async () => {
  // Turns of 8 KB, so one reply holds fewer than the panes do.
  const long = { reply: (k) => `reply ${k} ${"word ".repeat(1600)}` };
  const w = await chatAndPins(400, {}, session(400, long));
  while (droppedOf(w.s) > 340) { place(w.chat.v, "0:1", "0:1"); w.chat.v.olderCheck(w.chat.cx); await sleep(10); await waitFor(() => idle(w.chat.v, w.s)); }
  setPins(w, [pinOn(360), pinOn(395)]);
  w.side.v.goPin(0, w.side.cx);
  place(w.chat.v, null, null, true);
  const was = droppedOf(w.s);
  const seen = new Set();
  const look = () => { seen.add([w.side.v.findTurn(w.side.v.sel)?.prompt, w.side.v.open.has(w.side.v.sel), ...shown(w).map((x) => x[3])].join(" ")); };
  look();
  appendFileSync(w.file, turnLines(401, 450, long));
  w.st.replace();
  w.chat.v.read(w.chat.cx);
  expect(await waitFor(() => { look(); return prompts(w.s).at(-1) === "prompt 450" && idle(w.chat.v, w.s); })).toBe(true);
  for (let i = 0; i < 20; i++) { look(); w.side.v.olderCheck(w.side.cx); look(); await sleep(10); }
  expect([...seen]).toEqual(["prompt 360 true quiet quiet"]);
  // It left the run, and the new server was asked for it once.
  expect([droppedOf(w.s) > was, droppedOf(w.s) >= 360, asked(w.st)]).toEqual([true, true, [360]]);
});

test("what is known of the pins that do not leave the run is left as it is", async () => {
  const w = await chatAndPins(400);
  setPins(w, [pinOn(340), pinOn(360), pinOn(352)]);
  await settle(w);
  const of = (n) => winOf(w.s).pins.get(pinOn(n).id)?.had;
  // One beside the run that another server is still to be asked for, and one that comes with pages.
  winOf(w.s).pins.get(pinOn(340).id).had = undefined;
  winOf(w.s).pins.set(pinOn(360).id, { had: "page", at: 0, fails: 0 });
  expect(letGoNow(w.s, 3, w.side.v)).toBe(3);
  expect([of(340), of(360), of(352)]).toEqual([undefined, "page", true]);
  expect([...apartOf(w.s.turns).values()].map((t) => t.prompt)).toEqual(["prompt 340", "prompt 352"]);
});

test("the answer of a pin beside the run stays with it when the turns around the answer go", async () => {
  const w = await chatAndPins(700);
  while (droppedOf(w.s) > 350) { place(w.chat.v, "0:1", "0:1"); w.chat.v.olderCheck(w.chat.cx); await sleep(10); await waitFor(() => idle(w.chat.v, w.s)); }
  const cut = droppedOf(w.s);
  const real = H.rpcHook;
  // The server says turn 340 was answered in turn 475.
  H.rpcHook = async (on, req) => {
    const r = await real(on, req);
    if (req.op !== "turn" || r.ok?.n !== 340 || !r.ok.json) return r;
    const json = JSON.stringify({ ...JSON.parse(r.ok.json), answeredBy: 475 });
    return { ...r, ok: { ...r.ok, json, of: json.length } };
  };
  setPins(w, [pinOn(340)]);
  await settle(w);
  const answer = () => w.side.v.findTurn(`0:${w.side.v.pinnedAll()[0].turn.answeredBy}`)?.prompt;
  expect([cut < 340 || answer(), droppedOf(w.s)]).toEqual(["prompt 475", cut]);
  place(w.chat.v, null, null, true);
  await settle(w);
  expect([answer(), droppedOf(w.s)]).toEqual(["prompt 475", 500]);
  expect([...apartOf(w.s.turns).values()].map((t) => t.prompt)).toEqual(["prompt 340", "prompt 475"]);
});

test("of two equal prompts in one second, on either side of the first turn held, the later one's pin is found", async () => {
  const src = session(400, { prompt: (k) => (k === 350 || k === 351 ? "go" : `prompt ${k}`) });
  const lines = readFileSync(src, "utf8").split("\n");
  const at = JSON.parse(lines[700]).timestamp;
  for (const i of [698, 699]) lines[i] = JSON.stringify({ ...JSON.parse(lines[i]), timestamp: at });
  writeFileSync(src, lines.join("\n"));
  const w = await chatAndPins(400, {}, src);
  expect(droppedOf(w.s)).toBe(350);
  setPins(w, [{ ...pinOn(351, "go"), id: pinOn(351, "go").id.replace(/1$/, "2") }]);
  // A copy from before, of another number, does not pass for it.
  putApart(w.s, { ...w.s.turns[0], n: 10 }, pinOn(351, "go").id.replace(/1$/, "2"));
  await askFor(w, 1000);
  // Its id counts the one before, so it needs the turns before, as a pin with no time does.
  expect([shown(w)[0].slice(0, 2), shown(w)[0][3], ids(w.st)]).toEqual([[351, "go"], "quiet", 1]);
});

test("a pane that closes, and a request that never comes back, do not keep the pins from another pane", async () => {
  const w = await chatAndPins(400);
  const two = await secondPane("m1/t4", "pinned");
  const pins = [pinOn(40), pinOn(100)];
  setPins(w, pins);
  Object.assign(two.v.pinStore.sessions, { [two.v.sessionKey(w.s)]: { at: 1, pins } });
  two.v.pinVer = (two.v.pinVer ?? 0) + 1;
  const real = H.rpcHook;
  let out = 0;
  // The first request stays out, and the second is answered late, with other words.
  let late;
  H.rpcHook = async (on, req) => {
    if (req.op !== "turn" || ++out > 2) return real(on, req);
    const r = await real(on, req);
    r.ok.json = JSON.stringify({ ...JSON.parse(r.ok.json), prompt: "old words" });
    r.ok.of = r.ok.json.length;
    await new Promise((done) => { late = done; });
    return r;
  };
  two.v.olderCheck(two.cx);
  await sleep(20);
  w.side.v.olderCheck(w.side.cx);
  await sleep(20);
  expect(out).toBe(1);
  two.v.close();
  w.side.v.olderCheck(w.side.cx);
  await sleep(20);
  expect(out).toBe(2);
  w.side.v.olderCheck(w.side.cx);
  await sleep(20);
  expect(out).toBe(2);
  winOf(w.s).pinOut.at -= 600000;
  await settle(w);
  late();
  await settle(w);
  expect(shown(w).map((x) => x[1])).toEqual(["prompt 40", "prompt 100"]);
});

test("an answer from before the session was read again, or of another server, is not taken", async () => {
  const w = await chatAndPins(400);
  const real = H.rpcHook;
  let go;
  let hold = true;
  H.rpcHook = async (on, req) => {
    const r = await real(on, req);
    if (hold && req.op === "turn") { hold = false; r.ok.json = JSON.stringify({ ...JSON.parse(r.ok.json), prompt: "old words" }); r.ok.of = r.ok.json.length; await new Promise((done) => { go = done; }); }
    return r;
  };
  setPins(w, [pinOn(40)]);
  w.side.v.olderCheck(w.side.cx);
  await waitFor(() => Boolean(go));
  w.chat.v.restart(w.s, true);
  w.chat.v.read(w.chat.cx);
  expect(await waitFor(() => w.s.loaded && idle(w.chat.v, w.s))).toBe(true);
  go();
  await sleep(30);
  expect(apartOf(w.s.turns)).toBe(null);
  await settle(w);
  expect(shown(w)[0][1]).toBe("prompt 40");
  // The next answers are another server's, or of another file: the pane reads the session first.
  for (const other of [(c) => ({ ...c, seq: c.seq.replace(/^[^.:]+/, "other") }), (c) => ({ ...c, head: "other" })]) {
    H.rpcHook = async (on, req) => {
      const r = await real(on, req);
      if (req.op === "turn" && r.ok?.cursor) r.ok.cursor = other(r.ok.cursor);
      return r;
    };
    setPins(w, [pinOn(100)]);
    winOf(w.s).pins.delete(pinOn(100).id);
    let reads = 0;
    const read = w.side.v.read.bind(w.side.v);
    w.side.v.read = (cx) => { reads++; return read(cx); };
    w.side.v.olderCheck(w.side.cx);
    await sleep(60);
    delete w.side.v.read;
    expect([shown(w)[0].slice(1), reads > 0]).toEqual([[null, null, "loading"], true]);
  }
  H.rpcHook = real;
  await settle(w);
  expect(await waitFor(() => { w.side.v.olderCheck(w.side.cx); return shown(w)[0][1] === "prompt 100"; }, 3000)).toBe(true);
});

test("a pin gone to while a page brings its turn is gone to all the same", async () => {
  const w = await chatAndPins(400);
  const real = H.rpcHook;
  let go;
  H.rpcHook = async (on, req) => { const r = await real(on, req); if (req.op === "turn" && !go) await new Promise((done) => { go = done; }); return r; };
  setPins(w, [pinOn(330)]);
  w.side.v.goPin(0, w.side.cx);
  await waitFor(() => Boolean(go));
  // The Chat's reader scrolls up meanwhile, and its page has turn 330.
  place(w.chat.v, "0:1", "0:1");
  w.chat.v.olderCheck(w.chat.cx);
  expect(await waitFor(() => droppedOf(w.s) < 330 && idle(w.chat.v, w.s))).toBe(true);
  go();
  await sleep(30);
  expect([apartOf(w.s.turns), w.side.v.sel]).toEqual([null, `0:${330 - droppedOf(w.s)}`]);
  expect(winOf(w.s).pins.get(pinOn(330).id).had).toBe(undefined);
});

test("the key of a pin that is gone, or that did not fit, is let go when the turns move", async () => {
  const w = await chatAndPins(400);
  setPins(w, [pinOn(100), pinOn(200, "never")]);
  await settle(w);
  const cut = droppedOf(w.s);
  for (const n of [100, 200]) w.side.v.open.add(`0:${n - cut}`);
  winOf(w.s).pins.get(pinOn(100).id).had = "big";
  dropApart(w.s);
  w.side.v.trimmedAll(w.s, cutHead(w.s, 10));
  expect([...w.side.v.open]).toEqual([]);
  // One that is on its way again keeps it.
  w.side.v.open.add(`0:${90 - cut}`);
  winOf(w.s).pins.get(pinOn(100).id).had = true;
  w.side.v.trimmedAll(w.s, cutHead(w.s, 10));
  expect([...w.side.v.open]).toEqual([`0:${80 - cut}`]);
});

test("a pin newer than the pane has read to is on its way, and one of a session above a /clear, which is read no further, is gone", async () => {
  const w = await chatAndPins(300);
  // The server has read on to turn 305 already.
  const real = H.rpcHook;
  H.rpcHook = async (on, req) => {
    if (req.op !== "turn" || prompts(w.s).length > 50) return real(on, req);
    const r = await real(on, { ...req, turn_id: pinOn(300).id });
    const json = JSON.stringify({ ...JSON.parse(r.ok.json), n: 305, prompt: "prompt 305" });
    return { ...r, ok: { ...r.ok, n: 305, json, of: json.length } };
  };
  setPins(w, [pinOn(305)]);
  const states = new Set();
  const look = () => states.add(shown(w)[0][3]);
  await askFor(w, 200, 5, look);
  appendFileSync(w.file, turnLines(301, 310));
  expect(await waitFor(() => { look(); return prompts(w.s).at(-1) === "prompt 310"; })).toBe(true);
  look();
  expect([[...states], older(w.st).length]).toEqual([["loading", "quiet"], 0]);
  expect(shown(w)[0].slice(1)).toEqual(["prompt 305", `0:${305 - droppedOf(w.s)}`, "quiet"]);
  claudeOn(w.m, session(300, { id: ID2, prompt: (k) => `later ${k}` }), ID2);
  for (const { v, cx } of [w.chat, w.side]) {
    v.lookSoon(cx);
    expect(await waitFor(() => v.sessions.length === 2 && v.current() !== w.s && Boolean(v.current().loaded) && !v.reading)).toBe(true);
  }
  appendFileSync(w.file, turnLines(311, 320));
  setPins(w, [pinOn(315)]);
  const was = ids(w.st);
  await askFor(w, 400);
  expect([shown(w)[0][3], ids(w.st) - was, older(w.st).length]).toEqual(["gone", 1, 0]);
});

test("a pin that does not fit the window's budget is not asked for again and again", async () => {
  const w = await chatAndPins(700);
  setPins(w, [pinOn(100), pinOn(300)]);
  // The window's guard lets the turns beside the run go first (budget.js trim).
  const io = w.side.v.endIo.bind(w.side.v);
  w.side.v.endIo = (s, cx, x) => ({ ...io(s, cx, x), guard: () => { w.side.v.trimTo(s, 1, 4); return false; } });
  await settle(w);
  expect(asked(w.st)).toEqual([100, 300]);
  expect(shown(w).map((x) => x[3])).toEqual(["beyond", "beyond"]);
});

test("a request that fails is made again after a pause, and the next pin after it", async () => {
  const w = await chatAndPins(700);
  w.side.v.olderWait = [30, 30];
  const real = H.rpcHook;
  let fail = 2;
  H.rpcHook = async (on, req) => (req.op === "turn" && fail > 0 && fail-- ? { id: req.id, v: 1, error: { code: "internal", message: "a made-up failure" } } : real(on, req));
  setPins(w, [pinOn(100)]);
  expect(await waitFor(() => { w.side.v.olderCheck(w.side.cx); return shown(w)[0][1]; }, 5000)).toBe(true);
  expect([fail, older(w.st).length]).toEqual([0, 0]);
});

test("a server that refuses an id after all gets the pages before, as an older one does", async () => {
  const w = await chatAndPins(700);
  const real = H.rpcHook;
  H.rpcHook = async (on, req) => (req.op === "turn" && req.turn_id != null ? { id: req.id, v: 1, error: { code: "bad_request", message: "turn_id is not a field of turn here" } } : real(on, req));
  setPins(w, [pinOn(500)]);
  await settle(w);
  expect(shown(w)[0][1]).toBe("prompt 500");
  expect([droppedOf(w.s), older(w.st).length]).toEqual([499, 1]);
});

test("a pin of a session above a /clear comes alone too, also from a server that was replaced", async () => {
  const w = await chatAndPins(300);
  claudeOn(w.m, session(300, { id: ID2, prompt: (k) => `later ${k}` }), ID2);
  for (const { v, cx } of [w.chat, w.side]) {
    v.lookSoon(cx);
    expect(await waitFor(() => v.sessions.length === 2 && v.current() !== w.s && Boolean(v.current().loaded) && !v.reading)).toBe(true);
  }
  setPins(w, [pinOn(100)]);
  await settle(w);
  expect(shown(w)[0]).toEqual([100, "prompt 100", "0:-150", "quiet"]);
  w.st.replace();
  setPins(w, [pinOn(100), pinOn(150)]);
  await settle(w);
  expect(shown(w).map((x) => x[1])).toEqual(["prompt 100", "prompt 150"]);
  expect([droppedOf(w.s), droppedOf(w.side.v.current()), older(w.st).length]).toEqual([250, 250, 0]);
});

test("a jump to a pinned turn's number stays at the pin in the Pinned pane", async () => {
  const w = await chatAndPins(700);
  setPins(w, [pinOn(100)]);
  await settle(w);
  w.side.v.setQuery("#100", w.side.cx);
  await settle(w);
  expect([w.side.v.sel, older(w.st).length]).toEqual(["0:-550", 0]);
});

test("with an old pin beside the run, the Chat's turns far from the newest still go", async () => {
  const w = await chatAndPins(700);
  setPins(w, [pinOn(100)]);
  await settle(w);
  const caps = { turns: { rev: 4 }, turn: { rev: 3 } };
  place(w.chat.v, "0:1", "0:1");
  while (w.s.turns.length < 300) { place(w.chat.v, "0:1", "0:1"); w.chat.v.olderCheck(w.chat.cx); await sleep(20); await waitFor(() => idle(w.chat.v, w.s)); }
  place(w.chat.v, null, null, true);
  expect(letGo(w.s, caps, w.chat.v)).toBe(w.s.turns.length - 200);
  await settle(w);
  expect(prompts(w.s)).toEqual(range(501, 700));
  expect(shown(w)[0].slice(0, 2)).toEqual([100, "prompt 100"]);
});

test("a pin made while only the session's end was read gets its number, also when its turn is held only for the Pinned pane by then", async () => {
  delete H.recordFiles[PINS];
  const file = claudeOn(fakeMachine("m1"), session(400));
  const held = heldRead();
  endServer("m1", { opts: held.opts });
  try {
    const { v, cx } = await paneOn("m1/t4", (x) => x.current()?.loaded && x.current().endTail && x.pinsRead);
    v.pinColClosed = true;
    const s = v.current();
    const { prompt } = s.turns[1];
    const n = Number(prompt.slice(7));
    v.sel = "0:2";
    v.key(keyEv("p"), cx);
    expect(v.pinnedAll().map((p) => [p.turn?.prompt, p.pin.n])).toEqual([[prompt, null]]);
    // The other pane reads the pins from the file.
    expect(await waitFor(() => H.recordFiles[PINS]?.includes(prompt))).toBe(true);
    const side = await secondPane("m1/t4", "pinned", (x) => x.current()?.loaded && x.pinsRead);
    expect(side.v.pinnedAll().length).toBe(1);
    // Each pane's look at its older turns, and its 1 s tick, which saves the pins.
    const tick = () => { for (const w of [side, { v, cx }]) { w.v.olderCheck(w.cx); for (const x of w.cx.everies) if (x.ms === 1000) x.fn(w.cx); } };
    // So many turns come before the whole file is read that the pin's is not among the newest.
    appendFileSync(file, turnLines(401, 420));
    held.release();
    expect(await waitFor(() => { if (!s.endTail) tick(); return !s.endTail && idle(v) && apartOf(s.turns)?.size === 1; }, 30000)).toBe(true);
    expect([droppedOf(s) >= n, v.pinnedAll().map((p) => [p.turn, p.pin.n])]).toEqual([true, [[null, n]]]);
    tick();
    expect(allPins(await saved()).map((p) => [p.text, p.n])).toEqual([[prompt, n]]);
    // Going to it loads back to its turn.
    v.goPin(0, cx);
    expect(await waitFor(() => { v.olderCheck(cx); return v.findTurn(v.sel)?.prompt === prompt; }, 20000)).toBe(true);
  } finally {
    held.release();
  }
}, 60000);
