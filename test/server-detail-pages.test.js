// bun test: detail, revision 2 (docs/protocol.md). A request with rev 2 names its call in `call`
// and is answered in fields: the call's name, input, state and times, and its output in pages
// cut by bytes under the reply limit, with a next token and the last page on its own. A request
// with no rev is answered as before, calls.sh's own output.
import { afterAll, expect, test, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, renameSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CAP, MAX_MIN, capabilities, check } from "../mods/agent-threads/server/protocol.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { modDir } from "./server-harness.js";

setDefaultTimeout(TEST_LIMIT_MS);

const servers = [];
afterAll(() => { for (const s of servers) s.close(); });
const made = (opts) => { const s = createServer({ hash: "dev", ...opts }); servers.push(s); return s; };
// The reply as an object, and its line's size in bytes with the newline.
async function sent(server, req) {
  const line = await server.handle(JSON.stringify({ v: 1, ...req }));
  return { ...JSON.parse(line), bytes: Buffer.byteLength(line) + 1 };
}

const SID = "00000000-0000-4000-8000-000000000044";
const at = (sec) => `2026-11-01T09:10:${String(sec).padStart(2, "0")}.000Z`;
const uuid = (n) => `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`;
const base = (n) => ({ parentUuid: null, cwd: "/w/shop", sessionId: SID, uuid: uuid(n) });
const asked = (n, sec, text) => ({ ...base(n), type: "user", message: { role: "user", content: text }, timestamp: at(sec) });
const called = (n, sec, id, name, input) => ({ ...base(n), type: "assistant", message: { id: `msg_${n}`, model: "stub-1", role: "assistant", type: "message", content: [{ type: "tool_use", id, name, input }], stop_reason: "tool_use", usage: { input_tokens: 1, output_tokens: 1 } }, timestamp: at(sec) });
const result = (n, sec, id, content, failed = false) => ({ ...base(n), type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, ...(failed ? { is_error: true } : {}) }] }, timestamp: at(sec) });
const said = (n, sec, text) => ({ ...base(n), type: "assistant", message: { id: `msg_${n}`, model: "stub-1", role: "assistant", type: "message", content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }, timestamp: at(sec) });

// A session of one turn: a prompt, the calls given as [id, name, input, output, failed] (an
// output of null is a call with no result yet), and a closing reply.
function session(calls) {
  const file = join(mkdtempSync(join(tmpdir(), "threads-srv-detail-")), `${SID}.jsonl`);
  const lines = [asked(1, 0, "Run it.")];
  let n = 2;
  calls.forEach(([id, name, input, output, failed], i) => {
    lines.push(called(n++, 1 + i * 2, id, name, input));
    if (output != null) lines.push(result(n++, 2 + i * 2, id, output, failed));
  });
  lines.push(said(n, 50, "Done."));
  writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  return { file, harness: "claude" };
}

const TWENTY = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n");
const FIVE_MB = 5 * 1024 * 1024;
// 5 MB of lines, each ending in a character of three bytes and one of four, so a page's edge
// falls inside a character more often than not.
function bigText(bytes = FIVE_MB) {
  const row = (i) => `row ${String(i).padStart(7, "0")} of the build log, with "quotes" and a tab\t: ok ✓ \u{1F9EA}\n`;
  const per = Buffer.byteLength(row(0));
  let s = "";
  for (let i = 0; i < Math.ceil(bytes / per); i++) s += row(i);
  return s;
}

test("hello lists detail at revision 2, with the bounds of its page size", () => {
  expect(capabilities().detail).toEqual({ rev: 2, max_min: MAX_MIN, max_max: CAP });
});

