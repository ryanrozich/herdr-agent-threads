// bun test: an OpenCode session that OpenCode shortens (a compaction), by itself in the middle of a
// turn or because the person typed /compact. The turn it came in stays one turn, whole, however
// often it is read meanwhile.
import { test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { fields, GO_ON, read, SID, store, T0 } from "./opencode-store.js";
import { remarkSenders, reply, sessionStats } from "../mods/agent-threads/core/turns.js";
import { parseSenders } from "../mods/agent-threads/core/senders.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { fromWire } from "../mods/agent-threads/server/protocol.js";

setDefaultTimeout(TEST_LIMIT_MS);

// A turn of 17 seconds, shortened 7 seconds after it began, as the steps OpenCode writes it in.
function shortened(o = store()) {
  let last;
  const at = {};
  return { o, steps: [
    () => { at.p = o.prompt(0, "Fix the rounding"); },
    () => { o.reply(at.p, 100, 3000, ["Filling up.", { input: { command: "one" } }]); },
    () => { o.reply(at.p, 3100, 7000, ["Nearly full.", { input: { command: "two" } }]); },
    () => { at.c = o.shorten(7100); },
    () => { last = o.summary(at.c, 7110, null); },
    () => { o.set(last, { finish: "stop", time: { completed: T0 + 7600 } }); },
    () => { at.g = o.own(7700, GO_ON); },
    () => { last = o.reply(at.g, 7710, null, ["Going on.", { status: "running" }]); },
    () => { o.set(last, { finish: "tool-calls", time: { completed: T0 + 11000 } }); },
    () => { o.reply(at.g, 11100, 15000, ["Nearly there.", {}]); },
    () => { o.reply(at.g, 15100, 17000, ["The rounding is fixed."]); },
  ] };
}

test("a pane that follows the session reads a turn shortened in the middle as a pane that opens it does, at every step", () => {
  const { o, steps } = shortened();
  let s;
  for (const [i, step] of steps.entries()) {
    step();
    // Twice: the second read brings what came after the settle again.
    s = read(o, s);
    s = read(o, s);
    const now = read(o);
    expect([i, fields(s)]).toEqual([i, fields(now)]);
    expect(sessionStats(s.turns)).toEqual(sessionStats(now.turns));
    // It runs until its end, through the summary too.
    expect([i, s.turns.length, s.turns[0].done]).toEqual([i, 1, i === steps.length - 1]);
  }
  const [t] = s.turns;
  expect(reply(t)).toBe("The rounding is fixed.");
  expect([t.tools, t.compactions, t.durationMs, t.followTools, t.updates]).toEqual([4, 1, 17000, 0, undefined]);
  expect(t.steps.filter((x) => x.k === "group").map((x) => x.count)).toEqual([1, 1, 1, 1]);
  expect([t.model, t.by]).toEqual(["small", "build"]);
});

test("a session shortened twice in one turn, read in one go and step by step", () => {
  const { o, steps } = shortened();
  for (const step of steps.slice(0, -1)) step();
  let s = read(o);
  const c = o.shorten(15100);
  s = read(o, s);
  o.summary(c, 15110, 15600);
  s = read(o, s);
  const g = o.own(15700, GO_ON);
  o.reply(g, 15710, 18000, [{}]);
  s = read(o, s);
  s = read(o, s);
  expect([s.turns[0].tools, s.turns[0].done]).toEqual([5, false]);
  o.reply(g, 18100, 20000, ["Done after all."]);
  s = read(o, s);
  expect(fields(s)).toEqual(fields(read(o)));
  expect([s.turns.length, s.turns[0].tools, s.turns[0].compactions, s.turns[0].durationMs, reply(s.turns[0])]).toEqual([1, 5, 2, 20000, "Done after all."]);
});

test("a turn with its answer goes on when that answer filled the context", () => {
  const o = store();
  const p = o.prompt(0, "Fix the rounding");
  o.reply(p, 100, 4000, ["The rounding is fixed."]);
  let s = read(o);
  expect([s.turns[0].done, s.turns[0].durationMs]).toEqual([true, 4000]);
  const c = o.shorten(4100);
  s = read(o, s);
  expect(s.turns[0].done).toBe(false);
  o.summary(c, 4110, 5000);
  const g = o.own(5100, GO_ON);
  o.reply(g, 5110, 9000, ["Nothing is left to do."]);
  s = read(o, s);
  expect(fields(s)).toEqual(fields(read(o)));
  expect([s.turns.length, s.turns[0].done, s.turns[0].durationMs, reply(s.turns[0])]).toEqual([1, true, 9000, "The rounding is fixed.\n\nNothing is left to do."]);
});

test("a prompt OpenCode or a plugin writes long after the turn ended adds its own time alone", () => {
  const o = store();
  o.reply(o.prompt(0, "Fix the rounding"), 100, 4000, ["The rounding is fixed."]);
  let s = read(o);
  const g = o.own(3600000, "Look at the open points.");
  const mid = o.reply(g, 3600010, null, []);
  s = read(o, s);
  expect(s.turns[0].done).toBe(false);
  o.part(mid, { type: "text", text: "None are open." });
  o.set(mid, { finish: "stop", time: { completed: T0 + 3602000 } });
  s = read(o, s);
  s = read(o, s);
  expect([s.turns.length, s.turns[0].done, s.turns[0].durationMs]).toEqual([1, true, 6000]);
  expect(fields(s)).toEqual(fields(read(o)));
});

test("a turn stopped after its session was shortened gives no time, as any stopped turn of OpenCode", () => {
  const { o, steps } = shortened();
  for (const step of steps.slice(0, 7)) step();
  let s = read(o);
  o.reply(o.db.query("select id from message order by time_created desc limit 1").get().id, 7710, 12000, [{ status: "error", error: "Tool execution aborted" }], { error: { name: "MessageAbortedError", data: { message: "Aborted" } } });
  s = read(o, s);
  expect([s.turns[0].done, s.turns[0].interrupted, s.turns[0].durationMs]).toEqual([true, true, 0]);
  expect(fields(s)).toEqual(fields(read(o)));
});

test("a stopped turn that OpenCode or a plugin takes up again is no stopped turn any more", () => {
  const o = store();
  o.reply(o.prompt(0, "Fix the rounding"), 100, 4000, [{ status: "error", error: "Tool execution aborted" }], { error: { name: "MessageAbortedError", data: { message: "Aborted" } } });
  let s = read(o);
  expect([s.turns[0].done, s.turns[0].interrupted]).toEqual([true, true]);
  o.reply(o.own(60000, "The helper is back."), 60010, 62000, ["All is fixed."]);
  s = read(o, s);
  expect(s.turns.map((t) => [t.done, t.interrupted, t.durationMs, reply(t)])).toEqual([[true, false, 2000, "All is fixed."]]);
  expect(fields(s)).toEqual(fields(read(o)));
});

test("a call in a reply that ends with no finish has its step, also in a pane that followed the session", () => {
  const o = store();
  o.reply(o.prompt(0, "Fix the rounding"), 100, 4000, ["The rounding is fixed."]);
  let s = read(o);
  const p = o.own(5000, "Look at the open points.");
  o.reply(p, 5010, 6000, [{}], { finish: undefined });
  s = read(o, s);
  s = read(o, s);
  expect([s.turns[0].tools, s.turns[0].steps.at(-1).count]).toEqual([1, 1]);
  expect(fields(s)).toEqual(fields(read(o)));
});

test("a turn stopped while its session is shortened is interrupted, and one whose summary failed ended there", () => {
  for (const [error, interrupted, errors] of [[{ name: "MessageAbortedError", data: { message: "Aborted" } }, true, []], [{ name: "APIError", data: { message: "Overloaded" } }, false, ["Overloaded"]]]) {
    const { o, steps } = shortened();
    for (const step of steps.slice(0, 4)) step();
    let s = read(o);
    o.summary(o.db.query("select id from message order by time_created desc limit 1").get().id, 7110, 7600, { error });
    s = read(o, s);
    const [t] = s.turns;
    expect([t.done, t.interrupted, t.errors, t.tools]).toEqual([true, interrupted, errors, 2]);
    if (!interrupted) expect(t.durationMs).toBe(7600);
    expect(fields(s)).toEqual(fields(read(o)));
  }
});

test("/compact leaves the turn before it as it was", () => {
  const o = store();
  const p = o.prompt(0, "Fix the rounding");
  o.reply(p, 100, 2000, ["Looking.", {}]);
  o.reply(p, 2100, 4000, ["The rounding is fixed."]);
  let s = read(o);
  const was = fields(s)[0];
  const c = o.shorten(600000, false);
  s = read(o, s);
  const sum = o.summary(c, 600010, null);
  s = read(o, s);
  expect(s.turns[0].done).toBe(true);
  o.set(sum, { finish: "stop", time: { completed: T0 + 609000 } });
  s = read(o, s);
  s = read(o, s);
  const [t] = s.turns;
  // Its tokens count, in the loading chart too, and the session says it was shortened there.
  expect([sessionStats(s.turns).tokens, s.burn.tot.slice(0, 6).reduce((a, b) => a + b)]).toEqual([3150, 3150]);
  expect(t.compactions).toBe(1);
  expect(Object.keys(t.usage).length).toBe(3);
  const same = ({ usage: _u, usageLast: _l, compactions: _c, ...x }) => x;
  expect(same(fields(s)[0])).toEqual(same(was));
  expect([t.by, t.model, t.durationMs, t.endTs]).toEqual(["build", "small", 4000, T0 + 4000]);
  expect(fields(s)).toEqual(fields(read(o)));
  o.reply(o.prompt(700000, "And the prices"), 700100, 701000, ["They are right."]);
  s = read(o, s);
  expect(s.turns.map((x) => [x.prompt, reply(x), x.durationMs])).toEqual([["Fix the rounding", "The rounding is fixed.", 4000], ["And the prices", "They are right.", 1000]]);
  expect(fields(s)).toEqual(fields(read(o)));
});

test("/compact typed while a turn runs ends that turn once the summary begins", () => {
  const o = store();
  const p = o.prompt(0, "Fix the rounding");
  o.reply(p, 100, 2000, ["Looking.", {}]);
  let s = read(o);
  const c = o.shorten(1500, false);
  s = read(o, s);
  expect(s.turns[0].done).toBe(false);
  o.summary(c, 2100, 3000);
  s = read(o, s);
  expect([s.turns[0].done, s.turns[0].durationMs]).toEqual([true, 2000]);
  s = read(o, s);
  expect(fields(s)).toEqual(fields(read(o)));
});

test("a prompt that waited while the session was shortened answers both, also in a pane that followed it", () => {
  const o = store();
  const p = o.prompt(0, "Fix the rounding");
  o.reply(p, 100, 2000, [{}]);
  const q = o.prompt(1000, "And the prices");
  o.reply(q, 2100, 4000, [{}]);
  let s = read(o);
  const c = o.shorten(4100);
  o.summary(c, 4110, 5000);
  s = read(o, s);
  s = read(o, s);
  expect(s.turns.map((t) => t.done)).toEqual([false, false]);
  o.reply(o.own(5100, GO_ON), 5110, 9000, ["Both are right."]);
  s = read(o, s);
  expect(s.turns.map((t) => [t.done, t.tools, t.answeredBy, reply(t)])).toEqual([[true, 1, 2, ""], [true, 1, null, "Both are right."]]);
  expect(fields(s)).toEqual(fields(read(o)));
});

test("a sender rule made while the turn goes on keeps its mark through the next read", () => {
  const { o, steps } = shortened();
  for (const step of steps.slice(0, 8)) step();
  let s = read(o);
  s = read(o, s);
  steps[8]();
  s = read(o, s);
  remarkSenders(s, parseSenders([{ prefix: "Fix {name}" }]).rules);
  expect(s.turns[0].agent).toBe(true);
  steps[9]();
  s = read(o, s);
  expect([s.turns[0].agent, s.turns[0].sender.name, s.turns[0].tools]).toEqual([true, "the", 4]);
});

const asker = (srv, o) => async (since) => {
  const r = JSON.parse(await srv.handle({ id: 1, v: 1, op: "turns", harness: "opencode", file: o.file, db: o.path, oid: SID, wait_ms: 15000, since }));
  expect(r.error).toBeUndefined();
  return r.ok;
};

test("the session server counts each call once, and sends the turn again each time it went on", async () => {
  const { o, steps } = shortened();
  const srv = createServer({ hash: "shortened" });
  const ask = asker(srv, o);
  let since = null;
  const tools = [];
  for (const step of steps) {
    step();
    const r = await ask(since);
    since = r.cursor;
    // The kept turns are the reader's own, and no client's.
    expect(["whole" in r.session, "ran" in r.session]).toEqual([false, false]);
    tools.push(r.turns.map((t) => fromWire(t).tools)[0] ?? null);
    // Nothing new is no new version: the turn is not sent again.
    expect((await ask(since)).turns).toEqual([]);
  }
  // Its search has the words said since, not the ones from when the turn was settled.
  const found = async (q, seq) => JSON.parse(await srv.handle({ id: 2, v: 1, op: "search", harness: "opencode", file: o.file, db: o.path, oid: SID, q, stream: "a", seq })).ok.count;
  expect(await found("rounding is fixed", 1)).toBe(1);
  expect(tools).toEqual([0, 1, 2, 2, expect.anything(), 2, null, 3, 3, 4, 4]);
  const [t] = (await ask(null)).turns.map(fromWire);
  expect([t.tools, t.done, t.durationMs, reply(t)]).toEqual([4, true, 17000, "The rounding is fixed."]);
  await srv.close?.();
});

test("a turn that went on is sent again when what it went on with is deleted", async () => {
  const o = store();
  o.reply(o.prompt(0, "Fix the rounding"), 100, 4000, ["The rounding is fixed."]);
  const srv = createServer({ hash: "undone" });
  const ask = asker(srv, o);
  await ask(null);
  const c = o.shorten(5000, false);
  const r = await ask(null);
  expect(r.turns.map((t) => fromWire(t).compactions)).toEqual([1]);
  o.db.run("delete from message where id = ?", [c]);
  expect((await ask(r.cursor)).turns.map((t) => fromWire(t).compactions)).toEqual([0]);
  await srv.close?.();
});
