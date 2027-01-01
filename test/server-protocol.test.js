// bun test: the session server over stdio (server/serve.js), protocol v1. Its sessions must be
// the ones the mod builds today from the same bytes (refBuild, compared with sessionDiff), its
// replies stay under their size limit and page with next, a turn too large for one reply comes
// in pieces through turn, and calls and detail give calls.sh's own output.
import { afterAll, expect, test, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CAP, fromWire, toWire, wireSession } from "../mods/agent-threads/server/protocol.js";
import { assemble, bigFixture, modDir, pullAll, refBuild, root, serve, sessionDiff } from "./server-harness.js";
import { constant } from "./pane-files.js";

setDefaultTimeout(TEST_LIMIT_MS);

const S = serve();
afterAll(() => S.close());

const FIXTURE = join(root, "test/fixtures/session.jsonl");
const CODEX = join(root, "test/fixtures/codex/usage-repeated.jsonl");
const claude = (file) => ({ file, harness: "claude" });

// One user prompt, then n replies of 64,000 characters each, all in one turn.
function longReplies(n) {
  const file = join(mkdtempSync(join(tmpdir(), "threads-srv-long-")), "long.jsonl");
  const id = "00000000-0000-4000-8000-000000000031";
  const at = (i) => `2026-11-01T09:${String(10 + Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`;
  const lines = [JSON.stringify({ parentUuid: null, cwd: "/w/shop", sessionId: id, type: "user", message: { role: "user", content: "Write it all out." }, uuid: "00000000-0000-4000-9000-000000000001", timestamp: at(0) })];
  for (let i = 1; i <= n; i++) {
    lines.push(JSON.stringify({ parentUuid: null, cwd: "/w/shop", sessionId: id, type: "assistant", message: { id: `msg_${i}`, model: "stub-1", role: "assistant", type: "message", content: [{ type: "text", text: `part ${i} `.padEnd(64000, "lorem ipsum ") }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }, uuid: `00000000-0000-4000-9000-${String(i + 1).padStart(12, "0")}`, timestamp: at(i) }));
  }
  writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}

test("hello answers v 1, the server's name and the eight ops", async () => {
  const r = await S.ask({ op: "hello" });
  expect(r?.v).toBe(1);
  expect(r?.ok?.server).toBe("agent-threads");
  expect(r?.ok?.v).toBe(1);
  expect(r?.ok?.cap).toBe(1048576);
  expect(r?.ok?.ops).toEqual(["hello", "open", "turns", "turn", "detail", "calls", "follow", "cancel", "search", "senders.check", "ledger", "image", "thinking", "steps", "export", "pins", "locate", "agents", "pins.save"]);
  expect(typeof r?.ok?.gen).toBe("string");
  expect(r?.ok?.hash).toBe("dev");
});

test("an unknown op, v 9 and a line that is not JSON get unknown_op, bad_version and bad_json", async () => {
  expect((await S.ask({ op: "dance" }))?.error?.code).toBe("unknown_op");
  expect((await S.ask({ op: "hello", v: 9 }))?.error?.code).toBe("bad_version");
  const r = await S.ask("{not json");
  expect(r?.error?.code).toBe("bad_json");
  expect(r?.id).toBe(null);
  expect((await S.ask({ op: "calls", ...claude(FIXTURE), ids: Array.from({ length: 21 }, (_, i) => `id${i}`) }))?.error?.code).toBe("bad_request");
  expect((await S.ask({ op: "turns", ...claude(FIXTURE), max: 100 }))?.error?.code).toBe("bad_request");
});

test("turns on the Claude Code fixture is the session the mod builds from it", async () => {
  const got = await pullAll(S.ask, claude(FIXTURE));
  const want = refBuild(FIXTURE);
  expect(want.turns.length).toBeGreaterThan(3);
  expect(sessionDiff(got.session, want)).toBe(null);
  expect(got.first?.ok?.loaded).toBe(true);
  expect(got.first?.ok?.missing).toBe(false);
});

test("turns on a Codex rollout is the session the mod builds from it", async () => {
  const got = await pullAll(S.ask, { file: CODEX, harness: "codex" });
  const want = refBuild(CODEX, "codex");
  expect(want.turns.length).toBeGreaterThan(0);
  expect(sessionDiff(got.session, want)).toBe(null);
});

test("open answers the header, the count and a cursor, loaded", async () => {
  const r = await S.ask({ op: "open", ...claude(FIXTURE) });
  const want = refBuild(FIXTURE);
  expect(r?.ok?.loaded).toBe(true);
  expect(r?.ok?.count).toBe(want.turns.length);
  expect(r?.ok?.offset).toBe(want.offset);
  expect(r?.ok?.size).toBe(want.size);
  expect(r?.ok?.cursor?.head).toBe(want.head);
  expect(r?.ok?.cursor?.offset).toBe(want.offset);
  expect(r?.ok?.session?.version).toBe(want.version);
});

test("turns pages a 9 MiB dense session at max 65,536: every page under it, and the pages join into the reference", async () => {
  const big = bigFixture(9, "dense");
  const got = await pullAll(S.ask, claude(big), { max: 65536 });
  const want = refBuild(big);
  const turnPages = (got.pages ?? []).filter((p) => p.ok?.turns);
  expect(turnPages.length).toBeGreaterThan(1);
  for (const p of turnPages) expect(p.$bytes).toBeLessThanOrEqual(65536);
  for (const p of got.pages ?? []) expect(p.$bytes).toBeLessThanOrEqual(CAP);
  expect(sessionDiff(got.session, want)).toBe(null);
}, 120000);

test("with the default max no reply line is over 1 MiB", async () => {
  const big = bigFixture(9, "dense");
  const got = await pullAll(S.ask, claude(big));
  expect((got.pages ?? []).length).toBeGreaterThan(0);
  for (const p of got.pages ?? []) expect(p.$bytes).toBeLessThanOrEqual(CAP);
  expect(sessionDiff(got.session, refBuild(big))).toBe(null);
}, 120000);

test("a turn over max comes as big, and turn's pieces rebuild it", async () => {
  // One turn of 20 replies of 64,000 characters: over 1 MiB as JSON, so turn takes two pieces.
  const file = longReplies(20);
  const r = await S.ask({ op: "turns", ...claude(file), since: null, next: null, max: 65536 });
  expect(r?.ok?.turns?.[0]).toEqual({ n: 1, big: true });
  const got = await pullAll(S.ask, claude(file), { max: 65536 });
  const pieces = (got.pages ?? []).filter((p) => p.ok && "json" in p.ok);
  expect(pieces.length).toBeGreaterThan(1);
  for (const p of pieces) expect(p.$bytes).toBeLessThanOrEqual(CAP);
  expect(sessionDiff(got.session, refBuild(file))).toBe(null);
}, 60000);

test("turn past the last is bad_request", async () => {
  const want = refBuild(FIXTURE);
  expect((await S.ask({ op: "turn", ...claude(FIXTURE), n: want.turns.length + 1 }))?.error?.code).toBe("bad_request");
});

test("calls and detail give the same stdout as calls.sh run directly", async () => {
  const s = refBuild(FIXTURE);
  const ids = s.turns.flatMap((t) => t.steps.flatMap((st) => st.ids ?? [])).filter(Boolean);
  expect(ids.length).toBeGreaterThan(1);
  const some = ids.slice(0, 5);
  const direct = (args) => execFileSync("sh", [join(modDir, "core/calls.sh"), ...args], { encoding: "utf8" });
  const c = await S.ask({ op: "calls", ...claude(FIXTURE), ids: some });
  expect(c?.ok?.code).toBe(0);
  expect(c?.ok?.stdout).toBe(direct([FIXTURE, "claude", ...some]));
  expect(c?.ok?.rest).toEqual([]);
  const t = await S.ask({ op: "calls", ...claude(FIXTURE), ids: some, tail: true });
  expect(t?.ok?.stdout).toBe(direct(["--tail", FIXTURE, "claude", ...some]));
  const d = await S.ask({ op: "detail", ...claude(FIXTURE), call: ids[0] });
  expect(d?.ok?.code).toBe(0);
  expect(d?.ok?.stdout).toBe(direct(["--detail", FIXTURE, "claude", ids[0]]));
  expect(d?.ok?.stdout.length).toBeGreaterThan(0);
});

test("a missing file answers missing: true, not an error", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "threads-srv-none-")), "gone.jsonl");
  const o = await S.ask({ op: "open", ...claude(file) });
  expect(o?.error).toBe(undefined);
  expect(o?.ok?.missing).toBe(true);
  const t = await S.ask({ op: "turns", ...claude(file), since: null, next: null });
  expect(t?.ok?.missing).toBe(true);
  expect(t?.ok?.turns).toEqual([]);
});

