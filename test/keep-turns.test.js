// A pane whose session server was replaced (its idle exit, a restart, a sleep) keeps its turns on
// screen while it reads the session again (endwin.js renewOpen, main.js renew): never "No turns
// yet" or a part of the session counted as the whole of it, a quiet "Updating…" beside the state,
// and one landing once the new turns are in. Made-up sessions only.
import { afterEach, expect, test } from "bun:test";
import { appendFileSync, writeFileSync } from "node:fs";
import { setup, fakeMachine, localMachine, frame, H } from "./render-harness.js";
import { cleanup, claudeOn, endServer, heldRead, idle, pageUntil, paneOn, place, prompts, pulls, range, secondPane, session, sleep, turnLines, waitFor } from "./endwin-harness.js";
import { cleanup as localCleanup, localPane, onServer, servers } from "./local-harness.js";
import { droppedOf, windowState } from "../mods/agent-threads/budget.js";
import { winOf } from "../mods/agent-threads/endwin.js";
import { failure, parseSeq } from "../mods/agent-threads/server/protocol.js";

setup();
afterEach(async () => { await localCleanup(); cleanup(); });

const texts = (v, cx) => (frame(v, cx) ?? []).filter(([n, x]) => n === "child" && typeof x === "string").map(([, x]) => x);
const SIGN = "Updating…";
const gen = (s) => parseSeq(s.cursor?.seq)?.gen;
const renewed = (v, n = 2) => gen(v.current()) === `endwin-${n}` && idle(v);
// Watches the pane until done(): what its header, its body and its sign said, and each set of
// turns it held.
async function watch(v, cx, done, ms = 30000) {
  const seen = { headers: new Set(), held: new Set(), sign: false, empty: false };
  const look = () => {
    const s = v.current();
    seen.headers.add(v.headerText());
    seen.held.add(`${droppedOf(s) + 1}-${droppedOf(s) + s.turns.length}`);
    const t = texts(v, cx);
    if (t.includes(SIGN)) seen.sign = true;
    if (t.includes("No turns yet") || t.some((x) => x.startsWith("Reading session"))) seen.empty = true;
  };
  // Also after each answer of the server: on a fast machine a whole read fits between two looks.
  const hook = H.rpcHook;
  H.rpcHook = async (on, req) => { const r = await hook(on, req); look(); return r; };
  try { expect(await waitFor(() => { look(); return done(); }, ms)).toBe(true); } finally { H.rpcHook = hook; }
  look();
  return seen;
}
async function shown(n, st = {}, opts = {}) {
  const m = fakeMachine("m1");
  const file = claudeOn(m, session(n, opts));
  const srv = endServer("m1", st);
  const { v, cx } = await paneOn("m1/t4");
  frame(v, cx);
  return { file, st: srv, v, cx, s: v.current() };
}

test("a pane keeps its turns, and says it is updating, until the new server's page is in", async () => {
  const { file, st, v, cx, s } = await shown(130);
  expect(prompts(s)).toEqual(range(81, 130));
  expect(texts(v, cx)).not.toContain(SIGN);
  appendFileSync(file, turnLines(131, 132));
  st.replace();
  v.read(cx);
  const seen = await watch(v, cx, () => renewed(v));
  expect(seen.empty).toBe(false);
  expect(seen.sign).toBe(true);
  // One swap: the turns it had, then the same window with the two that came.
  expect([...seen.held]).toEqual(["81-130", "81-132"]);
  expect([...seen.headers]).toEqual(["130 turns", "132 turns"]);
  expect(texts(v, cx)).not.toContain(SIGN);
  expect(v.findTurn(v.sel).prompt).toBe("prompt 132");
  expect(v.follow).toBe(true);
}, 60000);

test("a new server with nothing new leaves the pane's turns, rows and place as they are", async () => {
  const { st, v, cx, s } = await shown(130);
  const turns = s.turns.slice();
  const rows = v.rows();
  v.toBottom = false;
  st.replace();
  // The clock held, so the comparing is not cut short (ALIKE_MS) by a stall of the test machine.
  const real = performance.now;
  const t = real.call(performance);
  performance.now = () => t;
  try {
    v.read(cx);
    await watch(v, cx, () => renewed(v));
  } finally { performance.now = real; }
  expect(s.turns.length).toBe(50);
  expect(s.turns.every((t, i) => t === turns[i])).toBe(true);
  // Every row of a turn is the one drawn before, but the newest turn's, which any change builds.
  const built = v.rows().filter((r, i) => r.kind === "turn" && r !== rows[i]).map((r) => r.key);
  expect(built).toEqual(["0:50"]);
  expect(v.toBottom).toBe(false);
  // What the server sends next lands above the turns kept.
  expect(s.version).toBeGreaterThanOrEqual(Math.max(...s.turns.map((t) => t.v)));
}, 60000);

