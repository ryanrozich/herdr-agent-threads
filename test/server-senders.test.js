// bun test: sender rules in the session server. A client sends its rules with open and the
// server marks the turns it answers by them, with the mod's own rule code (core/senders.js
// parseSenders, core/turns.js markTurn), and senders.check counts the turns one rule matches.
// With no rules sent a reply is what it was (the golden file's other lines did not change).
// Every name and message here is made up.
import { afterAll, expect, test, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { remarkSenders, ruleSender, typedTurn } from "../mods/agent-threads/core/turns.js";
import * as shared from "../mods/agent-threads/core/senders.js";
import { CHECK_MAX, RULE_CHARS, SENDERS_MAX } from "../mods/agent-threads/server/protocol.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { modDir, pullAll, refBuild, root, serve, sessionDiff } from "./server-harness.js";

setDefaultTimeout(TEST_LIMIT_MS);

const S = serve();
afterAll(() => S.close());

const RELAY = { name: "Relay", prefix: "[{name}] " };
const claude = (file) => ({ file, harness: "claude" });

// A transcript of n typed prompts, each with a one line reply; relay(i) says whether prompt i
// (from 1) starts with "[relay] ".
function transcript(n, relay) {
  const file = join(mkdtempSync(join(tmpdir(), "threads-srv-senders-")), `s${n}.jsonl`);
  const id = "00000000-0000-4000-8000-000000000044";
  const uuid = (k) => `00000000-0000-4000-9000-${String(k).padStart(12, "0")}`;
  const at = (k) => new Date(Date.UTC(2026, 10, 1, 9, 0, 0) + k * 1000).toISOString();
  const lines = [];
  for (let i = 1; i <= n; i++) {
    const text = relay(i) ? `[relay] the build for change ${i} is done` : `Please look at item ${i}`;
    lines.push(JSON.stringify({ parentUuid: null, cwd: "/w/shop", sessionId: id, type: "user", message: { role: "user", content: text }, uuid: uuid(2 * i - 1), timestamp: at(2 * i - 1) }));
    lines.push(JSON.stringify({ parentUuid: uuid(2 * i - 1), cwd: "/w/shop", sessionId: id, type: "assistant", message: { id: `msg_${i}`, model: "stub-1", role: "assistant", type: "message", content: [{ type: "text", text: `Done ${i}.` }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }, uuid: uuid(2 * i), timestamp: at(2 * i) }));
  }
  writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}

// That settings.js hands on these same functions is checked in test/settings.test.js, which
// has Herdr mocked for it.
test("the server and the mod read sender rules from one place", () => {
  const text = (name) => readFileSync(join(modDir, name), "utf8");
  expect(text("server/index.js")).toContain('from "../core/senders.js"');
  expect(text("server/index.js")).toMatch(/import \{[^}]*\bremarkSenders\b[^}]*\} from "\.\.\/core\/turns\.js"/);
  expect(text("settings.js")).not.toContain("export function parseSenders");
});

test("turns come back marked by the client's rules: 3 and 6 of 8 carry the sender, the others none", async () => {
  const addr = claude(transcript(8, (i) => i === 3 || i === 6));
  const opened = await S.ask({ op: "open", ...addr, senders: [RELAY] });
  expect(opened?.ok?.count).toBe(8);
  expect(opened.ok.senders).toEqual({ rules: 1, notes: [] });
  const got = await pullAll(S.ask, addr);
  expect(got.session.turns.map((t) => t.sender)).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((n) => (n === 3 || n === 6 ? { kind: "peer", name: "relay", rule: 1, ruleLabel: "Relay" } : { kind: "you" })));
  expect(got.session.turns.map((t) => t.agent)).toEqual([false, false, true, false, false, true, false, false]);
});

