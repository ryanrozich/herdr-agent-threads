// bun test: a pane opens the window's link, and goes on after its lookup, in a timer of its own. An answer
// the panes share (the mod's scripts after an update) comes inside the timer of the pane that asked first,
// and one over the link in that of the pane that opened it. Herdr counts what is begun in there for that
// pane, and draws that one: a Chat read each new turn at once, and showed it with its next own draw.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { fakeMachine, fixture, H, localMachine, makeCx, setup, Threads, unsliced } from "./render-harness.js";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { claude, CWD, ID, record } from "./locate-homes.js";
import { cleanup, localPane, newWindow, onServer, serverCalls, sleep, waitFor } from "./local-harness.js";
import { TEST_LIMIT_MS } from "./limits.js";
import { windowState } from "../mods/agent-threads/budget.js";
import { localLink } from "../mods/agent-threads/localsrv.js";

setDefaultTimeout(TEST_LIMIT_MS);
setup();
afterEach(cleanup);
afterEach(() => { windowState().ws?.close(); windowState().ws = null; windowState().wsFails = 0; windowState().wsDownAt = null; });

// Whose timer runs. What waits for a promise goes on in the timer that settles it, before the next one.
// As in Herdr, a sleep belongs to the pane whose timer it was begun in, whatever cx it was asked of.
let turn = null;
const inTurn = async (who, fn) => { await sleep(0); turn = who; fn(); await new Promise((r) => queueMicrotask(r)); };
// tick: every sleep that is out ends.
function paneCx() {
  const cx = { waits: [], sleep: () => new Promise((r) => cx.waits.push([turn, r])), spawn: (fn) => fn(cx) };
  cx.tick = async () => { for (const [who, r] of cx.waits.splice(0)) await inTurn(who, r); };
  return cx;
}
// The link of pane "chat" with an answer the test gives. seen: whose timer each step of it was begun in.
function opening() {
  const seen = [];
  const cx = paneCx();
  let answer;
  const shared = new Promise((yes, no) => { answer = { yes, no }; });
  const sock = { write: () => new Promise(() => {}), read: () => { seen.push(["read", turn]); return new Promise(() => {}); }, close() {} };
  const mod = async () => ({ WebSocket: { connect: async () => { seen.push(["connect", turn]); return sock; } } });
  turn = "chat";
  const link = localLink(cx, { after() {} }, { info: () => shared, mod, shown: () => true });
  return { seen, cx, answer, link };
}
const INFO = { host: "127.0.0.1", port: 1, token: "x", pid: 1, gen: "g" };

test("an answer that comes in another pane's timer: the link is opened in the next one of its own pane", async () => {
  const { seen, cx, answer } = opening();
  await cx.tick();
  await inTurn("far", () => answer.yes(INFO));
  await sleep(5);
  expect(seen).toEqual([]);
  await cx.tick();
  await sleep(5);
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.every(([, who]) => who === "chat")).toBe(true);
});

test("what the opening begins after an answer the panes share is begun in the link's own pane", async () => {
  const cx = paneCx();
  const begun = [];
  let answer;
  const shared = new Promise((yes) => { answer = yes; });
  turn = "chat";
  // As main.js localWsInfo: the scripts are read once for all panes, then the server is looked for.
  const info = async (own) => { await own(() => shared); begun.push(turn); return null; };
  localLink(cx, { after() {} }, { info, mod: async () => ({ WebSocket: { connect() {} } }), shown: () => true });
  await sleep(5);
  await inTurn("far", () => answer("the scripts"));
  await sleep(5);
  expect(begun).toEqual([]);
  await cx.tick();
  await sleep(5);
  expect(begun).toEqual(["chat"]);
});

// main.js localWsInfo itself, in a home with no scripts yet: it reads them (readCore), says hello ("remote.sh"),
// puts them in place (machineOf, "sh") and asks for the server ("--ws"). It first compares the scripts ("same")
// unless they are read already, so that call is not looked at.
test("the look for this computer's server goes on after each answer the panes share in a sleep of its own pane", async () => {
  localMachine();
  // Not the window an earlier file left, which can say that the scripts are to be written again.
  newWindow();
  const waits = [];
  const wake = () => { for (const r of waits.splice(0)) r(); };
  const { v } = localPane(fixture("--only", "3"), (_v, cx) => { cx.sleepHook = () => new Promise((r) => waits.push(r)); });
  // Sleeps end until this holds, and none after it. The calls a second after what is out then is done.
  const upTo = async (there, done = there) => {
    expect(await waitFor(() => { if (!there()) wake(); return there(); })).toBe(true);
    expect(await waitFor(done)).toBe(true);
    await sleep(1000);
    return serverCalls().filter((c) => c !== "same").join(" ");
  };
  expect(await upTo(() => windowState().ws != null)).toBe("");
  const kept = join(H.local.root, ".cache/agent-threads");
  const inPlace = () => existsSync(kept) && readdirSync(kept).some((n) => /^core-[0-9a-f]+$/.test(n) && existsSync(join(kept, n, "core/rpc.sh")));
  expect(await upTo(() => serverCalls().includes("sh"), inPlace)).toBe("remote.sh sh");
  expect(await waitFor(() => { wake(); return onServer(v); }, 30000)).toBe(true);
  expect(serverCalls()).toContain("--ws");
});

test("an answer that failed takes the link down, and one that never comes is waited for no longer than the link", async () => {
  const a = opening();
  await inTurn("far", () => a.answer.no(new Error("gone")));
  await a.cx.tick();
  await sleep(5);
  expect([a.seen, a.link.state]).toEqual([[], "down"]);
  windowState().ws = null;
  windowState().wsFails = 0;
  windowState().wsDownAt = null;
  const b = opening();
  await b.cx.tick();
  await sleep(5);
  expect(b.cx.waits.length).toBe(1);
  b.link.close();
  await b.cx.tick();
  await sleep(5);
  expect([b.cx.waits.length, b.seen]).toEqual([0, []]);
});

test("a pane takes up the session its lookup found after a sleep, not where the answer came in", async () => {
  const m = fakeMachine("m1");
  claude(m.root, 1);
  record(m.root, 99999442, 1);
  H.state = {
    terminals: [{ address: "m1/t4", status: "idle", name: "agent" }],
    panes: [{ pane: "a0", tab: "A", terminal: "m1/t4", program: null }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: "m1/t4", debug: true }, shared: {},
  };
  H.hcBy = { "m1/t4": JSON.stringify({ foreground: { cwd: CWD, name: "claude", argv: ["claude"], pid: 99999442 }, cwd: CWD }) };
  const v = unsliced(new Threads());
  const cx = makeCx();
  const waits = [];
  cx.sleepHook = () => new Promise((r) => waits.push(r));
  v.init(H.state.props, cx);
  try {
    // The lookup's own commands are over long before this.
    expect(await waitFor(() => v.current() != null, 3000)).toBe(false);
    expect(await waitFor(() => { for (const r of waits.splice(0)) r(); return v.current()?.id === ID(1); })).toBe(true);
  } finally { v.close(); for (const r of waits.splice(0)) r(); }
});
