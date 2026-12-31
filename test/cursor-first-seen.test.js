// bun test: a Cursor prompt Cursor gave no time shows when it was first seen, through the
// session server and in the pane's own reader. Such a time is only shown: the turn's id is the
// one of a turn with no time, so pins find it whoever watched it arrive.
import { test, expect } from "bun:test";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setup, pane, H, app } from "./render-harness.js";
import { modDir } from "./server-harness.js";
import { createServer, readTo, restartSession } from "../mods/agent-threads/server/index.js";
import { newSession } from "../mods/agent-threads/core/turns.js";
import { fromWire } from "../mods/agent-threads/server/protocol.js";
import { turnIds } from "../mods/agent-threads/core/ids.js";
import { endShift } from "../mods/agent-threads/endwin.js";
import { cutHead, startOf } from "../mods/agent-threads/budget.js";

setup();

const line = (o) => `${JSON.stringify(o)}\n`;
const user = (q, at = null) => line({ role: "user", message: { content: [{ type: "text", text: `${at ? `<timestamp>${at}</timestamp>\n` : ""}<user_query>\n${q}\n</user_query>` }] } });
const said = (t) => line({ role: "assistant", message: { content: [{ type: "text", text: t }] } });
const ended = () => line({ type: "turn_ended", status: "success" });
const turn = (q, at = null) => user(q, at) + said(`Answer to ${q}.`) + ended();
const SEEN = Date.UTC(2026, 10, 5, 18, 43);
const HOUR = 3600000;

const cursorFile = (body) => {
  const f = join(mkdtempSync(join(tmpdir(), "threads-first-seen-")), "chat.jsonl");
  writeFileSync(f, body);
  return f;
};
// A server on one Cursor file with a clock of its own.
function onCursor(file, start = SEEN - 5000) {
  const at = { ms: start };
  const srv = createServer({ now: () => at.ms });
  let cursor = null;
  const ask = async (o) => JSON.parse(await srv.handle(JSON.stringify({ id: 1, v: 1, file, harness: "cursor", ...o })));
  const turns = async () => {
    const r = await ask({ op: "turns", since: null, next: null, wait_ms: 20000 });
    cursor = r.ok.cursor;
    return r.ok.turns.map((t) => fromWire(t));
  };
  // A follow from the last read, answered once write() has changed the file.
  const follow = async (write) => {
    const woke = ask({ op: "follow", cursor, wait_ms: 20000 });
    write();
    expect((await woke).ok.woke).toBe("change");
  };
  // A read the clock moves on during: the server has started it when turns() gives control back.
  const slow = (ms) => { const r = turns(); at.ms += ms; return r; };
  return { at, turns, follow, slow, close: () => srv.close() };
}
const times = (list) => list.map((t) => t.ts);
const ids = (list) => [...turnIds(list).keys()];
// The time the pane writes on a computer in time zone tz.
const shown = (ts, tz) => execFileSync(process.execPath, ["-e", `const { fmtTime } = await import(${JSON.stringify(join(modDir, "core/turns.js"))}); console.log(fmtTime(${ts}));`], { encoding: "utf8", env: { ...process.env, TZ: tz } }).trim();

test("a prompt with no time of its own shows when it was first seen, in the reader's time zone", async () => {
  const f = cursorFile(turn("Old"));
  const s = onCursor(f);
  try {
    await s.turns();
    s.at.ms = SEEN;
    appendFileSync(f, user("New"));
    const list = await s.turns();
    expect(times(list)).toEqual([null, SEEN]);
    expect(shown(list[1].ts, "America/Costa_Rica")).toBe("12:43\u00a0PM");
  } finally { s.close(); }
});

test("a time Cursor wrote is kept", async () => {
  const f = cursorFile(turn("Old"));
  const s = onCursor(f);
  try {
    await s.turns();
    s.at.ms = SEEN;
    appendFileSync(f, user("Stamped", "Thursday, Nov 5, 2026, 12:40 PM (UTC-6)"));
    const t = (await s.turns())[1];
    expect([t.ts, t.tsSeen]).toEqual([SEEN - 3 * 60000, undefined]);
  } finally { s.close(); }
});

test("prompts nobody watched arrive show no time", async () => {
  const s = onCursor(cursorFile([1, 2, 3, 4, 5].map((n) => turn(`Prompt ${n}`)).join("")));
  try {
    expect(times(await s.turns())).toEqual([null, null, null, null, null]);
  } finally { s.close(); }
});