test("a rule's matches are counted by the server: 40 of 3,000, with the newest matching turn's number", async () => {
  const addr = claude(transcript(3000, (i) => i % 75 === 0));
  // One request on a quiet machine. A busy one may stop it at its 25 ms and say where to go on.
  const r = { ok: { hits: 0, of: 0, last: null } };
  for (let from = 1, guard = 0; from != null && guard < 3000; guard++) {
    const part = await S.ask({ op: "senders.check", ...addr, rule: { prefix: "[{name}] " }, from }, 120000);
    expect(part?.ok).toMatchObject({ count: 3000, loaded: true });
    expect(part.ok.next == null || part.ok.next > from).toBe(true);
    r.ok.hits += part.ok.hits;
    r.ok.of += part.ok.of;
    r.ok.last = part.ok.last ?? r.ok.last;
    from = part.ok.next;
  }
  expect(r.ok).toEqual({ hits: 40, of: 3000, last: 3000 });
  // The count the mod makes by walking the turns it holds (main.js senderMatches).
  const ref = refBuild(addr.file);
  const rule = shared.checkSender({ prefix: "[{name}] " }).rule;
  const typed = ref.turns.filter(typedTurn);
  expect({ hits: typed.filter((t) => ruleSender([rule], t.prompt)).length, of: typed.length }).toEqual({ hits: r.ok.hits, of: r.ok.of });
}, 180000);

test("senders.check reads at most max turns a request and says where to go on from", async () => {
  const addr = claude(transcript(30, (i) => i % 10 === 0));
  let from = null;
  let hits = 0;
  let of = 0;
  let last = null;
  const nexts = [];
  for (let guard = 0; guard < 10; guard++) {
    const r = await S.ask({ op: "senders.check", ...addr, rule: RELAY, max: 12, ...(from ? { from } : {}) });
    expect(r?.ok?.of).toBeLessThanOrEqual(12);
    hits += r.ok.hits;
    of += r.ok.of;
    last = r.ok.last ?? last;
    nexts.push(r.ok.next);
    from = r.ok.next;
    if (from == null) break;
  }
  expect(nexts).toEqual([13, 25, null]);
  expect({ hits, of, last }).toEqual({ hits: 3, of: 30, last: 30 });
  expect((await S.ask({ op: "senders.check", ...addr, rule: RELAY, from: 99 }))?.ok).toMatchObject({ hits: 0, of: 0, last: null, next: null });
});

test("senders that are not rules, and a rule that would not run, are refused with bad_request", async () => {
  const addr = claude(transcript(2, () => false));
  const code = async (req) => (await S.ask(req))?.error?.code;
  expect(await code({ op: "open", ...addr, senders: "x" })).toBe("bad_request");
  expect(await code({ op: "open", ...addr, senders: [null] })).toBe("bad_request");
  expect(await code({ op: "open", ...addr, senders: [{ prefix: 3 }] })).toBe("bad_request");
  expect(await code({ op: "open", ...addr, senders: [{ prefix: "[{name}] ", on: "yes" }] })).toBe("bad_request");
  expect(await code({ op: "open", ...addr, senders: [{ pattern: "a".repeat(RULE_CHARS + 1) }] })).toBe("bad_request");
  expect(await code({ op: "open", ...addr, senders: Array(SENDERS_MAX + 1).fill(RELAY) })).toBe("bad_request");
  expect(await code({ op: "senders.check", ...addr })).toBe("bad_request");
  expect(await code({ op: "senders.check", ...addr, rule: { pattern: "(a+)+" } })).toBe("bad_request");
  expect(await code({ op: "senders.check", ...addr, rule: RELAY, max: CHECK_MAX + 1 })).toBe("bad_request");
  expect(await code({ op: "senders.check", ...addr, rule: RELAY, from: 0 })).toBe("bad_request");
  // A refused list changes nothing, and a rule the mod would drop with a note is a note here.
  const r = await S.ask({ op: "open", ...addr, senders: [{ pattern: "(a+)+" }, RELAY] });
  expect(r?.ok?.senders).toEqual({ rules: 1, notes: ["Sender rule 1: nested quantifier, as in (a+)+"] });
});

test("an open with no senders has no senders in its reply and leaves the turns as they were read", async () => {
  const addr = claude(transcript(4, (i) => i === 2));
  const r = await S.ask({ op: "open", ...addr });
  expect(r?.ok && "senders" in r.ok).toBe(false);
  expect(sessionDiff(refBuild(addr.file), (await pullAll(S.ask, addr)).session)).toBe(null);
});