test("a turn that grew while the server was gone is the new one, and a later push lands on it", async () => {
  const { file, st, v, cx, s } = await shown(60);
  appendFileSync(file, turnLines(61, 61));
  st.replace();
  v.read(cx);
  await watch(v, cx, () => renewed(v));
  expect(s.turns.at(-1).prompt).toBe("prompt 61");
  appendFileSync(file, turnLines(62, 62));
  v.read(cx);
  expect(await waitFor(() => s.turns.at(-1).prompt === "prompt 62" && idle(v))).toBe(true);
  expect(prompts(s)).toEqual(range(11, 62));
  expect(s.turns.map((t) => t.n)).toEqual(s.turns.map((_, i) => i + 1));
}, 60000);

test("a reader who scrolled up keeps the turn at the top and the turn selected", async () => {
  const { file, st, v, cx, s } = await shown(300);
  expect(await pageUntil(v, cx, () => s.turns.length >= 150, () => place(v, "0:1", "0:1"))).toBe(true);
  const cut = droppedOf(s);
  place(v, "0:8", "0:10");
  appendFileSync(file, turnLines(301, 303));
  st.replace();
  v.read(cx);
  const at = new Set();
  expect(await waitFor(() => { at.add(`${v.findTurn(v.sel)?.prompt}|${v.findTurn(v.topKey)?.prompt}`); return renewed(v); })).toBe(true);
  expect([...at]).toEqual([`prompt ${cut + 10}|prompt ${cut + 8}`]);
  expect(v.follow).toBe(false);
  expect(v.toBottom).toBe(false);
  expect(v.scrollTo).toBe(null);
  expect(prompts(s)).toEqual(range(cut + 1, 303));
}, 60000);

test("a server that never has the page in time is read from the top with the old turns shown until all of it is in", async () => {
  // Small replies, so the read from the top takes many pages.
  const { st, v, cx, s } = await shown(600, { max: 65536 }, { reply: (k) => `reply ${k} ${"x".repeat(900)}` });
  const was = `${droppedOf(s) + 1}-600`;
  const before = pulls(st).length;
  st.later = 3;
  st.replace();
  v.read(cx);
  const seen = await watch(v, cx, () => renewed(v));
  expect(pulls(st).slice(before).filter((r) => r.since == null).length).toBeGreaterThan(3);
  expect(seen.empty).toBe(false);
  expect(seen.sign).toBe(true);
  expect([...seen.headers]).toEqual(["600 turns"]);
  expect([...seen.held]).toEqual([was]);
  expect(texts(v, cx)).not.toContain(SIGN);
}, 60000);

test("a re-read that fails keeps the turns under the error banner, and the next read goes on", async () => {
  const { st, v, cx, s } = await shown(130);
  const hook = H.rpcHook;
  // The follow of the new server has the pane read again as soon as a read has failed, over and
  // over, so the pane is hardly ever between two reads. The second read is held out: that it came
  // says the first one ended, and what the pane shows is looked at while it reads.
  let go;
  const gate = new Promise((r) => { go = r; });
  let failed = 0;
  let out = false;
  st.replace();
  H.rpcHook = async (on, req) => {
    if (req.op !== "turns" || req.since != null) return hook(on, req);
    if (failed) { out = true; await gate; }
    if (req.from !== "end") failed++;
    return failure(req.id, "internal", "a made-up failure");
  };
  v.read(cx);
  expect(await waitFor(() => out)).toBe(true);
  expect(v.reading).toBe(true);
  expect(s.error).toContain("a made-up failure");
  expect(prompts(s)).toEqual(range(81, 130));
  expect(v.bannerTitles()).toContain("Could not read the transcript");
  expect(texts(v, cx)).not.toContain(SIGN);
  H.rpcHook = hook;
  v.read(cx);
  go();
  expect(await waitFor(() => renewed(v) && !s.error)).toBe(true);
  expect(prompts(s)).toEqual(range(81, 130));
  expect(v.bannerTitles()).not.toContain("Could not read the transcript");
}, 60000);

