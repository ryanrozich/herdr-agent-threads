// bun test: each Threads pane's name in Herdr's own pane header (Herdr 0.1.17 pane.rename), and
// the rows inside the Pinned and Trajectory panes that only repeated it, on the render harness
// (test/render-harness.js). On a Herdr without the command the panes look as they did.
import { test, expect } from "bun:test";
import { canRename, paneTitle, nameStep, NAMES_KEY, PINNED_NAME, SETTLE_MS, TITLE_MAX } from "../mods/agent-threads/ui.js";
import { fixture, frame, H, herdrRest, log, makeCx, settle, setup, state, Threads, unsliced } from "./render-harness.js";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

setup();

const RENAME = [{ name: "pane.split", args: [], about: "" }, { name: "pane.rename", args: [{ name: "pane", required: false }, { name: "name", required: false }], about: "" }];
const ids = (c) => c.filter((e) => e[0] === "id").map((e) => e[1]);
const words = (c) => c.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
const renames = () => log.filter(([k, n]) => k === "run" && n === "pane.rename").map((x) => x[2]);

// A Threads pane (p2) beside its terminal, with props (view: "pinned" or "trajectory"), a name
// Herdr already shows for it (null: none), and what shared() holds.
async function openPane(props = {}, { name = null, shared = {}, cmds = RENAME } = {}) {
  H.herdrCommands = cmds;
  const p2 = { pane: "p2", tab: "A", terminal: null, mod: "agent-threads", title: "agent-threads" };
  if (cmds) p2.name = name;
  H.state = {
    terminals: [{ address: "t4", status: "idle", name: "claude" }],
    panes: [{ pane: "p1", tab: "A", terminal: "t4", program: { key: "claude", name: "Claude Code" } }, p2],
    props: { terminal: "t4", transcript: fixture("--extra", "2"), pane: "p2", debug: true, ...props }, shared,
  };
  const v = unsliced(new Threads());
  const cx = makeCx();
  v.init(H.state.props, cx);
  await settle(v);
  H.log = [];
  return { v, cx, p2 };
}

test("canRename reads Herdr's command list: 0.1.16 has the list without pane.rename", () => {
  expect(canRename(RENAME)).toBe(true);
  expect(canRename([{ name: "pane.split" }, { name: "pane.close" }])).toBe(false);
  expect(canRename(null)).toBe(false);
  expect(canRename(undefined)).toBe(false);
  expect(canRename("pane.rename")).toBe(false);
});

test("paneTitle: Pinned, Trajectory, and the Chat's agent with the session's title cut at 40 characters", () => {
  expect(paneTitle({ view: "pinned", agent: "Claude Code", title: "x" })).toBe("📌 Pinned");
  expect(paneTitle({ view: "trajectory", agent: "Codex" })).toBe("Trajectory");
  expect(paneTitle({ view: "chat", agent: "Claude Code" })).toBe("Claude Code");
  expect(paneTitle({ view: "chat", agent: "Codex", title: "  Fix   the login\nform " })).toBe("Codex · Fix the login form");
  const long = "Rename the billing export so the nightly job stops failing";
  const t = paneTitle({ view: "chat", agent: "Claude Code", title: long });
  const tail = t.slice("Claude Code · ".length);
  expect(Array.from(tail).length).toBeLessThanOrEqual(TITLE_MAX);
  expect(tail.endsWith("…")).toBe(true);
  expect(tail.startsWith("Rename the billing export")).toBe(true);
  // Exactly TITLE_MAX characters is kept whole; an emoji counts as one.
  const exact = `${"a".repeat(TITLE_MAX - 1)}📌`;
  expect(paneTitle({ view: "chat", agent: "Pi", title: exact })).toBe(`Pi · ${exact}`);
  expect(paneTitle({ view: "chat", agent: "", title: "" })).toBe("Threads");
});