test("a detail with rev 2 answers the call's name, input, output, exit state and times as named fields", async () => {
  const a = session([["toolu_01", "Bash", { command: "seq -f 'line %g' 1 20", description: "Twenty lines" }, TWENTY]]);
  const S = made();
  expect((await sent(S, { id: "o", op: "open", ...a })).ok.loaded).toBe(true);
  const r = await sent(S, { id: "d", op: "detail", rev: 2, ...a, call: "toolu_01" });
  expect(r.error).toBeUndefined();
  expect(r.ok).toEqual({
    call: "toolu_01",
    name: "Bash",
    state: "ok",
    input: "seq -f 'line %g' 1 20",
    input_chars: 21,
    input_cut: false,
    started_ms: Date.parse(at(1)),
    ended_ms: Date.parse(at(2)),
    duration_ms: 1000,
    lines: 20,
    missing: false,
    output: TWENTY,
    at: 0,
    of: Buffer.byteLength(TWENTY),
    next: null,
  });
  // Nothing of the script's own reply is left in it.
  for (const k of ["stdout", "stderr", "code", "rest"]) expect(k in r.ok).toBe(false);
});

test("the states: a failed call, one with no result yet, one the transcript does not have, and a transcript that is not there", async () => {
  const a = session([
    ["toolu_bad", "Bash", { command: "false" }, "exit 1", true],
    ["toolu_wait", "Read", { file_path: "src/app.ts" }, null],
  ]);
  const S = made();
  await sent(S, { id: "o", op: "open", ...a });
  const bad = (await sent(S, { id: 1, op: "detail", rev: 2, ...a, call: "toolu_bad" })).ok;
  expect([bad.name, bad.state, bad.output]).toEqual(["Bash", "failed", "exit 1"]);
  const wait = (await sent(S, { id: 2, op: "detail", rev: 2, ...a, call: "toolu_wait" })).ok;
  expect([wait.name, wait.state, wait.input, wait.output, wait.ended_ms, wait.duration_ms, wait.lines, wait.of, wait.next]).toEqual(["Read", "pending", "{\"file_path\":\"src/app.ts\"}", "", null, null, 0, 0, null]);
  const none = (await sent(S, { id: 3, op: "detail", rev: 2, ...a, call: "toolu_nope" })).ok;
  expect([none.name, none.state, none.input, none.started_ms, none.missing]).toEqual([null, "none", null, null, false]);
  const gone = (await sent(S, { id: 4, op: "detail", rev: 2, file: join(tmpdir(), "threads-no-such", "x.jsonl"), harness: "claude", call: "toolu_bad" })).ok;
  expect([gone.state, gone.missing, gone.output]).toEqual(["none", true, ""]);
  // A result written after the first answer shows in the next one: a call with no result is
  // read again, not kept.
  appendFileSync(a.file, `${JSON.stringify(result(90, 40, "toolu_wait", "export const app = 1;"))}\n`);
  const done = (await sent(S, { id: 5, op: "detail", rev: 2, ...a, call: "toolu_wait" })).ok;
  expect([done.state, done.output]).toEqual(["ok", "export const app = 1;"]);
});

test("a session the server does not hold gives every field but the name", async () => {
  const a = session([["toolu_01", "Bash", { command: "ls" }, "a\nb"]]);
  const S = made();
  const r = (await sent(S, { id: 1, op: "detail", rev: 2, ...a, call: "toolu_01" })).ok;
  expect([r.name, r.state, r.input, r.output]).toEqual([null, "ok", "ls", "a\nb"]);
  expect(S.count()).toBe(0);
});

