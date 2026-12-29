// bun test: a quote into a terminal on another machine when that machine is slow, out of
// reach, or answers without saying what runs there. The pane and Herdr are the stubs of
// render-harness.js; hc get is held open or answered empty by the test.
import { test, expect } from "bun:test";
import { H, fixture, keyEv, log, pane, setup, state } from "./render-harness.js";

setup();

async function settleCx(cx) { await Promise.all(cx.pending); cx.pending = []; }
const writes = () => log.filter((x) => x[0] === "run" || x[0] === "clipboard").map((x) => (x[0] === "run" ? `${x[1]}${x[2] ? ` ${JSON.stringify(x[2])}` : ""}` : "clipboard"));

// A pane on mac/t4 with its newest turn open and the quote ready.
async function remoteQuotePane() {
  const r = await pane(fixture("--only", "2"));
  r.v.width = 380;
  r.v.sel = r.v.turnKeys(r.v.rows())[0];
  r.v.toggle(r.v.sel, r.cx);
  r.cx.pending = []; // the folder watch and command loops never end; wait only for what follows
  H.log = [];
  H.focusNow = null;
  H.hcOut = JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: 42 } });
  H.afterFocus = (args) => { H.focusNow = { terminal: state.panes.find((p) => p.pane === args?.pane)?.terminal ?? null }; };
  r.v.terminal = "mac/t4";
  state.terminals = [{ address: "mac/t4", status: "idle" }];
  state.panes[0].terminal = "mac/t4";
  return r;
}

test("a machine that does not say what runs in its terminal gets no paste, whatever the pane last reported", async () => {
  for (const [what, answer] of [["no answer", ""], ["an answer with no foreground", "{}"], ["an answer that is no object", "null"], ["a foreground that names no program", '{"foreground":{}}'], ["a foreground with only a pid", '{"foreground":{"pid":7}}']]) {
    const { v, cx } = await remoteQuotePane();
    // The agent's last report still stands on the pane, as it does when the link drops.
    state.panes[0].app = "claude-code";
    H.hcOut = answer;
    v.quote(cx, "button");
    await settleCx(cx);
    cx.flush();
    expect(writes(), what).toEqual(["clipboard"]);
    expect(v.lastQuote, what).toMatchObject({ gate: "noanswer", pasted: false });
    expect(v.toast.text, what).toBe("mac/t4 did not answer. Quote copied.");
  }
  // The same pane report with an answer: pasted.
  const ok = await remoteQuotePane();
  state.panes[0].app = "claude-code";
  ok.v.quote(ok.cx, "button");
  await settleCx(ok.cx);
  expect(writes()).toEqual(["clipboard", 'pane.focus {"pane":"p1"}', "terminal.paste"]);
});

test("one quote is in flight at a time: a press while the other machine is asked does nothing, and says it is checking", async () => {
  const { v, cx } = await remoteQuotePane();
  let answer;
  H.hcWait = new Promise((r) => { answer = r; });
  v.quote(cx, "button");
  await Promise.resolve();
  // Something shows at the press, and nothing is written yet.
  expect(v.toast.text).toBe("Checking mac/t4 …");
  expect(writes()).toEqual([]);
  // 1.2 s on, past the repeat window, with the answer still out.
  v.quoteAt -= 1200;
  expect(v.quote(cx, "button")).toBe(true);
  v.key(keyEv("q"), cx);
  expect(log.filter((x) => x[0] === "hc").length).toBe(1);
  answer();
  await settleCx(cx);
  cx.flush();
  expect(writes()).toEqual(["clipboard", 'pane.focus {"pane":"p1"}', "terminal.paste"]);
  // Settled: the next press is a quote again.
  H.log = [];
  H.hcWait = null;
  v.quoteAt -= 1200;
  v.quote(cx, "button");
  await settleCx(cx);
  expect(writes()).toEqual(["clipboard", 'pane.focus {"pane":"p1"}', "terminal.paste"]);
});

