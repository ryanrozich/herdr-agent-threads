// bun test: the op export (docs/protocol.md, server/export.js): a session in the trajectory form
// (ATIF), equal to what the pane's export (core/atif.js) writes for the same file, for every
// agent, and in pages by step that never pass the reply limit. A step or a field too large for a
// page is named and comes in pieces.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ATIF_VERSION } from "../mods/agent-threads/core/atif.js";
import { EXPORT_KEEP_MS, EXPORTS } from "../mods/agent-threads/server/export.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { ATIF, CAP, MAX_MIN, OPS, capabilities, check } from "../mods/agent-threads/server/protocol.js";
import { modDir, root, serverDir } from "./server-harness.js";

setDefaultTimeout(120000);

const dir = mkdtempSync(join(tmpdir(), "threads-srv-export-"));
const servers = [];
afterAll(() => { for (const s of servers) s.close(); rmSync(dir, { recursive: true, force: true }); });
const made = (opts) => { const s = createServer({ hash: "dev", ...opts }); servers.push(s); return s; };
const SID = "00000000-0000-4000-8000-000000000042";
const bun = (args) => execFileSync("bun", args, { encoding: "utf8", maxBuffer: 1 << 28 });
// What the pane's export writes: the text of the file, and with no reasoning.
const written = (source, harness, ...flags) => bun([join(modDir, "core/atif.js"), ...flags, source, harness]);

const staged = join(dir, "acme-web.jsonl");
bun([join(root, "test/make-fixture.js"), staged, SID, "/Users/dev/acme-web", "--subagents"]);
const [codex, oc, pi, cursor, agy] = bun([join(root, "test/make-agents.js"), dir, "/Users/dev/acme-web", "2026-11-01T09:00:00Z"]).trim().split("\n");

const line = (n, x) => JSON.stringify({ parentUuid: null, cwd: "/w/shop", sessionId: SID, uuid: `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`, timestamp: new Date(1793524200000 + n * 1000).toISOString(), ...x });
const asked = (n, text) => line(n, { type: "user", message: { role: "user", content: text } });
const block = (n, b, end = "tool_use") => line(n, { type: "assistant", message: { id: `msg_${n}`, model: "stub-1", role: "assistant", type: "message", content: [b], stop_reason: end, usage: { input_tokens: 5, output_tokens: 7, cache_read_input_tokens: 11 } } });
const said = (n, text) => block(n, { type: "text", text }, "end_turn");
const result = (n, id, content) => line(n, { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] } });
function session(name, lines) {
  const file = join(dir, `${name}.jsonl`);
  writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}

// One request's reply, no larger than the limit it asked for.
async function ask(server, req) {
  const text = await server.handle(JSON.stringify({ id: "x", v: 2, op: "export", ...req }));
  expect(Buffer.byteLength(text) + 1).toBeLessThanOrEqual(req.max ?? CAP);
  return JSON.parse(text);
}
// The whole export as a client puts it together: the first page's trajectory, the later pages'
// steps after its own, and each part too large for a page from its pieces.
async function whole(server, address) {
  const pages = [];
  for (let next = null; ;) {
    const r = await ask(server, { ...address, next });
    expect(r.error).toBeUndefined();
    pages.push(r.ok);
    next = r.ok.next;
    if (!next) break;
  }
  const t = pages[0].trajectory;
  for (const p of pages.slice(1)) {
    expect(p.first).toBe(t.steps.length + 1);
    t.steps.push(...p.trajectory.steps);
  }
  let pieces = 0;
  const part = async (name) => {
    let json = "";
    for (;;) {
      const r = await ask(server, { ...address, export: pages[0].export, part: name, at: json.length, next: undefined, reasoning: undefined });
      expect(r.error).toBeUndefined();
      expect(r.ok.at).toBe(json.length);
      json += r.ok.json;
      pieces++;
      if (json.length >= r.ok.of) return JSON.parse(json);
    }
  };
  for (const k of pages[0].big) t[k] = await part(k);
  const large = t.steps.filter((s) => s.big).map((s) => s.step_id);
  for (const id of large) t.steps[id - 1] = await part(id);
  return { t, pages, pieces, large, text: `${JSON.stringify(t, null, 1)}\n` };
}

test("the export of the staged acme-web session is what the pane's export writes, on one page", async () => {
  const { text, pages } = await whole(made(), { file: staged, harness: "claude" });
  expect(text).toBe(written(staged, "claude"));
  expect(pages.length).toBe(1);
  expect(pages[0]).toMatchObject({ first: 1, count: pages[0].trajectory.steps.length, next: null, missing: false });
  expect(pages[0].count).toBeGreaterThan(10);
});

test("the export of every agent's session is what the pane's export writes", async () => {
  const S = made();
  for (const [harness, file] of [["codex", codex], ["pi", pi], ["cursor", cursor], ["antigravity", agy]]) {
    expect((await whole(S, { file, harness })).text).toBe(written(file, harness));
  }
  const [db, oid] = oc.split("#");
  expect((await whole(S, { file: db, harness: "opencode", db, oid })).text).toBe(written(oc, "opencode"));
});

