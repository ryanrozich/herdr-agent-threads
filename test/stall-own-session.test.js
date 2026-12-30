// bun test: a read that stops half way counts for the session it read (main.js watchRead). The
// second stop of one session's read says "The read stopped before it finished."; a session a
// /clear started must not take over the stops of the one before it. Made-up sessions only.
import { test, expect } from "bun:test";
import { fixture, H, makeCx, setup, Threads, unsliced, until } from "./render-harness.js";

setup();

const iso = (i) => new Date(Date.UTC(2026, 10, 1, 9, i)).toISOString();

// The extractor for made-up sessions of 3 turns. A file's first hangs[file] calls never answer.
function reader(hangs) {
  const calls = {};
  H.extractHook = async (args) => {
    const file = args[1];
    calls[file] = (calls[file] ?? 0) + 1;
    if (hangs[file]-- > 0) return new Promise(() => {});
    const lines = [{ k: "file", size: 3000 }, { k: "chunk", used: Number(args[2]) ? 0 : 3000 }];
    if (!Number(args[2])) for (let i = 0; i < 3; i++) lines.push({ k: "p", o: "human", ts: iso(i), t: `prompt ${i + 1}` }, { k: "t", ts: iso(i), t: "reply" }, { k: "d", ts: iso(i), ms: 1000 });
    return { code: 0, stdout: `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`, stderr: "" };
  };
  return calls;
}
// A Chat whose read of file is out, and hangs.
async function hung(file, calls) {
  H.state = {
    terminals: [{ address: "t4", status: "idle", name: "claude" }],
    panes: [{ pane: "p1", tab: "A", terminal: "t4", program: { key: "claude", name: "Claude Code" } }],
    props: { terminal: "t4", transcript: file, debug: true }, shared: {},
  };
  const v = unsliced(new Threads());
  const cx = makeCx();
  v.init(H.state.props, cx);
  await until(() => v.readWaiting && calls[file] === 1, "the read that hangs");
  return { v, cx };
}
// The watchdog finds the read out stopped, as the 1 s timer does after its limit.
function stop({ v, cx }) {
  expect(v.reading).toBe(true);
  Object.assign(v, { lastTick: Date.now(), readBeat: Date.now() - 3600000 });
  v.watchRead(cx);
}
const clear = ({ v, cx }, file) => v.adopt({ kind: "found", id: "made-up-second", file, live: true }, cx);

test("a read that stops after a /clear is no stop of the new session: its own first one is read again", async () => {
  const [f1, f2] = [fixture("--only", "1"), fixture("--only", "2")];
  const calls = reader({ [f1]: 1, [f2]: 1 });
  const p = await hung(f1, calls);
  clear(p, f2);
  const s = p.v.current();
  expect(s.file).toBe(f2);
  // The read of the first session is still the one out.
  stop(p);
  await until(() => p.v.readWaiting && calls[f2] === 1, "the new session's read");
  stop(p);
  expect(s.error).toBeFalsy();
  await until(() => s.loaded && !p.v.reading, "the new session");
  expect(s.turns.length).toBe(3);
}, 20000);

test("a session whose read stopped once does not hand that stop on to the one a /clear starts", async () => {
  const [f1, f2] = [fixture("--only", "1"), fixture("--only", "2")];
  const calls = reader({ [f1]: 2, [f2]: 1 });
  const p = await hung(f1, calls);
  stop(p);
  await until(() => p.v.readWaiting && calls[f1] === 2, "the first session read again");
  clear(p, f2);
  stop(p);
  await until(() => p.v.readWaiting && calls[f2] === 1, "the new session's read");
  stop(p);
  const s = p.v.current();
  expect(s.error).toBeFalsy();
  await until(() => s.loaded && !p.v.reading, "the new session");
  expect(s.turns.length).toBe(3);
}, 20000);

test("two stops of the new session's own read still say so", async () => {
  const [f1, f2] = [fixture("--only", "1"), fixture("--only", "2")];
  const calls = reader({ [f1]: 1, [f2]: 2 });
  const p = await hung(f1, calls);
  clear(p, f2);
  stop(p);
  for (const n of [1, 2]) { await until(() => p.v.readWaiting && calls[f2] === n, `read ${n} of the new session`); stop(p); }
  expect(p.v.current().error).toBe("The read stopped before it finished.");
  expect(p.v.reading).toBe(false);
}, 20000);

test("a transcript picked while a read hangs does not take over that read's stop", async () => {
  const [f1, f2] = [fixture("--only", "1"), fixture("--only", "2")];
  const calls = reader({ [f1]: 2, [f2]: 1 });
  const p = await hung(f1, calls);
  stop(p);
  await until(() => p.v.readWaiting && calls[f1] === 2, "the first transcript read again");
  p.v.pick({ path: f2 }, p.cx);
  await until(() => p.v.current()?.file === f2, "the picked transcript");
  const s = p.v.current();
  // The read of the first transcript is still the one out.
  expect(p.v.reading && !calls[f2]).toBe(true);
  stop(p);
  await until(() => p.v.readWaiting && calls[f2] === 1, "the picked transcript's read");
  stop(p);
  expect(s.error).toBeFalsy();
  await until(() => s.loaded && !p.v.reading, "the picked transcript read");
  expect(s.turns.length).toBe(3);
}, 20000);

test("a session that ended in the error leaves the next one its second try, and gets its own back", async () => {
  const [f1, f2] = [fixture("--only", "1"), fixture("--only", "2")];
  const calls = reader({ [f1]: 3, [f2]: 2 });
  const p = await hung(f1, calls);
  const first = p.v.current();
  stop(p);
  await until(() => p.v.readWaiting && calls[f1] === 2, "the first session read again");
  stop(p);
  expect(first.error).toBe("The read stopped before it finished.");
  // Read again, as a poll does, and moved on while that read hangs too.
  p.v.read(p.cx);
  await until(() => p.v.readWaiting && calls[f1] === 3, "the first session read once more");
  clear(p, f2);
  stop(p);
  expect(p.v.current().error).toBeFalsy();
  await until(() => p.v.readWaiting && calls[f2] === 1, "the new session's read");
  stop(p);
  expect(p.v.current().error).toBeFalsy();
  await until(() => p.v.readWaiting && calls[f2] === 2, "the new session read again");
  // Back to the first while the second's read hangs: that stop is not the first's.
  clear(p, f1);
  const s = p.v.current();
  expect(s.file).toBe(f1);
  s.error = null;
  stop(p);
  expect(s.error).toBeFalsy();
  await until(() => s.loaded && !p.v.reading, "the first session read");
  expect(s.turns.length).toBe(3);
}, 20000);

test("after a session that ended in the error, the next one's first stop is its first", async () => {
  const [f1, f2] = [fixture("--only", "1"), fixture("--only", "2")];
  const calls = reader({ [f1]: 2, [f2]: 1 });
  const p = await hung(f1, calls);
  stop(p);
  await until(() => p.v.readWaiting && calls[f1] === 2, "the first session read again");
  stop(p);
  expect([p.v.current().error, p.v.reading]).toEqual(["The read stopped before it finished.", false]);
  clear(p, f2);
  await until(() => p.v.readWaiting && calls[f2] === 1, "the new session's read");
  stop(p);
  const s = p.v.current();
  expect(s.error).toBeFalsy();
  await until(() => s.loaded && !p.v.reading, "the new session");
  expect(s.turns.length).toBe(3);
}, 20000);