test("a server that held a session nothing followed gives what arrived meanwhile no time", async () => {
  const f = cursorFile(turn("Old"));
  const s = onCursor(f);
  try {
    await s.turns();
    s.at.ms += HOUR;
    appendFileSync(f, turn("While away"));
    expect(times(await s.turns())).toEqual([null, null]);
    // Read again since: what comes now is seen.
    s.at.ms += 1000;
    appendFileSync(f, user("Back"));
    expect(times(await s.turns())).toEqual([null, null, s.at.ms]);
  } finally { s.close(); }
});

test("a followed session is watched however long nothing happens", async () => {
  const f = cursorFile(turn("Old"));
  const s = onCursor(f);
  try {
    await s.turns();
    await s.follow(() => appendFileSync(f, turn("First")));
    await s.turns();
    s.at.ms += HOUR;
    await s.follow(() => appendFileSync(f, user("An hour on")));
    expect((await s.turns())[2].ts).toBe(s.at.ms);
  } finally { s.close(); }
});

// Nothing watched the file: the time since the last read counts to the end of this one.
for (const [idle, took, seen] of [[1000, 5000, true], [31000, 0, false], [1000, 40000, false], [29000, 5000, false]]) {
  test(`a read of ${took / 1000} s, ${idle / 1000} s after the last one, gives its prompt ${seen ? "a" : "no"} time`, async () => {
    const f = cursorFile(turn("Old"));
    const s = onCursor(f);
    try {
      await s.turns();
      s.at.ms += idle;
      appendFileSync(f, user("New"));
      const start = s.at.ms;
      const list = await s.slow(took);
      // The time is the one the prompt was read at, after the clock moved.
      expect(times(list)).toEqual([null, seen ? start + took : null]);
      // What comes after a long read is seen again.
      appendFileSync(f, user("Next"));
      expect((await s.turns())[2].ts).toBe(s.at.ms);
    } finally { s.close(); }
  });
}

test("a followed session's prompt keeps its time however long the read takes", async () => {
  const f = cursorFile(turn("Old"));
  const s = onCursor(f);
  try {
    await s.turns();
    await s.follow(() => appendFileSync(f, turn("First")));
    await s.turns();
    appendFileSync(f, user("Slow"));
    expect((await s.slow(40000))[2].ts).toBe(s.at.ms);
  } finally { s.close(); }
});

// The computer can sleep once a read has applied its last chunk and before the read ends.
test("a server's read that ends long after its last chunk is followed by one that sees nothing arrive", async () => {
  const f = cursorFile(turn("Old"));
  const at = { ms: SEEN };
  const e = { s: Object.assign(newSession(f, f), { clock: {} }), file: f, harness: "cursor", env: process.env, runMs: 20000 };
  const read = (onChunk = null) => readTo(e, { now: () => at.ms, restart: restartSession, onChunk });
  await read();
  appendFileSync(f, turn("Before"));
  await read(() => { at.ms += HOUR; appendFileSync(f, turn("Asleep")); });
  expect(e.lapsed).toBe(true);
  await read();
  expect(e.lapsed).toBe(false);
  appendFileSync(f, user("Awake"));
  await read();
  expect(times(e.s.turns)).toEqual([null, SEEN, null, at.ms]);
});

test("a watched and an unwatched prompt have the same id, also after the file is written again", async () => {
  const f = cursorFile(turn("Old"));
  const s = onCursor(f);
  let watched;
  try {
    await s.turns();
    s.at.ms = SEEN;
    appendFileSync(f, turn("New"));
    await s.turns();
    // Written again from the top: an earlier line changed.
    s.at.ms += 10000;
    writeFileSync(f, user("Old") + said("In other words.") + ended() + turn("New"));
    watched = await s.turns();
  } finally { s.close(); }
  expect(times(watched)).toEqual([null, SEEN]);
  const other = onCursor(f);
  try {
    const unwatched = await other.turns();
    expect(times(unwatched)).toEqual([null, null]);
    expect(ids(watched)).toEqual(ids(unwatched));
    // A turn held by one reader is the same turn in another's copy.
    expect(endShift([watched[1]], [unwatched[1], unwatched[0]])).toBe(0);
  } finally { other.close(); }
});

