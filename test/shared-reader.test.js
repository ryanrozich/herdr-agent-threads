// bun test: the one loop that reads a session (core/read.js), driven by hand: the sizes it asks
// for, the call it tries again, a file replaced or gone, the pauses within a chunk, and a read
// stopped part way through one. The extractor's answers are made up; the session server runs the
// same loop on real files (test/server-*.test.js).
import { expect, test } from "bun:test";
import { newSession } from "../mods/agent-threads/core/turns.js";
import { CHUNK, READ_CHUNK, readSession } from "../mods/agent-threads/core/read.js";

const MiB = 2 ** 20;
const prompt = (t) => ({ k: "p", o: "human", t, ts: "2026-11-02T09:00:00.000Z" });
// One extractor answer: the file is size bytes, used of them read.
const out = (size, used, events = [], { head = "a1", ...chunk } = {}) => [{ k: "file", size, head }, { k: "chunk", used, ...chunk }, ...events].map((e) => JSON.stringify(e)).join("\n");

// Runs a read, each call answered by answer(ask, i): a text, or an Error it failed with. Gives
// what was asked for and yielded, and how it ended.
function drive(read, answer) {
  const asks = [];
  const chunks = [];
  let steps = 0;
  let r = read.next();
  while (!r.done) {
    const y = r.value;
    if (y.k === "call") {
      const a = answer(y, asks.length);
      asks.push(y.chunk / MiB);
      r = a instanceof Error ? read.throw(a) : read.next(a);
      continue;
    }
    if (y.k === "chunk") chunks.push(y);
    else steps++;
    r = read.next();
  }
  return { asks, chunks, steps, ...r.value };
}

test("the first call takes 2 MiB and each later one twice the last, up to 16 MiB; one the extractor cut halves what is left", () => {
  const size = 70 * MiB;
  const all = (y) => out(size, Math.min(y.chunk, size - y.s.offset));
  expect(drive(readSession(newSession("s", "f"), {}), all).asks).toEqual([2, 4, 8, 16, 16, 16, 16]);
  const cut = (y, i) => (i === 2 ? out(size, 4 * MiB, [], { cut: true }) : all(y));
  expect(drive(readSession(newSession("s", "f"), {}), cut).asks.slice(0, 5)).toEqual([2, 4, 8, 4, 4]);
  expect([CHUNK, READ_CHUNK]).toEqual([2 * MiB, 16 * MiB]);
});

test("a caller may ask for less than it was told to, and the next call grows from that", () => {
  const grown = [];
  const less = (y) => {
    grown.push(y.grown);
    if (y.chunk > 4 * MiB) y.chunk = 4 * MiB;
    return out(16 * MiB, Math.min(y.chunk, 16 * MiB - y.s.offset));
  };
  expect(drive(readSession(newSession("s", "f"), {}), less).asks).toEqual([2, 4, 4, 4, 4]);
  expect(grown).toEqual([false, true, true, true, true]);
});

test("a call that failed is tried once more with a quarter of the bytes, never under 1 MiB, and a second failure in a row ends the read", () => {
  const s = newSession("s", "f");
  const once = drive(readSession(s, {}), (_y, i) => (i === 0 ? new Error("made up") : out(10, 10, [prompt("One")])));
  expect(once.asks).toEqual([2, 1]);
  expect(s.turns.length).toBe(1);
  expect(() => drive(readSession(newSession("s", "f"), {}), () => new Error("made up"))).toThrow("made up");
  // An answer that is not whole JSON is a failed call too.
  expect(drive(readSession(newSession("s", "f"), {}), (_y, i) => (i === 0 ? '{"k":"fi' : out(10, 10))).asks).toEqual([2, 1]);
});

test("a file that is gone ends the read and keeps the turns", () => {
  const s = newSession("s", "f");
  drive(readSession(s, {}), () => out(10, 10, [prompt("One")]));
  const r = drive(readSession(s, {}), () => '{"k":"missing"}');
  expect(r.end).toBe("missing");
  expect(s.missing).toBe(true);
  expect(s.turns.length).toBe(1);
});

test("a replaced file is read again at 2 MiB, into the session restart gives", () => {
  const old = newSession("s", "f");
  const other = newSession("s", "f");
  const size = 14 * MiB;
  const r = drive(readSession(old, { restart: (s) => { expect(s).toBe(old); return other; } }), (y, i) => (i < 2 ? out(size, y.chunk, [prompt(`Old ${i}`)]) : out(size, Math.min(y.chunk, size - y.s.offset), [prompt("New")], { head: "b2" })));
  expect(r.asks).toEqual([2, 4, 8, 2, 4, 8]);
  expect(r.s).toBe(other);
  expect(other.turns.map((t) => t.prompt)).toEqual(["New", "New", "New"]);
  expect(old.turns.length).toBe(2);
});

test("the read can pause every 16 lines and events, and one stopped part way through a chunk says so", () => {
  const events = Array.from({ length: 40 }, (_, i) => prompt(`Turn ${i + 1}`));
  // 42 lines, then 40 events: 2 pauses in each.
  const whole = newSession("s", "f");
  expect(drive(readSession(whole, {}), () => out(10, 10, events)).steps).toBe(4);
  expect(whole.partial).toBe(false);

  const s = newSession("s", "f");
  const read = readSession(s, {});
  read.next();
  let r = read.next(out(10, 10, events));
  // Parsing changes nothing in the session, so a read stopped there leaves it whole.
  expect(r.value.k).toBe("step");
  expect(s.partial ?? false).toBe(false);
  while (!s.turns.length) r = read.next();
  read.return();
  expect(s.turns.length).toBe(16);
  expect(s.partial).toBe(true);
  expect(s.offset).toBe(0);
});

test("a turn is given the time it was seen only in a session read in full before", () => {
  const watched = (seen) => {
    const s = Object.assign(newSession("s", "f"), { clock: {} });
    drive(readSession(s, { seen, now: () => 1000 }), () => out(10, 10, [prompt("One")]));
    return Object.values(s.clock)[0].start;
  };
  expect(watched(true)).toBe(1000);
  expect(watched(false)).toBe(null);
});

test("a caller can change an event or leave it out, and is told of a line that was left out", () => {
  const s = newSession("s", "f");
  const event = (e) => (e.t === "Out" ? null : { ...e, t: `${e.t}!` });
  const r = drive(readSession(s, { event }), (_y, i) => (i === 0 ? out(30, 10, [prompt("In"), prompt("Out")]) : out(30, 20, [], { skipped: 20 })));
  expect(s.turns.map((t) => t.prompt)).toEqual(["In!"]);
  expect(r.chunks.map((c) => c.skipped)).toEqual([0, 20]);
  expect(s.turns[0].skipped).toEqual({ lines: 1, bytes: 20 });
});
