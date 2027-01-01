// The session server's golden file, test/fixtures/protocol/v1.golden: every request line this
// script sends to one server, in order, and the reply line each got. `bun test/make-golden.js`
// writes it again; test/server-golden.test.js replays it and fails on any difference, so a
// change to the protocol shows as a diff of that file (docs/protocol.md).
//
// The file's lines: "# " a note, "> " a request line as sent, "< " its reply line (none for a
// message that has no reply), "! " a push that followed it, and "= " the start of a WebSocket
// connection: the requests before the first "= " go to the server as lines (stdio and the Unix
// socket carry the same), those after it go over the server's WebSocket (server/ws.js), each
// "= " on a connection of its own. Four values differ by machine and are written as names:
// $FILE (the transcript's path, in requests and replies), $NODE and $PID (hello's node and pid),
// and $NOW (the server's clock in the reply of agents).
// hello's reply goes on over lines that start with two spaces, one for each op and capability,
// so two changes to it clash only where they change the same place. Without the line breaks
// and those spaces it is the line the server sent, and that is what the test compares.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hash } from "../mods/agent-threads/core/ids.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { listenWs } from "../mods/agent-threads/server/ws.js";

const here = dirname(fileURLToPath(import.meta.url));
export const GOLDEN = join(here, "fixtures/protocol/v1.golden");
export const TRANSCRIPT = join(here, "fixtures/protocol/session.jsonl");
// Herdr's folder with a pins file of the mod's. A run gives the server a copy, since it saves pins.
const APP_HOME = join(here, "fixtures/protocol/herdr");
// The server's run id and the mod's hash, fixed so cursors and next tokens are the same each run.
export const GEN = "golden";
export const HASH = "golden";
// The WebSocket's token, which a daemon makes at random for each run.
export const TOKEN = "golden-token";
// How long a WebSocket step waits for the messages its request brings, and how long a
// connection is listened to after its last step, for a message nothing asked for.
const WS_WAIT = 30000;
const WS_AFTER = 150;

