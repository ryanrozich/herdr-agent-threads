// bun test: the times the session server sends. A Cursor turn that comes with a file Cursor
// wrote again from the top is timed as one it added to the file is, as the pane times it; the
// server's time zone changes nothing it sends (a time is a number of ms, with no zone); and the
// pane writes one moment in the zone of the computer it runs on.
import { expect, test, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../mods/agent-threads/server/index.js";
import { fromWire } from "../mods/agent-threads/server/protocol.js";
import { modDir } from "./server-harness.js";

setDefaultTimeout(TEST_LIMIT_MS);

const line = (o) => `${JSON.stringify(o)}\n`;
const user = (q, at = null) => line({ role: "user", message: { content: [{ type: "text", text: `${at ? `<timestamp>${at}</timestamp>\n` : ""}<user_query>\n${q}\n</user_query>` }] } });
const said = (t) => line({ role: "assistant", message: { content: [{ type: "text", text: t }] } });
const ended = () => line({ type: "turn_ended", status: "success" });
const cursorFile = (body) => {
  const f = join(mkdtempSync(join(tmpdir(), "threads-srv-times-")), "chat.jsonl");
  writeFileSync(f, body);
  return f;
};

// A server on one Cursor file with a clock of its own: turns() reads what is new and gives them.
function onCursor(file) {
  const at = { ms: 0 };
  const srv = createServer({ now: () => at.ms });
  const turns = async () => {
    const r = JSON.parse(await srv.handle(JSON.stringify({ id: 1, v: 1, op: "turns", file, harness: "cursor", since: null, next: null, wait_ms: 20000 })));
    expect(r.error ?? null).toBe(null);
    return r.ok.turns.map((t) => fromWire(t));
  };
  return { at, turns, close: () => srv.close() };
}
const times = (list) => list.map((t) => [t.prompt, t.durationMs, t.endTs ?? null]);

test("a new Cursor prompt that comes with a file written again from the top is timed from when it was seen", async () => {
  const f = cursorFile(user("Old") + said("Before.") + ended());
  const s = onCursor(f);
  try {
    s.at.ms = 500;
    await s.turns();
    // Written again: an earlier line changed, and a new prompt after it.
    s.at.ms = 1000;
    writeFileSync(f, user("Old") + said("Before, in other words.") + ended() + user("New"));
    expect((await s.turns()).length).toBe(2);
    s.at.ms = 4500;
    appendFileSync(f, said("Watched.") + ended());
    // The old turn was read from the file, never watched: it still gets no time.
    expect(times(await s.turns())).toEqual([["Old", 0, null], ["New", 3500, 4500]]);
    // Written again once more: the times it had stay.
    s.at.ms = 9000;
    writeFileSync(f, user("Old") + said("Before.") + ended() + user("New") + said("Watched, in other words.") + ended());
    expect(times(await s.turns())).toEqual([["Old", 0, null], ["New", 3500, 4500]]);
  } finally { s.close(); }
});

test("a Cursor file written again before its first read ends gives no turn a time", async () => {
  const f = cursorFile(user("Old") + said("Before.") + ended());
  const { restartSession, readTo } = await import("../mods/agent-threads/server/index.js");
  const { newSession } = await import("../mods/agent-threads/core/turns.js");
  // Read once with another file's anchor, so the first chunk says the file was replaced.
  const s = Object.assign(newSession(f, f), { clock: {}, anchor: "1", offset: 10 });
  await readTo({ s, file: f, harness: "cursor", env: process.env, runMs: 20000 }, { now: () => 1000, restart: restartSession });
  expect(s.turns.length).toBe(1);
  expect(Object.values(s.clock)).toEqual([{ start: null, end: null }]);
});

// What a server in time zone tz sends for one Cursor session: a prompt with Cursor's own stamp,
// then one watched from 18:43:00 to 18:43:05 UTC. A process of its own, since a zone is read once.
const SEEN = Date.UTC(2026, 10, 5, 18, 43, 0);
const CHILD = `
  import { appendFileSync } from "node:fs";
  const { createServer } = await import(process.argv[1]);
  const [file, seen, more, end] = process.argv.slice(2);
  let at = Number(seen);
  const srv = createServer({ now: () => at });
  const turns = async () => JSON.parse(await srv.handle(JSON.stringify({ id: 1, v: 1, op: "turns", file, harness: "cursor", since: null, next: null, wait_ms: 20000 })));
  await turns();
  appendFileSync(file, more);
  await turns();
  at += 5000;
  appendFileSync(file, end);
  const r = await turns();
  srv.close();
  console.log(JSON.stringify({ hour: new Date(Number(seen)).getHours(), started: r.ok.session.startedAt, turns: r.ok.turns.map((t) => [t.ts, t.endTs ?? null, t.durationMs]) }));
`;
function sentFrom(tz) {
  const f = cursorFile(user("Stamped", "Thursday, Nov 5, 2026, 12:43 PM (UTC-6)") + said("One.") + ended());
  return JSON.parse(execFileSync("node", ["--input-type=module", "-e", CHILD, join(modDir, "server/index.js"), f, String(SEEN), user("Watched"), said("Two.") + ended()], { encoding: "utf8", env: { ...process.env, TZ: tz } }));
}

test("a server set to UTC and one set to Tokyo send the same times", () => {
  const utc = sentFrom("UTC");
  const tokyo = sentFrom("Asia/Tokyo");
  // The two processes did run in their own zones.
  expect([utc.hour, tokyo.hour]).toEqual([18, 3]);
  expect(utc.started).toBe(SEEN);
  expect(utc.turns).toEqual([[SEEN, null, 0], [SEEN, SEEN + 5000, 5000]]);
  expect(tokyo.started).toBe(utc.started);
  expect(tokyo.turns).toEqual(utc.turns);
}, 30000);

test("the pane writes one moment in the zone of the reader's computer", () => {
  const shown = (tz) => execFileSync(process.execPath, ["-e", `const { fmtTime } = await import(${JSON.stringify(join(modDir, "core/turns.js"))}); console.log(fmtTime(${SEEN}));`], { encoding: "utf8", env: { ...process.env, TZ: tz } }).trim();
  expect(shown("UTC")).toBe("6:43\u00a0PM");
  expect(shown("America/Costa_Rica")).toBe("12:43\u00a0PM");
}, 30000);
