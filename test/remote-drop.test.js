// bun test: a pane with turns on screen, on a session of machine m1, when m1 drops off part way
// through a look or a read, or gives no answer for a long while. The turns stay, under the banner
// that says m1 can't be reached and that Threads keeps looking (test/server-remote-lost.test.js
// has the banner's words), and it goes by itself once m1 answers. A pane with nothing read has
// the card. A machine that refuses the reader's scripts is not one out of reach.
import { test, expect, afterEach } from "bun:test";
import { copyFileSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setup, fakeMachine, fixture, makeCx, unsliced, Threads, H } from "./render-harness.js";
import { fakeServers } from "./server-route.js";
import { slug } from "../mods/agent-threads/session.js";
import { BOOT, UNBOOT } from "../mods/agent-threads/remote.js";
import { SH } from "./dash.js";

setup();

const ID = "00000000-0000-4000-8000-000000000029";
const CWD = "/w/shop";
const PID = 99999995;
const GONE = "hc exec: machine m1 is not connected";

let views = [];
let fakes = [];
afterEach(() => {
  for (const v of views) { try { v.close(); } catch { /* closed already */ } }
  for (const f of fakes) f.close();
  views = [];
  fakes = [];
});
function serve() {
  const fake = fakeServers();
  fakes.push(fake);
  H.rpcHook = fake.hook("m1");
}
// Machine m1 with one Claude Code session. m.drops(call): whether m1 is gone for this call, given
// as [cmd, ...args]: Herdr then rejects the call, and m1 answers the ones around it.
function machine() {
  const m = fakeMachine("m1");
  const dir = join(m.root, ".claude/projects", slug(CWD));
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  copyFileSync(fixture("--only", "3"), join(dir, `${ID}.jsonl`));
  writeFileSync(join(m.root, ".claude/sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: ID, cwd: CWD }));
  m.drops = () => false;
  // Read for each call as it starts (render-harness.js machineEnv), after the call is logged.
  Object.defineProperty(m, "path", { get() { if (m.drops(H.log.findLast((e) => e[0] === "exec-on").slice(2))) throw new Error(GONE); return m.bin ?? null; } });
  return m;
}
const isBoot = (c) => c[1] === "-c" && (c[2] === BOOT || (c[2] === UNBOOT && c[4] === BOOT));
const isRead = (c) => String(c[1]).endsWith("/core/extract.sh");
async function waitFor(f, n = 400) {
  for (let i = 0; i < n; i++) { if (f()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return false;
}
async function paneOn(address = "m1/t4") {
  H.state = {
    terminals: [{ address, status: "idle", name: "claude" }],
    panes: [{ pane: "a0", tab: "A", terminal: address, program: { key: "claude", name: "Claude Code" } }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: address, debug: true }, shared: {},
  };
  H.hcBy = { [address]: JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: PID, cwd: CWD }, cwd: CWD }) };
  const v = unsliced(new Threads());
  views.push(v);
  v.waitMs = 300;
  const cx = makeCx();
  v.init(H.state.props, cx);
  await waitFor(() => !v.resolving && v.res?.kind !== "resolving" && (!v.current() || (v.current().loaded && !v.reading)));
  return { v, cx };
}
const texts = (v, cx) => { H.rec = []; v.render(cx); const c = H.rec; H.rec = null; return c.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]); };
const said = (v, cx) => texts(v, cx).filter((x) => /can't be reached|would not take|Could not read|stopped before/.test(x));

test("m1 drops off while the reader's scripts are copied to it again: the turns stay under the banner, and it goes once m1 answers", async () => {
  const m = machine();
  const { v, cx } = await paneOn();
  const n = v.current().turns.length;
  expect(n).toBeGreaterThan(0);
  // The scripts are gone there, so the next look copies them, and m1 drops off at the copy.
  renameSync(join(m.root, ".cache/agent-threads"), join(m.root, ".cache/moved"));
  m.drops = isBoot;
  v.resolve(cx);
  await waitFor(() => !v.resolving);
  v.resolve(cx);
  await waitFor(() => !v.resolving && !v.reading && (v.lost || v.res.kind === "remote"));
  expect(v.res.kind).toBe("found");
  expect(v.current()?.turns.length).toBe(n);
  expect(said(v, cx)).toEqual(["m1 can't be reached"]);
  m.drops = () => false;
  v.resolve(cx);
  await waitFor(() => !v.resolving && !v.reading && !v.lostNow());
  expect(v.bannerTitles()).toEqual([]);
  expect(v.current()?.turns.length).toBe(n);
}, 60000);

test("m1 drops off while the scripts are copied for a pane with nothing read: the card says it can't be reached, with Herdr's own reason", async () => {
  const m = machine();
  m.drops = isBoot;
  const { v, cx } = await paneOn();
  expect(v.res).toEqual({ kind: "remote", on: "m1", unreachable: true, why: GONE, tries: 3 });
  expect(said(v, cx)).toEqual(["m1 can't be reached"]);
}, 60000);

test("a machine that refuses the scripts still says it would not take them", async () => {
  const m = machine();
  // A file where the scripts' folder goes: the copy ends with exit 3.
  writeFileSync(join(m.root, ".cache"), "");
  const { v, cx } = await paneOn();
  expect(v.res).toEqual({ kind: "remote", on: "m1", unwritable: true });
  expect(said(v, cx)).toEqual(["m1 would not take the reader's scripts"]);
}, 60000);

test("a link that carries m1's hello and drops every read: the turns stay, the banner says m1 can't be reached, and the read is made again by itself", async () => {
  const m = machine();
  const { v, cx } = await paneOn();
  const n = v.current().turns.length;
  m.drops = isRead;
  v.read(cx);
  await waitFor(() => !v.reading);
  expect(v.current()?.turns.length).toBe(n);
  expect(said(v, cx)).toEqual(["m1 can't be reached"]);
  m.drops = () => false;
  v.current().lost.at = Date.now() - 5000;
  cx.everies.find((t) => t.ms === 5000).fn(cx);
  await waitFor(() => !v.reading && !v.current().error);
  expect(v.bannerTitles()).toEqual([]);
  expect(v.current().turns.length).toBe(n);
}, 60000);

test("m1 drops one read and is back half a second later: the read goes on, with no banner", async () => {
  const m = machine();
  const { v, cx } = await paneOn();
  const n = v.current().turns.length;
  let gone = false;
  m.drops = (c) => { gone ||= isRead(c); return gone; };
  cx.sleepHook = (ms) => { if (ms === 500) m.drops = () => false; return new Promise((r) => setTimeout(r, 0)); };
  v.read(cx);
  await waitFor(() => !v.reading);
  expect(gone).toBe(true);
  expect(v.current().error ?? null).toBe(null);
  expect(v.bannerTitles()).toEqual([]);
  expect(v.current().turns.length).toBe(n);
}, 60000);

test("m1 takes many seconds to answer its hello: the read waits for it, and the pane never says the read stopped", async () => {
  const m = machine();
  serve();
  const { v, cx } = await paneOn();
  const n = v.current().turns.length;
  delete H.machines.m1;
  // The follow that was out: an answer to it would say that m1 is there.
  await waitFor(() => fakes.at(-1).held === 0);
  v.read(cx);
  await waitFor(() => !v.reading && v.current().lost);
  // Reachable again, with every call there held open until let go.
  // The window has to ask it for its hello (it asks again after ten minutes): a follow or a read
  // that could not run leaves what it knew of the machine as it was.
  globalThis.__agentThreadsWindow.machines.delete("m1");
  const bin = join(fakeMachine("tools").root, "bin");
  const go = join(bin, "go");
  mkdirSync(bin);
  writeFileSync(join(bin, "sh"), `#!/bin/sh\nPATH='${process.env.PATH}'; export PATH\nwhile [ ! -e '${go}' ]; do sleep 0.05; done\nexec ${SH} "$@"\n`, { mode: 0o755 });
  m.bin = bin;
  H.machines.m1 = m;
  v.read(cx);
  const second = cx.everies.find((t) => t.ms === 1000).fn;
  // The 1 s timer, 20 s after the call went out, three times over.
  for (let i = 0; i < 3; i++) {
    await new Promise((r) => setTimeout(r, 100));
    v.readBeat = Date.now() - 20000;
    v.lastTick = Date.now() - 1000;
    second(cx);
  }
  expect(v.current().error).not.toBe("The read stopped before it finished.");
  expect(said(v, cx)).toEqual(["m1 can't be reached"]);
  writeFileSync(go, "");
  await waitFor(() => !v.reading && !v.resolving && !v.lostNow());
  expect(v.bannerTitles()).toEqual([]);
  expect(v.current().turns.length).toBe(n);
}, 60000);

test("m1 goes away while its session is idle and nothing is read: the pane says so by itself, and the banner goes once m1 is back", async () => {
  const m = machine();
  const { v, cx } = await paneOn();
  const n = v.current().turns.length;
  delete H.machines.m1;
  expect(await waitFor(() => v.bannerTitles().length > 0, 400)).toBe(true);
  expect(said(v, cx)).toEqual(["m1 can't be reached"]);
  expect(v.current().turns.length).toBe(n);
  H.machines.m1 = m;
  expect(await waitFor(() => v.bannerTitles().length === 0, 400)).toBe(true);
  expect(v.current().turns.length).toBe(n);
}, 60000);