const addr = { file: "$FILE", harness: "claude" };
// The stable id of the transcript's first turn (core/ids.js).
const ID1 = `${Date.parse("2026-11-01T09:12:30.000Z") / 1000}|${hash("What does the auth mock warning in the test output mean?")}|1`;
const j = (x) => JSON.stringify(x);
const req = (id, op, fields = {}) => j({ id, v: 1, op, ...fields });
// The steps: [note, request line], the line a string or a function of the replies so far (by
// request id), for a request that sends back a cursor it was given.
export const STEPS = [
  ["hello: the server, the version, the reply limit and the ops", req("hello-1", "hello")],
  ["hello with the client's hash", req("hello-2", "hello", { hash: "0123abcd" })],
  ["hello naming every version the client speaks: the highest shared one is picked", j({ id: "hello-3", op: "hello", versions: [1, 2, 3], client: "golden" })],
  ["hello naming no version the server speaks: bad_version, with the versions it has", j({ id: "hello-4", op: "hello", versions: [9] })],
  ["open: the session's header, its count of turns and a cursor", req("open-1", "open", { ...addr, wait_ms: 20000 })],
  ["turns: every turn from the top", req("turns-1", "turns", { ...addr, since: null, next: null })],
  ["turns since the cursor just given: nothing new", (r) => req("turns-2", "turns", { ...addr, since: r["turns-1"].ok.cursor, next: null, wait_ms: 0 })],
  ["turns since a cursor of another server run: every turn again, replaced", req("turns-3", "turns", { ...addr, since: { head: null, offset: 0, seq: "other.0" }, next: null, wait_ms: 0 })],
  ["turns with a next token of another server run: bad_cursor", req("turns-4", "turns", { ...addr, since: null, next: "other.0.1" })],
  ["turns with a max under the least: bad_request", req("turns-5", "turns", { ...addr, max: 100 })],
  ["turns from the end, the newest one: a token for the page before it and what it leaves out", req("turns-6", "turns", { ...addr, from: "end", limit: 1 })],
  ["turns from the end with that token: the page before", (r) => req("turns-7", "turns", { ...addr, from: "end", limit: 1, next: r["turns-6"].ok.next })],
  ["turns from the end before a turn's number: the page that ends just before it", req("turns-10", "turns", { ...addr, from: "end", limit: 1, before: 2 })],
  ["turns from the end held to a fill of bytes: as many turns as come under it", req("turns-12", "turns", { ...addr, from: "end", limit: 50, fill: 65536 })],
  ["turns from the end with a client's sender rules: how many of the turns left out they hide", req("turns-14", "turns", { ...addr, from: "end", limit: 1, summary: true, senders: [{ prefix: "[{name}] " }] })],
  ["sender rules with no from: bad_request", req("turns-15", "turns", { ...addr, senders: [] })],
  ["a fill with no from: bad_request", req("turns-13", "turns", { ...addr, fill: 65536 })],
  ["turns before a number with no from: bad_request", req("turns-11", "turns", { ...addr, before: 2 })],
  ["turns as summaries: no reply text and no steps", req("turns-8", "turns", { ...addr, since: null, next: null, summary: true })],
  ["turns from the start by name: bad_request", req("turns-9", "turns", { ...addr, from: "start" })],
  ["turn: one turn's JSON as text, from character 0", req("turn-1", "turn", { ...addr, n: 1 })],
  ["turn: a later piece of the same version", (r) => req("turn-2", "turn", { ...addr, n: 1, at: 200, tv: r["turn-1"].ok.tv })],
  ["turn past the last: bad_request", req("turn-3", "turn", { ...addr, n: 99 })],
  ["turn by its stable id, revision 3: the turn with that id, whatever n says, and the cursor its text is as of", req("turn-4", "turn", { ...addr, n: 99, turn_id: ID1 })],
  ["turn by an id no turn has: n null", req("turn-5", "turn", { ...addr, turn_id: "0|none|1" })],
  ["calls: the results of a list of calls", req("calls-1", "calls", { ...addr, ids: ["toolu_000002_Read"] })],
  ["calls with no ids: bad_request", req("calls-2", "calls", { ...addr, ids: [] })],
  ["detail: one call in full, named by call", req("detail-1", "detail", { ...addr, call: "toolu_000002_Read" })],
  ["detail, revision 2: the call in fields, its output as a page", req("detail-2", "detail", { ...addr, rev: 2, call: "toolu_000002_Read" })],
  ["detail, revision 2: the last page on its own", req("detail-3", "detail", { ...addr, rev: 2, call: "toolu_000002_Read", from: "end" })],
  ["detail, revision 2: a call the transcript does not have", req("detail-4", "detail", { ...addr, rev: 2, call: "toolu_000009_None" })],
  ["detail, revision 2, with no call: bad_request, the id is not read for it", req("toolu_000002_Read", "detail", { ...addr, rev: 2 })],
  ["detail, revision 2, with a next token of another server run: bad_cursor", req("detail-5", "detail", { ...addr, rev: 2, call: "toolu_000002_Read", next: "other.1.5" })],
  ["follow from the cursor just given, no wait: timeout", (r) => req("follow-1", "follow", { ...addr, cursor: r["turns-1"].ok.cursor, wait_ms: 0 })],
  ["follow from a cursor of another server run: change, replaced", req("follow-2", "follow", { ...addr, cursor: { head: null, offset: 0, seq: "other.0" }, wait_ms: 25000 })],
  ["follow with a page under the least: bad_request", (r) => req("follow-5", "follow", { ...addr, cursor: r["turns-1"].ok.cursor, wait_ms: 0, page: 1 })],
  ["follow with no wait_ms: bad_request", (r) => req("follow-3", "follow", { ...addr, cursor: r["turns-1"].ok.cursor })],
  ["search: the turns that hold the words, one match a page", req("search-1", "search", { ...addr, q: "mock", stream: "s1", seq: 1, limit: 1 })],
  ["search: the next page of the same search, from the next of the page before", (r) => req("search-2", "search", { ...addr, q: "mock", stream: "s1", seq: 1, limit: 1, after: r["search-1"].ok.next })],
  ["search since the cursor of a result: only what changed after it, which is nothing", (r) => req("search-3", "search", { ...addr, q: "mock", stream: "s1", seq: 2, since: r["search-1"].ok.cursor })],
  ["search with a seq under the stream's newest: cancelled", req("search-4", "search", { ...addr, q: "login", stream: "s1", seq: 1 })],
  ["search with no words: bad_request", req("search-5", "search", { ...addr, q: "", stream: "s1", seq: 3 })],
  ["search of a version the server does not have: bad_version", req("search-6", "search", { ...addr, q: "mock", stream: "s1", seq: 3, sv: 2 })],
  ["senders.check: how many typed turns a rule matches, and the newest of them", req("senders-1", "senders.check", { ...addr, rule: { prefix: "Fix the {name} " } })],
  ["senders.check from a turn on, a turn at most: where to go on from", req("senders-2", "senders.check", { ...addr, rule: { pattern: "^(?<sender>[A-Z][a-z]+) the " }, from: 1, max: 1 })],
  ["senders.check with a rule that names no sender: bad_request", req("senders-3", "senders.check", { ...addr, rule: { prefix: "Fix the " } })],
  ["senders.check with no rule: bad_request", req("senders-4", "senders.check", addr)],
  ["open with sender rules: the turns the server answers from then on are marked by them", req("open-4", "open", { ...addr, senders: [{ name: "Fixer", prefix: "Fix the {name} " }, { pattern: "(a+)+" }] })],
  ["turns since the cursor from before the rules: the turns they marked", (r) => req("turns-6", "turns", { ...addr, since: r["turns-1"].ok.cursor, next: null, wait_ms: 0 })],
  ["open with senders that is not a list: bad_request", req("open-5", "open", { ...addr, senders: { prefix: "Fix the {name} " } })],
  ["open with an empty list: the marks are taken off", req("open-6", "open", { ...addr, senders: [] })],
  ["ledger: the newest rows of the Inspector, three a page, with the whole session's totals", req("ledger-1", "ledger", { ...addr, limit: 3 })],
  ["ledger: the next page, the rows before those, from the next of the page before", (r) => req("ledger-2", "ledger", { ...addr, limit: 3, next: r["ledger-1"].ok.next })],
  ["ledger filtered to the user's messages: those rows, each under its turn's heading", req("ledger-3", "ledger", { ...addr, filter: { user: true } })],
  ["ledger with a limit under 1: bad_request", req("ledger-4", "ledger", { ...addr, limit: 0 })],
  ["ledger of a version the server does not have: bad_version", req("ledger-5", "ledger", { ...addr, lv: 2 })],
  ["image: a pasted image of the prompt whose line is u, whole in one page", req("image-1", "image", { ...addr, u: "00000000-0000-4000-9000-000000000007", i: 0 })],
  ["image: the bytes from at", req("image-2", "image", { ...addr, u: "00000000-0000-4000-9000-000000000007", i: 0, at: 60 })],
  ["image past the prompt's last: bad_request", req("image-3", "image", { ...addr, u: "00000000-0000-4000-9000-000000000007", i: 1 })],
  ["image with no i: bad_request", req("image-4", "image", { ...addr, u: "00000000-0000-4000-9000-000000000007" })],
  ["thinking: what the model thought in one turn, by the Inspector's cell, the turn named by its number", req("thinking-1", "thinking", { ...addr, n: 2 })],
  ["thinking: the turn named by its start and the first 2,000 characters of its prompt", req("thinking-2", "thinking", { ...addr, ts: 1793524384000, prompt_head: "Fix the flaky login test so it stops timing out in CI [Image #1]" })],
  ["thinking for a turn the session does not have: found false", req("thinking-3", "thinking", { ...addr, n: 99 })],
  ["thinking with nothing that names a turn: bad_request", req("thinking-4", "thinking", { ...addr })],
  ["thinking for an agent whose thinking is not read: bad_request", req("thinking-5", "thinking", { file: "$FILE", harness: "cursor", n: 1 })],
  ["steps: what a subagent did, from its own transcript beside the session", req("steps-1", "steps", { ...addr, agent: "a0000000000000001" })],
  ["steps for a subagent whose transcript is not there: missing", req("steps-2", "steps", { ...addr, agent: "a0000000000000009" })],
  ["steps with an agent that cannot name a file: bad_request", req("steps-3", "steps", { ...addr, agent: "../x" })],
  ["steps for an agent with no subagent transcripts: bad_request", req("steps-4", "steps", { file: "$FILE", harness: "codex", agent: "a0000000000000001" })],
  ["export: the session in the trajectory form, whole on one page", req("export-1", "export", { ...addr })],
  ["export with no reasoning, in version 2", j({ id: "export-2", v: 2, op: "export", ...addr, reasoning: false })],
  ["export with a next token of another server run: bad_cursor", req("export-3", "export", { ...addr, next: "other.1.5" })],
  ["export: a part of an export the server does not keep, since its first page was all of it: bad_cursor", (r) => req("export-4", "export", { ...addr, export: r["export-1"].ok.export, part: 1 })],
  ["export: a part with no export named: bad_request", req("export-5", "export", { ...addr, part: 1 })],
  ["pins: the session's pins and their version", req("pins-1", "pins", { ...addr })],
  ["pins of the session of the same name on another machine", req("pins-2", "pins", { ...addr, on: "mini" })],
  ["pins of a session that has none: an empty list, which has a version too", req("pins-3", "pins", { ...addr, harness: "codex" })],
  ["pins with an on that names nothing: bad_request", req("pins-4", "pins", { ...addr, on: "" })],
  ["pins.save: the first pin taken off, at the version just read", (r) => req("pins-5", "pins.save", { ...addr, version: r["pins-1"].ok.version, pins: r["pins-1"].ok.pins.slice(1) })],
  ["pins.save by a client that still has the version before: conflict, with the version there is", (r) => req("pins-6", "pins.save", { ...addr, version: r["pins-1"].ok.version, pins: [] })],
  ["pins.save with no version: bad_request", req("pins-7", "pins.save", { ...addr, pins: [] })],
  ["locate: the session file a Pi command line names, not there yet: pending, with its id and folder", req("locate-1", "locate", { harness: "pi", folders: ["/home/dev/shop"], argv: ["pi", "--session", "/home/dev/shop/2026-11-01T09-00-00-000Z_00000000-0000-7000-8000-000000000001.jsonl"] })],
  ["locate for no process and no folder: none, with what was looked at", req("locate-2", "locate", { harness: null, pid: null, folders: [] })],
  ["locate with a folder that is no absolute path: bad_request", req("locate-3", "locate", { harness: "claude", folders: ["shop"] })],
  ["agents: the session's subagents and teammates, and its workflow runs", req("agents-1", "agents", addr)],
  ["agents of a workflow run the session does not have: none", req("agents-2", "agents", { ...addr, run: "wf_none" })],
  ["turns with agent: that agent's own session, its prompt from who started it", req("agents-4", "turns", { ...addr, agent: "a0000000000000001" })],
  ["turns with an agent that is not there: read_failed", req("agents-5", "turns", { ...addr, agent: "gone" })],
  ["agents of a session of an agent that keeps none beside it: bad_request", req("agents-3", "agents", { ...addr, harness: "pi" })],
  ["a line that is not JSON: bad_json, with a null id", "{not json"],
  ["a request with no id: bad_request, with a null id", j({ v: 1, op: "hello" })],
  ["a version the server does not speak: bad_version", j({ id: "v-1", v: 9, op: "hello" })],
  ["version 2: a field the op does not have is refused by name", j({ id: "v2-1", v: 2, op: "turns", ...addr, sinse: null, next: null })],
  ["version 2: the same request without it, answered as version 2", (r) => j({ id: "v2-2", v: 2, op: "turns", ...addr, since: r["turns-1"].ok.cursor, next: null, wait_ms: 0 })],
  ["version 2: detail with no call: bad_request", j({ id: "v2-3", v: 2, op: "detail", ...addr })],
  ["version 2: a page field on a detail with no rev: bad_request", j({ id: "v2-4", v: 2, op: "detail", ...addr, call: "toolu_000002_Read", from: "end" })],
  ["cancel naming a request that is not in flight: found false", req("cancel-1", "cancel", { target: "turns-1" })],
  ["cancel with no target: bad_request", req("cancel-2", "cancel")],
  ["a deadline on a read that is done: no partial", req("open-4", "open", { ...addr, deadline_ms: 20000 })],
  ["follow with a deadline shorter than its wait: timeout at the deadline", (r) => req("follow-4", "follow", { ...addr, cursor: r["v2-2"].ok.cursor, wait_ms: 25000, deadline_ms: 50 })],
  ["a deadline out of range: bad_request", req("open-5", "open", { ...addr, deadline_ms: 0 })],
  ["an op the server does not have: unknown_op", req("op-1", "dance")],
  ["an agent the server does not read: bad_request", req("open-2", "open", { file: "$FILE", harness: "amp" })],
  ["an opencode session with no db and oid: bad_request", req("open-3", "open", { file: "$FILE", harness: "opencode" })],
];
// The WebSocket's steps, on a second new server: ["=", note] starts a connection, and the others
// are [note, message, pushes], pushes the count of pushes the message brings (0 when left out).
export const WS_STEPS = [
  ["=", "a WebSocket connection whose first message has no token"],
  ["hello with no token: bad_token, and the server closes the connection", req("ws-hello-1", "hello")],
  ["=", "a WebSocket connection that says hello with the token"],
  ["hello with the token: as hello on a line", req("ws-hello-2", "hello", { token: TOKEN })],
  ["any op of a line, answered by id: open", req("ws-open-1", "open", { ...addr, wait_ms: 20000 })],
  ["subscribe with no cursor: the subscription's number and the credits, then a push of every turn", req("ws-sub-1", "subscribe", { ...addr, cursor: null }), 1],
  ["subscribe with more credits than the most: bad_request", req("ws-sub-2", "subscribe", { ...addr, cursor: null, credits: 7 })],
  ["subscribe to an agent the server does not read: bad_request", req("ws-sub-3", "subscribe", { file: "$FILE", harness: "amp", cursor: null })],
  ["ack: push 1 was read. It has no reply", j({ v: 1, op: "ack", upto: 1 })],
  ["unsubscribe: the subscription ends", req("ws-unsub-1", "unsubscribe", { sub: 1 })],
  ["unsubscribe with no number: bad_request", req("ws-unsub-2", "unsubscribe")],
  ["an op the server does not have: unknown_op", req("ws-op-1", "dance")],
  ["version 2 over the WebSocket: a subscribe field it does not have is refused by name", j({ id: "ws-v2-1", v: 2, op: "subscribe", ...addr, cursor: null, credit: 2 })],
  ["cancel over the WebSocket", req("ws-cancel-1", "cancel", { target: "ws-open-1" })],
  ["subscribe to a search: the reply has its version, then a push of every match", req("ws-sub-4", "subscribe", { ...addr, cursor: null, search: { q: "test" } }), 1],
  ["subscribe to a search from a cursor of another server run: every match, replaced", req("ws-sub-5", "subscribe", { ...addr, cursor: { head: null, offset: 0, seq: "other.0" }, search: { q: "test" } }), 1],
  ["subscribe to a search with no words: bad_request", req("ws-sub-6", "subscribe", { ...addr, cursor: null, search: {} })],
];

