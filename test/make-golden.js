// The session server's golden file, test/fixtures/protocol/v1.golden: every request line this
// script sends to one server, in order, and the reply line each got. `bun test/make-golden.js`
// writes it again; test/server-golden.test.js replays it and fails on any difference, so a
// change to the protocol shows as a diff of that file (docs/protocol.md).
//
// The file's lines: "# " a note, "> " a request line as sent, "< " its reply line. Three values
// differ by machine and are written as names: $FILE (the transcript's path, in requests and
// replies), $NODE and $PID (hello's node and pid).
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "../mods/agent-threads/server/index.js";

const here = dirname(fileURLToPath(import.meta.url));
export const GOLDEN = join(here, "fixtures/protocol/v1.golden");
export const TRANSCRIPT = join(here, "fixtures/protocol/session.jsonl");
// The server's run id and the mod's hash, fixed so cursors and next tokens are the same each run.
export const GEN = "golden";
export const HASH = "golden";

const addr = { file: "$FILE", harness: "claude" };
const j = (x) => JSON.stringify(x);
const req = (id, op, fields = {}) => j({ id, v: 1, op, ...fields });
// The steps: [note, request line], the line a string or a function of the replies so far (by
// request id), for a request that sends back a cursor it was given.
export const STEPS = [
  ["hello: the server, the version, the reply limit and the ops", req("hello-1", "hello")],
  ["hello with the client's hash", req("hello-2", "hello", { hash: "0123abcd" })],
  ["open: the session's header, its count of turns and a cursor", req("open-1", "open", { ...addr, wait_ms: 20000 })],
  ["turns: every turn from the top", req("turns-1", "turns", { ...addr, since: null, next: null })],
  ["turns since the cursor just given: nothing new", (r) => req("turns-2", "turns", { ...addr, since: r["turns-1"].ok.cursor, next: null, wait_ms: 0 })],
  ["turns since a cursor of another server run: every turn again, replaced", req("turns-3", "turns", { ...addr, since: { head: null, offset: 0, seq: "other.0" }, next: null, wait_ms: 0 })],
  ["turns with a next token of another server run: bad_cursor", req("turns-4", "turns", { ...addr, since: null, next: "other.0.1" })],
  ["turns with a max under the least: bad_request", req("turns-5", "turns", { ...addr, max: 100 })],
  ["turn: one turn's JSON as text, from character 0", req("turn-1", "turn", { ...addr, n: 1 })],
  ["turn: a later piece of the same version", (r) => req("turn-2", "turn", { ...addr, n: 1, at: 200, tv: r["turn-1"].ok.tv })],
  ["turn past the last: bad_request", req("turn-3", "turn", { ...addr, n: 99 })],
  ["calls: the results of a list of calls", req("calls-1", "calls", { ...addr, ids: ["toolu_000002_Read"] })],
  ["calls with no ids: bad_request", req("calls-2", "calls", { ...addr, ids: [] })],
  ["detail: one call in full, named by call", req("detail-1", "detail", { ...addr, call: "toolu_000002_Read" })],
  ["follow from the cursor just given, no wait: timeout", (r) => req("follow-1", "follow", { ...addr, cursor: r["turns-1"].ok.cursor, wait_ms: 0 })],
  ["follow from a cursor of another server run: change, replaced", req("follow-2", "follow", { ...addr, cursor: { head: null, offset: 0, seq: "other.0" }, wait_ms: 25000 })],
  ["follow with no wait_ms: bad_request", (r) => req("follow-3", "follow", { ...addr, cursor: r["turns-1"].ok.cursor })],
  ["a line that is not JSON: bad_json, with a null id", "{not json"],
  ["a request with no id: bad_request, with a null id", j({ v: 1, op: "hello" })],
  ["a version the server does not speak: bad_version", j({ id: "v-1", v: 2, op: "hello" })],
  ["an op the server does not have: unknown_op", req("op-1", "dance")],
  ["an agent the server does not read: bad_request", req("open-2", "open", { file: "$FILE", harness: "amp" })],
  ["an opencode session with no db and oid: bad_request", req("open-3", "open", { file: "$FILE", harness: "opencode" })],
];

const esc = (s) => j(s).slice(1, -1);
// A golden line as it goes on the wire, and a wire line as the golden file has it.
export const toWireLine = (line, file = TRANSCRIPT) => line.split("$FILE").join(esc(file));
export function toGoldenLine(line, file = TRANSCRIPT) {
  return line.split(esc(file)).join("$FILE")
    .replace(`"node":${j(process.versions.node)}`, '"node":"$NODE"')
    .replace(`"pid":${process.pid},`, '"pid":"$PID",');
}

// Sends the requests to one new server, in order: [{ note, request, reply }], both as golden
// lines. requests: the lines to send (a golden file's), else STEPS.
export async function run(requests = null) {
  const server = createServer({ hash: HASH, gen: GEN });
  const replies = {};
  const out = [];
  try {
    const steps = requests ? requests.map((r) => [r.note, r.request]) : STEPS;
    for (const [note, make] of steps) {
      const request = typeof make === "function" ? make(replies) : make;
      const reply = toGoldenLine(await server.handle(toWireLine(request)));
      try { const p = JSON.parse(reply); if (p.id != null) replies[p.id] = p; } catch {}
      out.push({ note, request, reply });
    }
  } finally { server.close(); }
  return out;
}

export const format = (pairs) => `${pairs.map((p) => `# ${p.note}\n> ${p.request}\n< ${p.reply}\n`).join("\n")}`;
export function parse(text) {
  const out = [];
  let note = "";
  for (const line of text.split("\n")) {
    if (line.startsWith("# ")) note = line.slice(2);
    else if (line.startsWith("> ")) out.push({ note, request: line.slice(2), reply: null });
    else if (line.startsWith("< ") && out.length) out[out.length - 1].reply = line.slice(2);
  }
  return out;
}
export const readGolden = () => parse(readFileSync(GOLDEN, "utf8"));

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const pairs = await run();
  writeFileSync(GOLDEN, format(pairs));
  console.log(`${GOLDEN}: ${pairs.length} requests`);
}