test("a session of 3,000 turns arrives in pages by step, none over the reply limit", async () => {
  const lines = [];
  for (let i = 0; i < 3000; i++) {
    const n = i * 4;
    lines.push(asked(n, `Question ${i}: why is the "login" test slow? ✓`), block(n + 1, { type: "tool_use", id: `toolu_${i}`, name: "Bash", input: { command: `echo ${i}` } }), result(n + 2, `toolu_${i}`, `line of output ${i}\n`.repeat(40)), said(n + 3, `Answer ${i}.`));
  }
  const file = session("long", lines);
  const S = made();
  const { t, text, pages } = await whole(S, { file, harness: "claude" });
  expect(t.steps.length).toBeGreaterThanOrEqual(6000);
  expect(pages.length).toBeGreaterThan(3);
  expect(text).toBe(written(file, "claude"));
  // Whole steps on every page, in order, with their place.
  for (const p of pages) expect(p.trajectory.steps.map((s) => s.step_id)).toEqual(p.trajectory.steps.map((_, i) => p.first + i));
  expect(pages.every((p) => p.count === t.steps.length && p.export === pages[0].export)).toBe(true);
  // A client may ask for smaller pages.
  const small = await ask(S, { file, harness: "claude", max: MAX_MIN });
  expect(small.ok.trajectory.steps.length).toBeLessThan(pages[0].trajectory.steps.length);
});

