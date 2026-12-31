// bun test: a window that opens where the mod's scripts are already in place on this computer
// (localsrv.js WS_SAME, main.js localWsInfo). One call compares them with the mod's own, so the
// window neither reads them all nor works out their hash, which takes a pane about 2 s in Herdr. A
// copy that is not the same, or not whole, is not used: the window goes the way it went before.
// The scripts' read is held here, so a window that opens has done without it.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app, setup, fixture, localMachine, modDir, H } from "./render-harness.js";
import { cleanup, expected, localPane, newWindow, onServer, serverCalls, stopServers, turnsOf, waitFor } from "./local-harness.js";
import { TEST_LIMIT_MS } from "./limits.js";
import { windowState } from "../mods/agent-threads/budget.js";

setDefaultTimeout(TEST_LIMIT_MS);
setup();
afterEach(cleanup);

const script = join(app, "mods/agent-threads/core/remote.sh");
const cache = () => join(H.local.root, ".cache/agent-threads");
const core = () => join(cache(), readdirSync(cache()).find((n) => n.startsWith("core-")));
const starts = () => H.terminalStarts.filter((s) => s.on == null).length;
// The first pane after Herdr starts: the mod evaluated anew, so it knows none of its scripts yet.
async function firstPane(file) {
  const dir = join(mkdtempSync(join(tmpdir(), "threads-build-")), "agent-threads");
  cpSync(modDir, dir, { recursive: true });
  const { default: Build } = await import(join(dir, "main.js"));
  return localPane(file, null, Build);
}
// A window has been open here, so the scripts are in place and the server runs. Then a new one, in
// which the scripts cannot be read.
async function second(before = () => {}) {
  localMachine({ idleMs: 30000 });
  const file = fixture("--only", "3");
  const a = localPane(file);
  expect(await waitFor(() => onServer(a.v), 30000)).toBe(true);
  a.v.close();
  await before();
  H.recordFiles[script] = new Promise(() => {});
  newWindow();
  H.log = [];
  return file;
}

test("a window opened where the scripts are in place and the server runs takes one call and reads no script", async () => {
  const file = await second();
  const n = starts();
  const b = await firstPane(file);
  expect(await waitFor(() => onServer(b.v))).toBe(true);
  expect(turnsOf(b.v.current())).toEqual(expected(file));
  expect([serverCalls(), starts()]).toEqual([["same"], n]);
});

test("with the scripts in place and no server running, the window starts one and reads no script", async () => {
  const file = await second(stopServers);
  const n = starts();
  const b = await firstPane(file);
  expect(await waitFor(() => onServer(b.v), 30000)).toBe(true);
  expect(turnsOf(b.v.current())).toEqual(expected(file));
  expect([serverCalls()[0], serverCalls().includes("remote.sh"), starts()]).toEqual(["same", false, n + 1]);
});

test("the scripts are found beside a newer folder of another version", async () => {
  const file = await second(() => {
    const other = join(cache(), "core-0123456789abcdef");
    cpSync(core(), other, { recursive: true });
    writeFileSync(join(other, ".hash"), "0123456789abcdef");
    writeFileSync(join(other, "core/read.js"), "// another version\n");
    utimesSync(other, new Date(), new Date(Date.now() + 60000));
  });
  const b = await firstPane(file);
  expect(await waitFor(() => onServer(b.v))).toBe(true);
  expect(serverCalls()).toEqual(["same"]);
});

// An update puts the new files in the mod's folder before Herdr puts new panes in the old ones'
// places. A pane of the old version goes on with its own scripts until then.
test("a server that ends is started again from the same version, also when the mod's folder holds another by then", async () => {
  const file = await second();
  const n = starts();
  const b = await firstPane(file);
  expect(await waitFor(() => onServer(b.v))).toBe(true);
  const f = join(app, "mods/agent-threads/core/read.js");
  const was = readFileSync(f, "utf8");
  try {
    writeFileSync(f, `${was}// the next version\n`);
    await stopServers();
    expect(await waitFor(() => starts() === n + 1 && windowState().ws?.up, 30000)).toBe(true);
    expect(readdirSync(cache()).filter((x) => x.startsWith("core-")).length).toBe(1);
    expect(serverCalls().includes("remote.sh")).toBe(false);
  } finally { writeFileSync(f, was); }
});

// One byte of a script, of the same length; a script gone; no .hash, or another's: a copy that was cut short.
test.each([
  ["with one character changed", (d) => { const f = join(d, "core/read.js"); const s = readFileSync(f, "utf8"); writeFileSync(f, `${s.slice(0, 5)}${s[5] === "x" ? "y" : "x"}${s.slice(6)}`); }],
  ["with a script gone", (d) => rmSync(join(d, "core/read.js"))],
  ["with no .hash", (d) => rmSync(join(d, ".hash"))],
  ["with another version's .hash", (d) => writeFileSync(join(d, ".hash"), "0123456789abcdef")],
  ["under another name", (d) => renameSync(d, join(d, "../core-0123456789abcdef"))],
])("a copy %s is not taken for the mod's scripts: they are read, and hello is asked", async (_, spoil) => {
  const file = await second(() => spoil(core()));
  delete H.recordFiles[script];
  const b = await firstPane(file);
  expect(await waitFor(() => serverCalls().length > 1)).toBe(true);
  expect(serverCalls().slice(0, 2)).toEqual(["same", "remote.sh"]);
  b.v.close();
});

// The link can still hold a pane that is gone, and asks it where it was when it connects again. An
// error there ended the link's try for every pane of the window, with no word.
test("a pane that is gone has no place to tell the link that connects again", async () => {
  localMachine({ idleMs: 30000 });
  const a = localPane(fixture("--only", "3"));
  expect(await waitFor(() => onServer(a.v), 30000)).toBe(true);
  // With another pane there, the link goes on until that one's timer lets it go.
  const b = localPane(fixture("--only", "2"));
  expect(await waitFor(() => onServer(b.v), 30000)).toBe(true);
  const { cursor } = windowState().ws.subs.get(a.v);
  expect(cursor()).toBeTruthy();
  const link = windowState().ws;
  a.v.close();
  expect([cursor(), link.subs.has(a.v)]).toEqual([null, false]);
});