test("toWire and fromWire keep every session refBuild makes from test/fixtures", () => {
  const files = [
    ...readdirSync(join(root, "test/fixtures")).filter((n) => n.endsWith(".jsonl")).map((n) => [join(root, "test/fixtures", n), "claude"]),
    ...readdirSync(join(root, "test/fixtures/codex")).filter((n) => n.endsWith(".jsonl")).map((n) => [join(root, "test/fixtures/codex", n), "codex"]),
    [longReplies(2), "claude"],
  ];
  expect(files.length).toBeGreaterThan(2);
  for (const [file, harness] of files) {
    const s = refBuild(file, harness);
    const wire = JSON.parse(JSON.stringify({ h: wireSession(s), t: s.turns.map(toWire) }));
    expect(sessionDiff(assemble(wire.h, wire.t, s.turns.length), s)).toBe(null);
  }
});

test("the wire form keeps Maps, Sets, a Float32Array, an array's own keys, finals as steps, NaN and $ keys", () => {
  const steps = [{ k: "text", t: "a" }, { k: "final", t: "b" }];
  const after = ["x", "y"];
  after.marked = 2;
  const turn = { n: 1, v: 3, steps, finals: [steps[1]], after, m: new Map([["k", { z: 1 }]]), s: new Set([1, 2]), f: Float32Array.from([1.5, 2]), bad: Number.NaN, inf: -Infinity, $odd: { $map: 1 }, list: [1, undefined, 2] };
  const back = fromWire(JSON.parse(JSON.stringify(toWire(turn))));
  expect(back.finals[0]).toBe(back.steps[1]);
  expect(back.after.marked).toBe(2);
  expect([...back.after]).toEqual(["x", "y"]);
  expect(back.m.get("k")).toEqual({ z: 1 });
  expect([...back.s]).toEqual([1, 2]);
  expect(back.f instanceof Float32Array && [...back.f]).toEqual([1.5, 2]);
  expect(Number.isNaN(back.bad)).toBe(true);
  expect(back.inf).toBe(-Infinity);
  expect(back.$odd).toEqual({ $map: 1 });
  expect(back.list).toEqual([1, undefined, 2]);
  // A turn the header points at (s.guess.turn) goes by its number, back to the same turn.
  const s = { version: 3, turns: [turn], open: [turn], guess: { turn, ms: 5 } };
  const h = JSON.parse(JSON.stringify(wireSession(s)));
  expect(h.guess.turn).toEqual({ $turn: 1 });
  expect(h.openN).toEqual([1]);
  const turns = [fromWire(JSON.parse(JSON.stringify(toWire(turn))))];
  expect(fromWire(h, turns).guess.turn).toBe(turns[0]);
});

