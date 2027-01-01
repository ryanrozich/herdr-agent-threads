// bun test: the op pins.save (docs/protocol.md, server/pins.js): a client changes a session's
// pins at the version it read them at, a change made on a stale version is refused with nothing
// lost, and no file but pins.json changes. Everything here is made up.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PIN_LIMIT, parsePins, partOf, pinsText } from "../mods/agent-threads/pins.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { pinsFile, writePins } from "../mods/agent-threads/server/pins.js";
import { PINS_BYTES, PIN_DEPTH, capabilities, check } from "../mods/agent-threads/server/protocol.js";
import { serve } from "./server-harness.js";

setDefaultTimeout(60000);

const dir = mkdtempSync(join(tmpdir(), "threads-srv-pins-save-"));
const servers = [];
afterAll(() => { for (const s of servers) s.close(); rmSync(dir, { recursive: true, force: true }); });
let made = 0;
const file = "/w/projects/acme-web/00000000-0000-4000-8000-000000000042.jsonl";
const session = { file, harness: "claude" };
const KEY = "claude:00000000-0000-4000-8000-000000000042";
const pin = (n) => ({ id: `179352435${n}|abc${n}|1`, n, text: `Question ${n}`, at: 1793524500000 + n, seen: { len: 10 * n, fu: 0 }, anchor: ["md", "0.2"] });
const store = (sessions) => pinsText({ version: 1, sessions: Object.fromEntries(Object.entries(sessions).map(([k, pins]) => [k, { at: Date.now() - 1000, pins }])) });
function machine(text, opts = {}) {
  const appHome = join(dir, `herdr-${++made}`);
  mkdirSync(join(appHome, "data/agent-threads"), { recursive: true });
  if (text != null) writeFileSync(pinsFile(appHome), text);
  const server = createServer({ appHome, ...opts });
  servers.push(server);
  const ask = async (op, req = {}) => JSON.parse(await server.handle(JSON.stringify({ id: "p", v: 2, op, ...session, ...req })));
  return { appHome, ask, server, read: () => parsePins(readFileSync(pinsFile(appHome), "utf8")).store.sessions };
}
// Every file under a folder with what it holds.
const files = (root) => Object.fromEntries(readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory()).map((e) => [join(e.parentPath, e.name).slice(root.length + 1), readFileSync(join(e.parentPath, e.name), "utf8")]));

test("of two clients that read one version, the second to save is refused, told the version there is, and no pin is lost", async () => {
  const M = machine(store({ [KEY]: [pin(1)], "claude:other": [pin(9)] }));
  const [a, b] = [(await M.ask("pins")).ok, (await M.ask("pins")).ok];
  expect(a.version).toBe(b.version);
  const first = await M.ask("pins.save", { version: a.version, pins: [...a.pins, pin(2)] });
  expect(first.ok.pins).toEqual([pin(1), pin(2)]);
  const second = await M.ask("pins.save", { version: b.version, pins: [...b.pins, pin(3)] });
  expect(second.error).toMatchObject({ code: "conflict", retry: "restart", version: first.ok.version });
  expect(M.read()[KEY].pins).toEqual([pin(1), pin(2)]);
  // It reads again, puts its pin in and saves at that version.
  const now = (await M.ask("pins")).ok;
  expect(now).toEqual(first.ok);
  expect((await M.ask("pins.save", { version: now.version, pins: [...now.pins, pin(3)] })).ok.pins).toEqual([pin(1), pin(2), pin(3)]);
  expect(M.read()["claude:other"].pins).toEqual([pin(9)]);
});

test("of two saves sent at once at one version, one is taken and one is refused", async () => {
  const M = machine(null);
  const { version } = (await M.ask("pins")).ok;
  const both = await Promise.all([pin(1), pin(2)].map((p) => M.ask("pins.save", { version, pins: [p] })));
  expect(both.filter((r) => r.ok).length).toBe(1);
  expect(both.find((r) => r.error).error.version).toBe(both.find((r) => r.ok).ok.version);
  expect(M.read()[KEY].pins).toEqual(both.find((r) => r.ok).ok.pins);
});

