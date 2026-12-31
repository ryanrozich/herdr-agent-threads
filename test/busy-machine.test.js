// bun test: a machine whose Herdr core runs all the programs it lets run at once refuses the next one
// at once, and is well. The command is made again until there is room, the pane never says that the
// machine can't be reached, and where the refusal lasts it says that the machine is busy. Made-up
// sessions only.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BUSY_MS, BUSY_TRIES, FULL_GAP_MS, FULL_MS, askFree, busySaid, busyState, followsOf, isBusy, whenFree } from "../mods/agent-threads/busy.js";
import { windowState } from "../mods/agent-threads/budget.js";
import { slug } from "../mods/agent-threads/session.js";
import { setup, draw, fakeMachine, makeCx, unsliced, theme, Threads, H } from "./render-harness.js";
import { CWD, cleanup, session, turnLines } from "./endwin-harness.js";
import { sleep, waitFor } from "./local-harness.js";
import { TEST_LIMIT_MS } from "./limits.js";

setup();
setDefaultTimeout(TEST_LIMIT_MS);
const SAID = "16 execs are running already";
const CARD = ["m1 is busy", "Herdr runs at most 16 commands there at once, and all 16 are taken. Threads keeps trying."];
const NONE = { current: () => null };
const open = [];
afterEach(() => { for (const { v, timer } of open.splice(0)) { clearInterval(timer); v.close(); } cleanup(); });

// A pane on a session of three turns on machine m1, full from the start or not. Its 1 s timer runs every
// 100 ms; quick: each run makes the next try too, as if the time for it had come. said: every fault of
// its lookup and its read.
async function paneOn(full, quick = false) {
  const m = fakeMachine("m1");
  const pid = 99999990;
  const id = "00000000-0000-4000-8000-000000000201";
  const dir = join(m.root, ".claude/projects", slug(CWD));
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  const file = join(dir, `${id}.jsonl`);
  copyFileSync(session(3, { id }), file);
  writeFileSync(join(m.root, ".claude/sessions", `${pid}.json`), JSON.stringify({ pid, sessionId: id, cwd: CWD }));
  m.full = full;
  H.state = {
    terminals: [{ address: "m1/t1", status: "idle", name: "claude" }],
    panes: [{ pane: "a0", tab: "A", terminal: "m1/t1", program: { key: "claude", name: "Claude Code" } }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: "m1/t1", debug: true }, shared: {},
  };
  H.hcBy = { "m1/t1": JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid, cwd: CWD }, cwd: CWD }) };
  const v = unsliced(new Threads());
  v.waitMs = 500;
  const cx = makeCx();
  cx.sleepHook = (ms) => new Promise((r) => setTimeout(r, ms));
  const said = new Set();
  const look = () => { if (!v.sessions) return; if (v.res?.unreachable || v.lost || v.current()?.lost) said.add("lost"); if (v.current() && v.res.unsure) said.add("unsure"); if (v.res?.ended) said.add("ended"); for (const e of [v.res?.error, v.current()?.error]) if (e) said.add(e); };
  cx.notifyHook = look;
  v.init(H.state.props, cx);
  open.push({ v, timer: setInterval(() => { v.lookWatch(cx); if (quick) askFree(NONE, null, Date.now() + BUSY_MS); look(); }, 100) });
  return { m, v, cx, file, said, asks: () => H.log.filter((e) => e[0] === "exec-on" && String(e[3]).endsWith("locate.sh")).length };
}
const loaded = (v) => () => Boolean(v.current()?.loaded && !v.reading && !v.resolving);