// A quote whose answer is held: answer() lets it come, at(ms) runs the pane's timers as they
// are due that long after the press.
async function heldQuote() {
  const r = await remoteQuotePane();
  let answer;
  H.hcWait = new Promise((done) => { answer = done; });
  const real = Date.now;
  r.v.quote(r.cx, "button");
  const t0 = r.v.quoteAt;
  await Promise.resolve();
  // Each timer by its own deadline, those a callback starts too.
  let last = 0;
  const at = (ms) => {
    try {
      for (;;) {
        for (const x of r.cx.timers) x.due ??= last + x.ms;
        const x = r.cx.timers.filter((y) => y.due <= ms).sort((a, b) => a.due - b.due)[0];
        if (!x) break;
        r.cx.timers = r.cx.timers.filter((y) => y !== x);
        last = x.due;
        Date.now = () => t0 + last;
        x.fn(r.cx);
      }
    } finally { Date.now = real; last = ms; }
  };
  const come = async (ms) => { Date.now = () => t0 + ms; try { answer(); await settleCx(r.cx); r.cx.flush(); } finally { Date.now = real; } };
  return { ...r, at, come };
}
const PASTED = ["clipboard", 'pane.focus {"pane":"p1"}', "terminal.paste"];

test("a machine that answers after 6 seconds still gets the quote: it is copied at 2.5 s, and the pane says it waits", async () => {
  const { v, cx, at, come } = await heldQuote();
  expect(cx.timers.some((x) => x.ms === 2500)).toBe(true);
  at(2500);
  expect(writes()).toEqual(["clipboard"]);
  expect(v.toast.text).toBe("mac/t4 is slow to answer. Quote copied, still waiting to paste …");
  at(4000);
  expect(writes()).toEqual(["clipboard"]);
  await come(6000);
  expect(writes()).toEqual(["clipboard", ...PASTED]);
  expect(v.lastQuote).toMatchObject({ gate: "ok", pasted: true });
  expect(v.quoting).toBe(null);
});

test("an answer after 10 seconds pastes nothing and leaves focus where it is", async () => {
  const { v, at, come } = await heldQuote();
  at(2500);
  at(10000);
  // Copied once, when the wait ran long.
  expect(writes()).toEqual(["clipboard"]);
  expect(v.lastQuote).toMatchObject({ gate: "noanswer", pasted: false });
  expect(v.toast.text).toBe("mac/t4 did not answer. Quote copied.");
  await come(11000);
  expect(writes()).toEqual(["clipboard"]);
  expect(H.focusNow).toBe(null);
  // An answer whose timer never ran (a stalled window) is late by the clock too.
  const slow = await heldQuote();
  await slow.come(11000);
  expect(writes()).toEqual(["clipboard"]);
  expect(slow.v.toast.text).toBe("mac/t4 did not answer. Quote copied.");
  // And one that late still leaves a newer copy alone.
  const newer = await heldQuote();
  newer.cx.clip = "something else";
  await newer.come(11000);
  expect(writes()).toEqual([]);
  expect(newer.cx.clip).toBe("something else");
});

test("a late answer pastes nothing once the reader has gone on to something else", async () => {
  const on = {
    "a scroll": ({ v }) => v.readerMoved(),
    "another terminal": () => { H.focusNow = { terminal: "t9" }; },
    "the terminal itself, where they may have pasted it": () => { H.focusNow = { terminal: "mac/t4" }; },
    "another copy": ({ cx }) => { cx.clip = "something else"; },
  };
  for (const [what, go] of Object.entries(on)) {
    const newer = what === "another copy";
    // Before the quote was copied at 2.5 s and after it; seen by the pane's next look, and by the
    // answer when it comes before that look.
    for (const early of [true, false]) for (const looks of [true, false]) {
      const q = await heldQuote();
      if (!early) q.at(2500);
      go(q);
      const was = { focus: H.focusNow, clip: q.cx.clip };
      if (looks) q.at(early ? 1000 : 4000);
      await q.come(early ? 1100 : 4100);
      const note = `${what}, ${early ? "early" : "late"}, ${looks ? "looked" : "not looked"}`;
      expect(writes(), note).toEqual(early && newer ? [] : ["clipboard"]);
      expect(q.v.lastQuote, note).toMatchObject({ gate: "left", pasted: false });
      expect(q.v.toast.text, note).toBe(newer ? "mac/t4 was slow to answer. Not quoted: you copied something else." : "mac/t4 was slow to answer. Quote copied, not pasted.");
      expect(H.focusNow, note).toEqual(was.focus);
      if (newer) expect(q.cx.clip, note).toBe("something else");
    }
  }
});