test("a 5 MB output comes in pages under the reply limit, each cut between characters, and the last page can be asked for directly", async () => {
  const text = bigText();
  const whole = Buffer.from(text);
  expect(whole.length).toBeGreaterThanOrEqual(FIVE_MB);
  const a = session([["toolu_big", "Bash", { command: "make all" }, text]]);
  const S = made();
  await sent(S, { id: "o", op: "open", ...a });
  const ask = (more) => sent(S, { id: "p", op: "detail", rev: 2, ...a, call: "toolu_big", ...more });

  const first = await ask({});
  expect(first.bytes).toBeLessThanOrEqual(CAP);
  expect(first.ok.at).toBe(0);
  expect(first.ok.of).toBe(whole.length);
  expect(first.ok.lines).toBe(text.split("\n").length);
  expect(typeof first.ok.next).toBe("string");
  expect([first.ok.name, first.ok.state, first.ok.input]).toEqual(["Bash", "ok", "make all"]);
  // A page is a good share of the limit, not a sliver.
  expect(first.bytes).toBeGreaterThan(CAP / 2);

  // The last page on its own: the output's end, starting between two characters.
  const last = await ask({ from: "end" });
  expect(last.bytes).toBeLessThanOrEqual(CAP);
  expect(last.ok.next).toBe(null);
  expect(last.ok.at).toBeGreaterThan(0);
  expect(last.ok.at + Buffer.byteLength(last.ok.output)).toBe(whole.length);
  expect(last.ok.output).toBe(whole.subarray(last.ok.at).toString("utf8"));
  expect(last.ok.output.includes("�")).toBe(false);
  expect(last.bytes).toBeGreaterThan(CAP / 2);

  // Every page, joined: the output as it was written, and no character cut in two.
  const parts = [first.ok.output];
  let place = Buffer.byteLength(first.ok.output);
  let pages = 1;
  for (let next = first.ok.next; next; pages++) {
    const r = await ask({ next });
    expect(r.error).toBeUndefined();
    expect(r.bytes).toBeLessThanOrEqual(CAP);
    expect(r.ok.at).toBe(place);
    expect(r.ok.of).toBe(whole.length);
    expect(r.ok.output.includes("�")).toBe(false);
    parts.push(r.ok.output);
    place += Buffer.byteLength(r.ok.output);
    next = r.ok.next;
    expect(pages).toBeLessThan(40);
  }
  expect(place).toBe(whole.length);
  expect(parts.join("") === text).toBe(true);
  expect(pages).toBeGreaterThanOrEqual(5);
}, 60000);

test("a page that ends inside a character of several bytes stops before it, and the next starts with it", async () => {
  // 70,000 characters of four bytes: with the least page size, 65,536 bytes, no page edge can
  // fall between two of them unless the server moves it there.
  const text = "\u{1F9EA}".repeat(70000);
  const a = session([["toolu_wide", "Bash", { command: "emit" }, text]]);
  const S = made();
  const ask = (more) => sent(S, { id: "w", op: "detail", rev: 2, ...a, call: "toolu_wide", max: MAX_MIN, ...more });
  let r = await ask({});
  let got = "";
  let pages = 0;
  for (;;) {
    pages++;
    expect(r.bytes).toBeLessThanOrEqual(MAX_MIN);
    expect(r.ok.at % 4).toBe(0);
    expect(Buffer.byteLength(r.ok.output) % 4).toBe(0);
    expect(r.ok.output.length).toBeGreaterThan(0);
    got += r.ok.output;
    if (!r.ok.next) break;
    r = await ask({ next: r.ok.next });
  }
  expect(got === text).toBe(true);
  expect(pages).toBeGreaterThan(4);
  const last = await ask({ from: "end" });
  expect(last.ok.at % 4).toBe(0);
  expect(last.ok.at + Buffer.byteLength(last.ok.output)).toBe(280000);
  expect(last.ok.output).toBe(text.slice(text.length - last.ok.output.length));
});