test("a refused command is made again a moment later, up to its number of tries, and any other fault is said at once", async () => {
  let n = 0;
  const busy = (till) => () => { n++; if (n < till) throw new Error(`\`herdr.exec\`: ${SAID}`); return n; };
  const later = async (k) => { for (; k > 0; k--) { askFree(NONE, null, Date.now() + BUSY_MS); await sleep(0); } };
  const p = whenFree(busy(4));
  await sleep(0);
  askFree(NONE, null);
  await sleep(0);
  expect(n).toBe(1);
  await later(3);
  expect(await p).toBe(4);
  n = 0;
  const none = whenFree(busy(Infinity)).catch((e) => e);
  await later(BUSY_TRIES + 5);
  expect([(await none).message, n]).toEqual([SAID, BUSY_TRIES]);
  const gone = await whenFree(() => { throw new Error("hc exec: machine m1 is not connected"); }).catch((e) => e);
  expect([isBusy(gone), gone.message]).toEqual([false, "hc exec: machine m1 is not connected"]);
});

test("the words for a full machine take its name and Herdr's own number, and are for that refusal only", () => {
  expect(busySaid("m1", SAID)).toEqual(CARD);
  expect(busySaid("m2", new Error("`herdr.exec`: 32 execs are running already"))).toEqual(["m2 is busy", "Herdr runs at most 32 commands there at once, and all 32 are taken. Threads keeps trying."]);
  expect(busySaid(null, SAID)).toEqual(["This computer is busy", "Herdr runs at most 16 commands here at once, and all 16 are taken. Threads keeps trying."]);
  for (const why of [null, undefined, "", "extract.sh exit 3", "m1 can't be reached"]) expect(busySaid("m1", why)).toBe(null);
});

test("a pane opened on a machine that is full for some seconds finds its session, and never says the machine can't be reached", async () => {
  const { m, v, said } = await paneOn(true);
  await sleep(4000);
  expect([v.res.kind, [...said]]).toEqual(["resolving", []]);
  m.full = false;
  expect(await waitFor(loaded(v), 15000)).toBe(true);
  expect([v.current().turns.length, [...said]]).toEqual([3, []]);
});

test("a pane opened on a machine that stays full says that it is busy, and finds the session once there is room", async () => {
  const { m, v, cx, said } = await paneOn(true, true);
  expect(await waitFor(() => v.res.kind === "error", 25000)).toBe(true);
  expect([...said]).toEqual([SAID]);
  const cards = [];
  const { empty } = v;
  v.empty = function (t, icon, title, body, ...rest) { cards.push([title, body]); return empty.call(this, t, icon, title, body, ...rest); };
  draw(v, cx);
  expect(cards).toEqual([CARD]);
  m.full = false;
  const five = cx.everies.find((e) => e.ms === 5000);
  expect(await waitFor(() => { five.fn(cx); return loaded(v)(); }, 15000)).toBe(true);
  expect([v.current().turns.length, said.has("lost")]).toEqual([3, false]);
});

test("a pane with turns keeps them while its machine is full, says that it is busy in the state's place, and reads on from there", async () => {
  const { m, v, cx, file, said } = await paneOn(false, true);
  expect(await waitFor(loaded(v), 15000)).toBe(true);
  const hellos = () => H.log.filter((e) => e[0] === "exec-on" && e.includes("hello")).length;
  const known = hellos();
  m.full = true;
  appendFileSync(file, turnLines(4, 4));
  v.read(cx);
  expect(await waitFor(() => Boolean(v.current().error), 25000)).toBe(true);
  // No banner in the Chat: it would push the turns.
  expect([v.current().turns.length, v.bannerTitles(), v.agentStateNow().word, [...said]]).toEqual([3, [], CARD[0], [SAID]]);
  // The Inspector's.
  const told = [];
  v.banner = (_t, _c, _i, ...words) => { told.push(words.slice(0, 2)); return null; };
  v.button = () => null;
  v.readFault({});
  delete v.banner;
  delete v.button;
  expect(told).toEqual([CARD]);
  m.full = false;
  // By itself.
  expect(await waitFor(() => v.current().turns.length === 4 && !v.reading, 15000)).toBe(true);
  // What the window knows of the machine stayed: it is not asked who it is again.
  expect([v.bannerTitles(), hellos()]).toEqual([[], known]);
});

