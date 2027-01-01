// bun test: the session server's protocol against its golden file (test/fixtures/protocol/
// v1.golden, written by test/make-golden.js). The file's requests, sent again to a new server
// (as lines, then over its WebSocket), get the file's replies and pushes line for line; the file
// is what make-golden.js writes today; it has a reply for every op and an error of every code a
// request alone can cause; and docs/protocol.md names every op, code, agent and limit the
// server has. A change to the protocol fails here
// until the golden file and the document are changed with it.
import { expect, test, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CAP, CHECK_MAX, CODES, CREDITS, CREDITS_MAX, DEADLINE_MAX, HARNESSES, ARGS_MAX, FOLDERS_MAX, TEXT_MAX, LEDGER_FILTERS, LEDGER_LISTS, LEDGER_PAGE, LEDGER_PAGE_MAX, LEDGER_V, MAX_ID, MAX_IDS, MAX_MIN, MAX_VERSIONS, OPS, PUSH_KINDS, RETRY, RULE_CHARS, SENDERS_MAX, V, VERSIONS, WAIT_DEFAULT, WAIT_MAX, WS_OPS, check, checkWs, utf8Length, versionOf } from "../mods/agent-threads/server/protocol.js";
import { CHOICES_MAX } from "../mods/agent-threads/core/locate.js";
import { LEDGER_TURNS } from "../mods/agent-threads/server/index.js";
import { ROW_LANES } from "../mods/agent-threads/core/ledger.js";
import { WS_MAX } from "../mods/agent-threads/server/ws.js";
import { GOLDEN, TRANSCRIPT, format, parse, readGolden, run, toWireLine } from "./make-golden.js";

setDefaultTimeout(TEST_LIMIT_MS);

const root = join(import.meta.dir, "..");
const DOC = readFileSync(join(root, "docs/protocol.md"), "utf8");
// The codes no request line causes by itself: a fault in the server, and a request still in
// flight past its deadline (test/server-hello-cancel.test.js has that, and cancel's own
// cancelled). cancelled is here from a search under its stream's newest seq.
const NOT_IN_GOLDEN = ["internal", "timeout"];
// A run starts about ten extractor and calls.sh processes, which a busy machine can hold past
// bun's 5 s; its one request that waits (follow on a stale cursor) gives the read WAIT_MAX.
const RUN_MS = 60000;
const parsed = (line) => { try { return JSON.parse(line); } catch { return null; } };

test("the golden file's requests get the golden file's replies", async () => {
  const golden = readGolden();
  expect(golden.length).toBeGreaterThan(15);
  const got = await run(golden);
  expect(got.length).toBe(golden.length);
  for (let i = 0; i < golden.length; i++) {
    if (golden[i].conn) continue;
    expect(`${golden[i].note}\n${got[i].reply}`).toBe(`${golden[i].note}\n${golden[i].reply}`);
    expect([golden[i].note, ...got[i].pushes]).toEqual([golden[i].note, ...golden[i].pushes]);
  }
}, RUN_MS);

test("the golden file is what make-golden.js writes", async () => {
  expect(format(await run())).toBe(readFileSync(GOLDEN, "utf8"));
}, RUN_MS);