test("a step larger than a page and a field larger than a page come in pieces", async () => {
  // Quotes, tabs and characters of four bytes, so an edge falls beside each kind.
  const big = 'a "quoted"\tword and a 🧪 here\n'.repeat(90000);
  const file = session("large", [
    asked(1, "Print it."), block(2, { type: "tool_use", id: "toolu_big", name: "Bash", input: { command: "cat big.log" } }), result(3, "toolu_big", big), said(4, "Printed."),
    asked(5, "Look into the cart."), block(6, { type: "tool_use", id: "toolu_sub", name: "Agent", input: { description: "Cart", prompt: "Read the cart code.", subagent_type: "general-purpose" } }),
    line(7, { type: "user", toolUseResult: { agentId: "a1b2c3d4", status: "completed" }, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_sub", content: [{ type: "text", text: "Read.\nagentId: a1b2c3d4" }] }] } }), said(8, "Done."),
  ]);
  const subs = join(dir, "large/subagents");
  mkdirSync(subs, { recursive: true });
  const side = { isSidechain: true, agentId: "a1b2c3d4" };
  writeFileSync(join(subs, "agent-a1b2c3d4.jsonl"), [
    line(20, { ...side, type: "user", message: { role: "user", content: "Read the cart code." } }),
    ...Array.from({ length: 400 }, (_, i) => line(21 + i, { ...side, type: "assistant", message: { id: `sub_${i}`, model: "stub-1", role: "assistant", type: "message", content: [{ type: "text", text: `Note ${i} on the cart. `.repeat(200) }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } } })),
  ].join("\n").concat("\n"));
  const got = await whole(made(), { file, harness: "claude" });
  expect(got.pages[0].big.length).toBeGreaterThan(0);
  expect(got.large.length).toBe(1);
  expect(got.pieces).toBeGreaterThan(3);
  expect(got.text).toBe(written(file, "claude"));
});

test("reasoning: false leaves the model's reasoning out, as --no-reasoning does", async () => {
  const file = session("thought", [asked(1, "Think."), block(2, { type: "thinking", thinking: "The cart is empty.", signature: "s" }), said(3, "It is empty.")]);
  const S = made();
  expect(written(file, "claude")).toContain("The cart is empty.");
  expect((await whole(S, { file, harness: "claude" })).text).toBe(written(file, "claude"));
  const without = (await whole(S, { file, harness: "claude", reasoning: false })).text;
  expect(without).toBe(written(file, "claude", "--no-reasoning"));
  expect(without).not.toContain("The cart is empty.");
});

test("a transcript that is not there is missing, and one with no turns is an empty export", async () => {
  const S = made();
  const none = { export: null, trajectory: null, first: null, count: 0, big: [], next: null };
  expect((await ask(S, { file: join(dir, "nowhere.jsonl"), harness: "claude" })).ok).toEqual({ ...none, missing: true });
  expect((await ask(S, { file: session("empty", [line(1, { type: "mode", mode: "normal" })]), harness: "claude" })).ok).toEqual({ ...none, missing: false });
});

test("an export that fails says so, and does not pass for a session with no turns", async () => {
  const db = join(dir, "not-a-database.db");
  writeFileSync(db, "no database\n");
  const r = await ask(made(), { file: db, harness: "opencode", db, oid: "ses_1" });
  expect(r.error).toMatchObject({ code: "read_failed", retry: "later" });
});

test("every page is of the session as it was at the first, and a new pull has what it gained", async () => {
  const lines = Array.from({ length: 60 }, (_, i) => [asked(i * 2, `Question ${i}`), said(i * 2 + 1, `Answer ${i}. ${"words ".repeat(500)}`)]).flat();
  const file = session("grows", lines);
  const S = made();
  const a = { file, harness: "claude", max: MAX_MIN };
  const before = written(file, "claude");
  const one = (await ask(S, a)).ok;
  expect(one.next).toBeTruthy();
  appendFileSync(file, `${asked(500, "One more?")}\n${said(501, "One more.")}\n`);
  const steps = [...one.trajectory.steps];
  for (let next = one.next; next;) { const p = (await ask(S, { ...a, next })).ok; steps.push(...p.trajectory.steps); next = p.next; }
  expect(steps).toEqual(JSON.parse(before).steps);
  expect((await ask(S, a)).ok.count).toBe(one.count + 2);
});

test("an export is kept for its pages and then let go: its tokens answer bad_cursor", async () => {
  let clock = 1000;
  const S = made({ now: () => clock });
  const file = join(dir, "grows.jsonl");
  const a = { file, harness: "claude", max: MAX_MIN };
  const first = (await ask(S, a)).ok;
  expect(S.exportsKept()).toBe(1);
  // Another session's request cannot take this one's pages.
  expect((await ask(S, { ...a, file: staged, next: first.next })).error).toMatchObject({ code: "bad_cursor", retry: "restart" });
  clock += EXPORT_KEEP_MS - 1;
  expect((await ask(S, { ...a, next: first.next })).ok.first).toBeGreaterThan(1);
  clock += EXPORT_KEEP_MS;
  expect((await ask(S, { ...a, next: first.next })).error.code).toBe("bad_cursor");
  expect(S.exportsKept()).toBe(0);
  expect((await ask(S, { ...a, export: first.export, part: 1 })).error.code).toBe("bad_cursor");
  // The oldest goes when there are more than it keeps.
  const all = [];
  for (let i = 0; i <= EXPORTS; i++) all.push((await ask(S, a)).ok);
  expect(S.exportsKept()).toBe(EXPORTS);
  expect((await ask(S, { ...a, next: all[0].next })).error.code).toBe("bad_cursor");
  expect((await ask(S, { ...a, next: all[EXPORTS].next })).error).toBeUndefined();
  // One page that is all of it leaves nothing behind.
  const T = made();
  await ask(T, { file: staged, harness: "claude" });
  expect(T.exportsKept()).toBe(0);
});

test("a cancelled export ends its process, and the next one is not held up by it", async () => {
  const S = made();
  const c = S.connection();
  const file = join(dir, "long.jsonl");
  const slow = c.handle(JSON.stringify({ id: "slow", v: 1, op: "export", file, harness: "claude" }));
  const queued = c.handle(JSON.stringify({ id: "queued", v: 1, op: "export", file, harness: "claude" }));
  await c.handle(JSON.stringify({ id: "c1", v: 1, op: "cancel", target: "queued" }));
  expect(JSON.parse(await queued).error.code).toBe("cancelled");
  const next = c.handle(JSON.stringify({ id: "next", v: 1, op: "export", file: staged, harness: "claude" }));
  await c.handle(JSON.stringify({ id: "c2", v: 1, op: "cancel", target: "slow" }));
  expect(JSON.parse(await slow).error.code).toBe("cancelled");
  expect(JSON.parse(await next).ok.count).toBeGreaterThan(10);
  expect(JSON.parse(await S.handle(JSON.stringify({ id: "d", v: 1, op: "export", file, harness: "claude", deadline_ms: 1 }))).error).toMatchObject({ code: "timeout", retry: "later" });
});

test("the server under Node gives the same export", () => {
  const out = execFileSync("node", [join(serverDir, "serve.js")], { encoding: "utf8", maxBuffer: 1 << 28, input: `${JSON.stringify({ id: "n", v: 1, op: "export", file: staged, harness: "claude" })}\n` });
  expect(`${JSON.stringify(JSON.parse(out).ok.trajectory, null, 1)}\n`).toBe(written(staged, "claude"));
});

test("hello lists the op, and a request that cannot be one is refused by the field", () => {
  expect(OPS).toContain("export");
  expect(capabilities().export).toEqual({ rev: 1, atif: ATIF_VERSION, max_min: MAX_MIN, max_max: CAP });
  expect(ATIF).toBe(ATIF_VERSION);
  const why = (x) => check({ id: 1, v: 2, op: "export", file: "/a.jsonl", harness: "claude", ...x })?.message ?? null;
  expect(why({})).toBe(null);
  expect(why({ next: "g.1.2", max: MAX_MIN, reasoning: true })).toBe(null);
  expect(why({ export: "g.1", part: 3, at: 10 })).toBe(null);
  expect(why({ export: "g.1", part: "notes" })).toBe(null);
  expect(why({ reasoning: "no" })).toContain("reasoning");
  expect(why({ next: 4 })).toContain("next");
  expect(why({ part: 0, export: "g.1" })).toContain("part");
  expect(why({ part: 1 })).toContain("export");
  expect(why({ part: 1, export: "g.1", next: "g.1.2" })).toContain("next");
  expect(why({ at: 3 })).toContain("at");
  expect(why({ part: 1, export: "g.1", at: -1 })).toContain("at");
  expect(why({ max: MAX_MIN - 1 })).toContain("max");
  expect(why({ steps: 3 })).toContain("unknown field");
});