test("a later page is cut from the output the first page was of, and a token from another run or a result no longer kept is bad_cursor", async () => {
  const text = bigText(300000);
  const a = session([["toolu_a", "Bash", { command: "a" }, text]]);
  const S = made();
  const first = await sent(S, { id: 1, op: "detail", rev: 2, ...a, call: "toolu_a", max: MAX_MIN });
  expect(typeof first.ok.next).toBe("string");
  // The file is written again with another result under the same id: the page asked for with
  // the token is still of the first one.
  const b = session([["toolu_a", "Bash", { command: "a" }, "short now"]]);
  writeFileSync(a.file, execFileSync("cat", [b.file]));
  const second = await sent(S, { id: 2, op: "detail", rev: 2, ...a, call: "toolu_a", max: MAX_MIN, next: first.ok.next });
  expect(second.ok.of).toBe(Buffer.byteLength(text));
  expect(second.ok.output).toBe(Buffer.from(text).subarray(second.ok.at, second.ok.at + Buffer.byteLength(second.ok.output)).toString("utf8"));
  // A new first page reads the file as it is now.
  const again = await sent(S, { id: 3, op: "detail", rev: 2, ...a, call: "toolu_a" });
  expect(again.ok.output).toBe("short now");

  const other = await sent(made(), { id: 4, op: "detail", rev: 2, ...a, call: "toolu_a", next: first.ok.next });
  expect(other.error?.code).toBe("bad_cursor");
  expect((await sent(S, { id: 5, op: "detail", rev: 2, ...a, call: "toolu_a", next: "nonsense" })).error?.code).toBe("bad_cursor");
  // A token for another call's result does not page this one.
  const c = session([["toolu_c", "Bash", { command: "c" }, text]]);
  expect((await sent(S, { id: 6, op: "detail", rev: 2, ...c, call: "toolu_c", next: first.ok.next })).error?.code).toBe("bad_cursor");
});

test("the call is named by its own field: the reply's id is the request's, and rev 2 never reads the id for the call", async () => {
  const a = session([["toolu_01", "Bash", { command: "ls" }, "a\nb"]]);
  const S = made();
  const r = await sent(S, { id: 9, op: "detail", rev: 2, ...a, call: "toolu_01" });
  expect(r.id).toBe(9);
  expect(r.ok.call).toBe("toolu_01");
  expect(r.ok.output).toBe("a\nb");
  const noCall = await sent(S, { id: "toolu_01", op: "detail", rev: 2, ...a });
  expect(noCall.id).toBe("toolu_01");
  expect(noCall.error?.code).toBe("bad_request");
  // Version 2 of the protocol takes the same request, and refuses a page field without rev 2.
  const v2 = await sent(S, { id: 10, v: 2, op: "detail", rev: 2, ...a, call: "toolu_01", from: "end" });
  expect([v2.v, v2.ok?.call, v2.ok?.output]).toEqual([2, "toolu_01", "a\nb"]);
  expect(check({ id: 1, v: 2, op: "detail", ...a, call: "toolu_01", from: "end" })?.code).toBe("bad_request");
});

test("the fields of rev 2 are checked", () => {
  const ok = { id: 1, v: 1, op: "detail", rev: 2, file: "/w/s.jsonl", harness: "claude", call: "toolu_01" };
  expect(check(ok)).toBe(null);
  expect(check({ ...ok, next: "g.1.5", max: CAP, tail: true })).toBe(null);
  expect(check({ ...ok, from: "start" })).toBe(null);
  for (const more of [{ rev: 3 }, { rev: "2" }, { call: "" }, { call: 7 }, { next: 5 }, { from: "middle" }, { from: "end", next: "g.1.5" }, { max: MAX_MIN - 1 }, { max: CAP + 1 }, { tail: "yes" }]) {
    expect(check({ ...ok, ...more })?.code).toBe("bad_request");
  }
  expect(check({ ...ok, rev: 1 })).toBe(null);
});

test("a detail with no rev, or rev 1, answers as before: calls.sh's own output, the call from `call` or from the id", async () => {
  const text = bigText(100000);
  const a = session([["toolu_01", "Bash", { command: "seq 1 20" }, text]]);
  const S = made();
  const direct = execFileSync("sh", [join(modDir, "core/calls.sh"), "--detail", a.file, "claude", "toolu_01"], { encoding: "utf8" });
  const want = { code: 0, stdout: direct, stderr: "", rest: [] };
  expect((await sent(S, { id: "q", op: "detail", ...a, call: "toolu_01" })).ok).toEqual(want);
  expect((await sent(S, { id: "toolu_01", op: "detail", ...a })).ok).toEqual(want);
  expect((await sent(S, { id: "q", op: "detail", rev: 1, ...a, call: "toolu_01" })).ok).toEqual(want);
  // The result is still the panel's first 24 KB there, and whole only for rev 2.
  expect([...JSON.parse(direct.split("\n").find((l) => l.includes('"k":"out"'))).out].length).toBe(24576);
  // Asking for rev 2 in between changes nothing for it.
  await sent(S, { id: 1, op: "detail", rev: 2, ...a, call: "toolu_01" });
  expect((await sent(S, { id: "q", op: "detail", ...a, call: "toolu_01" })).ok).toEqual(want);
});

