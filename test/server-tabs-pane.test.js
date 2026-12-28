// bun test: the Inspector's Thinking and Steps tabs for a session read through its session
// server, on the render harness: a pane on machine m1 asks the server's thinking and steps ops
// and runs no extractor there for them; with a server from before the ops, or one that does not
// answer, it reads with the script on that machine as before, and the tab says the same.
// The session is test/server-fake.js's; the two ops go to the real server (server/index.js).
// Made-up transcript lines only.
import { test, expect, afterEach } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { frame, setup, fakeMachine, makeCx, unsliced, Threads, H } from "./render-harness.js";
import { fakeServers } from "./server-route.js";
import { slug } from "../mods/agent-threads/session.js";
import { capabilities } from "../mods/agent-threads/server/protocol.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { callView } from "../mods/agent-threads/detail.js";
import { subLines } from "./steps-lines.js";

setup();
const SID = "00000000-0000-4000-8000-000000000061";
const CWD = "/w/shop";
const PID = 99999994;
const AGENT = "a0000000000000061";
const ts = (s) => `2026-11-01T09:00:${String(s).padStart(2, "0")}.000Z`;
let views = [];
let fakes = [];
let servers = [];
afterEach(() => {
  for (const v of views) { try { v.close(); } catch { /* closed already */ } }
  views = [];
  for (const f of fakes) f.close();
  fakes = [];
  for (const s of servers) s.close();
  servers = [];
});
async function waitFor(f, n = 400) {
  for (let i = 0; i < n; i++) { if (f()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return false;
}
const idx = (c, id) => c.findIndex((e) => e[0] === "id" && e[1] === id);
const words = (c) => c.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
const body = (c) => words(c.slice(idx(c, "th-traj-detail-body")));

// A pane on machine m1, on a session there whose one turn thinks, writes a text and starts a
// subagent that made 3 calls. server: "new" has the two ops, "old" is from before them (its
// hello lists neither), "deaf" lists them and answers each with an error.
async function serverPane(server = "new") {
  const m = fakeMachine("m1");
  const dir = join(m.root, ".claude/projects", slug(CWD));
  mkdirSync(join(dir, SID, "subagents"), { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  const file = join(dir, `${SID}.jsonl`);
  const base = (n) => ({ parentUuid: null, cwd: CWD, sessionId: SID, uuid: `00000000-0000-4000-9000-${String(n).padStart(12, "0")}` });
  const lines = [
    { ...base(1), type: "user", message: { role: "user", content: "Review the range math." }, timestamp: ts(0) },
    { ...base(2), type: "assistant", message: { id: "msg_2", model: "stub-1", role: "assistant", type: "message", content: [{ type: "thinking", thinking: "A reviewer can do this." }, { type: "text", text: "Starting a review." }, { type: "tool_use", id: "toolu_agent", name: "Agent", input: { description: "Review", prompt: "Review it.", subagent_type: "general-purpose" } }], stop_reason: "tool_use", usage: { input_tokens: 1, output_tokens: 1 } }, timestamp: ts(1) },
    { ...base(3), type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_agent", content: `Sound.\nagentId: ${AGENT}` }] }, toolUseResult: { status: "completed", agentId: AGENT }, timestamp: ts(40) },
    { ...base(4), type: "assistant", message: { id: "msg_4", model: "stub-1", role: "assistant", type: "message", content: [{ type: "text", text: "Nothing found." }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }, timestamp: ts(41) },
  ];
  writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  writeFileSync(join(dir, SID, "subagents", `agent-${AGENT}.jsonl`), `${subLines({ calls: 3, failed: [2], agent: AGENT }).map((l) => JSON.stringify(l)).join("\n")}\n`);
  writeFileSync(join(m.root, ".claude/sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: SID, cwd: CWD }));
  const fake = fakeServers();
  fakes.push(fake);
  const real = createServer({ hash: "dev" });
  servers.push(real);
  const inner = fake.hook("m1");
  const asked = [];
  H.rpcHook = async (at, req) => {
    if (at !== "m1") return null;
    if (req?.op === "hello") {
      const r = await inner(at, req);
      if (r?.ok && server === "old") r.ok.ops = r.ok.ops.filter((o) => o !== "thinking" && o !== "steps");
      else if (r?.ok) r.ok.capabilities = capabilities();
      return r;
    }
    if (req?.op === "thinking" || req?.op === "steps") {
      asked.push(req);
      if (server === "deaf") return { id: req.id, v: 1, error: { code: "internal", message: "made up", retry: "later" } };
      return JSON.parse(await real.handle(JSON.stringify(req)));
    }
    return inner(at, req);
  };
  const address = "m1/t4";
  H.state = {
    terminals: [{ address, status: "idle", name: "claude" }],
    panes: [{ pane: "a0", tab: "A", terminal: address, program: { key: "claude", name: "Claude Code" } }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: address, debug: true }, shared: {},
  };
  H.hcBy = { [address]: JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: PID, cwd: CWD }, cwd: CWD }) };
  const v = unsliced(new Threads());
  views.push(v);
  v.waitMs = 1000;
  const cx = makeCx();
  v.init(H.state.props, cx);
  await waitFor(() => !v.resolving && v.res?.kind !== "resolving" && v.prefsLoaded && v.current()?.loaded && !v.reading, 1200);
  v.debug = false;
  v.width = 960;
  v.paneW = 960;
  v.enterTraj();
  v.trajPane = false;
  v.trajDock = "right";
  v.rootH = 720;
  v.tlistH = 526;
  v.tdetail = true;
  frame(v, cx);
  const rows = () => v.ledgerRows().filter((r) => r.kind === "tr");
  const tick = () => cx.everies.find((x) => x.ms === 120).fn(cx);
  // The Thinking tab of the turn's text, read to its end.
  const thinking = async () => {
    v.dtabs = { ...(v.dtabs ?? {}), model: "thinking" };
    v.tsel = rows().find((r) => r.lk === "text").key;
    frame(v, cx);
    v.twant.at -= 2000;
    tick();
    await waitFor(() => v.thinkEntry() && !v.thinkEntry().busy);
    return frame(v, cx);
  };
  // The Steps tab of the subagent's call, read to its end.
  const steps = async () => {
    v.dtab = "steps";
    v.tsel = rows().find((r) => r.sub).key;
    frame(v, cx);
    const e = { st: "ok", input: "x", whole: "x", wholeLen: 1, out: "ok", lines: 1, err: false };
    v.calls.set(v.dwant.key, { ...e, view: callView(e, true) });
    frame(v, cx);
    v.swant.at -= 2000;
    tick();
    await waitFor(() => v.stepsEntry() && !v.stepsEntry().busy);
    return frame(v, cx);
  };
  // The extractor runs on m1 for a tab: its fifth argument names which.
  const scripts = (mode) => H.log.filter((e) => e[0] === "exec-on" && e.some((x) => String(x).endsWith("core/extract.sh")) && e.includes(mode)).length;
  return { v, cx, file, asked, thinking, steps, scripts };
}

test("a session read through a server that has the ops gets its thinking and its subagent's steps from the server, and runs no extractor for them", async () => {
  const { v, file, asked, thinking, steps, scripts } = await serverPane("new");
  expect(v.current().srv).toBe(true);
  let c = await thinking();
  expect(body(c)[0]).toBe("A reviewer can do this.");
  expect(asked.filter((r) => r.op === "thinking")).toMatchObject([{ op: "thinking", file, harness: "claude", n: 1, prompt_head: "Review the range math.", ts: Date.parse(ts(0)) }]);
  c = await steps();
  expect(body(c).slice(0, 3)).toEqual(["5 steps, 3 calls · 1 failed · 39s", "Text", "Reading the module."]);
  expect(asked.filter((r) => r.op === "steps")).toMatchObject([{ op: "steps", file, harness: "claude", agent: AGENT }]);
  expect([scripts("reasoning"), scripts("sidechain"), v.thinkReads ?? 0, v.stepsReads ?? 0]).toEqual([0, 0, 0, 0]);
}, 60000);

test("Usage and Timing, made from the turns the pane holds, say the same for a session that came from a server", async () => {
  const { v, cx } = await serverPane("new");
  expect(v.current().srv).toBe(true);
  const head = v.ledgerRows().find((r) => r.kind === "trh");
  v.tsel = head.key;
  v.dtabs = { ...(v.dtabs ?? {}), turn: "usage" };
  const usage = body(frame(v, cx));
  // The two responses' tokens (1 in and 1 out each), by kind.
  expect(usage.slice(0, 3)).toEqual(["This turn", "New input", "2"]);
  expect(usage[usage.indexOf("Output") + 1]).toBe("2");
  v.dtabs = { ...v.dtabs, turn: "timing" };
  const timing = body(frame(v, cx));
  expect([timing.includes("Where the time went") || timing.includes("In tools"), timing.some((w) => /39\.0s|39s/.test(w))]).toEqual([true, true]);
}, 60000);

test("with a server from before the ops the pane asks it for neither and reads with the script on the session's machine, to the same words", async () => {
  const { v, asked, thinking, steps, scripts } = await serverPane("old");
  expect(v.current().srv).toBe(true);
  let c = await thinking();
  expect(body(c)[0]).toBe("A reviewer can do this.");
  c = await steps();
  expect(body(c).slice(0, 3)).toEqual(["5 steps, 3 calls · 1 failed · 39s", "Text", "Reading the module."]);
  expect(asked).toEqual([]);
  expect([scripts("reasoning") > 0, scripts("sidechain") > 0]).toEqual([true, true]);
}, 60000);

test("a server that lists the ops and does not answer them leaves the tabs to the script", async () => {
  const { asked, thinking, steps, scripts } = await serverPane("deaf");
  let c = await thinking();
  expect(body(c)[0]).toBe("A reviewer can do this.");
  c = await steps();
  expect(body(c)[0]).toBe("5 steps, 3 calls · 1 failed · 39s");
  expect([asked.some((r) => r.op === "thinking"), asked.some((r) => r.op === "steps"), scripts("reasoning") > 0, scripts("sidechain") > 0]).toEqual([true, true, true, true]);
}, 60000);

test("a read the server never answered is given up after a minute, and the tab reads with the script from then on", async () => {
  const { v, cx, asked, thinking, steps, scripts } = await serverPane("new");
  const tick = () => cx.everies.find((x) => x.ms === 120).fn(cx);
  let c = await thinking();
  expect([body(c)[0], asked.filter((r) => r.op === "thinking").length, scripts("reasoning")]).toEqual(["A reviewer can do this.", 1, 0]);
  // The same read, as one the server left unanswered for over a minute.
  v.dthink = { key: v.twant.key, prompt: v.twant.prompt, st: "wait", busy: 999, busyAt: Date.now() - 61000 };
  tick();
  expect(v.twant.noSrv).toBe(true);
  await waitFor(() => v.thinkEntry() && !v.thinkEntry().busy);
  expect([body(frame(v, cx))[0], asked.filter((r) => r.op === "thinking").length, scripts("reasoning") > 0]).toEqual(["A reviewer can do this.", 1, true]);
  // The Steps tab, the same way.
  c = await steps();
  expect([body(c)[0], asked.filter((r) => r.op === "steps").length, scripts("sidechain")]).toEqual(["5 steps, 3 calls · 1 failed · 39s", 1, 0]);
  v.dsteps = { key: v.swant.key, st: "wait", busy: 999, busyAt: Date.now() - 61000 };
  tick();
  expect(v.swant.noSrv).toBe(true);
  await waitFor(() => v.stepsEntry() && !v.stepsEntry().busy);
  expect([body(frame(v, cx))[0], asked.filter((r) => r.op === "steps").length, scripts("sidechain") > 0]).toEqual(["5 steps, 3 calls · 1 failed · 39s", 1, true]);
}, 60000);

test("a turn whose time and first 2,000 characters another turn has too is read by the pane, not asked of the server", async () => {
  const { v, asked, thinking } = await serverPane();
  const turns = v.current().turns;
  const head = "Same start. ".repeat(200);
  turns[0].prompt = `${head}one`;
  turns.push({ ...turns[0], n: 2, prompt: `${head}two` });
  await thinking();
  expect([v.thinkAsks ?? 0, asked.filter((r) => r.op === "thinking").length, v.thinkReads > 0]).toEqual([0, 0, true]);
  // One that differs within them is asked of the server as before.
  turns[1].prompt = "Another prompt";
  v.thinkAgain();
  await thinking();
  expect(asked.filter((r) => r.op === "thinking").length).toBe(1);
}, 30000);