test("a reader who went to another terminal and came back before the answer gets no late paste", async () => {
  const q = await heldQuote();
  H.focusNow = { terminal: "t9" };
  q.at(300);
  H.focusNow = null;
  await q.come(6000);
  expect(writes()).toEqual(["clipboard"]);
  expect(q.v.lastQuote).toMatchObject({ gate: "left", pasted: false });
});

test("an answer just inside the wait is pasted once, as the agent's paste, though the wait runs out while focus is still moving", async () => {
  const { v, cx } = await remoteQuotePane();
  // Focus reaches the terminal only on the second look, after the wait's timer has run.
  H.afterFocus = () => {};
  const ready = () => { H.focusNow = { terminal: "mac/t4" }; };
  v.quote(cx, "button");
  await settleCx(cx);
  expect(writes()).toEqual(["clipboard", 'pane.focus {"pane":"p1"}']);
  // The wait runs out with the paste on its way: nothing more is copied, and no toast says "did not answer".
  const wait = cx.timers.filter((x) => x.ms === 2500);
  cx.timers = cx.timers.filter((x) => x.ms !== 2500);
  for (const x of wait) x.fn(cx);
  expect(writes()).toEqual(["clipboard", 'pane.focus {"pane":"p1"}']);
  expect(v.toast.text).toBe("Checking mac/t4 …");
  ready();
  cx.flush(40);
  expect(writes()).toEqual(["clipboard", 'pane.focus {"pane":"p1"}', "terminal.paste"]);
  expect(v.lastQuote).toMatchObject({ gate: "ok", pasted: true });
  // Settled: the next press is a quote again.
  expect(v.quoting).toBe(null);
});

test("what runs in a remote terminal is told from its machine's answer alone: a shell there gets no paste though the pane last reported an agent", async () => {
  const { v, cx } = await remoteQuotePane();
  state.panes[0].app = "claude-code";
  H.hcOut = JSON.stringify({ foreground: { name: "zsh", argv: ["-zsh"] } });
  v.quote(cx, "button");
  await settleCx(cx);
  cx.flush();
  expect(writes()).toEqual(["clipboard"]);
  expect(v.lastQuote).toMatchObject({ gate: "shell", pasted: false });
  expect(v.toast.text).toBe("mac/t4 is at a shell. Quote copied.");
});

test("a look at the focus that throws in a retry ends the press: the quote is copied, and the next press is a quote again", async () => {
  const { v, cx } = await remoteQuotePane();
  // Focus is elsewhere on the first look, and the second look throws.
  H.afterFocus = () => { H.focusNow = { terminal: "t9" }; };
  v.quote(cx, "button");
  await settleCx(cx);
  H.focusNow = { get terminal() { throw new Error("gone"); } };
  cx.flush(40);
  expect(writes()).toEqual(["clipboard", 'pane.focus {"pane":"p1"}']);
  expect(v.lastQuote).toMatchObject({ gate: "ok", pasted: false });
  expect(v.toast.text).toBe("Could not focus mac/t4. Quote copied.");
  expect(v.quoting).toBe(null);
});

// What Herdr's hc get answered on another machine, observed with made-up terminals there: a
// program named like the agent that runs a child which takes the terminal (an interactive
// shell running sleep) is answered with the child as the foreground. Its own status, which
// that machine clears when the shell the agent ran from comes back, still names the agent.
const BUSY_CHILD = { foreground: { name: "sleep", argv: ["sleep", "90"], pid: 43 }, status: { app: "claude-code", state: "working" } };