// What the Chat's top says: its state's word and tooltip, and its banners.
const top = (v) => { const st = v.agentStateNow(); return [st?.word ?? null, st ? v.stateTip(st) : null, v.bannerTitles()]; };
const BUSY = [CARD[0], CARD.join(". "), []];

test("a pane whose follow is refused for 10 seconds says that the machine is busy, not Done, moves nothing, and shows the new turns once there is room", async () => {
  const { m, v, cx, file, said } = await paneOn(false);
  expect(await waitFor(loaded(v), 15000)).toBe(true);
  expect(top(v)[0]).toBe("Done");
  const lines = () => { const t = {}; for (const k of ["toBottom", "scrollTo", "follow", "sel", "rowsKey"]) t[k] = v[k]; return JSON.stringify(t); };
  draw(v, cx);
  const place = lines();
  m.full = true;
  const at = Date.now();
  appendFileSync(file, turnLines(4, 4));
  const seen = [];
  expect(await waitFor(() => { const w = top(v); if (JSON.stringify(seen.at(-1)) !== JSON.stringify(w)) seen.push(w); return w[0] === BUSY[0]; }, 25000)).toBe(true);
  const ms = Date.now() - at;
  expect(ms).toBeGreaterThan(FULL_MS - 1000);
  expect(ms).toBeLessThan(FULL_MS + 4000);
  expect([seen.length, seen.at(-1), v.current().turns.length]).toEqual([2, BUSY, 3]);
  draw(v, cx);
  expect(lines()).toBe(place);
  // It stays while the commands give up and are made anew, and while the machine itself is asked anew,
  // as every ten minutes: no follow is sent then.
  windowState().machines.get("m1").at -= 11 * 60 * 1000;
  for (const until = Date.now() + 18000; Date.now() < until; await sleep(100)) expect(top(v)).toEqual(BUSY);
  m.full = false;
  expect(await waitFor(() => v.current().turns.length === 4 && !v.reading, 15000)).toBe(true);
  expect([top(v)[0], said.has("lost")]).toEqual(["Done", false]);
});

test("a pane whose follow is refused for 5 seconds says nothing of it and shows the new turns", async () => {
  const { m, v, file } = await paneOn(false);
  expect(await waitFor(loaded(v), 15000)).toBe(true);
  m.full = true;
  appendFileSync(file, turnLines(4, 4));
  const words = new Set();
  for (const until = Date.now() + 5000; Date.now() < until; await sleep(50)) words.add(JSON.stringify([top(v)[0], top(v)[2]]));
  m.full = false;
  expect(await waitFor(() => { words.add(JSON.stringify([top(v)[0], top(v)[2]])); return v.current().turns.length === 4 && !v.reading; }, 15000)).toBe(true);
  expect([...words]).toEqual([JSON.stringify(["Done", []])]);
});

