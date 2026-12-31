// A pane on a session of fake machine m1, read through a stand-in session server
// (server-route.js) over a link with a round trip of its own that a test can cut.
//   const p = await farPane();
//   p.write(3)             turns of fixture 3 are added to the transcript, as an agent writes
//   p.write(3, text, 9)    the same nine times over in one go, with text put before each message
//   p.drop("lost")         the link carries nothing, and a call out or made then hears nothing
//                          until the time it asked Herdr for is over
//   p.drop("cut")          Herdr says at once that m1 is not connected, to every call
//   p.back()               the link carries again; what was lost stays lost
//   p.all()                whether the pane shows every turn written
//   p.calls                every request to m1's server since the last p.clear(), as sent, but for
//                          the question about the session's agents: it comes by a clock of its own,
//                          and test/agents-remote.test.js counts it
//   p.others()             the other commands run on m1 since then, by name
import { appendFileSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeMachine, fixture, makeCx, unsliced, Threads, H } from "./render-harness.js";
import { fakeServers } from "./server-route.js";
import { refBuild } from "./server-harness.js";
import { slug } from "../mods/agent-threads/session.js";

const ID = "00000000-0000-4000-8000-000000000031";
const CWD = "/w/shop";
const PID = 99999994;
export const GONE = "hc exec: machine m1 is not connected";
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(f, ms = 20000) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (f()) return Date.now() - t; await sleep(5); }
  return null;
}
const open = [];
export function closeAll() {
  for (const p of open.splice(0)) { clearInterval(p.second); try { p.v.close(); } catch { /* closed already */ } p.back(); p.srv.close(); }
}

export const fullRead = (p) => refBuild(p.file).turns;

export async function farPane({ rtt = 300, waitMs = null, status = "idle" } = {}) {
  const m = fakeMachine("m1");
  const dir = join(m.root, ".claude/projects", slug(CWD));
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  const file = join(dir, `${ID}.jsonl`);
  copyFileSync(fixture("--only", "1"), file);
  writeFileSync(join(m.root, ".claude/sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: ID, cwd: CWD }));
  const srv = fakeServers();
  let mode = null;
  const cuts = new Set();
  const p = { file, srv, calls: [], logAt: 0 };
  H.rpcHook = async (on, req) => {
    if (on !== "m1") return null;
    const asked = H.log.at(-1)[0] === "exec-time" ? H.log.at(-1)[2] : 30000;
    const call = { ...req, asked };
    if (req.op !== "agents") p.calls.push(call);
    const never = new Promise(() => {});
    const carry = async () => {
      if (mode) await never;
      await sleep(p.rtt / 2);
      if (mode) await never;
      const r = await srv.answer(req);
      if (mode) await never;
      await sleep(p.rtt / 2);
      if (mode) await never;
      return p.reply ? p.reply(req, r) : r;
    };
    let cut;
    let timer;
    const ends = new Promise((_, no) => { cut = no; cuts.add(no); timer = setTimeout(() => no(new Error(`it took longer than ${asked / 1000} s`)), asked); });
    try { return await Promise.race([carry(), ends]); } finally { clearTimeout(timer); cuts.delete(cut); }
  };
  Object.assign(p, {
    rtt: 0,
    drop(how) { mode = how; if (how === "cut") { delete H.machines.m1; for (const no of [...cuts]) no(new Error(GONE)); } },
    back() { mode = null; H.machines.m1 = m; },
    // Another turn, with line ids of its own.
    write(n, more = null, times = 1) {
      const one = readFileSync(fixture("--only", String(n)), "utf8").replace(/("text": ?")/g, (t) => t + (more ?? ""));
      let lines = "";
      for (let i = 0; i < times; i++) lines += one.replaceAll("00000000-0000-4000-9000-0000000000", `00000000-0000-4000-9000-0000000${String((p.wrote = (p.wrote ?? 0) + 1)).padStart(3, "0")}`);
      appendFileSync(file, lines);
      const full = fullRead(p);
      p.want = full.length;
      p.last = full.at(-1).reply;
      srv.wake();
    },
    clear() { p.calls.length = 0; p.logAt = H.log.length; },
    others: () => H.log.slice(p.logAt).filter((e) => e[0] === "exec-on" && !String(e[3]).endsWith("/core/rpc.sh")).map((e) => (e[3] === "-c" ? e[5] : `${String(e[3]).split("/").pop()} ${e[4]}`)),
    ops: () => p.calls.map((c) => c.op),
    tick: () => p.cx.everies.find((t) => t.ms === 5000).fn(p.cx),
    turns: () => p.v.current().turns.length,
    // Whether the pane has every turn the transcript has.
    all: () => p.turns() === p.want && p.v.current().turns.at(-1).reply === p.last,
  });
  const address = "m1/t4";
  H.state = {
    terminals: [{ address, status, name: "claude", turn: 1 }],
    panes: [{ pane: "a0", tab: "A", terminal: address, status, program: { key: "claude", name: "Claude Code" } }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: address, debug: true }, shared: {},
  };
  H.hcBy = { [address]: JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: PID, cwd: CWD }, cwd: CWD }) };
  p.v = unsliced(new Threads());
  if (waitMs) p.v.waitMs = waitMs;
  p.cx = makeCx();
  p.cx.sleepHook = sleep;
  open.push(p);
  p.v.init(H.state.props, p.cx);
  // The pane's own second (what is late is found there).
  const second = p.cx.everies.find((t) => t.ms === 1000).fn;
  p.second = setInterval(() => second(p.cx), 1000);
  // Open, and its follow is out.
  await until(() => p.v.current()?.srv && p.v.current().loaded && !p.v.reading && !p.v.resolving && srv.held === 1);
  p.rtt = rtt;
  p.clear();
  return p;
}