test("new rules reach a client that holds a cursor, and an empty list takes the marks off", async () => {
  const addr = claude(transcript(6, (i) => i === 4));
  const before = await pullAll(S.ask, addr);
  expect(before.session.turns.every((t) => t.sender.kind === "you")).toBe(true);
  await S.ask({ op: "open", ...addr, senders: [RELAY] });
  const changed = await S.ask({ op: "turns", ...addr, since: before.cursor, next: null, wait_ms: 0 });
  expect(changed?.ok?.replaced).toBe(false);
  expect(changed.ok.turns.map((t) => [t.n, t.sender.kind])).toEqual([[4, "peer"]]);
  // The same rules again change nothing.
  const again = await S.ask({ op: "open", ...addr, senders: [RELAY] });
  expect(again.ok.cursor).toEqual(changed.ok.cursor);
  // An open with no senders keeps the rules the file has.
  expect((await S.ask({ op: "open", ...addr })).ok.cursor).toEqual(changed.ok.cursor);
  await S.ask({ op: "open", ...addr, senders: [] });
  const off = await S.ask({ op: "turns", ...addr, since: changed.ok.cursor, next: null, wait_ms: 0 });
  expect(off.ok.turns.map((t) => [t.n, t.sender.kind])).toEqual([[4, "you"]]);
});

test("on the fixtures the server's marking is the mod's own", async () => {
  const list = [{ name: "Fixer", prefix: "Fix the {name} " }, { pattern: "^(?<sender>[A-Z][a-z]+) " }, { name: "Off", prefix: "What {name} ", on: false }];
  const { rules } = shared.parseSenders(list);
  const cases = [
    [join(root, "test/fixtures/session.jsonl"), "claude"],
    [join(root, "test/fixtures/protocol/session.jsonl"), "claude"],
    [join(root, "test/fixtures/codex/usage-repeated.jsonl"), "codex"],
    [join(root, "test/fixtures/codex/usage-null-then-known.jsonl"), "codex"],
  ];
  let marked = 0;
  for (const [file, harness] of cases) {
    const addr = { file, harness };
    // As the mod does it: the session read with no rules, then marked (remarkSenders).
    const ref = refBuild(file, harness);
    remarkSenders(ref, rules);
    expect((await S.ask({ op: "open", ...addr }))?.ok?.loaded).toBe(true);
    expect((await S.ask({ op: "open", ...addr, senders: list }))?.ok?.senders?.rules).toBe(2);
    const got = await pullAll(S.ask, addr);
    expect(`${file}: ${sessionDiff(ref, got.session)}`).toBe(`${file}: null`);
    expect(got.session.turns.map((t) => t.sender)).toEqual(ref.turns.map((t) => t.sender));
    marked += ref.turns.filter((t) => t.sender?.rule != null).length;
  }
  expect(marked).toBeGreaterThan(3);
}, 120000);

test("rules sent before the session is read mark its turns as they are read, as the mod's reader does", async () => {
  const file = transcript(12, (i) => i % 4 === 0);
  const addr = claude(file);
  expect((await S.ask({ op: "open", ...addr, senders: [RELAY] }))?.ok?.count).toBe(12);
  const got = await pullAll(S.ask, addr);
  expect(got.session.turns.filter((t) => t.sender.rule === 1).map((t) => t.n)).toEqual([4, 8, 12]);
});

test("a session the server let go of is marked by the same rules when it is named again", async () => {
  // keepBytes 0: naming another session lets go of the first.
  const server = createServer({ gen: "t", keepMs: 0, keepBytes: 0 });
  try {
    const ask = async (req) => JSON.parse(await server.handle({ id: "q", v: 1, ...req }));
    const a = claude(transcript(5, (i) => i === 2));
    const b = claude(transcript(3, () => false));
    expect((await ask({ op: "open", ...a, senders: [RELAY] })).ok.count).toBe(5);
    expect((await ask({ op: "open", ...b })).ok.count).toBe(3);
    expect(server.count()).toBe(1);
    const again = await ask({ op: "turns", ...a, since: null, next: null });
    expect(again.ok.turns.filter((t) => t.sender.rule === 1).map((t) => t.n)).toEqual([2]);
    expect(again.ok.turns.length).toBe(5);
  } finally { server.close(); }
});

