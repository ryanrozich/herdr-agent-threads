// bun test: a read that brings only what the last one did changes nothing (core/read.js). OpenCode's
// turns from the last finished one on come again with each read; applied each time, they would have a
// new version each time. Made-up output of the extractor, no database.
import { expect, test } from "bun:test";
import { readSession } from "../mods/agent-threads/core/read.js";
import { newSession } from "../mods/agent-threads/core/turns.js";

const lines = (...xs) => `${xs.map((x) => JSON.stringify(x)).join("\n")}\n`;
const prompt = (t) => ({ k: "p", o: "human", ts: "2026-11-02T09:00:00.000Z", t });
// The two newest of `size` prompts, none of them finished. used: how many the read settles.
const said = (size, last, used = 0) => lines({ k: "file", size, head: "h", anchor: "a" }, { k: "chunk", used, rewind: true }, prompt("runs"), prompt(last));
// One read of s in which each call gives the next of outs: how it ended, and how many chunks it applied.
function read(s, ...outs) {
  const it = readSession(s, { restart: () => { Object.assign(s, newSession(s.id, s.file), { version: s.version + 1 }); } });
  let chunks = 0;
  let r = it.next();
  while (!r.done) {
    if (r.value.k === "chunk") chunks++;
    r = r.value.k === "call" ? it.next(outs.shift()) : it.next();
  }
  return [r.value.end, chunks, s.turns.map((t) => t.prompt)];
}
const session = () => newSession("ses_1", "/made/up/opencode.db#ses_1");

test("the same output again leaves the session and its version as they are", () => {
  const s = session();
  expect(read(s, said(2, "waits"))).toEqual(["read", 1, ["runs", "waits"]]);
  const v = s.version;
  const turns = [...s.turns];
  expect(read(s, said(2, "waits"))).toEqual(["read", 0, ["runs", "waits"]]);
  expect([s.version, s.partial, s.offset]).toEqual([v, false, 0]);
  s.turns.forEach((t, i) => { expect(t).toBe(turns[i]); });
});

test("one other letter is read, and then its own output again is not", () => {
  const s = session();
  read(s, said(2, "waits"));
  const v = s.version;
  expect(read(s, said(2, "waitz"))).toEqual(["read", 1, ["runs", "waitz"]]);
  expect(s.version).toBeGreaterThan(v);
  expect(read(s, said(2, "waitz"))[1]).toBe(0);
  expect(read(s, said(2, "waits"))).toEqual(["read", 1, ["runs", "waits"]]);
});

test("a session that changed since is read: marked again by sender rules, or started over", () => {
  const s = session();
  read(s, said(2, "waits"));
  s.version++;
  expect(read(s, said(2, "waits"))[1]).toBe(1);
  Object.assign(s, newSession(s.id, s.file), { version: s.version + 1 });
  expect(read(s, said(2, "waits"))).toEqual(["read", 1, ["runs", "waits"]]);
});

test("a database that was away and comes back as it was is not missing any more", () => {
  const s = session();
  read(s, said(2, "waits"));
  expect(read(s, lines({ k: "missing" }))[0]).toBe("missing");
  expect(s.missing).toBe(true);
  expect(read(s, said(2, "waits"))[0]).toBe("read");
  expect(s.missing).toBe(false);
});

test("a file that is read by bytes is never taken for the same", () => {
  const s = newSession("made-up", "/made/up/a.jsonl");
  const more = (size) => lines({ k: "file", size, head: "h" }, { k: "chunk", used: 10 }, prompt("again"));
  expect(read(s, more(10))[1]).toBe(1);
  expect(read(s, more(20))).toEqual(["read", 1, ["again", "again"]]);
});