test("a session says that its machine is busy only while its own follow is refused, or its read is and no follow runs", async () => {
  const s = { on: "m1", loaded: true, error: null };
  const f = followsOf(s);
  const now = Date.now();
  const word = (at = now) => busyState(s, at)?.word ?? null;
  f.full = { since: now - FULL_MS, at: now, why: SAID };
  expect(busyState(s, now)).toEqual({ word: CARD[0], who: "m1", tone: "dim", tip: CARD.join(". ") });
  // It counts until a follow runs there again.
  expect(word(now + 10 * FULL_GAP_MS)).toBe(CARD[0]);
  f.goes = 1;
  expect([word(now + FULL_GAP_MS - 1), word(now + FULL_GAP_MS)]).toEqual([CARD[0], null]);
  f.goes = 0;
  f.full = { since: now - FULL_MS + 1, at: now, why: SAID };
  expect(word()).toBe(null);
  // A read beside a follow that runs, and one with none.
  f.full = null; s.error = SAID; f.goes = 1;
  expect(word()).toBe(null);
  f.goes = 0;
  expect(word()).toBe(CARD[0]);
  s.error = "extract.sh exit 3";
  expect(word()).toBe(null);
  // The pane draws when that begins and when it ends, and not each second between.
  let drawn = 0;
  const pane = { current: () => s, resting: true };
  const tick = (at) => { askFree(pane, { notify: () => { drawn++; } }, at); return drawn; };
  s.error = null;
  f.full = { since: now, at: now + FULL_MS, why: SAID };
  f.goes = 1;
  expect([tick(now + FULL_MS - 1), tick(now + FULL_MS), tick(now + FULL_MS + 1), tick(now + FULL_MS + FULL_GAP_MS), tick(now + FULL_MS + FULL_GAP_MS + 1)]).toEqual([0, 1, 1, 2, 2]);
  // What a follow leaves on its session: refused, then let in, then answered.
  let room = false, end;
  const key = {};
  const of = followsOf(key);
  const p = whenFree(async () => { if (!room) throw new Error(SAID); return new Promise((r) => { end = r; }); }, key);
  await sleep(0);
  expect([of.goes, of.full.since, of.full.why]).toEqual([0, of.full.at, SAID]);
  const { since } = of.full;
  await sleep(5);
  askFree(NONE, null, Date.now() + BUSY_MS);
  await sleep(0);
  expect([of.full.since, of.full.at > since]).toEqual([since, true]);
  room = true;
  askFree(NONE, null, Date.now() + BUSY_MS);
  await sleep(0);
  expect(of.goes).toBe(1);
  end("x");
  expect([await p, of.goes, of.full]).toEqual(["x", 0, null]);
  // Any other fault ends it: the machine is not full then.
  of.full = { since: now, at: Date.now(), why: SAID };
  await whenFree(() => { throw new Error("hc exec: machine m1 is not connected"); }, key).catch(() => null);
  expect([of.goes, of.full]).toEqual([0, null]);
});

test("a read that gets through takes the words away at once, while a follow is still out", async () => {
  const { v, cx } = await paneOn(false);
  expect(await waitFor(loaded(v), 15000)).toBe(true);
  v.waitMs = 60000;
  await sleep(1500);
  const f = followsOf(v.current());
  expect(f.goes).toBe(1);
  f.full = { since: Date.now() - FULL_MS, at: Date.now() + 60000, why: SAID };
  expect(top(v)[0]).toBe(CARD[0]);
  v.read(cx);
  expect(await waitFor(() => !v.reading, 15000)).toBe(true);
  expect([top(v)[0], f.goes]).toEqual(["Done", 1]);
});

test("a narrow pane cuts the machine's name and never the words after it", async () => {
  const { v } = await paneOn(false);
  expect(await waitFor(loaded(v), 15000)).toBe(true);
  const s = v.current();
  s.on = "a-build-machine-with-a-long-name";
  const f = followsOf(s);
  f.full = { since: Date.now() - FULL_MS, at: Date.now(), why: SAID };
  H.rec = [];
  v.floatState(theme);
  const calls = H.rec;
  H.rec = null;
  const say = (text) => { const at = calls.findIndex((e) => e[0] === "child" && e[1] === text); let from = at; while (from > 0 && calls[from - 1][0] !== "child") from--; return calls.slice(from, at).map((e) => e[0]); };
  expect(say(s.on)).toContain("truncate");
  expect(say("\u00a0is busy")).toContain("flex_none");
  expect(say("\u00a0is busy")).not.toContain("truncate");
  // In a narrow Pinned view the badge says it, once.
  v.width = 300;
  expect(v.badgeTip()).toStartWith(`${s.on} is busy. Herdr runs`);
  expect(calls.find((e) => e[0] === "tooltip")[1]).toBe(`${s.on} is busy. ${CARD[1]} · click to go to the terminal (t)`);
});