// Cursor can write its file again shorter, without a turn it had, and with a new prompt where
// that one was.
for (const watched of [true, false]) {
  test(`a new prompt in a removed ${watched ? "watched" : "unwatched"} turn's place shows its own time`, async () => {
    const f = cursorFile(turn("Old") + (watched ? "" : turn("A long task")));
    const s = onCursor(f);
    try {
      await s.turns();
      if (watched) {
        s.at.ms = SEEN;
        appendFileSync(f, turn("A long task"));
        await s.turns();
      }
      // Still followed, so what comes 25 minutes on is seen.
      await s.follow(() => appendFileSync(f, said("More.")));
      await s.turns();
      s.at.ms = SEEN + 25 * 60000;
      writeFileSync(f, turn("Old") + user("Retry"));
      const list = await s.turns();
      expect(list.map((t) => [t.prompt, t.ts, t.durationMs])).toEqual([["Old", null, 0], ["Retry", s.at.ms, 0]]);
    } finally { s.close(); }
  });
}

test("prompts of the same text keep their own times when the file is written again", async () => {
  const f = cursorFile(turn("Old"));
  const s = onCursor(f);
  try {
    await s.turns();
    s.at.ms = SEEN;
    appendFileSync(f, turn("Go on"));
    await s.turns();
    s.at.ms = SEEN + 10000;
    appendFileSync(f, turn("Go on"));
    await s.turns();
    s.at.ms = SEEN + 20000;
    writeFileSync(f, user("Old") + said("In other words.") + ended() + turn("Go on") + turn("Go on"));
    expect(times(await s.turns())).toEqual([null, SEEN, SEEN + 10000]);
  } finally { s.close(); }
});

let panes = 0;
function paneFile(body) {
  const id = `00000000-0000-4000-8000-0000000001${String(++panes).padStart(2, "0")}`;
  const dir = join(app, "projects", "home-dev-shop", "agent-transcripts", id);
  mkdirSync(dir, { recursive: true });
  const f = join(dir, `${id}.jsonl`);
  writeFileSync(f, body);
  return f;
}
async function readAgain(v, cx) {
  v.read(cx);
  for (let i = 0; i < 800 && v.reading; i++) await new Promise((r) => setTimeout(r, 25));
}

test("the pane shows when it first saw a prompt, and not for one that arrived while it was off screen", async () => {
  const f = paneFile(turn("Old"));
  const { v, cx } = await pane(f);
  const turns = () => v.current().turns;
  expect(times(turns())).toEqual([null]);
  const before = Date.now();
  appendFileSync(f, turn("New"));
  await readAgain(v, cx);
  expect(turns()[1].tsSeen).toBe(true);
  expect(turns()[1].ts).toBeGreaterThanOrEqual(before);
  expect(ids(turns()).map((id) => id.split("|")[0])).toEqual(["-", "-"]);

  const tick = () => { for (const x of cx.everies) if (x.ms === 1000) x.fn(cx); };
  H.windowVisible = false;
  tick();
  await withClock(async (hourOn) => {
    hourOn();
    appendFileSync(f, turn("Unseen"));
    H.windowVisible = true;
    tick();
    for (let i = 0; i < 800 && (v.reading || turns().length < 3); i++) await new Promise((r) => setTimeout(r, 25));
    expect(turns()[2].ts).toBe(null);
    appendFileSync(f, user("Seen again"));
    await readAgain(v, cx);
    expect(turns()[3].tsSeen).toBe(true);
  });
});

// Runs fn with a way to move the clock on an hour, for what the pane times itself.
async function withClock(fn) {
  const real = Date.now;
  let on = 0;
  Date.now = () => real() + on;
  try { await fn(() => { on += HOUR; }); } finally { Date.now = real; }
}
const tickOf = (cx) => () => { for (const x of cx.everies) if (x.ms === 1000) x.fn(cx); };
async function settled(v) {
  for (let i = 0; i < 800 && v.reading; i++) await new Promise((r) => setTimeout(r, 25));
}

test("the pane gives no time to a prompt written while it showed another chat", async () => {
  const a = paneFile(turn("Old"));
  const b = paneFile(turn("Other"));
  const { v, cx } = await pane(a);
  const tick = tickOf(cx);
  const show = async (file) => {
    v.adopt({ kind: "found", id: file.split("/").at(-2), file, live: true }, cx);
    await settled(v);
  };
  const first = v.current();
  tick();
  await show(b);
  expect(v.current()).not.toBe(first);
  tick();
  await withClock(async (hourOn) => {
    hourOn();
    appendFileSync(a, turn("While away"));
    await show(a);
    expect(v.current()).toBe(first);
    expect(times(first.turns)).toEqual([null, null]);
    appendFileSync(a, user("Seen"));
    await readAgain(v, cx);
    expect(first.turns[2].tsSeen).toBe(true);
  });
});