test("a header that would leave no room for a page gives up some of the input, and says so", async () => {
  // An input of 16,384 characters of four bytes is over the least page size by itself.
  const cmd = "\u{1F9EA}".repeat(20000);
  const a = session([["toolu_in", "Bash", { command: cmd }, TWENTY]]);
  const S = made();
  const r = await sent(S, { id: 1, op: "detail", rev: 2, ...a, call: "toolu_in", max: MAX_MIN });
  expect(r.error).toBeUndefined();
  expect(r.bytes).toBeLessThanOrEqual(MAX_MIN);
  expect(r.ok.input_chars).toBe(20000);
  expect(r.ok.input_cut).toBe(true);
  expect(r.ok.input.length).toBeGreaterThan(0);
  expect(cmd.startsWith(r.ok.input)).toBe(true);
  expect(r.ok.input.includes("�")).toBe(false);
  expect(r.ok.output).toBe(TWENTY);
});

test("without jq the output is whole too", async () => {
  const text = bigText(100000);
  const a = session([["toolu_01", "Bash", { command: "x" }, text]]);
  const out = (env) => JSON.parse(execFileSync("sh", [join(modDir, "core/calls.sh"), a.file, "claude", "toolu_01"], { encoding: "utf8", env: { ...process.env, ...env } }).split("\n").find((l) => l.includes('"k":"out"'))).out;
  expect(out({ THREADS_WHOLE: "2" }) === text).toBe(true);
  expect(out({ THREADS_WHOLE: "2", THREADS_NOJQ: "1" }) === text).toBe(true);
});

test("a pull in progress is not lost to requests for a call with no result yet", async () => {
  const text = bigText(300000);
  const a = session([["toolu_big", "Bash", { command: "a" }, text], ["toolu_wait", "Read", { file_path: "src/app.ts" }, null]]);
  const S = made();
  const first = await sent(S, { id: 1, op: "detail", rev: 2, ...a, call: "toolu_big", max: MAX_MIN });
  // A client asks about the waiting call again and again: nothing of those answers is kept.
  for (let i = 0; i < 6; i++) expect((await sent(S, { id: 2, op: "detail", rev: 2, ...a, call: "toolu_wait" })).ok.state).toBe("pending");
  for (let i = 0; i < 6; i++) expect((await sent(S, { id: 3, op: "detail", rev: 2, ...a, call: "toolu_nope" })).ok.state).toBe("none");
  expect(S.kept()).toBe(1);
  const second = await sent(S, { id: 4, op: "detail", rev: 2, ...a, call: "toolu_big", max: MAX_MIN, next: first.ok.next });
  expect(second.error).toBeUndefined();
  expect(second.ok.at).toBe(Buffer.byteLength(first.ok.output));
});

test("a first page asked again while the session grows keeps one copy of the same result, and the first token still pages it", async () => {
  const text = bigText(300000);
  const a = session([["toolu_big", "Bash", { command: "a" }, text]]);
  const S = made();
  const first = await sent(S, { id: 1, op: "detail", rev: 2, ...a, call: "toolu_big", max: MAX_MIN });
  for (let i = 0; i < 6; i++) {
    appendFileSync(a.file, `${JSON.stringify(said(100 + i, 51, `More ${i}.`))}\n`);
    const again = await sent(S, { id: 2, op: "detail", rev: 2, ...a, call: "toolu_big", max: MAX_MIN });
    expect(again.ok.output).toBe(first.ok.output);
    expect(again.ok.next).toBe(first.ok.next);
  }
  expect(S.kept()).toBe(1);
  const second = await sent(S, { id: 3, op: "detail", rev: 2, ...a, call: "toolu_big", max: MAX_MIN, next: first.ok.next });
  expect(second.error).toBeUndefined();
});