test("a read that meets a full machine goes on by itself once there is room", async () => {
  const { m, v, cx, file, said } = await paneOn(false);
  expect(await waitFor(loaded(v), 15000)).toBe(true);
  m.full = true;
  appendFileSync(file, turnLines(4, 4));
  v.read(cx);
  await sleep(1500);
  m.full = false;
  expect(await waitFor(() => v.current().turns.length === 4 && !v.reading, 4000)).toBe(true);
  expect([...said]).toEqual([]);
});

test("a look at a full machine changes nothing in a pane with a session: not ended, not lost", async () => {
  const { m, v, cx, said, asks } = await paneOn(false, true);
  expect(await waitFor(loaded(v), 15000)).toBe(true);
  const looked = () => waitFor(() => !v.resolving, 15000);
  // For a moment: the look is as any other.
  m.full = true;
  v.resolve(cx);
  await sleep(300);
  m.full = false;
  expect(await looked()).toBe(true);
  expect([v.res.kind, [...said]]).toEqual(["found", []]);
  // For longer: it ends with the first command that found no room, and asks for no file either.
  m.full = true;
  m.refused = 0;
  const n = asks();
  v.resolve(cx);
  expect(await looked()).toBe(true);
  expect([v.res.kind, v.res.unsure, v.current().turns.length, asks() - n, m.refused]).toEqual(["found", true, 3, BUSY_TRIES, 0]);
  m.full = false;
  v.resolve(cx);
  expect(await looked()).toBe(true);
  expect([v.res.kind, v.res.unsure, [...said]]).toEqual(["found", false, ["unsure"]]);
});

test("a read that has to ask a full machine who it is says the machine's words too", async () => {
  const { m, v, cx, said } = await paneOn(false, true);
  expect(await waitFor(loaded(v), 15000)).toBe(true);
  windowState().machines.clear();
  m.full = true;
  v.read(cx);
  expect(await waitFor(() => Boolean(v.current().error), 25000)).toBe(true);
  expect([v.current().error, said.has("lost")]).toEqual([SAID, false]);
});

test("a record that has to be read apart waits for room as well", async () => {
  const { m, v, cx, said } = await paneOn(false);
  expect(await waitFor(loaded(v), 15000)).toBe(true);
  // locate.sh there gives no answer about the session, so its record is read by itself.
  const sh = join(m.root, "session-off");
  const locate = H.log.findLast((e) => e[0] === "exec-on" && String(e[3]).endsWith("locate.sh"))[3];
  copyFileSync(locate, sh);
  writeFileSync(locate, `[ "$1" = session ] && exit 1\n. ${sh}\n`);
  for (const [full, ms, unsure] of [["files", 1500, false], ["files", 30000, true]]) {
    m.full = full;
    v.resolve(cx);
    const until = Date.now() + ms;
    expect(await waitFor(() => !v.resolving || Date.now() > until, ms + 1000)).toBe(true);
    m.full = false;
    expect(await waitFor(() => !v.resolving, 15000)).toBe(true);
    expect([v.res.kind, v.res.unsure, said.has("lost")]).toEqual(["found", unsure, false]);
  }
});

test("a pane that knows its session and has not read it says that the machine is busy, and reads it by itself once there is room", async () => {
  const { m, v, cx, said } = await paneOn(true, true);
  // The look finds room, and the read after it does not. The machine has a session server: its follow
  // waits for the first read, and makes none.
  const read = v.read;
  v.read = function (cx) { m.full = true; windowState().machines.get("m1").m.server = true; return read.call(this, cx); };
  m.full = false;
  expect(await waitFor(() => Boolean(v.current()?.error), 25000)).toBe(true);
  const cards = [];
  const { empty } = v;
  v.empty = function (t, icon, title, body, ...rest) { cards.push([title, body]); return empty.call(this, t, icon, title, body, ...rest); };
  draw(v, cx);
  expect([v.current().turns.length, cards]).toEqual([0, [CARD]]);
  v.read = read;
  m.full = false;
  expect(await waitFor(loaded(v), 15000)).toBe(true);
  expect([v.current().turns.length, v.current().error, said.has("lost")]).toEqual([3, null, false]);
});