// The machine gave no answer for long: the pane was not watching, however its next read starts.
test("the pane gives no time to a prompt its machine could not be asked about", async () => {
  const f = paneFile(turn("Old"));
  const { v, cx } = await pane(f);
  const tick = tickOf(cx);
  tick();
  v.current().lost = { at: Date.now(), since: Date.now() };
  await withClock(async (hourOn) => {
    hourOn();
    appendFileSync(f, turn("Unreached"));
    // The tick reads again for a session whose read got no answer.
    tick();
    await settled(v);
    await readAgain(v, cx);
    expect(times(v.current().turns)).toEqual([null, null]);
  });
});

// A computer that slept: the pane reads at once, so only what was written meanwhile has no time.
test("the pane reads at once after its clock stood still, and sees what comes after", async () => {
  const f = paneFile(turn("Old"));
  const { v, cx } = await pane(f);
  const tick = tickOf(cx);
  tick();
  await withClock(async (hourOn) => {
    hourOn();
    appendFileSync(f, turn("Asleep"));
    tick();
    await settled(v);
    expect(times(v.current().turns)).toEqual([null, null]);
    appendFileSync(f, user("Awake"));
    await readAgain(v, cx);
    expect(v.current().turns[2].tsSeen).toBe(true);
  });
});

test("a chat does not start when a later prompt of it was first seen", async () => {
  const f = paneFile(turn("Old") + turn("Older"));
  const { v, cx } = await pane(f);
  expect(startOf(v.current())).toBe(null);
  appendFileSync(f, turn("New"));
  await readAgain(v, cx);
  const s = v.current();
  expect(s.turns[2].tsSeen).toBe(true);
  expect(startOf(s)).toBe(null);
  // Nor after the turns before it were let go, or with it among those.
  cutHead(s, 2);
  expect(startOf(s)).toBe(null);
  appendFileSync(f, turn("Newer"));
  await readAgain(v, cx);
  cutHead(s, 1);
  expect(startOf(s)).toBe(null);
});

test("a chat starts when its first prompt was first seen, also once that turn is let go", async () => {
  const f = paneFile("");
  const { v, cx } = await pane(f);
  appendFileSync(f, turn("First"));
  await readAgain(v, cx);
  const s = v.current();
  const at = s.turns[0].ts;
  expect([s.turns[0].tsSeen, startOf(s)]).toEqual([true, at]);
  appendFileSync(f, turn("Second"));
  await readAgain(v, cx);
  cutHead(s, 1);
  expect(startOf(s)).toBe(at);
});

test("a server's page from the end does not start the chat at a later prompt's first sight", async () => {
  const f = cursorFile(turn("Old"));
  const srv = createServer({ now: () => SEEN });
  const ask = async (o) => JSON.parse(await srv.handle(JSON.stringify({ id: 1, v: 1, file: f, harness: "cursor", ...o }))).ok;
  try {
    const { cursor } = await ask({ op: "turns", since: null, next: null, wait_ms: 20000 });
    appendFileSync(f, turn("New") + turn("Newest"));
    await ask({ op: "turns", since: cursor, next: null, wait_ms: 20000 });
    const page = await ask({ op: "turns", from: "end", limit: 1, wait_ms: 20000 });
    expect([page.rest.count, page.rest.first]).toEqual([2, null]);
  } finally { srv.close(); }
});

// The computer can sleep once a read has applied its last chunk and before the read ends.
for (const first of [true, false]) {
  test(`the pane gives no time to a prompt written while the computer slept in ${first ? "a chat's first" : "a later"} read`, async () => {
    const f = paneFile(turn("Old"));
    const { v, cx } = await pane(first ? paneFile(turn("Other")) : f);
    const tick = tickOf(cx);
    tick();
    await withClock(async (hourOn) => {
      if (!first) appendFileSync(f, turn("Before"));
      const size = statSync(f).size;
      let slept = false;
      cx.sleepHook = async () => {
        if (!slept && v.current().file === f && v.current().offset === size) {
          slept = true;
          hourOn();
          appendFileSync(f, turn("Asleep"));
        }
        await new Promise((r) => setTimeout(r, 0));
      };
      if (first) v.adopt({ kind: "found", id: f.split("/").at(-2), file: f, live: true }, cx);
      else v.read(cx);
      await settled(v);
      expect(slept).toBe(true);
      cx.sleepHook = null;
      tick();
      await readAgain(v, cx);
      const turns = v.current().turns;
      expect([turns.at(-1).prompt, turns.at(-1).ts]).toEqual(["Asleep", null]);
      if (!first) expect(turns[1].tsSeen).toBe(true);
      appendFileSync(f, user("Awake"));
      await readAgain(v, cx);
      expect(v.current().turns.at(-1).tsSeen).toBe(true);
    });
  });
}