test("a cursor from another gen gives replaced: true and every turn", async () => {
  const want = refBuild(FIXTURE);
  const r = await S.ask({ op: "turns", ...claude(FIXTURE), since: { head: want.head, offset: want.offset, seq: `othergen-0000.${want.version}` }, next: null });
  expect(r?.ok?.replaced).toBe(true);
  expect(r?.ok?.turns?.length).toBe(want.turns.length);
});

test("turns since the last cursor gives only the turns an append changed, and they join into the reference", async () => {
  const lines = readFileSync(FIXTURE, "utf8").trimEnd().split("\n");
  const file = join(mkdtempSync(join(tmpdir(), "threads-srv-grow-")), "grow.jsonl");
  const half = Math.floor(lines.length / 2);
  writeFileSync(file, `${lines.slice(0, half).join("\n")}\n`);
  const first = await pullAll(S.ask, claude(file));
  expect(sessionDiff(first.session, refBuild(file))).toBe(null);
  // Nothing new: no turns.
  const none = await S.ask({ op: "turns", ...claude(file), since: first.cursor, next: null });
  expect(none?.ok?.replaced).toBe(false);
  expect(none?.ok?.turns).toEqual([]);
  appendFileSync(file, `${lines.slice(half).join("\n")}\n`);
  const more = await pullAll(S.ask, claude(file), { since: first.cursor });
  expect(more.first?.ok?.replaced).toBe(false);
  const all = refBuild(file);
  expect(more.wire.length).toBeGreaterThan(0);
  expect(more.wire.length).toBeLessThan(all.turns.length);
  // The client's merge: the old turns, the new ones by number, cut to count.
  expect(sessionDiff(assemble(more.header, more.wire, more.count, first.session.turns), all)).toBe(null);
});

// The pane's two are read as text from whichever file main.js loads declares each, once
// (test/pane-files.js constant): none or two is null, which is no size of the server's.
test("the read loop's chunk sizes are the pane's", async () => {
  const idx = await import("../mods/agent-threads/server/index.js").catch(() => null);
  expect(idx?.CHUNK).toBe(constant("CHUNK"));
  expect(idx?.READ_CHUNK).toBe(constant("READ_CHUNK"));
  expect([constant("CHUNK"), constant("READ_CHUNK")]).toEqual([2 * 1024 * 1024, 16 * 1024 * 1024]);
});
