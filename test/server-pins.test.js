// bun test: the op pins (docs/protocol.md, server/pins.js): a session's pins as the panes save
// them in pins.json, with a version that names the list. Everything here is made up.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { MOD } from "../mods/agent-threads/name.js";
import { harnessOfFile, idOfFile } from "../mods/agent-threads/harness.js";
import { PIN_LIMIT, pinsText } from "../mods/agent-threads/pins.js";
import { sessionKeyOn } from "../mods/agent-threads/remote.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { appHomeOf, pinsFile, pinsKey } from "../mods/agent-threads/server/pins.js";
import { CAP, capabilities, check } from "../mods/agent-threads/server/protocol.js";
import { daemonEnv, modDir, rpcRun, serve, stopDaemons } from "./server-harness.js";

setDefaultTimeout(60000);

const dir = mkdtempSync(join(tmpdir(), "threads-srv-pins-"));
const servers = [];
afterAll(() => { for (const s of servers) s.close(); rmSync(dir, { recursive: true, force: true }); });
let made = 0;
// A server with a Herdr folder of its own, whose pins file is as text says (none for null).
function machine(text) {
  const appHome = join(dir, `herdr-${++made}`);
  mkdirSync(join(appHome, "data/agent-threads"), { recursive: true });
  const put = (t) => writeFileSync(pinsFile(appHome), t);
  if (text != null) put(text);
  const server = createServer({ appHome });
  servers.push(server);
  return { appHome, put, ask: async (req) => JSON.parse(await server.handle(JSON.stringify({ id: "p", v: 2, op: "pins", ...req }))) };
}
const file = "/w/projects/acme-web/00000000-0000-4000-8000-000000000042.jsonl";
const session = { file, harness: "claude" };
const pin = (n) => ({ id: `179352435${n}|abc${n}|1`, n, text: `Question ${n}`, at: 1793524500000 + n, seen: { len: 10 * n, fu: 0 }, anchor: ["md", "0.2"] });
const store = (sessions) => pinsText({ version: 1, sessions: Object.fromEntries(Object.entries(sessions).map(([k, pins]) => [k, { at: Date.now(), pins }])) });
const KEY = "claude:00000000-0000-4000-8000-000000000042";

test("a session's 3 pins are read with a version, and a change to them gives another", async () => {
  const three = [pin(1), pin(2), pin(3)];
  const M = machine(store({ [KEY]: three, "claude:other": [pin(4)] }));
  const r = (await M.ask(session)).ok;
  expect(r.pins).toEqual(three);
  expect(r.version).toMatch(/^[0-9a-f]{16}$/);
  // Another session's save, or the same pins written again, is no change to these.
  M.put(store({ "claude:other": [pin(5)], [KEY]: three }));
  expect((await M.ask(session)).ok).toEqual(r);
  M.put(store({ [KEY]: three.slice(1) }));
  const less = (await M.ask(session)).ok;
  expect(less.pins).toEqual(three.slice(1));
  const versions = new Set([r.version, less.version]);
  for (const other of [[pin(2), pin(1), pin(3)], [{ ...pin(1), text: "Other" }, pin(2), pin(3)], [pin(1), pin(2), { ...pin(3), seen: { len: 30, fu: 1 } }], [pin(1), pin(2), { ...pin(3), anchor: ["head"] }]]) {
    M.put(store({ [KEY]: other }));
    versions.add((await M.ask(session)).ok.version);
  }
  expect(versions.size).toBe(6);
});

test("a session on another machine has pins of its own", async () => {
  const M = machine(store({ [KEY]: [pin(1)], [`mini|${KEY}`]: [pin(2)] }));
  expect((await M.ask(session)).ok.pins).toEqual([pin(1)]);
  expect((await M.ask({ ...session, on: "mini" })).ok.pins).toEqual([pin(2)]);
  expect((await M.ask({ ...session, on: "other" })).ok.pins).toEqual([]);
});

test("a session with no pins, a machine with no pins file and one with no Herdr folder answer an empty list", async () => {
  const none = (await machine(store({ "claude:other": [pin(1)] })).ask(session)).ok;
  expect(none.pins).toEqual([]);
  expect((await machine(null).ask(session)).ok).toEqual(none);
  // A file where Herdr's folder would be holds no pins either.
  const odd = createServer({ appHome: join(modDir, "main.js") });
  servers.push(odd);
  expect(JSON.parse(await odd.handle(JSON.stringify({ id: "p", v: 1, op: "pins", ...session }))).ok).toEqual(none);
  const bare = createServer();
  servers.push(bare);
  expect(JSON.parse(await bare.handle(JSON.stringify({ id: "p", v: 1, op: "pins", ...session }))).ok).toEqual(none);
});

