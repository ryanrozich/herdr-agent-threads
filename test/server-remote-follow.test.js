// bun test: following a session on another machine through the mod's session server (slice 2,
// phase 2). A pane on m1 whose server answers holds one follow there at a time (a long poll),
// in place of slice 1's remote.sh wait: a change it reports is read with turns since the pane's
// cursor, a new transcript in the folder is looked up (/clear), and a status or turn change
// Herdr reports for the terminal sends turns at once, without waiting for the follow to return.
// The server is test/server-fake.js (test/server-route.js), whose follow returns only when the test wakes it.
import { test, expect, afterEach } from "bun:test";
import { appendFileSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setup, fakeMachine, fixture, makeCx, unsliced, Threads, H } from "./render-harness.js";
import { fakeServers } from "./server-route.js";
import { slug } from "../mods/agent-threads/session.js";

setup();

const ID = "00000000-0000-4000-8000-000000000009";
const ID2 = "00000000-0000-4000-8000-00000000000b";
const CWD = "/w/shop";
const PID = 99999997;

let fakes = [];
afterEach(() => { for (const f of fakes) f.close(); fakes = []; });
function serve(on) {
  const fake = fakeServers();
  fakes.push(fake);
  H.rpcHook = fake.hook(on);
  return fake;
}
function claudeOn(m, src, id = ID) {
  const dir = join(m.root, ".claude/projects", slug(CWD));
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  const file = join(dir, `${id}.jsonl`);
  copyFileSync(src, file);
  writeFileSync(join(m.root, ".claude/sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: id, cwd: CWD }));
  return file;
}
async function paneOn(address) {
  H.state = {
    terminals: [{ address, status: "idle", name: "claude" }],
    panes: [{ pane: "a0", tab: "A", terminal: address, program: { key: "claude", name: "Claude Code" } }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: address, debug: true }, shared: {},
  };
  H.hcBy = { [address]: JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: PID, cwd: CWD }, cwd: CWD }) };
  const v = unsliced(new Threads());
  v.waitMs = 20000;
  const cx = makeCx();
  v.init(H.state.props, cx);
  await quiet(v);
  return { v, cx };
}
async function waitFor(f, n = 400) {
  for (let i = 0; i < n; i++) { if (f()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return false;
}
const quiet = (v) => waitFor(() => !v.resolving && v.res?.kind !== "resolving" && v.prefsLoaded && (!v.current() || (v.current().loaded && !v.reading)), 1200);
const execsOn = (on = "m1") => H.log.filter((e) => e[0] === "exec-on" && e[1] === on);
const rpcs = (on = "m1") => execsOn(on).filter((e) => String(e[3]).endsWith("/core/rpc.sh")).map((e) => JSON.parse(e[4]));
const waits = () => execsOn().filter((e) => String(e[3]).endsWith("/core/remote.sh") && e[4] === "wait");
// The turns of another fixture, with uuids of their own, to append to a transcript.
function moreLines(n) {
  return readFileSync(fixture("--only", String(n)), "utf8").split("\n").filter(Boolean).map((l) => l.replaceAll("00000000-0000-4000-9000-0000000000", "00000000-0000-4000-9000-0000000001"));
}

test("a turn written on m1 shows after one follow returns, with no remote.sh wait and no folder watched here", async () => {
  const m = fakeMachine("m1");
  const file = claudeOn(m, fixture("--only", "1"));
  const fake = serve("m1");
  const { v } = await paneOn("m1/t4");
  const before = v.current()?.turns.length ?? 0;
  expect(v.current()?.srv).toBe(true);
  expect(await waitFor(() => fake.held === 1)).toBe(true);
  const follows = rpcs().filter((r) => r.op === "follow");
  expect(follows.length).toBe(1);
  expect(follows[0].cursor).toEqual(v.current().cursor);
  expect(follows[0].file).toBe(file);
  appendFileSync(file, `${moreLines(1).join("\n")}\n`);
  expect(fake.wake("change")).toBe(1);
  expect(await waitFor(() => (v.current()?.turns.length ?? 0) > before && !v.reading)).toBe(true);
  expect(v.current()?.turns.length).toBe(before + 1);
  expect(waits()).toEqual([]);
  expect(v.watched ?? null).toBe(null);
  // The read after it asked for the turns since the cursor it had.
  const since = rpcs().filter((r) => r.op === "turns" && r.since);
  expect(since.length).toBeGreaterThan(0);
}, 60000);

test("a status change in Herdr sends turns at once, while the follow is still out", async () => {
  const m = fakeMachine("m1");
  const file = claudeOn(m, fixture("--only", "1"));
  const fake = serve("m1");
  const { v, cx } = await paneOn("m1/t4");
  expect(await waitFor(() => fake.held === 1)).toBe(true);
  appendFileSync(file, `${moreLines(1).join("\n")}\n`);
  const at = rpcs().length;
  const before = v.current().turns.length;
  // A lookup is out already, so the change's own lookup waits for it and reads nothing: only
  // the poll's turns can read the new turn.
  v.resolving = true;
  // The first poll only takes note of the terminal's turn and status; the next sees the change.
  v.poll(cx);
  H.state.terminals[0].status = "working";
  v.poll(cx);
  expect(await waitFor(() => rpcs().slice(at).some((r) => r.op === "turns"))).toBe(true);
  expect(rpcs().slice(at).find((r) => r.op === "turns")?.since).toEqual(rpcs().find((r) => r.op === "follow")?.cursor);
  expect(fake.held).toBe(1);
  expect(await waitFor(() => v.current().turns.length === before + 1)).toBe(true);
  // The follow is still out: nothing woke it.
  expect(fake.held).toBe(1);
  expect(rpcs().filter((r) => r.op === "follow").length).toBe(1);
  v.resolving = false;
}, 60000);

test("a new transcript in the folder and its session record move the pane to it (/clear)", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, fixture("--only", "2"));
  const fake = serve("m1");
  const { v } = await paneOn("m1/t4");
  expect(await waitFor(() => fake.held === 1)).toBe(true);
  const next = claudeOn(m, fixture("--clear", "--only", "1"), ID2);
  expect(fake.wake("new", [next])).toBe(1);
  expect(await waitFor(() => v.current()?.file === next && v.current()?.loaded && !v.reading)).toBe(true);
  expect(v.current()?.srv).toBe(true);
  expect(rpcs().some((r) => r.op === "turns" && r.file === next)).toBe(true);
  expect(waits()).toEqual([]);
}, 60000);

test("a follow that reports the transcript missing reads it again", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, fixture("--only", "2"));
  const fake = serve("m1");
  const { v } = await paneOn("m1/t4");
  expect(await waitFor(() => fake.held === 1)).toBe(true);
  const at = rpcs().filter((r) => r.op === "turns").length;
  fake.wake("missing");
  expect(await waitFor(() => rpcs().filter((r) => r.op === "turns").length > at)).toBe(true);
  expect(v.current()?.srv).toBe(true);
}, 60000);
