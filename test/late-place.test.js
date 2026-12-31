// bun test: an update of the mod whose session server starts late (localsrv.js lateServer), with the reader
// deep in a long session (place.js). The new Chat reads by itself first, goes over to the server in the
// middle of that read, starts over once, and still brings its reader back. The server is the real
// one, held for 5 s by a node of the test's own.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setup, localMachine, H } from "./render-harness.js";
import { session } from "./endwin-harness.js";
import { stopServers } from "./local-harness.js";
import { TEST_LIMIT_MS } from "./limits.js";
import { build, chat, choose, cleanup, loaded, oldest, open, place, stop, until, world } from "./place-harness.js";
import { windowState } from "../mods/agent-threads/budget.js";

setDefaultTimeout(TEST_LIMIT_MS);
setup();
afterEach(cleanup);

// A PATH whose node waits 5 s before it runs the server while the file `late` is there.
const bin = mkdtempSync(join(tmpdir(), "threads-latenode-"));
const late = join(bin, "late");
const real = execFileSync("sh", ["-c", "command -v node"], { encoding: "utf8" }).trim();
writeFileSync(join(bin, "node"), `#!/bin/sh\n[ -e "${late}" ] && case "$1" in */daemon.js) sleep 5 ;; esac\nexec "${real}" "$@"\n`, { mode: 0o755 });

// The reader of a session of 180 long replies (more than one chunk of the pane's own reader), at turn 60.
async function deep() {
  world(session(180, { reply: () => `Looked at it. ${"word ".repeat(4000)}` }));
  localMachine({ idleMs: 60000, path: `${bin}:${process.env.PATH ?? ""}` });
  const was = await open(await build());
  was.v.reachFor(was.v.current(), 60, was.cx);
  expect(await until(() => oldest(was) <= 60)).toBe(true);
  choose(was, 120);
  expect(place(was)).toEqual({ turn: 60, follow: false });
}
// The old build's server ends with it, and the new one's starts late. restarts: how often a read starts over.
let restarts = 0;
async function lateUpdate() {
  stop();
  const w = windowState();
  try { w.ws?.close(); } catch { /* none */ }
  await stopServers();
  Object.assign(w, { ws: null, wsFails: 0, wsDownAt: null });
  writeFileSync(late, "");
  H.terminalStarts.length = 0;
  const Build = await build();
  restarts = 0;
  const { restart } = Build.prototype;
  Build.prototype.restart = function (...a) { restarts++; return restart.apply(this, a); };
  return Build;
}

test.each([["one pane", ["t4"]], ["two panes on the session", ["t4", "t5"]]])("%s: in the middle of its own read the Chat goes over to the late server, starts over once, and its reader is back at their turn", async (_name, terminals) => {
  rmSync(late, { force: true });
  await deep();
  const Build = await lateUpdate();
  // The pane's own reader gives its first chunk, and is held at the second until the test ends.
  let own = 0;
  let free = null;
  const held = new Promise((r) => { free = r; });
  H.extractHook = async () => { own++; if (own > 1) await held; return null; };
  try {
    const ps = terminals.map((x) => chat(Build, x));
    const s = () => ps[0].v.current();
    expect(await until(() => own > 1 && s()?.turns.length > 0)).toBe(true);
    expect([Boolean(s().srv), Boolean(s().loaded), windowState().ws?.state]).toEqual([false, false, "down"]);
    expect(await until(() => ps.every((p) => p.v.current()?.srv && loaded(p)) && place(ps[0]).turn === 60)).toBe(true);
    // Nothing more comes of it, and one server was asked for.
    await until(() => false, 1500);
    expect([place(ps[0]), restarts, s().error ?? null]).toEqual([{ turn: 60, follow: false }, 1, null]);
    expect(H.terminalStarts.filter((x) => x.pid != null).length).toBe(1);
    expect(ps.every((p) => p.v.current() === s())).toBe(true);
  } finally { free(); }
}, 60000);