test("nameStep: writes while unnamed or still the mod's own, and never over a person's name or a person's clear", () => {
  const at = 1_000_000;
  // Unnamed, nothing remembered: it writes and remembers.
  expect(nameStep(null, undefined, "Pinned", at)).toEqual({ write: "Pinned", mark: { wrote: "Pinned", was: null, at } });
  expect(nameStep("  ", undefined, "Pinned", at).write).toBe("Pinned");
  // Its own name, and the same name wanted: nothing to do.
  expect(nameStep("Pinned", { wrote: "Pinned", was: null, at }, "Pinned", at + 5)).toEqual({ write: null, mark: undefined });
  // Its own name, and the session's title came in: it writes the new one.
  expect(nameStep("Claude Code", { wrote: "Claude Code", was: null, at }, "Claude Code · Fix it", at + 5))
    .toEqual({ write: "Claude Code · Fix it", mark: { wrote: "Claude Code · Fix it", was: "Claude Code", at: at + 5 } });
  // A person renamed it from the pane menu: left alone, and remembered as theirs.
  expect(nameStep("notes", { wrote: "Pinned", was: null, at }, "Pinned", at + SETTLE_MS + 1)).toEqual({ write: null, mark: { left: true } });
  // A person cleared it after the mod wrote: also theirs.
  expect(nameStep(null, { wrote: "Pinned", was: null, at }, "Pinned", at + SETTLE_MS)).toEqual({ write: null, mark: { left: true } });
  // Theirs stays theirs, whatever the pane carries later, a clear included.
  for (const cur of [null, "Pinned", "notes"]) expect(nameStep(cur, { left: true }, "Pinned", at)).toEqual({ write: null, mark: undefined });
  // Named before the mod wrote anything: a person's.
  expect(nameStep("my build", undefined, "Pinned", at)).toEqual({ write: null, mark: { left: true } });
  // A name already there with no record of the mod writing it is a person's, even the one wanted.
  expect(nameStep("Pinned", undefined, "Pinned", at)).toEqual({ write: null, mark: { left: true } });
  // A read soon after a write that still shows the name from before it: not drawn yet, so it waits.
  expect(nameStep(null, { wrote: "Pinned", was: null, at }, "Pinned", at + 100)).toEqual({ write: null, mark: undefined });
  expect(nameStep("Claude Code", { wrote: "Claude Code · Fix it", was: "Claude Code", at }, "Claude Code · Fix it", at + 100))
    .toEqual({ write: null, mark: undefined });
  // Nothing wanted (a Chat that has not found its session): nothing written.
  expect(nameStep(null, undefined, null, at)).toEqual({ write: null, mark: undefined });
});

test("a Herdr without pane.rename: no call, and the Pinned and Trajectory panes keep their heading rows", async () => {
  for (const cmds of [null, [{ name: "pane.split" }]]) {
    const { v, cx } = await openPane({ view: "pinned" }, { cmds });
    v.syncName(cx);
    expect(renames()).toEqual([]);
    expect(v.paneNamed).toBeFalsy();
    expect(v.floating()).toBe(false);
    const c = frame(v, cx);
    expect(ids(c)).toContain("th-pinned-heading");
    expect(words(c)).toContain("Pinned");
    const t = await openPane({ view: "trajectory" }, { cmds });
    t.v.syncName(t.cx);
    expect(renames()).toEqual([]);
    t.v.width = 700;
    t.v.paneW = 700;
    const d = frame(t.v, t.cx);
    expect(ids(d)).toContain("th-traj-heading");
    expect(words(d)).toContain("Trajectory");
  }
});

test("the Chat names its pane after its agent, then with the session's title, and remembers what it wrote", async () => {
  const { v, cx, p2 } = await openPane();
  // The made-up session has a title; first, one that has none yet.
  v.current().title = null;
  v.syncName(cx);
  expect(renames()).toEqual([{ pane: "p2", name: "Claude Code" }]);
  expect(p2.name).toBe("Claude Code");
  expect(state.shared[NAMES_KEY].p2).toMatchObject({ wrote: "Claude Code" });
  expect(v.paneNamed).toBe(true);
  // Again: nothing to write.
  H.log = [];
  v.syncName(cx);
  expect(renames()).toEqual([]);
  // The session's title arrives.
  v.current().title = "Fix the login form";
  v.syncName(cx);
  expect(renames()).toEqual([{ pane: "p2", name: "Claude Code · Fix the login form" }]);
  // The Chat has no name row to drop: its top floats with or without the name.
  expect(v.floating()).toBe(true);
});

