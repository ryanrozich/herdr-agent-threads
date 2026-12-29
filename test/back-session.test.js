// bun test: a pane whose terminal goes back to a session it showed before (claude --resume after a
// /clear, say). That session is the pane's current one again, at the end of the list under a divider
// that says so, and its new turns are read. Whatever the pane keeps by a session's place in the list
// goes on naming the same turns. Made-up sessions only.
import { afterEach, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seatKey, tailOf } from "../mods/agent-threads/budget.js";
import { dividerLabel, slug } from "../mods/agent-threads/session.js";
import { app, drawRange, fakeMachine, H, localMachine, makeCx, recordFiles, settleRows, setup, sliced, Threads, unsliced } from "./render-harness.js";

setup();

const ID = (n) => `00000000-0000-4000-8000-0000000006${String(n).padStart(2, "0")}`;
const CWD = "/tmp/threads-back";
// A pid no process has: nothing on this computer is taken for the terminal's claude.
const PID = 99999561;

let views = [];
afterEach(async () => {
  for (const { v } of views) { try { v.close(); } catch { /* closed already */ } }
  views = [];
  try { globalThis.__agentThreadsWindow?.ws?.close?.(); } catch { /* none */ }
  for (const child of H.local?.terms?.values() ?? []) { try { child.kill("SIGTERM"); } catch { /* gone */ } }
  for (let i = 0; i < 40 && H.local?.terms?.size; i++) await sleep(50);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(f, what, ms = 20000) {
  for (const end = Date.now() + ms; Date.now() < end;) { if (f()) return; await sleep(20); }
  if (!f()) throw new Error(`never: ${what}`);
}

// A claude home whose sessions say which one and which turn they are ("s1 prompt 2").
function home(dir = mkdtempSync(join(tmpdir(), "threads-back-"))) {
  const folder = join(dir, "projects", slug(CWD));
  mkdirSync(folder, { recursive: true });
  mkdirSync(join(dir, "sessions"), { recursive: true });
  const fileOf = (n) => join(folder, `${ID(n)}.jsonl`);
  const had = {};
  // count more turns at the end of session n (none: an empty file, first).
  const add = (n, count) => {
    const lines = [];
    for (let i = 0; i < count; i++) {
      const t = (had[n] = (had[n] ?? 0) + 1);
      const ts = (s) => new Date(Date.UTC(2026, 10, 1, 8 + n, t, s)).toISOString();
      const id = (k) => `${String(n).padStart(8, "0")}-${String(t).padStart(4, "0")}-4000-9000-00000000000${k}`;
      lines.push({ type: "user", origin: { kind: "human" }, uuid: id(1), sessionId: ID(n), cwd: CWD, timestamp: ts(0), message: { role: "user", content: `s${n} prompt ${t}` } });
      lines.push({ type: "assistant", uuid: id(2), parentUuid: id(1), sessionId: ID(n), timestamp: ts(5), message: { role: "assistant", id: `m${n}-${t}`, model: "claude-test", stop_reason: "end_turn", content: [{ type: "text", text: `s${n} reply ${t}` }], usage: { input_tokens: 1, output_tokens: 1 } } });
    }
    appendFileSync(fileOf(n), lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  };
  // The session record names session n.
  const record = (n) => {
    const path = join(dir, "sessions", `${PID}.json`);
    writeFileSync(path, (recordFiles[path] = JSON.stringify({ pid: PID, sessionId: ID(n), cwd: CWD })));
  };
  return { dir, fileOf, add, record };
}
// A pane on the terminal whose claude the record is for: the Chat, or with view a side pane.
function open(h, { terminal = "t6", view = null, prep = null } = {}) {
  H.hcBy = { [terminal]: JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: PID, cwd: CWD }, cwd: CWD }) };
  H.state = {
    terminals: [{ address: terminal, status: "idle", cwd: CWD }],
    panes: [{ pane: "pt6", tab: "A", terminal, app: "claude-code", cwd: CWD, program: { key: "claude", name: "Claude Code" } }, { pane: "pm", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal, debug: true, ...(terminal.includes("/") ? {} : { claudeHome: h.dir }), ...(view ? { view } : {}) }, shared: H.state.shared ?? {},
  };
  const p = { v: unsliced(new Threads()), cx: makeCx() };
  prep?.(p.v);
  p.v.init(H.state.props, p.cx);
  views.push(p);
  return p;
}
const settled = (v) => Boolean(v.prefsLoaded && v.current()?.loaded && !v.reading && !v.resolving);
// The terminal is on session n now: the record names it, and each pane looks.
async function go(h, n, ...ps) {
  h.record(n);
  for (const p of ps) p.v.resolve(p.cx);
  for (const p of ps) await waitFor(() => settled(p.v) && p.v.current().file === h.fileOf(n), `session ${n}`);
  await sleep(40);
  for (const p of ps) await waitFor(() => settled(p.v), `session ${n} read`);
}
// A pane that showed each of these sessions in turn; sizes: how many turns each has.
async function shown(sizes, opts) {
  const h = home();
  sizes.forEach((k, i) => h.add(i + 1, k));
  h.record(1);
  const p = open(h, opts);
  await waitFor(() => settled(p.v), "the first read");
  for (let n = 2; n <= sizes.length; n++) await go(h, n, p);
  return { h, ...p, p };
}
const said = (v, key) => v.findTurn(key)?.prompt ?? null;
const all = (v) => v.sessions.map((s) => s.turns.map((t) => t.prompt.replace(" prompt ", "."))).map((x) => x.join(" "));
const drawn = (v) => v.rows().filter((r) => r.turn || r.kind === "divider").map((r) => (r.kind === "divider" ? `-- ${dividerLabel(r.s).replace(/\s\d.*$/, "")}` : r.turn.prompt)).filter((x, i, a) => x !== a[i - 1]);

test("sessions 1, 2, back to 1: its new turns show, at the end, under a divider that says it went back", async () => {
  const { h, p, v, cx } = await shown([3, 2]);
  expect(all(v)).toEqual(["s1.1 s1.2 s1.3", "s2.1 s2.2"]);
  h.add(1, 2);
  await go(h, 1, p);
  expect(v.sessions.map((s) => s.id)).toEqual([ID(2), ID(1)]);
  expect(all(v)).toEqual(["s2.1 s2.2", "s1.1 s1.2 s1.3 s1.4 s1.5"]);
  expect([said(v, v.sel), v.follow]).toEqual(["s1 prompt 5", true]);
  expect(drawn(v)).toEqual(["s2 prompt 1", "s2 prompt 2", "-- Back to session · started", "s1 prompt 1", "s1 prompt 2", "s1 prompt 3", "s1 prompt 4", "s1 prompt 5"]);
  expect(() => v.render(cx)).not.toThrow();
  // The next turn, with the terminal still on it, is read and followed too.
  h.add(1, 1);
  await go(h, 1, p);
  expect(said(v, v.sel)).toBe("s1 prompt 6");
  // And back to 2: only the session gone back to moves.
  h.add(2, 1);
  await go(h, 2, p);
  expect(all(v)).toEqual(["s1.1 s1.2 s1.3 s1.4 s1.5 s1.6", "s2.1 s2.2 s2.3"]);
  expect(said(v, v.sel)).toBe("s2 prompt 3");
}, 60000);

test("back to a session with nothing new in it: its newest turn is selected, and the header counts it", async () => {
  // Two sessions alike in every count a memo is checked by.
  const { h, p, v } = await shown([2, 2]);
  v.rows();
  await go(h, 1, p);
  expect(said(v, v.sel)).toBe("s1 prompt 2");
  expect(drawn(v)).toEqual(["s2 prompt 1", "s2 prompt 2", "-- Back to session · started", "s1 prompt 1", "s1 prompt 2"]);
  expect(v.railTurns.map((x) => [x.key, x.turn.prompt])).toEqual([["0:1", "s2 prompt 1"], ["0:2", "s2 prompt 2"], ["1:1", "s1 prompt 1"], ["1:2", "s1 prompt 2"]]);
}, 60000);

test("sessions 1, 2, 3, back to 2: 1 stays first, 3 is above 2, and each open turn, pin and search is on its own turn", async () => {
  const { h, p, v, cx } = await shown([3, 3, 3]);
  for (const key of ["0:1", "1:2", "2:3"]) v.open.add(key);
  v.lineOpen.add("2:1");
  v.callAll.add("1:2:0:1");
  v.full.add("l:2:2");
  v.togglePin("2:2", cx);
  // The reader is up in session 1.
  v.follow = false;
  v.sel = "0:1";
  v.topKey = "0:1";
  v.rows();
  h.add(2, 1);
  await go(h, 2, p);
  expect(all(v)).toEqual(["s1.1 s1.2 s1.3", "s3.1 s3.2 s3.3", "s2.1 s2.2 s2.3 s2.4"]);
  expect([...v.open].sort()).toEqual(["0:1", "1:3", "2:2"]);
  expect([...v.lineOpen, ...v.callAll, ...v.full]).toEqual(["1:1", "2:2:0:1", "l:1:2"]);
  expect(v.pinnedAll().map((x) => [x.key, x.turn.prompt])).toEqual([["1:2", "s3 prompt 2"]]);
  // As for any session the terminal moves on to, the pane goes to its newest turn.
  expect([said(v, v.sel), v.follow, v.toBottom]).toEqual(["s2 prompt 4", true, true]);
  // The dividers: 3 is still a new session, and 2 the one gone back to.
  expect(drawn(v).filter((x) => x.startsWith("--"))).toEqual(["-- New session ·", "-- Back to session · started"]);
  v.setQuery("s3 prompt 1", cx);
  for (let i = 0; i < 50 && !v.searchDone(); i++) { v.rows(); v.findStep(); }
  expect(v.turnKeys(v.rows()).map((k) => said(v, k))).toEqual(["s3 prompt 1"]);
}, 60000);

test("until the rows are built again, the ones on screen are in the new order under the new keys", async () => {
  const { h, p, v } = await shown([3, 3, 3]);
  v.open.add("0:2");
  v.rows();
  const rowsNow = () => v.baseRows.map((r) => (r.kind === "divider" ? [r.key, r.s.id] : r.turn ? [r.si, r.turnKey ?? v.turnKeys([r])[0] ?? null, r.turn.prompt] : r.key));
  h.record(1);
  // What the pane holds as the list is put in order, before any build.
  let seen = null;
  const seat = v.seatRows;
  v.seatRows = function (...a) { seat.apply(this, a); seen = { rows: rowsNow(), index: [...this.baseIndex], keys: this.baseRows.map((r) => r.key), n: this.baseSizes.length }; };
  await go(h, 1, p);
  delete v.seatRows;
  v.rows();
  expect(seen.rows).toEqual(rowsNow());
  expect(seen.index).toEqual(seen.keys.map((k, i) => [k, i]));
  expect(seen.n).toBe(seen.keys.length);
  // Cut into slices, the rows are there in every draw of the rebuild.
  sliced(v);
  await go(h, 2, p);
  expect(v.rows().some((r) => r.turn)).toBe(true);
}, 60000);

test("back to a session before the rows of the one just left were built: the pane goes on drawing", async () => {
  for (const view of [null, "trajectory"]) {
    const { h, v, cx } = await shown([6, 6], { view });
    settleRows(v, cx);
    const n = v.rows().length;
    drawRange(v, Math.max(0, n - 4), n);
    h.add(3, 3);
    h.add(1, 1);
    // Both lookups with no draw between: the rows on screen know nothing of session 3.
    for (const x of [3, 1]) { h.record(x); v.resolve(cx); await waitFor(() => !v.resolving, `the lookup of session ${x}`); }
    await waitFor(() => settled(v) && v.current().turns.length === 7, "session 1 read");
    settleRows(v, cx);
    expect([v.res.kind, v.res.error]).toEqual(["found", undefined]);
    expect(said(v, v.sel)).toBe("s1 prompt 7");
  }
}, 60000);

test("back to a session that was trimmed: its note is over it, and its turns keep their numbers in the whole session", async () => {
  const { h, p, v } = await shown([8, 2]);
  const s = v.sessions[0];
  // As the guard lets go of the oldest turns of a session above the current one.
  const { cutHead } = await import("../mods/agent-threads/budget.js");
  v.trimmedAll(s, cutHead(s, 5));
  v.open.add("0:2");
  h.add(1, 1);
  await go(h, 1, p);
  expect(v.current()).toBe(s);
  expect(tailOf(s)).toEqual({ shown: 4, of: 9 });
  expect(all(v)[1]).toBe("s1.6 s1.7 s1.8 s1.9");
  expect(said(v, [...v.open][0])).toBe("s1 prompt 7");
  expect([said(v, v.sel), v.no(v.findTurn(v.sel))]).toEqual(["s1 prompt 9", "9"]);
  const keys = v.rows().map((r) => r.key);
  expect(keys.indexOf("tail:1")).toBeGreaterThan(keys.indexOf("div:1"));
  expect(keys).not.toContain("tail:0");
}, 60000);

test("an empty session above the one gone back to has no note of its own", async () => {
  const { h, p, v } = await shown([2, 0]);
  expect(v.rows().map((r) => r.key)).toContain("empty:1");
  await go(h, 1, p);
  expect(v.rows().filter((r) => String(r.key).startsWith("empty:"))).toEqual([]);
  expect(said(v, v.sel)).toBe("s1 prompt 2");
}, 60000);

test("an Inspector goes back too: its list ends with the session's new turn, and a reader up in it stays on the row", async () => {
  const { h, p, v, cx } = await shown([3, 2], { view: "trajectory" });
  v.render(cx);
  const heads = () => v.ledgerRows().filter((r) => r.kind === "trh" || r.kind === "sess").map((r) => (r.kind === "sess" ? "--" : r.turn.prompt));
  expect(heads()).toEqual(["s1 prompt 1", "s1 prompt 2", "s1 prompt 3", "--", "s2 prompt 1", "s2 prompt 2"]);
  h.add(1, 1);
  await go(h, 1, p);
  v.render(cx);
  expect(heads()).toEqual(["s2 prompt 1", "s2 prompt 2", "--", "s1 prompt 1", "s1 prompt 2", "s1 prompt 3", "s1 prompt 4"]);
  expect(said(v, v.turnOfRow(v.tsel))).toBe("s1 prompt 4");
  H.rec = [];
  v.render(cx);
  const words = H.rec.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
  H.rec = null;
  expect(words.filter((x) => x.startsWith("Back to session · started")).length).toBe(1);
  // The reader picks a turn of the older session: going back to that one leaves them on it.
  v.trajMoved();
  v.tsel = "0:1";
  await go(h, 2, p);
  v.render(cx);
  expect([said(v, v.tsel), v.tsel]).toEqual(["s2 prompt 1", "1:1"]);
}, 60000);

test("a Pinned pane goes back too, its pins on their own turns", async () => {
  const { h, p, v, cx } = await shown([3, 3], { view: "pinned" });
  v.togglePin("0:2", cx);
  v.togglePin("1:3", cx);
  v.rows();
  h.add(1, 1);
  await go(h, 1, p);
  expect(all(v)[1]).toBe("s1.1 s1.2 s1.3 s1.4");
  expect(v.rows().filter((r) => r.kind === "turn").map((r) => [r.key, r.turn.prompt])).toEqual([["1:2", "s1 prompt 2"], ["0:3", "s2 prompt 3"]]);
}, 60000);

test("a Chat and its Inspector share the session they go back to: it is read once more, and both show the new turn", async () => {
  const h = home();
  h.add(1, 3);
  h.add(2, 2);
  h.record(1);
  const chat = open(h);
  await waitFor(() => settled(chat.v), "the Chat");
  const side = open(h, { view: "trajectory" });
  await waitFor(() => settled(side.v), "the Inspector");
  await go(h, 2, chat, side);
  h.add(1, 1);
  await go(h, 1, chat, side);
  expect(chat.v.current()).toBe(side.v.current());
  for (const { v, cx } of [chat, side]) {
    v.render(cx);
    expect(all(v)).toEqual(["s2.1 s2.2", "s1.1 s1.2 s1.3 s1.4"]);
    expect(dividerLabel(v.current())).toStartWith("Back to session");
  }
  expect(said(chat.v, chat.v.sel)).toBe("s1 prompt 4");
  expect(said(side.v, side.v.turnOfRow(side.v.tsel))).toBe("s1 prompt 4");
}, 60000);

test("an Inspector that had stood back from the session takes the window's copy again, in the same place in its list", async () => {
  const h = home();
  h.add(1, 3);
  h.add(2, 2);
  h.record(1);
  const chat = open(h);
  await waitFor(() => settled(chat.v), "the Chat");
  const side = open(h, { view: "trajectory" });
  await waitFor(() => settled(side.v), "the Inspector");
  // Past the budget the Inspector lets go of the copy: it has an empty session of its own there.
  side.v.standBack(side.v.current());
  expect(all(side.v)).toEqual([""]);
  await go(h, 2, chat, side);
  h.add(1, 1);
  await go(h, 1, chat, side);
  expect(all(side.v)).toEqual(["s2.1 s2.2", "s1.1 s1.2 s1.3 s1.4"]);
  expect(side.v.current()).toBe(chat.v.current());
}, 60000);

test("a guess never takes the pane back from a session it was told about", async () => {
  const { h, v, cx } = await shown([2, 2]);
  v.adopt({ kind: "found", id: ID(1), file: h.fileOf(1), live: true, guess: true }, cx);
  expect(v.current().id).toBe(ID(2));
}, 60000);

test("read through this computer's server, the session gone back to is followed by its pushes again", async () => {
  localMachine();
  H.recordFiles[join(app, "data/agent-threads/settings.json")] = `${JSON.stringify({ serverLocal: true })}\n`;
  const { h, p, v } = await shown([3, 2], { prep: (v) => { v.wsBackoff = [20, 40, 80, 160, 320, 640]; } });
  expect(v.current().srv).toBe(true);
  h.add(1, 1);
  await go(h, 1, p);
  expect(all(v)).toEqual(["s2.1 s2.2", "s1.1 s1.2 s1.3 s1.4"]);
  await waitFor(() => v.wsPushing(), "the subscription");
  // Nothing asks the pane to look or read now: the push does.
  h.add(1, 1);
  await waitFor(() => settled(v) && said(v, v.sel) === "s1 prompt 5", "the pushed turn");
}, 60000);

for (const server of [true, false]) {
  test(`on another machine ${server ? "with" : "without"} a session server, the pane goes back, and one wait there follows it`, async () => {
    const m = fakeMachine("m1", { server });
    const h = home(join(m.root, ".claude"));
    h.add(1, 3);
    h.add(2, 2);
    h.record(1);
    const p = open(h, { terminal: "m1/t6", prep: (v) => { v.waitMs = 1500; } });
    const { v } = p;
    await waitFor(() => settled(v), "the first read");
    expect(Boolean(v.current().srv)).toBe(server);
    // The waits there for session 1's changes: how many are out at once.
    const asks = () => H.log.filter((e) => e[0] === "exec-on" && (server ? String(e[3]).endsWith("/core/rpc.sh") && JSON.parse(e[4]).op === "follow" && JSON.parse(e[4]).file === h.fileOf(1) : String(e[3]).endsWith("/core/remote.sh") && e[4] === "wait" && e[5] === h.fileOf(1))).length;
    await waitFor(() => asks() > 0, "the first wait");
    await go(h, 2, p);
    h.add(1, 1);
    await go(h, 1, p);
    expect(all(v)).toEqual(["s2.1 s2.2", "s1.1 s1.2 s1.3 s1.4"]);
    // A turn written now comes by the wait alone.
    h.add(1, 1);
    await waitFor(() => settled(v) && said(v, v.sel) === "s1 prompt 5", "the followed turn");
    await sleep(500);
    const at = asks();
    await sleep(3200);
    expect(asks() - at).toBeLessThanOrEqual(3);
  }, 90000);
}

test("seatKey: a key names its session by the new index, whatever else is in it", () => {
  const at = (i) => [2, 0, 1][i] ?? null;
  expect(["0:5", "md:1:2:0.1", "l:2:3", "tail:1", "sess:2", "day:0:2026-11-01", "hid:1:14", "skip:0:head", "old:1:5:tr", "tr:2:4:1", "pday:1", "pins:0", "tail", "3:1", null].map((k) => seatKey(k, at)))
    .toEqual(["2:5", "md:0:2:0.1", "l:1:3", "tail:0", "sess:1", "day:2:2026-11-01", "hid:0:14", "skip:2:head", "old:0:5:tr", "tr:1:4:1", "pday:1", "pins:0", "tail", null, null]);
});