test("a server replaced again while the pane reads the session again is asked once more", async () => {
  const { st, v, cx, s } = await shown(130);
  const hook = H.rpcHook;
  let once = true;
  H.rpcHook = async (on, req) => {
    const r = await hook(on, req);
    if (once && req.op === "turns" && req.from === "end") { once = false; st.replace(); }
    return r;
  };
  st.replace();
  v.read(cx);
  const seen = await watch(v, cx, () => renewed(v, 3));
  expect(seen.empty).toBe(false);
  expect([...seen.held]).toEqual(["81-130"]);
  expect(gen(s)).toBe("endwin-3");
}, 60000);

test("a file replaced by another conversation is shown once the new one is read", async () => {
  const { file, st, v, cx, s } = await shown(130);
  writeFileSync(file, turnLines(1, 70, { prompt: (k) => `other ${k}`, id: "00000000-0000-4000-8000-00000000000c" }));
  st.replace();
  v.read(cx);
  const seen = await watch(v, cx, () => renewed(v));
  expect(seen.empty).toBe(false);
  expect(s.turns.at(-1).prompt).toBe("other 70");
  expect(s.turns.every((t) => t.prompt.startsWith("other"))).toBe(true);
  expect(droppedOf(s) + s.turns.length).toBe(70);
  expect(v.findTurn(v.sel).prompt).toBe("other 70");
}, 60000);

test("more turns than a page came while the server was gone: a follower lands at the newest", async () => {
  const { file, st, v, cx, s } = await shown(130);
  appendFileSync(file, turnLines(131, 700));
  st.replace();
  v.read(cx);
  const seen = await watch(v, cx, () => renewed(v));
  expect(seen.empty).toBe(false);
  expect(seen.held.size).toBe(2);
  expect(s.turns.at(-1).prompt).toBe("prompt 700");
  expect(v.findTurn(v.sel).prompt).toBe("prompt 700");
  expect(v.headerText()).toBe("700 turns");
}, 60000);

test("every pane on the session shows the sign and keeps its turns", async () => {
  const { st, v, cx, s } = await shown(130);
  const b = await secondPane("m1/t4");
  expect(b.v.current()).toBe(s);
  st.later = 1;
  st.replace();
  v.read(cx);
  const seen = await watch(b.v, b.cx, () => renewed(v));
  expect(seen.sign).toBe(true);
  expect(seen.empty).toBe(false);
  expect(texts(b.v, b.cx)).not.toContain(SIGN);
}, 60000);

test("a new pane on a server that has not read the file shows its loading state, not the sign", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(400, { reply: (k) => `reply ${k} ${"x".repeat(200)}` }));
  const held = heldRead();
  endServer("m1", { opts: held.opts });
  try {
    const { v, cx } = await paneOn("m1/t4", (x) => x.current()?.endTail);
    expect(texts(v, cx)).not.toContain(SIGN);
    expect(v.headerText().startsWith("Reading…")).toBe(true);
    held.release();
    expect(await waitFor(() => idle(v) && !v.current().endTail, 30000)).toBe(true);
    expect(v.headerText()).toBe("400 turns");
  } finally { held.release(); }
}, 60000);

test("Jump to latest and the pin count do not show over a pane with no turns", async () => {
  const { v, cx, s } = await shown(20);
  v.bottomShown = false;
  v.pinningUntil = 0;
  expect(v.pillShown()).toBe(true);
  s.turns.length = 0;
  s.version++;
  v.pinnedList = () => [{ pin: { n: 1 }, key: "0:1" }];
  v.paneHover = true;
  const t = texts(v, cx);
  expect(t).toContain("No turns yet");
  expect(t).not.toContain("Jump to latest");
  expect(v.pillShown()).toBe(false);
  expect(v.floatButtons().find((b) => b[0] === "th-pinned")[5]).toBe(null);
  v.view = "pinned";
  expect(v.headerText()).toBe("0 turns");
}, 60000);