test("an agent at work in a remote terminal is quoted into while a command of its own holds the terminal", async () => {
  const { v, cx } = await remoteQuotePane();
  state.terminals = [{ address: "mac/t4", status: "working" }];
  state.panes[0].app = "claude-code";
  H.hcOut = JSON.stringify(BUSY_CHILD);
  v.quote(cx, "button");
  await settleCx(cx);
  cx.flush();
  expect(writes()).toEqual(["clipboard", 'pane.focus {"pane":"p1"}', "terminal.paste"]);
  expect(v.lastQuote).toMatchObject({ pasted: true });
});

test("a remote terminal where the agent no longer runs gets no paste, though the pane last reported an agent", async () => {
  for (const [what, answer] of [
    // The agent exited and an editor runs: that machine cleared the status.
    ["an editor, no status", { foreground: { name: "vim", argv: ["vim", "notes.txt"] } }],
    // The agent waits on an editor it opened: not at work, so the editor would take the text.
    ["an editor under an idle agent", { foreground: { name: "vim", argv: ["vim"] }, status: { app: "claude-code", state: "idle" } }],
    ["a child under a blocked agent", { ...BUSY_CHILD, status: { app: "claude-code", state: "blocked" } }],
    // A status that names no agent.
    ["a status with no app", { ...BUSY_CHILD, status: { state: "working" } }],
  ]) {
    const { v, cx } = await remoteQuotePane();
    state.panes[0].app = "claude-code";
    H.hcOut = JSON.stringify(answer);
    v.quote(cx, "button");
    await settleCx(cx);
    cx.flush();
    expect(writes(), what).toEqual(["clipboard"]);
    expect(v.lastQuote, what).toMatchObject({ gate: "other", pasted: false });
    expect(v.toast.text, what).toBe("mac/t4 is not running claude. Quote copied.");
  }
  // A shell in the foreground is a shell, whatever the status says.
  const { v, cx } = await remoteQuotePane();
  H.hcOut = JSON.stringify({ ...BUSY_CHILD, foreground: { name: "zsh", argv: ["-zsh"] } });
  v.quote(cx, "button");
  await settleCx(cx);
  cx.flush();
  expect(v.lastQuote).toMatchObject({ gate: "shell", pasted: false });
});

test("the agent's state for a remote terminal is the one in its machine's answer, not an older one the pane holds", async () => {
  const agent = { name: "claude", argv: ["claude"], pid: 42 };
  const press = async (held, answer) => {
    const { v, cx } = await remoteQuotePane();
    state.terminals = [{ address: "mac/t4", status: held }];
    state.panes[0].app = "claude-code";
    state.panes[0].status = held;
    H.hcOut = JSON.stringify(answer);
    v.quote(cx, "button");
    await settleCx(cx);
    cx.flush();
    return v;
  };
  // Held as idle or blocked, at work by the answer: pasted, and the toast says it is queued.
  for (const held of ["idle", "blocked"]) {
    const v = await press(held, BUSY_CHILD);
    expect(v.lastQuote, held).toMatchObject({ pasted: true });
    expect(v.toast.text, held).toContain("will queue it");
  }
  // Held as idle, waiting on a prompt by the answer: only copied.
  const asks = await press("idle", { foreground: agent, status: { app: "claude-code", state: "blocked" } });
  expect(asks.lastQuote).toMatchObject({ gate: "blocked", pasted: false });
  // An answer with no state leaves what the pane holds.
  const bare = await press("blocked", { foreground: agent });
  expect(bare.lastQuote).toMatchObject({ gate: "blocked", pasted: false });
});

test("a remote agent behind the launcher that started it is quoted into when its turn is done, and not while it waits on a prompt", async () => {
  const launched = (state) => ({ foreground: { name: "MainThread", argv: ["node", "/usr/local/bin/launch", "seat"], pid: 44 }, status: { app: "claude-code", state } });
  for (const [state, want] of [["done", true], ["idle", true], ["working", true], ["blocked", false]]) {
    const { v, cx } = await remoteQuotePane();
    H.hcOut = JSON.stringify(launched(state));
    v.quote(cx, "button");
    await settleCx(cx);
    cx.flush();
    expect(v.lastQuote, state).toMatchObject({ pasted: want });
    expect(writes().includes("terminal.paste"), state).toBe(want);
    if (!want) expect(v.toast.text).toContain("is waiting on a prompt");
  }
});