test("a name a person set stays: before the mod wrote, after it wrote, and after a reload of the mod", async () => {
  // Set before the pane opened.
  let o = await openPane({ view: "pinned" }, { name: "my pins" });
  o.v.syncName(o.cx);
  expect(renames()).toEqual([]);
  expect(o.p2.name).toBe("my pins");
  expect(o.v.paneNamed).toBe(true); // Herdr's header shows it, so the heading row still goes
  expect(state.shared[NAMES_KEY].p2).toEqual({ left: true });

  // Set from the menu after the mod wrote.
  o = await openPane({ view: "pinned" });
  o.v.syncName(o.cx);
  expect(o.p2.name).toBe("📌 Pinned");
  o.p2.name = "review list";
  const real = Date.now;
  const t0 = real();
  try {
    Date.now = () => t0 + SETTLE_MS + 1;
    H.log = [];
    o.v.syncName(o.cx);
    expect(renames()).toEqual([]);
    expect(state.shared[NAMES_KEY].p2).toEqual({ left: true });
    // A clear from the menu later: still the person's.
    o.p2.name = null;
    o.v.syncName(o.cx);
    expect(renames()).toEqual([]);
    expect(o.v.paneNamed).toBe(false);
  } finally { Date.now = real; }

  // The mod reloads (a new copy, the same shared()): it does not take the pane back.
  const shared = state.shared;
  const again = await openPane({ view: "pinned" }, { name: null, shared });
  again.v.syncName(again.cx);
  expect(renames()).toEqual([]);
});

test("a remembered name for a pane that is gone is let go when the mod next writes", async () => {
  const { v, cx } = await openPane({ view: "trajectory" }, { shared: { [NAMES_KEY]: { p9: { wrote: "Pinned", was: null, at: 1 } } } });
  v.syncName(cx);
  expect(renames()).toEqual([{ pane: "p2", name: "Trajectory" }]);
  expect(Object.keys(state.shared[NAMES_KEY])).toEqual(["p2"]);
});

test("the Pinned pane, once named: no heading row; its count, unpin and All turns float at the top", async () => {
  const { v, cx } = await openPane({ view: "pinned" });
  const before = frame(v, cx);
  expect(ids(before)).toContain("th-pinned-heading");
  v.syncName(cx);
  expect(v.floating()).toBe(true);
  const c = frame(v, cx);
  const all = ids(c);
  expect(all).not.toContain("th-pinned-heading");
  expect(all).toContain("th-float");
  expect(all).toContain("th-pin-count");
  // Both buttons are drawn without the pointer in the pane: All turns is the way back.
  expect(v.paneHover).toBeFalsy();
  expect(all).toContain("th-pin");
  expect(all).toContain("th-pinned");
  expect(words(c)).toContain("All turns");
  expect(words(c)).toContain(v.headerText());
  // Every control the row had is still there.
  expect(v.headerButtons().map((b) => b[0])).toEqual(["th-pin", "th-pinned"]);
});