test("a pane that rested while this computer's server ended keeps its turns as it wakes", async () => {
  localMachine();
  const file = session(130);
  const { v, cx } = localPane(file);
  expect(await waitFor(() => onServer(v), 60000)).toBe(true);
  const s = v.current();
  const was = gen(s);
  const tick = () => { for (const x of cx.everies) if (x.ms === 1000) x.fn(cx); };
  H.windowVisible = false;
  try {
    tick();
    expect(v.resting).toBe(true);
    for (const child of servers()) child.kill("SIGTERM");
    expect(await waitFor(() => windowState().ws?.up !== true)).toBe(true);
    appendFileSync(file, turnLines(131, 131));
    await waitFor(() => windowState().ws?.up === true, 30000);
  } finally { H.windowVisible = true; }
  tick();
  const seen = await watch(v, cx, () => onServer(v) && gen(s) !== was, 60000);
  expect(gen(s)).not.toBe(was);
  expect(seen.empty).toBe(false);
  expect([...seen.headers]).toEqual(["130 turns", "131 turns"]);
  expect(s.turns.at(-1).prompt).toBe("prompt 131");
}, 120000);

test("a read of this computer's server that takes long says so on a pane with turns", async () => {
  localMachine();
  const { v, cx } = localPane(session(30));
  expect(await waitFor(() => onServer(v), 60000)).toBe(true);
  let go;
  const gate = new Promise((r) => { go = r; });
  const link = windowState().ws;
  const request = link.request.bind(link);
  link.request = async (op, ...a) => { if (op === "turns") await gate; return request(op, ...a); };
  v.read(cx);
  expect(texts(v, cx)).not.toContain(SIGN);
  await waitFor(() => { cx.flush(500); return texts(v, cx).includes(SIGN); }, 3000);
  expect(texts(v, cx)).toContain(SIGN);
  go();
  expect(await waitFor(() => !v.reading)).toBe(true);
  expect(texts(v, cx)).not.toContain(SIGN);
}, 90000);

test("a follower's list is asked to its end only once the new turns are in, never while they are read", async () => {
  const { file, st, v, cx } = await shown(130);
  cx.flush(200);
  Object.assign(v, { toBottom: false, openHold: false });
  frame(v, cx);
  cx.flush(200);
  const asks = [];
  const ask = v.askEnd.bind(v);
  v.askEnd = () => { asks.push(v.headerText()); return ask(); };
  appendFileSync(file, turnLines(131, 133));
  st.later = 1;
  st.replace();
  v.read(cx);
  await watch(v, cx, () => { cx.flush(200); return renewed(v); });
  expect(asks.length).toBeGreaterThan(0);
  expect([...new Set(asks)]).toEqual(["133 turns"]);
  // The end is held while the new rows are measured (openHold), not left to slip.
  expect(v.openHold || !(v.probeLeft > 0)).toBe(true);
}, 60000);

test("a window with no room for a second copy starts the session over with its loading state, not as an empty one", async () => {
  const { st, v, cx, s } = await shown(130);
  const guard = v.pullGuard.bind(v);
  v.pullGuard = (x, io) => (io?.of ? (io.over = true) : guard(x, io));
  st.later = 1;
  st.replace();
  v.read(cx);
  const said = new Set();
  expect(await waitFor(() => { said.add(v.headerText().replace(/ \d+%$/, "")); expect(texts(v, cx)).not.toContain("No turns yet"); return renewed(v); })).toBe(true);
  expect([...said].every((x) => x === "130 turns" || x === "Reading…")).toBe(true);
  expect(prompts(s)).toEqual(range(81, 130));
}, 60000);

// The pane's session read again from a new server, held just before its new page, with `then`
// done meanwhile. more: turns that came since.
async function duringReread(more, then, before = null) {
  const p = await shown(130);
  await before?.(p);
  const { file, st, v, cx, s } = p;
  const hook = H.rpcHook;
  let go;
  const gate = new Promise((r) => { go = r; });
  let out = false;
  H.rpcHook = async (on, req) => {
    if (req.op === "turns" && req.from === "end" && req.before == null) { out = true; await gate; }
    return hook(on, req);
  };
  if (more) appendFileSync(file, turnLines(131, 130 + more));
  st.replace();
  v.read(cx);
  expect(await waitFor(() => out && v.catchingUp())).toBe(true);
  then(p);
  go();
  await watch(v, cx, () => renewed(v));
  expect(s.turns.at(-1).prompt).toBe(`prompt ${130 + more}`);
  return p;
}

