// bun test: a computer that cannot run the session server (it needs Node 22.12 or newer) still
// shows its sessions, with the pane's own reader, now that the server is the default. Its hello
// (core/remote.sh) says so before anything is written there: no scripts under
// ~/.cache/agent-threads, no server asked for or started. The window keeps the answer for an
// hour (localsrv.js localNo), so a second pane asks nothing, and turning the switch on by hand
// asks again. The computers are localMachine with a PATH that has no node (noNode), or a node
// that answers as 20.11 does (oldNode).
import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { setup, fixture, localMachine, noNode, oldNode, wsSockets, modDir, H } from "./render-harness.js";
import { cleanup, expected, hellos, localPane, onReader, onServer, serverCalls, turnsOf, waitFor } from "./local-harness.js";
import { LOCAL_NO_MS, canServe, clearLocalNo, isNodeWhy, localNo, noServeWhy, setLocalNo } from "../mods/agent-threads/localsrv.js";
import { windowState } from "../mods/agent-threads/budget.js";
import { parseHello } from "../mods/agent-threads/remote.js";

setup();
afterEach(cleanup);

const localStarts = () => H.terminalStarts.filter((s) => s.on == null);
const cache = () => join(H.local.root, ".cache/agent-threads");
// The calls but for the look for the scripts in place ("same"), which a pane makes only while this
// evaluation of the mod has not read them: that depends on the test files that ran before.
const calls = () => serverCalls().filter((x) => x !== "same");
// core/remote.sh hello on a PATH, as the mod reads it.
const hello = (path) => parseHello(execFileSync("sh", [join(modDir, "core/remote.sh"), "hello", "0123abcd"], { encoding: "utf8", env: { ...process.env, HOME: H.local?.root ?? process.env.HOME, PATH: path ?? process.env.PATH } }));

test("hello names the Node the server needs: node22 for 22.12 or newer, node alone for an older one, neither without Node", () => {
  localMachine();
  const now = hello(null);
  expect(now.have).toContain("node");
  expect(now.have).toContain("node22");
  expect(canServe(now)).toBe(true);
  const old = hello(oldNode());
  expect(old.have).toContain("node");
  expect(old.have).not.toContain("node22");
  expect(old.missing).not.toContain("node");
  expect(canServe(old)).toBe(false);
  expect(noServeWhy(old)).toBe("old node");
  // 22.11 is one short, 22.12 and 23.0 are enough, and 18.0 still runs the jq programs.
  expect(hello(oldNode("22.11.9")).have).not.toContain("node22");
  expect(hello(oldNode("22.12.0")).have).toContain("node22");
  expect(hello(oldNode("23.0.0")).have).toContain("node22");
  expect(hello(oldNode("18.0.0")).have).toContain("node");
  expect(hello(oldNode("17.9.0")).missing).toContain("node");
  const none = hello(noNode());
  expect(none.missing).toContain("node");
  expect(none.have).not.toContain("node22");
  expect(canServe(none)).toBe(false);
  expect(noServeWhy(none)).toBe("no node");
  expect(canServe(null)).toBe(false);
  expect(isNodeWhy("no node") && isNodeWhy("old node")).toBe(true);
  expect(isNodeWhy("no daemon") || isNodeWhy("version") || isNodeWhy(undefined)).toBe(false);
});

test("the window's answer stands for an hour, and is let go by hand", () => {
  H.localPinned = false;
  const t0 = Date.now();
  expect(localNo(t0)).toBeNull();
  setLocalNo("no node", t0);
  expect(localNo(t0)).toBe("no node");
  expect(localNo(t0 + LOCAL_NO_MS - 1)).toBe("no node");
  expect(windowState().localNo).toEqual({ why: "no node", at: t0 });
  // An hour on it is let go, and stays so.
  expect(localNo(t0 + LOCAL_NO_MS)).toBeNull();
  expect(windowState().localNo).toBeNull();
  expect(localNo(t0)).toBeNull();
  setLocalNo("old node", t0);
  expect(localNo(t0 + 1)).toBe("old node");
  clearLocalNo();
  expect(localNo(t0 + 1)).toBeNull();
  expect(LOCAL_NO_MS).toBe(3600000);
});