test("a pins file that does not parse is an error, not an empty list", async () => {
  const M = machine('{ "version": 1, "sessions": {');
  expect((await M.ask(session)).error).toMatchObject({ code: "read_failed", message: "pins.json is not valid JSON", retry: "later" });
  // So is one that is there and cannot be read, with no path in what it says.
  const away = machine(null);
  mkdirSync(pinsFile(away.appHome));
  expect((await away.ask(session)).error).toMatchObject({ code: "read_failed", message: "pins.json cannot be read (EISDIR)", retry: "later" });
  M.put(store({ [KEY]: [{ ...pin(1), more: "x".repeat(CAP) }] }));
  expect((await M.ask(session)).error).toMatchObject({ code: "read_failed", message: "the session's pins are over the reply limit" });
  M.put("[]\n");
  expect((await M.ask(session)).error.code).toBe("read_failed");
});

test("the server finds the key and the file that the pane saves under, for every agent", () => {
  const files = {
    claude: file,
    codex: "/h/.codex/sessions/2026/11/01/rollout-2026-11-01T09-00-00-00000000-0000-4000-8000-000000000043.jsonl",
    pi: "/h/.pi/agent/sessions/--w--/2026-11-01T09-00-00-000Z_00000000-0000-4000-8000-000000000044.jsonl",
    cursor: "/h/.cursor/projects/w/agent-transcripts/00000000-0000-4000-8000-000000000045/00000000-0000-4000-8000-000000000045.jsonl",
    antigravity: "/h/.gemini/brain/00000000-0000-4000-8000-000000000046/.system_generated/logs/transcript_full.jsonl",
    opencode: "/h/opencode.db#ses_47",
  };
  for (const [harness, f] of Object.entries(files)) {
    expect(harnessOfFile(f)).toBe(harness);
    const [db, oid] = f.split("#");
    const req = harness === "opencode" ? { file: f, harness, db, oid } : { file: f, harness };
    for (const on of [null, "mini"]) expect(pinsKey({ ...req, on })).toBe(sessionKeyOn(on, harnessOfFile(f), idOfFile(f)));
  }
  // settings.js needs Herdr to be loaded, so its two paths are read as text.
  const settings = readFileSync(join(modDir, "settings.js"), "utf8");
  expect(settings).toContain("export function settingsDir(appHome) { return `${appHome}/data/${MOD}`; }");
  expect(settings).toContain("export function pinsPath(appHome) { return `${settingsDir(appHome)}/pins.json`; }");
  expect(pinsFile("/h/app")).toBe(`/h/app/data/${MOD}/pins.json`);
  expect(appHomeOf({ HOME: "/h" })).toBe("/h/.config/herdr-app");
  expect(appHomeOf({ HOME: "/h", HERDR_APP_HOME: "/x" })).toBe("/x");
  expect(appHomeOf({})).toBe(null);
});

test("the server a client starts reads the pins of the person's own Herdr folder", async () => {
  const M = machine(store({ [KEY]: [pin(1)] }));
  const S = serve({ HERDR_APP_HOME: M.appHome });
  try { expect((await S.ask({ op: "pins", ...session })).ok.pins).toEqual([pin(1)]); } finally { S.close(); }
  expect(readFileSync(pinsFile(M.appHome), "utf8")).toContain(KEY);
});

test("the daemon reads them from the Herdr folder of its home", async () => {
  const home = mkdtempSync(join(tmpdir(), "threads-pins-"));
  const env = { ...daemonEnv(home, 20000) };
  delete env.HERDR_APP_HOME;
  const to = pinsFile(appHomeOf(env));
  mkdirSync(dirname(to), { recursive: true });
  writeFileSync(to, store({ [KEY]: [pin(1)] }));
  try { expect((await rpcRun(env, { op: "pins", ...session })).reply.ok.pins).toEqual([pin(1)]); } finally { await stopDaemons([home]); rmSync(home, { recursive: true, force: true }); }
});

test("hello lists the op, and on must name a machine", () => {
  expect(capabilities().pins).toEqual({ rev: 1, limit: PIN_LIMIT });
  const why = (x) => check({ id: 1, v: 2, op: "pins", ...session, ...x })?.message ?? null;
  expect(why({})).toBe(null);
  expect(why({ on: "mini" })).toBe(null);
  expect(why({ on: null })).toBe(null);
  for (const on of ["", 4, "x".repeat(257)]) expect(why({ on })).toContain("on must be");
  expect(why({ onn: "mini" })).toContain("unknown field");
});