test("of the results kept, the one let go is the one asked for longest ago, not the one read first", async () => {
  const text = bigText(300000);
  const ids = ["toolu_b", "toolu_c", "toolu_d", "toolu_e"];
  const a = session([["toolu_big", "Bash", { command: "a" }, text], ...ids.map((id) => [id, "Bash", { command: id }, `out of ${id}`])]);
  const S = made();
  const ask = (call, more) => sent(S, { id: call, op: "detail", rev: 2, ...a, call, max: MAX_MIN, ...more });
  let r = await ask("toolu_big");
  for (const id of ids) {
    expect((await ask(id)).ok.output).toBe(`out of ${id}`);
    // The pull goes on between the other calls.
    r = await ask("toolu_big", { next: r.ok.next });
    expect(r.error).toBeUndefined();
  }
  expect(S.kept()).toBe(4);
});

test("a call id the readers do not take is a bad request, not a failed read", async () => {
  const a = session([["toolu_01", "Bash", { command: "ls" }, "a\nb"]]);
  const r = await sent(made(), { id: 1, op: "detail", rev: 2, ...a, call: "toolu 01; ls" });
  expect(r.error?.code).toBe("bad_request");
});

test("a result nothing asks for again is let go after the keep time with no request to prompt it", async () => {
  const a = session([["toolu_01", "Bash", { command: "ls" }, "a\nb"]]);
  const S = made({ keepMs: 60 });
  await sent(S, { id: 1, op: "detail", rev: 2, ...a, call: "toolu_01" });
  expect(S.kept()).toBe(1);
  await new Promise((r) => setTimeout(r, 400));
  expect(S.kept()).toBe(0);
});

test("a transcript put in place of another of the same size and time is read again", async () => {
  const a = session([["toolu_01", "Bash", { command: "ls" }, "first"]]);
  const S = made();
  const when = new Date("2026-11-01T09:00:00.000Z");
  utimesSync(a.file, when, when);
  expect((await sent(S, { id: 1, op: "detail", rev: 2, ...a, call: "toolu_01" })).ok.output).toBe("first");
  const was = statSync(a.file);
  const b = session([["toolu_01", "Bash", { command: "ls" }, "other"]]);
  utimesSync(b.file, was.atime, was.mtime);
  renameSync(b.file, a.file);
  const now = statSync(a.file);
  expect([now.size, now.mtimeMs]).toEqual([was.size, was.mtimeMs]);
  expect((await sent(S, { id: 2, op: "detail", rev: 2, ...a, call: "toolu_01" })).ok.output).toBe("other");
});

test("an agent whose calls are not read is a bad request, not a read to try again", async () => {
  const a = session([["toolu_01", "Bash", { command: "ls" }, "a\nb"]]);
  const r = await sent(made(), { id: 1, op: "detail", rev: 2, file: a.file, harness: "cursor", call: "toolu_01" });
  expect(r.error?.code).toBe("bad_request");
});

test("no reply passes the limit when a long call id leaves a page almost no room", async () => {
  // Control characters take six bytes each as JSON. With an id near the limit's own length the
  // page has a few bytes of room, and a character that does not fit must not be sent anyway.
  let refused = 0;
  for (let n = 65240; n <= 65320; n += 1) {
    const id = "c".repeat(n);
    const a = session([[id, "B", "", "\u0001\u0001\u0001\u0001"]]);
    const r = await sent(made(), { id: 1, op: "detail", rev: 2, ...a, call: id, max: MAX_MIN });
    expect(r.bytes).toBeLessThanOrEqual(MAX_MIN);
    if (r.error) { refused++; expect(r.error.code).toBe("internal"); }
    if (refused > 3) break;
  }
  expect(refused).toBeGreaterThan(0);
}, 120000);