const esc = (s) => j(s).slice(1, -1);
// A golden line as it goes on the wire, and a wire line as the golden file has it.
export const toWireLine = (line, file = TRANSCRIPT) => line.split("$FILE").join(esc(file));
export function toGoldenLine(line, file = TRANSCRIPT) {
  return line.split(esc(file)).join("$FILE")
    .replace(`"node":${j(process.versions.node)}`, '"node":"$NODE"')
    .replace(`"pid":${process.pid},`, '"pid":"$PID",')
    .replace(/"now":\d+,/, '"now":"$NOW",');
}

// A WebSocket client (Bun's) on the port: next(ms) is its next message as text, or null when
// none comes in time or the connection is closed first.
function wsClient(port) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
    const got = [];
    const waiters = [];
    let closed = false;
    const wake = () => { for (const w of waiters.splice(0)) w(); };
    ws.onmessage = (ev) => { got.push(String(ev.data)); wake(); };
    ws.onclose = () => { closed = true; wake(); };
    ws.onerror = () => reject(new Error("no WebSocket connection"));
    ws.onopen = () => resolve({
      send: (text) => ws.send(text),
      close: () => { try { ws.close(); } catch { /* closed */ } },
      async next(ms) {
        for (const end = Date.now() + ms; !got.length && !closed && Date.now() < end;) {
          await new Promise((r) => { const t = setTimeout(r, Math.max(1, end - Date.now())); waiters.push(() => { clearTimeout(t); r(); }); });
        }
        return got.length ? got.shift() : null;
      },
    });
  });
}