test("a pin made while only a session's end was loaded has no number yet, and goes back as it was read", async () => {
  const M = machine(store({ [KEY]: [{ ...pin(1), n: null }, pin(2)] }));
  const { version, pins } = (await M.ask("pins")).ok;
  expect(pins[0].n).toBe(null);
  const r = await M.ask("pins.save", { version, pins: [...pins, pin(3)] });
  expect(r.error).toBeUndefined();
  expect(M.read()[KEY].pins).toEqual([{ ...pin(1), n: null }, pin(2), pin(3)]);
});

test("a pane's save between a client's read and its save is not written over", async () => {
  const M = machine(store({ [KEY]: [pin(1)] }));
  const { version } = (await M.ask("pins")).ok;
  writeFileSync(pinsFile(M.appHome), store({ [KEY]: [pin(1), pin(4)] }));
  expect((await M.ask("pins.save", { version, pins: [] })).error.code).toBe("conflict");
  expect(M.read()[KEY].pins).toEqual([pin(1), pin(4)]);
  // One in the moment between the server's own read and its write is seen too.
  const before = readFileSync(pinsFile(M.appHome), "utf8");
  const pane = store({ [KEY]: [pin(5)] });
  writeFileSync(pinsFile(M.appHome), pane);
  expect(writePins(M.appHome, "lost", before)).toBe(false);
  expect(files(M.appHome)).toEqual({ "data/agent-threads/pins.json": pane });
});

test("saving a pin changes pins.json and no other file", async () => {
  const home = join(dir, "home");
  const appHome = join(home, ".config/herdr-app");
  mkdirSync(join(appHome, "data/agent-threads"), { recursive: true });
  const projects = join(home, "projects");
  mkdirSync(projects);
  const own = join(projects, "s.jsonl");
  writeFileSync(own, `${JSON.stringify({ type: "user", uuid: "00000000-0000-4000-9000-000000000001", timestamp: "2026-11-01T09:10:00.000Z", message: { role: "user", content: "Hello" } })}\n`);
  writeFileSync(join(appHome, "data/agent-threads/settings.json"), "{}\n");
  writeFileSync(pinsFile(appHome), store({ "claude:s": [pin(1)] }));
  const env = { HOME: home, HERDR_APP_HOME: "" };
  const S = serve(env);
  try {
    const at = { file: own, harness: "claude" };
    expect((await S.ask({ op: "open", ...at })).ok.count).toBe(1);
    const before = files(home);
    const { version, pins } = (await S.ask({ op: "pins", ...at })).ok;
    expect((await S.ask({ op: "pins.save", ...at, version, pins: [...pins, pin(2)] })).ok.pins).toEqual([pin(1), pin(2)]);
    const after = files(home);
    expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
    expect(Object.keys(after).filter((f) => after[f] !== before[f])).toEqual([".config/herdr-app/data/agent-threads/pins.json"]);
  } finally { S.close(); }
});

test("a session's last pin taken off takes the session out, and the first save makes the file", async () => {
  const M = machine(null);
  const none = (await M.ask("pins")).ok;
  const one = (await M.ask("pins.save", { version: none.version, pins: [pin(1)] })).ok;
  expect(M.read()).toMatchObject({ [KEY]: { pins: [pin(1)] } });
  expect(statSync(pinsFile(M.appHome)).mode & 0o777).toBe(0o600);
  expect((await M.ask("pins.save", { version: one.version, pins: [] })).ok).toEqual(none);
  expect(M.read()).toEqual({});
});

test("a field a pin has that the server does not know is kept, and a list that is the same is not written again", async () => {
  const odd = { ...pin(1), colour: "teal" };
  const M = machine(store({ [KEY]: [odd] }));
  const { version, pins } = (await M.ask("pins")).ok;
  const was = statSync(pinsFile(M.appHome)).mtimeMs;
  expect((await M.ask("pins.save", { version, pins })).ok).toEqual({ version, pins });
  expect(statSync(pinsFile(M.appHome)).mtimeMs).toBe(was);
  await M.ask("pins.save", { version, pins: [...pins, pin(2)] });
  expect(M.read()[KEY].pins).toEqual([odd, pin(2)]);
});