// In one long line, any two changes to what hello answers would clash.
test("a hello in the golden file has one op and one capability to a line, and reads back as the line the server sent", async () => {
  const text = readFileSync(GOLDEN, "utf8");
  const lines = text.split("\n");
  const hellos = parse(text).filter((g) => parsed(g.reply)?.ok?.ops);
  expect(hellos.length).toBe(4);
  for (const op of OPS) expect([op, lines.filter((l) => l.replace(/^.*"ops":\[/, "  ,") === `  ,"${op}"`).length]).toEqual([op, hellos.length]);
  for (const name of Object.keys(parsed(hellos[0].reply).ok.capabilities)) expect([name, lines.filter((l) => l.replace(/^.*"capabilities":\{/, "  ,").startsWith(`  ,"${name}":{`)).length]).toEqual([name, hellos.length]);
  for (const g of hellos) expect(g.reply).toBe(JSON.stringify(parsed(g.reply)));
  // Text that looks like the reply's own marks is not taken for them.
  const reply = '{"id":1,"v":1,"ok":{"a":"x,\\"]},{[","ops":["one","t,w]o"],"capabilities":{"one":{"rev":1,"max":[2,3]}},"pushes":[]}}';
  const pair = { note: "n", request: "{}", reply, pushes: ['{"v":1,"push":"x"}'], ws: false };
  expect(format([pair]).split("\n").filter((l) => l.startsWith("  ")).length).toBe(7);
  expect(parse(format([pair]))).toEqual([pair]);
});

test("the golden file has a reply for every op and an error of every code a request can cause", () => {
  const golden = readGolden().filter((g) => !g.conn);
  // One connection that never says hello, and one that does.
  expect(readGolden().filter((g) => g.conn).length).toBe(2);
  const okOps = new Set();
  const codes = new Set();
  for (const g of golden) {
    const req = parsed(g.request);
    // Only the WebSocket's ack has no reply.
    if (g.reply == null) {
      expect(g.ws && req.op).toBe("ack");
      continue;
    }
    const rep = parsed(g.reply);
    expect(rep).not.toBe(null);
    for (const p of g.pushes) {
      const push = parsed(p);
      expect(push.v).toBe(versionOf(req));
      expect(push.sub).toBe(rep.ok.sub);
      expect(push.id).toBe(undefined);
    }
    // A reply is in its request's version, and an error says whether to try again.
    expect(rep.v).toBe(versionOf(req));
    if (rep.ok) okOps.add(req.op);
    else { codes.add(rep.error.code); expect(rep.error.retry).toBe(RETRY[rep.error.code]); }
    // A reply carries its request's id, or null when the request had none it could give back.
    expect(rep.id).toBe(req && (typeof req.id === "string" || typeof req.id === "number") ? req.id : null);
    // The request check alone says which requests are refused before any op runs.
    // bad_token comes before any check: the connection's first message had no token.
    if (rep.error?.code === "bad_token") continue;
    const wire = req ? JSON.parse(toWireLine(g.request)) : null;
    const refused = !req ? { code: "bad_json" } : WS_OPS.includes(req.op) ? checkWs(wire) : check(wire);
    if (refused) expect(rep.error?.code).toBe(refused.code);
  }
  expect([...okOps].sort()).toEqual([...OPS, ...WS_OPS.filter((op) => op !== "ack")].sort());
  expect(golden.some((g) => g.ws && parsed(g.request).op === "ack")).toBe(true);
  expect(golden.some((g) => g.pushes.length > 0)).toBe(true);
  expect([...codes].sort()).toEqual(CODES.filter((c) => !NOT_IN_GOLDEN.includes(c)).sort());
});

test("no golden reply is over the reply limit, and none holds a path of this machine", () => {
  const text = readFileSync(GOLDEN, "utf8");
  for (const g of parse(text)) {
    for (const line of [g.reply, ...(g.pushes ?? [])]) if (line != null) expect(utf8Length(toWireLine(line)) + 1).toBeLessThanOrEqual(CAP);
  }
  expect(text.includes(TRANSCRIPT)).toBe(false);
  expect(text.includes(root)).toBe(false);
});

test("docs/protocol.md names every op, error code, agent and limit of the server", () => {
  for (const op of [...OPS, ...WS_OPS]) expect(DOC).toContain(`### \`${op}\``);
  for (const code of CODES) expect(DOC).toContain(`| \`${code}\` |`);
  for (const h of HARNESSES) expect(DOC).toContain(`\`${h}\``);
  const num = (n) => n.toLocaleString("en-US");
  // As a number of its own: 20 is not found in 20,000 or in a year.
  for (const n of [CAP, MAX_IDS, WAIT_MAX, WAIT_DEFAULT, MAX_MIN, MAX_ID, WS_MAX, DEADLINE_MAX, MAX_VERSIONS, CHECK_MAX, RULE_CHARS, SENDERS_MAX, FOLDERS_MAX, ARGS_MAX, TEXT_MAX, CHOICES_MAX]) expect(DOC).toMatch(new RegExp(`(?<![\\d,.])${num(n)}(?![\\d,]|\\.\\d)`));
  expect(DOC).toContain(`from 1 to ${CREDITS_MAX}. ${CREDITS} when not given`);
  expect(DOC).toContain(`"v": ${V}`);
  expect(DOC).toContain(`versions ${VERSIONS.join(" and ")}`);
  for (const kind of PUSH_KINDS) expect(DOC).toContain(`| \`${kind}\` |`);
  // Each code's row says whether to try again, as the server does.
  for (const code of CODES) expect(DOC).toMatch(new RegExp(`\\| \`${code}\` \\| \`${RETRY[code]}\` \\|`));
  expect(DOC).toContain("test/fixtures/protocol/v1.golden");
  // The ledger: its page sizes, the turns one request builds, its version, its filter's keys
  // and every kind of step row.
  expect(DOC).toContain(`from 1 to ${num(LEDGER_PAGE_MAX)}. ${num(LEDGER_PAGE)} when not given`);
  expect(DOC).toContain(`at most ${num(LEDGER_TURNS)} turns' rows in one request`);
  expect(DOC).toContain(`"ledger": ${LEDGER_V} }`);
  expect(LEDGER_LISTS).toBe(4);
  expect(DOC).toContain("over a quarter of the reply's limit");
  for (const k of [...LEDGER_FILTERS, ...Object.keys(ROW_LANES)]) expect(DOC).toContain(`\`${k}\``);
});

test("docs/protocol.md has a section for no op the server lacks", () => {
  const ops = [...DOC.matchAll(/^### `([a-z_.]+)`$/gm)].map((m) => m[1]);
  expect(ops.sort()).toEqual([...OPS, ...WS_OPS].sort());
});