test("a computer with no Node shows the same 8 turns with the pane's own reader, writes no scripts, and a second pane asks nothing about a server", async () => {
  localMachine({ path: noNode() });
  const file = fixture("--only", "8");
  const a = localPane(file);
  expect(await waitFor(() => onReader(a.v))).toBe(true);
  expect(a.v.serverLocal).toBe(true);
  expect(a.v.current().turns.length).toBe(8);
  expect(turnsOf(a.v.current())).toEqual(expected(file));
  expect(a.v.current().error ?? null).toBeNull();
  // One hello, and nothing after it: no scripts written, no server asked or started, no link.
  expect(calls()).toEqual(["remote.sh"]);
  expect(existsSync(cache())).toBe(false);
  expect(localStarts()).toEqual([]);
  expect(wsSockets.length).toBe(0);
  expect(windowState().localNo?.why).toBe("no node");
  expect(windowState().machines?.get(null)?.m?.server).toBe(false);
  // A second pane in the window, on another session: its own reader at once, nothing asked.
  H.extractCalls = [];
  const other = fixture("--only", "5");
  const b = localPane(other);
  expect(await waitFor(() => onReader(b.v))).toBe(true);
  expect(turnsOf(b.v.current())).toEqual(expected(other));
  expect(H.extractCalls.length).toBeGreaterThan(0);
  expect(calls()).toEqual(["remote.sh"]);
  expect(existsSync(cache())).toBe(false);
  expect(localStarts()).toEqual([]);
}, 60000);

test("a computer whose Node is 20.11 reads with the pane's own reader, and the window does not ask again for an hour", async () => {
  localMachine({ path: oldNode() });
  const file = fixture("--only", "4");
  const a = localPane(file);
  expect(await waitFor(() => onReader(a.v))).toBe(true);
  expect(turnsOf(a.v.current())).toEqual(expected(file));
  expect(windowState().localNo?.why).toBe("old node");
  expect(calls()).toEqual(["remote.sh"]);
  expect(existsSync(cache())).toBe(false);
  expect(localStarts()).toEqual([]);
  // 59 minutes on: a read asks nothing, even with the link's own wait long over.
  const w = windowState();
  w.localNo.at = Date.now() - (LOCAL_NO_MS - 60000);
  if (w.ws) w.ws.downAt = 0;
  a.v.read(a.cx);
  expect(await waitFor(() => onReader(a.v))).toBe(true);
  const b = localPane(fixture("--only", "2"));
  expect(await waitFor(() => onReader(b.v))).toBe(true);
  expect(hellos()).toBe(1);
  // Over the hour (the answer's time put back, and the time the window's link went down, which
  // the second pane's first read let go): the next read asks once more, and finds the same Node.
  w.localNo.at = Date.now() - LOCAL_NO_MS - 1;
  w.wsDownAt = Date.now() - LOCAL_NO_MS - 1;
  a.v.read(a.cx);
  expect(await waitFor(() => hellos() === 2 && onReader(a.v) && windowState().localNo != null)).toBe(true);
  expect(windowState().localNo.why).toBe("old node");
  expect(calls().filter((x) => x !== "remote.sh")).toEqual([]);
  expect(existsSync(cache())).toBe(false);
  expect(turnsOf(a.v.current())).toEqual(expected(file));
}, 60000);

test("Node installed since: the switch turned off and on asks again, and the pane moves to the server with its turns shown", async () => {
  localMachine({ path: noNode() });
  H.keepSettings = true;
  const file = fixture("--only", "4");
  const { v, cx } = localPane(file);
  expect(await waitFor(() => onReader(v))).toBe(true);
  expect(windowState().localNo?.why).toBe("no node");
  const shown = turnsOf(v.current());
  // Node is there now. Nothing asks by itself within the hour.
  H.local.path = null;
  v.read(cx);
  expect(await waitFor(() => onReader(v))).toBe(true);
  expect(hellos()).toBe(1);
  // Off, then on: the answer is let go, the computer asked again, its server started.
  v.action("serverLocal", cx);
  expect(await waitFor(() => onReader(v) && !v.prefsSaving)).toBe(true);
  expect(hellos()).toBe(1);
  let least = shown.length;
  v.action("serverLocal", cx);
  expect(windowState().localNo ?? null).toBeNull();
  expect(await waitFor(() => { least = Math.min(least, v.current().turns.length); return onServer(v); }, 30000)).toBe(true);
  expect(least).toBe(shown.length);
  expect(turnsOf(v.current())).toEqual(expected(file));
  expect(hellos()).toBe(2);
  expect(existsSync(cache())).toBe(true);
  expect(localStarts().length).toBe(1);
}, 90000);