// Sends the lines to one new server, in order, and then the WebSocket's messages to another:
// [{ note, request, reply, pushes, conn }], all as golden lines; conn is true for the start of a
// WebSocket connection, which has a note only. steps: a golden file's (readGolden), else STEPS
// and WS_STEPS.
export async function run(steps = null) {
  const list = steps ?? [
    ...STEPS.map(([note, request]) => ({ note, request })),
    ...WS_STEPS.map(([a, b, n]) => (a === "=" ? { note: b, conn: true } : { note: a, request: b, ws: true, pushes: Array(n ?? 0) })),
  ];
  const replies = {};
  const appHome = mkdtempSync(join(tmpdir(), "threads-golden-"));
  cpSync(APP_HOME, appHome, { recursive: true });
  const out = [];
  let server = createServer({ hash: HASH, gen: GEN, appHome });
  let ws = null;
  let client = null;
  // A message the connection's steps did not account for goes on its last step as one more
  // push line, so it fails the replay and shows in the file.
  const drain = async () => {
    const last = out[out.length - 1];
    if (!client || !last || last.conn) return;
    for (let text = await client.next(WS_AFTER); text != null; text = await client.next(WS_AFTER)) last.pushes.push(toGoldenLine(text));
  };
  try {
    let onWs = false;
    for (const st of list) {
      if (st.conn) {
        if (!onWs) {
          server.close();
          server = createServer({ hash: HASH, gen: GEN, appHome });
          ws = await listenWs(server, { token: TOKEN });
          onWs = true;
        }
        await drain();
        client?.close();
        client = await wsClient(ws.port);
        out.push({ note: st.note, conn: true });
        continue;
      }
      const request = typeof st.request === "function" ? st.request(replies) : st.request;
      if (!onWs) {
        const reply = toGoldenLine(await server.handle(toWireLine(request)));
        try { const p = JSON.parse(reply); if (p.id != null) replies[p.id] = p; } catch {}
        out.push({ note: st.note, request, reply, pushes: [] });
        continue;
      }
      // Only ack has no reply, and a message that is not JSON has one (bad_json).
      let op = null;
      try { op = JSON.parse(request).op; } catch {}
      client.send(toWireLine(request));
      const pair = { note: st.note, request, reply: null, pushes: [], ws: true };
      const want = (op === "ack" ? 0 : 1) + (st.pushes?.length ?? 0);
      for (let i = 0; i < want; i++) {
        const text = await client.next(WS_WAIT);
        if (text == null) break;
        const line = toGoldenLine(text);
        if (/^\{"v":\d+,"push":/.test(line)) pair.pushes.push(line);
        else pair.reply = line;
      }
      out.push(pair);
    }
    await drain();
  } finally {
    client?.close();
    ws?.close();
    server.close();
    rmSync(appHome, { recursive: true, force: true });
  }
  return out;
}

// hello's reply in pieces: a new one before each member of the reply and of its lists and maps,
// and before the end of each of these. Joined, they are the reply again.
function pieces(reply) {
  let ops = null;
  try { ops = JSON.parse(reply).ok?.ops; } catch {}
  if (!ops) return [reply];
  const out = [""];
  let depth = 0;
  for (const [t] of reply.matchAll(/"(?:[^"\\]|\\.)*"|[^"]/g)) {
    if ((t === "," && (depth === 2 || depth === 3)) || ((t === "]" || t === "}") && depth === 3)) out.push("");
    if (t === "{" || t === "[") depth++;
    if (t === "}" || t === "]") depth--;
    out[out.length - 1] += t;
  }
  return out;
}
const block = (p) => (p.conn ? `= ${p.note}\n` : `# ${p.note}\n> ${p.request}\n${p.reply == null ? "" : `< ${pieces(p.reply).join("\n  ")}\n`}${p.pushes.map((x) => `! ${x}\n`).join("")}`);
export const format = (pairs) => pairs.map(block).join("\n");
export function parse(text) {
  const out = [];
  let note = "";
  let ws = false;
  for (const line of text.split("\n")) {
    const last = out[out.length - 1];
    if (line.startsWith("# ")) note = line.slice(2);
    else if (line.startsWith("= ")) { ws = true; out.push({ note: line.slice(2), conn: true }); }
    else if (line.startsWith("> ")) out.push({ note, request: line.slice(2), reply: null, pushes: [], ws });
    else if (line.startsWith("< ") && last && !last.conn) last.reply = line.slice(2);
    else if (line.startsWith("  ") && last?.reply != null) last.reply += line.slice(2);
    else if (line.startsWith("! ") && last && !last.conn) last.pushes.push(line.slice(2));
  }
  return out;
}
export const readGolden = () => parse(readFileSync(GOLDEN, "utf8"));

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const pairs = await run();
  writeFileSync(GOLDEN, format(pairs));
  console.log(`${GOLDEN}: ${pairs.filter((p) => !p.conn).length} requests`);
}