test("a pin saved by a pane comes back as it was, at every place a pane can give it", async () => {
  const places = [partOf("0:7", "0:7"), partOf("md:0:7:0.2", "0:7"), partOf("im:0:7", "0:7")];
  expect(places).toEqual([["head"], ["md", "0.2"], ["im", null]]);
  const pins = places.map((anchor, i) => ({ ...pin(i + 1), anchor }));
  const M = machine(store({ [KEY]: pins }));
  const got = (await M.ask("pins")).ok;
  expect((await M.ask("pins.save", { version: got.version, pins: [...got.pins, pin(4)] })).ok.pins).toEqual([...pins, pin(4)]);
});

test("the pins of a session on another machine are saved under that machine's name", async () => {
  const M = machine(store({ [KEY]: [pin(1)], [`mini|${KEY}`]: [pin(2)] }));
  const { version } = (await M.ask("pins", { on: "mini" })).ok;
  await M.ask("pins.save", { on: "mini", version, pins: [pin(3)] });
  expect(M.read()).toMatchObject({ [KEY]: { pins: [pin(1)] }, [`mini|${KEY}`]: { pins: [pin(3)] } });
});

test("a save lets go of sessions with no change for 90 days, and keeps the rest", async () => {
  const day = 86400000;
  const at = (days) => Date.now() - days * day;
  const M = machine(JSON.stringify({ version: 1, sessions: { "claude:old": { at: at(91), pins: [pin(1)] }, "claude:late": { at: at(89), pins: [pin(2)] } } }));
  const { version } = (await M.ask("pins")).ok;
  await M.ask("pins.save", { version, pins: [pin(3)] });
  expect(Object.keys(M.read()).sort()).toEqual([KEY, "claude:late"].sort());
});

test("a linked pins file stays a link and keeps its mode", async () => {
  const M = machine(null);
  const real = join(dir, "dotfiles-pins.json");
  writeFileSync(real, store({ [KEY]: [pin(1)] }));
  chmodSync(real, 0o664);
  symlinkSync(real, pinsFile(M.appHome));
  const { version } = (await M.ask("pins")).ok;
  expect((await M.ask("pins.save", { version, pins: [pin(2)] })).ok.pins).toEqual([pin(2)]);
  expect(lstatSync(pinsFile(M.appHome)).isSymbolicLink()).toBe(true);
  expect(statSync(real).mode & 0o777).toBe(0o664);
  expect(M.read()[KEY].pins).toEqual([pin(2)]);
});

test("a link to a pins file that is not there is left as it is, and the save says so", async () => {
  const M = machine(null);
  symlinkSync(join(dir, "not-mounted/pins.json"), pinsFile(M.appHome));
  const { version } = (await M.ask("pins")).ok;
  expect((await M.ask("pins.save", { version, pins: [pin(1)] })).error).toMatchObject({ code: "read_failed", message: "pins.json cannot be saved (ENOENT)" });
  expect(lstatSync(pinsFile(M.appHome)).isSymbolicLink()).toBe(true);
  expect(readdirSync(join(M.appHome, "data/agent-threads"))).toEqual(["pins.json"]);
});

test("the session just saved stays in a full file, also when the clock was set back", async () => {
  const later = Date.now() + 3600000;
  const M = machine(JSON.stringify({ version: 1, sessions: Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`claude:s${i}`, { at: later + i, pins: [pin(1)] }])) }));
  const { version } = (await M.ask("pins")).ok;
  const saved = (await M.ask("pins.save", { version, pins: [pin(2)] })).ok;
  expect((await M.ask("pins")).ok).toEqual(saved);
  const kept = Object.keys(M.read());
  expect([kept.length, kept.includes(KEY), kept.includes("claude:s0")]).toEqual([200, true, false]);
});