// With a few turns more, the copy is put in the turns' place; with more than a reply holds, no
// turn is in both and the list starts over.
for (const more of [0, 2, 570]) {
  test(`a jump to an older turn asked for during the read lands after it, with ${more} turns more`, async () => {
    const { v, cx, s } = await duringReread(more, ({ v, cx, s }) => {
      v.setQuery("#1", cx);
      v.action("open", cx);
      expect(winOf(s).floor).toBe(1);
    });
    expect(winOf(s).floor).toBe(1);
    expect(winOf(s).by === v).toBe(true);
    expect(await pageUntil(v, cx, () => winOf(s).floor === 0)).toBe(true);
    expect(v.findTurn(v.sel).prompt).toBe("prompt 1");
    // The next draw takes the jump's scroll. One of the read's own draws (watch) may have taken it
    // already: the ask of the list is then still due.
    frame(v, cx);
    cx.flush(60);
    expect(v.rows()[v.scrollAsk?.i]?.key).toBe("0:1");
    expect(v.scrollAsk.how).toBe("center");
    expect(v.follow).toBe(false);
  }, 60000);
}

test("a jump asked for during the read is over once the reader moves on", async () => {
  const { v, s, st } = await duringReread(2, ({ v, cx, s }) => {
    expect(v.reachFor(s, 1, cx, { jump: true })).toBe(true);
    v.action("latest", cx);
  });
  expect(winOf(s).floor).toBe(0);
  expect(v.findTurn(v.sel).prompt).toBe("prompt 132");
  expect(v.follow).toBe(true);
  expect(st.reqs.filter((r) => r.before === 81).length).toBe(0);
}, 60000);

// The page before the new end fails, so the copy does not reach back to where the other pane's
// reader is, and the list starts over.
for (const [how, ends] of [["lands", false], ["is given up", true]]) {
  test(`another pane's reader gets their place back after a jump asked for during the read ${how}`, async () => {
    let b;
    const { v, cx, s } = await duringReread(570, ({ st, v, cx, s }) => {
      place(b.v, "0:8", "0:10");
      st.failOlder = 1;
      expect(v.reachFor(s, 1, cx, { jump: true })).toBe(true);
    }, async () => { b = await secondPane("m1/t4"); });
    expect(b.v.current()).toBe(s);
    expect(droppedOf(s)).toBeGreaterThan(90);
    expect(winOf(s).by === v).toBe(true);
    if (ends) v.action("latest", cx);
    const back = () => Boolean(b.v.sel) && b.v.findTurn(b.v.sel)?.prompt === "prompt 90";
    // Both panes draw, as they do in Herdr.
    for (let i = 0; i < 20 && !back(); i++) {
      v.olderCheck(cx);
      await waitFor(() => idle(v), 5000);
      b.v.olderCheck(b.cx);
      await waitFor(() => idle(b.v), 5000);
    }
    expect(back()).toBe(true);
    expect(b.v.findTurn(b.v.scrollTo?.key ?? "0:0")?.prompt).toBe("prompt 88");
    expect(b.v.follow).toBe(false);
    expect(v.findTurn(v.sel).prompt).toBe(ends ? "prompt 700" : "prompt 1");
    expect(winOf(s).floor).toBe(0);
  }, 60000);
}

test("a read on another machine that keeps failing is made again after a second, then after longer, and one that works ends the wait", async () => {
  const { st, v, cx, s } = await shown(130);
  const hook = H.rpcHook;
  const at = [];
  st.replace();
  const failing = async (on, req) => {
    if (req.op !== "turns" || req.since != null) return hook(on, req);
    at.push(Date.now());
    return failure(req.id, "internal", "a made-up failure");
  };
  H.rpcHook = failing;
  v.read(cx);
  // One read makes a few requests, one right after the other: the first of each read.
  const reads = () => at.filter((t, i) => !i || t - at[i - 1] > 500);
  expect(await waitFor(() => reads().length >= 3, 15000)).toBe(true);
  const [one, two, three] = reads();
  expect(two - one).toBeGreaterThanOrEqual(900);
  expect(three - two).toBeGreaterThanOrEqual(1900);
  expect(at.length).toBeLessThan(20);
  expect(prompts(s)).toEqual(range(81, 130));
  // Asked for by the reader (Retry), it does not wait for the next round.
  H.rpcHook = hook;
  const t = Date.now();
  v.read(cx);
  expect(await waitFor(() => renewed(v) && !s.error)).toBe(true);
  expect(Date.now() - t).toBeLessThan(1500);
  // The next one that fails starts from a second again.
  await sleep(300);
  at.length = 0;
  st.replace();
  H.rpcHook = failing;
  v.read(cx);
  expect(await waitFor(() => reads().length >= 2, 15000)).toBe(true);
  expect(reads()[1] - reads()[0]).toBeLessThan(1900);
}, 60000);