test("the Trajectory pane, once named: from 540 px its controls end the filter row; narrower the row keeps only its controls", async () => {
  const { v, cx } = await openPane({ view: "trajectory" });
  v.syncName(cx);
  expect(v.paneNamed).toBe(true);
  v.width = 700;
  v.paneW = 700;
  // The filter row's tail: what it is given to draw at its end (the recorder lists ids in the
  // order they are built, and the tail is built before the row).
  const bar = v.filterBar;
  let tail;
  v.filterBar = (...a) => { tail = a[5]; return bar.apply(v, a); };
  let c = frame(v, cx);
  expect(ids(c)).not.toContain("th-traj-heading");
  expect(words(c)).not.toContain("Trajectory");
  expect(ids(c)).toContain("th-traj-filters");
  expect(ids(c)).toContain("th-settings");
  expect(Array.isArray(tail) && tail.length).toBeGreaterThanOrEqual(2);
  // 420 px: no filter row, so the controls keep a row of their own, with no icon or word.
  v.width = 420;
  v.paneW = 420;
  c = frame(v, cx);
  expect(ids(c)).toContain("th-traj-heading");
  expect(ids(c)).toContain("th-settings");
  expect(ids(c)).not.toContain("th-traj-filters");
  expect(words(c)).not.toContain("Trajectory");
  // Under 200 px: the made-up session has a failed call, so the icon heading stays for its
  // red dot (with none, no heading: the next test).
  v.width = 150;
  v.paneW = 150;
  c = frame(v, cx);
  expect(v.ledger().totals.failed).toBeGreaterThan(0);
  expect(ids(c)).toContain("th-traj-icon-fails");
  expect(ids(c)).not.toContain("th-settings");
});

test("the Trajectory in the Chat's own pane keeps its heading and Chat button: the pane is still the Chat", async () => {
  const { v, cx } = await openPane();
  v.syncName(cx);
  v.traj = true;
  v.width = 700;
  v.paneW = 700;
  const c = frame(v, cx);
  expect(ids(c)).toContain("th-traj-heading");
  expect(ids(c)).toContain("th-traj-chat");
  expect(words(c)).toContain("Trajectory");
});

test("a named Trajectory pane under 200 px keeps its icon heading while calls failed, for the red dot, and drops it with none", async () => {
  const { v, cx } = await openPane({ view: "trajectory" });
  v.syncName(cx);
  v.width = 150;
  v.paneW = 150;
  const groups = v.current().turns.flatMap((x) => x.steps.filter((st) => st.k === "group"));
  expect(groups.length).toBeGreaterThan(0);
  const build = (fail) => {
    for (const g of groups) for (const info of g.info) info.f = false;
    if (fail) groups.at(-1).info[0].f = true;
    v.ledgerMemo = null;
    v.ledgerJob = null;
    v.turnLedger = new WeakMap();
    let c = frame(v, cx);
    for (let n = 0; v.ledgerJob && n < 100; n++) { cx.timers.splice(0).forEach((x) => x.fn(cx)); c = frame(v, cx); }
    return c;
  };
  let c = build(false);
  expect(v.ledger().totals.failed).toBe(0);
  expect(ids(c)).not.toContain("th-traj-heading");
  c = build(true);
  expect(v.ledger().totals.failed).toBe(1);
  expect(ids(c)).toContain("th-traj-heading");
  expect(ids(c)).toContain("th-traj-icon-fails");
});

test("the Pinned pane's empty note is as tall as its wrapped lines at every width, under the floating top too", async () => {
  const { v, cx } = await openPane({ view: "pinned" });
  v.syncName(cx);
  expect(v.floating()).toBe(true);
  const note = () => v.rows().find((r) => r.key === "pins:none");
  for (const w of [240, 300, 360, 480, 700, 1000]) {
    v.width = w;
    v.paneW = w;
    v.rowsMemo = null;
    const r = note();
    expect(r).toBeTruthy();
    // At least one 18 px line per (text width / 7 px) characters, plus 16 px of padding.
    const per = Math.floor(Math.max(40, v.inner() - 32) / 7);
    const lines = Math.ceil(r.text.length / per);
    expect(v.height(r)).toBeGreaterThanOrEqual(16 + 18 * lines);
    if (w <= 480) expect(v.height(r)).toBeGreaterThan(34);
  }
  // A one-line note keeps its 34 px.
  expect(v.estimate({ kind: "note", text: "No turns in this session yet" })).toBe(34);
});