// As text: a field this deep is more than JSON.stringify takes, and so was the server's end.
test("a pin with a field nested too deep is refused, and the server goes on", async () => {
  const M = machine(null);
  const save = async (deep) => JSON.parse(await M.server.handle(JSON.stringify({ id: 1, v: 2, op: "pins.save", ...session, version: "v", pins: [{ ...pin(1), more: 0 }] }).replace('"more":0', `"more":${"[".repeat(deep)}${"]".repeat(deep)}`)));
  expect((await save(PIN_DEPTH - 1)).error.code).toBe("conflict");
  for (const deep of [PIN_DEPTH, 8000, 30000]) expect((await save(deep)).error).toMatchObject({ code: "bad_request", message: `pins[0] must be at most ${PIN_DEPTH} levels deep` });
  expect((await M.ask("pins")).ok.pins).toEqual([]);
});

test("a request whose check throws is answered, and the server goes on", async () => {
  const M = machine(null);
  const odd = { id: "odd", v: 2, op: "pins", harness: "claude", get file() { throw new Error("no file to read"); } };
  const r = JSON.parse(await M.server.handle(odd));
  expect([r.id, r.error.code, r.error.retry]).toEqual(["odd", "bad_request", "no"]);
  expect(r.error.message).toContain("no file to read");
  expect((await M.ask("pins")).ok.pins).toEqual([]);
});

test("a pins file that does not parse is left alone, and a machine with no Herdr folder gets none", async () => {
  const torn = '{ "version": 1, "sessions": {';
  const M = machine(torn);
  expect((await M.ask("pins.save", { version: "0", pins: [] })).error.code).toBe("read_failed");
  expect(files(M.appHome)).toEqual({ "data/agent-threads/pins.json": torn });
  const D = machine(null);
  mkdirSync(pinsFile(D.appHome));
  expect((await D.ask("pins.save", { version: "0", pins: [] })).error).toMatchObject({ code: "read_failed", message: "pins.json cannot be saved (EISDIR)" });
  const away = join(dir, "no-herdr-here");
  const S = machine(null, { appHome: away });
  const { version } = (await S.ask("pins")).ok;
  expect((await S.ask("pins.save", { version, pins: [pin(1)] })).error).toMatchObject({ code: "bad_request", retry: "no" });
  expect(existsSync(away)).toBe(false);
});

test("hello lists the op, and a list the pane could not hold is refused by the field", () => {
  expect(capabilities()["pins.save"]).toEqual({ rev: 1, limit: PIN_LIMIT, max_bytes: PINS_BYTES });
  const why = (pins, x = {}) => check({ id: 1, v: 2, op: "pins.save", ...session, version: "v", pins, ...x })?.message ?? null;
  expect(why([])).toBe(null);
  expect(why([pin(1), { ...pin(2), anchor: null }, { ...pin(3), anchor: undefined }], { on: "mini" })).toBe(null);
  expect(why(undefined)).toContain("pins must be a list");
  expect(why([], { version: "" })).toContain("version");
  expect(why([], { on: "" })).toContain("on must be");
  expect(why([{ ...pin(1), id: "x".repeat(257) }])).toContain("pins[0].id");
  for (const anchor of [[], ["md", "0.2", "1"], [1], ["md", 2]]) expect(why([{ ...pin(1), anchor }])).toContain("pins[0].anchor");
  expect(why(Array.from({ length: PIN_LIMIT + 1 }, (_, i) => pin(i + 1)))).toContain(`at most ${PIN_LIMIT}`);
  expect(why([pin(1), pin(1)])).toContain("twice");
  for (const [k, v] of [["id", ""], ["n", 0], ["n", undefined], ["text", "x".repeat(81)], ["at", "now"], ["seen", { len: 1 }], ["anchor", "md"]]) expect(why([{ ...pin(1), [k]: v }])).toContain(`pins[0].${k}`);
  expect(why([{ ...pin(1), more: "x".repeat(PINS_BYTES) }])).toContain("bytes");
});