// markMs -1: a marking pass stops after each turn, so marking a session takes many passes with
// other requests let in between them, as a long session with costly rules does.
test("a session is not let go of while its turns are being marked: the open's cursor still stands", async () => {
  let clock = 0;
  const server = createServer({ gen: "t", markMs: -1, keepBytes: 0, now: () => clock });
  try {
    const ask = async (req) => JSON.parse(await server.handle({ id: "q", v: 1, ...req }));
    const a = claude(transcript(40, (i) => i % 2 === 0));
    const b = claude(transcript(3, () => false));
    expect((await ask({ op: "open", ...a })).ok.loaded).toBe(true);
    // Naming b an hour into a's marking would let go of a, unused that long, if the marking
    // did not hold it.
    const marking = ask({ op: "open", ...a, senders: [RELAY] });
    clock += 3600000;
    const [opened] = await Promise.all([marking, ask({ op: "open", ...b })]);
    expect(server.count()).toBe(2);
    const since = await ask({ op: "turns", ...a, since: opened.ok.cursor, next: null, wait_ms: 0 });
    expect(since.ok.replaced).toBe(false);
    expect(since.ok.turns).toEqual([]);
    const all = await ask({ op: "turns", ...a, since: null, next: null, wait_ms: 0 });
    expect(all.ok.turns.filter((t) => t.sender.rule === 1).length).toBe(20);
  } finally { server.close(); }
});

test("an open waits for the marking at most wait_ms, and the turns marked after it come as changes", async () => {
  // Many more passes than can run before a wait of 0 ms is over.
  const N = 3000;
  const server = createServer({ gen: "t", markMs: -1 });
  try {
    const ask = async (req) => JSON.parse(await server.handle({ id: "q", v: 1, ...req }));
    const a = claude(transcript(N, () => true));
    expect((await ask({ op: "open", ...a })).ok.loaded).toBe(true);
    const opened = await ask({ op: "open", ...a, senders: [RELAY], wait_ms: 0 });
    expect(opened.ok.senders).toEqual({ rules: 1, notes: [] });
    // A follow from the open's cursor wakes for the marks made after the reply, until every
    // turn the reply left unmarked has its own.
    let cursor = opened.ok.cursor;
    const late = new Set();
    for (let guard = 0; guard < 5000; guard++) {
      const f = await ask({ op: "follow", ...a, cursor, wait_ms: 200 });
      if (f.ok.woke !== "change") break;
      const r = await pullAll(ask, a, { since: cursor });
      for (const t of r.wire) if (t.sender.rule === 1) late.add(t.n);
      cursor = r.cursor;
    }
    expect(late.size).toBeGreaterThan(0);
    const all = await pullAll(ask, a);
    expect(all.wire.filter((t) => t.sender.rule === 1).length).toBe(N);
    expect(all.cursor).toEqual(cursor);
    // The same list again, with time to wait: nothing is left to mark at the reply.
    expect((await ask({ op: "open", ...a, senders: [RELAY] })).ok.cursor).toEqual(cursor);
  } finally { server.close(); }
}, 60000);

test("countSender stops when its time is up and goes on from where it stopped", () => {
  const rule = shared.checkSender(RELAY).rule;
  const turns = Array.from({ length: 9 }, (_, i) => ({ n: i + 1, prompt: i % 3 === 0 ? "[relay] done" : "hello", sender: { kind: "you" } }));
  turns[4] = { n: 5, prompt: "[relay] a command", cmd: true, sender: { kind: "you" } };
  let t = 0;
  // The clock passes the limit after the fourth typed turn.
  const first = shared.countSender(turns, rule, 0, Infinity, 3.5, () => ++t);
  expect(first).toEqual({ hits: 2, of: 4, last: 4, next: 4 });
  const rest = shared.countSender(turns, rule, first.next);
  expect(rest).toEqual({ hits: 1, of: 4, last: 7, next: 9 });
});