test("the Pinned pane's own name carries the pin; a person's name still wins, and a Herdr without pane.rename gets nothing", async () => {
  expect(PINNED_NAME).toBe("📌 Pinned");
  let o = await openPane({ view: "pinned" });
  o.v.syncName(o.cx);
  expect(renames()).toEqual([{ pane: "p2", name: "📌 Pinned" }]);
  expect(o.p2.name).toBe("📌 Pinned");
  // The Trajectory and the Chat have no mark.
  const t = await openPane({ view: "trajectory" });
  t.v.syncName(t.cx);
  expect(renames()).toEqual([{ pane: "p2", name: "Trajectory" }]);
  // A pane an earlier build named plain "Pinned" (still its name) takes the pin.
  o = await openPane({ view: "pinned" }, { name: "Pinned", shared: { [NAMES_KEY]: { p2: { wrote: "Pinned", was: null, at: 1 } } } });
  o.v.syncName(o.cx);
  expect(renames()).toEqual([{ pane: "p2", name: "📌 Pinned" }]);
  // A person's name, set before or after: never replaced by the pinned one.
  for (const name of ["my pins", "Pinned"]) {
    o = await openPane({ view: "pinned" }, { name });
    o.v.syncName(o.cx);
    expect(renames()).toEqual([]);
    expect(o.p2.name).toBe(name);
  }
  // No pane.rename: nothing sent, the pane keeps its heading row as today.
  for (const cmds of [null, [{ name: "pane.split" }]]) {
    o = await openPane({ view: "pinned" }, { cmds });
    o.v.syncName(o.cx);
    expect(renames()).toEqual([]);
    expect(o.p2.name ?? null).toBe(null);
    expect(ids(frame(o.v, o.cx))).toContain("th-pinned-heading");
  }
});

test("a pane whose panes() entry has no name field is left alone, even where pane.rename is listed", async () => {
  const { v, cx, p2 } = await openPane({ view: "pinned" });
  delete p2.name;
  v.syncName(cx);
  expect(renames()).toEqual([]);
  expect("name" in p2).toBe(false);
  expect(v.paneNamed).toBeFalsy();
  expect(ids(frame(v, cx))).toContain("th-pinned-heading");
});

// Bun keeps the export names of the first mock of "herdr" in a run, so a file that mocks it with
// a list of stub names, run before this one, decides which names main.js can see: without
// "commands" the mod reads no pane.rename, and every pane here goes unnamed in the full suite.
test("every stub list of herdr's names in a test file carries all the names the harness gives main.js", () => {
  const want = ["exec", "hc", ...Object.keys(herdrRest())].sort();
  const dir = import.meta.dir;
  let lists = 0;
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".test.js"))) {
    const src = readFileSync(join(dir, f), "utf8");
    for (const m of src.matchAll(/mock\.module\("herdr", \(\) => \(\{([\s\S]*?)\}\)\);/g)) {
      if (!/\.map\(\(k\) => \[k, stub\]\)/.test(m[1])) continue; // a mock of one or two names only, not of the whole module
      lists++;
      // The stub list's names, and any it gives a body of its own (writeTextFile).
      const names = [...m[1].matchAll(/"([^"]+)"/g), ...m[1].matchAll(/^\s*(\w+):/gm)].map((x) => x[1]);
      expect({ f, missing: want.filter((k) => !names.includes(k)) }).toEqual({ f, missing: [] });
    }
  }
  expect(lists).toBeGreaterThanOrEqual(2);
});

test("main.js's herdr has commands() in this run, so two panes opened in a row both name themselves", async () => {
  const herdr = await import("herdr");
  expect(typeof herdr.commands).toBe("function");
  for (const view of ["pinned", "trajectory"]) {
    const { v, cx } = await openPane({ view });
    v.syncName(cx);
    expect(renames()).toEqual([{ pane: "p2", name: view === "pinned" ? PINNED_NAME : "Trajectory" }]);
  }
});

test("a Chat a person named after its agent before the mod's first pass keeps that name when the session's title comes", async () => {
  const { v, cx, p2 } = await openPane({}, { name: "Claude Code" });
  v.current().title = null;
  v.syncName(cx);
  expect(renames()).toEqual([]);
  expect(state.shared[NAMES_KEY].p2).toEqual({ left: true });
  v.current().title = "login flake";
  v.syncName(cx);
  expect(renames()).toEqual([]);
  expect(p2.name).toBe("Claude Code");
});
