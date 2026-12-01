// bun test: the Trajectory's rows and detail as drawn, on the render harness
// (test/render-harness.js). A shell call's row leaves out a leading cd to the session's own
// folder and keeps another folder's last name, dim, before the command. Made-up calls only.
import { test, expect } from "bun:test";
import { frame, H, handlerAfterId, hostReads, scripted, setup } from "./render-harness.js";
import { compactRow, detailOf } from "../mods/agent-threads/ledger.js";

setup();

const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0) + s * 1000).toISOString();
// One turn with a call of each input, in the Trajectory w px wide with its detail closed: in the
// Chat's own pane, or (bottom) in its own along the bottom. Each row's own element calls in the
// last frame are in drawn, by the row's key.
async function rowsPane(calls, { cwd = "/work/demo", w = 960, bottom = false } = {}) {
  const ev = [{ k: "p", o: "human", t: "Run the checks", ts: at(0) }];
  // Each call has its result, so its row is an ordinary call's: since main's turn ends (#322),
  // a call with no result in an ended turn is "no result", drawn faint.
  calls.forEach(([n, input], i) => ev.push({ k: "u", n, id: `toolu_${i}`, in: input, ts: at(i + 1) }, { k: "x", id: `toolu_${i}`, ts: at(i + 1.5), f: false }));
  ev.push({ k: "t", t: "All done." }, { k: "d", ms: 90000, ts: at(90) });
  const { v, cx } = await scripted(ev);
  v.debug = false;
  v.res = { ...v.res, cwd };
  v.width = w;
  v.paneW = w;
  v.enterTraj();
  v.trajPane = bottom;
  v.trajDock = bottom ? "bottom" : "right";
  v.tdetail = false;
  const drawn = new Map();
  const real = v.ledgerRow;
  v.ledgerRow = function (t, r, ...rest) {
    const from = H.rec?.length ?? 0;
    const out = real.call(this, t, r, ...rest);
    if (H.rec) drawn.set(r?.key, { t, calls: H.rec.slice(from) });
    return out;
  };
  return { v, cx, drawn };
}
const callRows = (v) => v.ledgerRows().filter((r) => r.tool);
const words = (c) => c.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);

test("a Bash row leaves out a cd to the session's folder, and draws another folder's last name dim before the command", async () => {
  const { v, cx, drawn } = await rowsPane([
    ["Bash", "cd /work/demo && bun test cart"], ["Bash", "cd /work/docs-site && npm run lint"], ["Bash", "bun run build"],
  ]);
  frame(v, cx);
  const [own, other, plain] = callRows(v).map((r) => drawn.get(r.key));
  expect(words(own.calls)).toContain("bun test cart");
  expect(words(own.calls).some((x) => /cd |demo/.test(x))).toBe(false);
  // The folder's name comes after the tool's and before the command, in the dim colour.
  const w = words(other.calls);
  const i = w.indexOf("docs-site");
  expect(i).toBeGreaterThan(0);
  expect([w[i - 1], w[i + 1]]).toEqual(["Bash", "npm run lint"]);
  const k = other.calls.findIndex((e) => e[0] === "child" && e[1] === "docs-site");
  expect(other.calls.slice(0, k).filter((e) => e[0] === "text_color").at(-1)).toEqual(["text_color", other.t.dim]);
  const j = other.calls.findIndex((e) => e[0] === "child" && e[1] === "npm run lint");
  expect(other.calls.slice(0, j).filter((e) => e[0] === "text_color").at(-1)).toEqual(["text_color", other.t.muted]);
  // A row with no folder to name draws no element for one: as many as a command with no cd.
  // The name is one element more, which records two child calls: the row's words take the
  // element, and the element takes the name.
  const n = (c) => c.filter((e) => e[0] === "child").length;
  expect(n(own.calls)).toBe(n(plain.calls));
  expect(n(other.calls)).toBe(n(plain.calls) + 2);
});

test("only a shell call's row loses its cd: a Read, an Edit, a search and an MCP call keep their words", async () => {
  const text = "cd /work/demo && bun test";
  const { v, cx, drawn } = await rowsPane([["Read", text], ["Edit", text], ["Grep", text], ["mcp__notes__add", text], ["Bash", text]]);
  frame(v, cx);
  expect(callRows(v).map((r) => [r.tool, words(drawn.get(r.key).calls).includes(text)]))
    .toEqual([["Read", true], ["Edit", true], ["Grep", true], ["mcp__notes__add", true], ["Bash", false]]);
});

test("the row's data, its compact tooltip and its detail keep the whole command", async () => {
  const text = "cd /work/demo && bun test cart";
  const { v, cx, drawn } = await rowsPane([["Bash", text]]);
  frame(v, cx);
  const [r] = callRows(v);
  expect(words(drawn.get(r.key).calls)).toContain("bun test cart");
  expect(r.text).toBe(text);
  expect(detailOf(r).text).toBe(text);
  expect(compactRow(r, 150, 150).tip).toContain(text);
  // Drawn: with the row selected and the detail open, the detail has all of it.
  v.tsel = r.key;
  v.tdetail = true;
  const c = frame(v, cx);
  const from = c.findIndex((e) => e[0] === "id" && e[1] === "th-traj-detail-body");
  expect(from).toBeGreaterThan(-1);
  expect(words(c.slice(from))).toContain(text);
});

test("with no folder found for the session, the terminal's own is used; with neither, the folder's name shows", async () => {
  const { v, cx, drawn } = await rowsPane([["Bash", "cd /work/demo && bun test cart"]], { cwd: null });
  frame(v, cx);
  const [r] = callRows(v);
  expect(words(drawn.get(r.key).calls)).toContain("demo");
  H.state.terminals[0].cwd = "/work/demo";
  frame(v, cx);
  expect(words(drawn.get(r.key).calls)).not.toContain("demo");
  expect(words(drawn.get(r.key).calls)).toContain("bun test cart");
});

// Passes before the rows' change too: it holds the folder to one look a frame.
test("a frame asks Herdr for the terminals no more often with 60 shell rows than with one", async () => {
  const reads = async (n) => {
    const { v, cx } = await rowsPane(Array.from({ length: n }, () => ["Bash", "cd /work/demo && bun test cart"]), { cwd: null });
    frame(v, cx);
    expect(callRows(v).length).toBe(n);
    hostReads.terminals = 0;
    frame(v, cx);
    return hostReads.terminals;
  };
  const one = await reads(1);
  expect(await reads(60)).toBe(one);
});

const OTHER = "cd /work/docs-site && npm run lint";
const named = (v, drawn) => words(drawn.get(callRows(v)[0].key).calls).includes("docs-site");

test("in a list of 329 px a Bash row is its command alone, at 330 px the folder's name is before it, and the detail has the whole command at both", async () => {
  for (const bottom of [false, true]) {
    for (const w of [329, 330]) {
      const { v, cx, drawn } = await rowsPane([["Bash", OTHER], ["Bash", "cd /work/demo && bun test cart"], ["Bash", "bun run build"]], { w, bottom });
      frame(v, cx);
      expect([bottom, w, v.rowW(), v.trajShape().listW]).toEqual([bottom, w, w, w]);
      const [other, own, plain] = callRows(v).map((r) => drawn.get(r.key).calls);
      // The name's element is two child calls (as in the first test).
      const n = (c) => c.filter((e) => e[0] === "child").length;
      expect([bottom, w, words(other).includes("docs-site"), words(other).includes("npm run lint")]).toEqual([bottom, w, w === 330, true]);
      expect([bottom, w, n(other) - n(plain), n(own) - n(plain)]).toEqual([bottom, w, w === 330 ? 2 : 0, 0]);
      expect([words(own).includes("bun test cart"), words(other).some((x) => x.includes("cd "))]).toEqual([true, false]);
      // The row keeps the whole command, and so does the detail where there is one (along the
      // bottom, from 700 px).
      const [r] = callRows(v);
      expect([r.text, detailOf(r).text]).toEqual([OTHER, OTHER]);
      v.tsel = r.key;
      v.tdetail = true;
      const c = frame(v, cx);
      const from = c.findIndex((e) => e[0] === "id" && e[1] === "th-traj-detail-body");
      expect([bottom, w, from > -1]).toEqual([bottom, w, !bottom]);
      if (!bottom) expect(words(c.slice(from))).toContain(OTHER);
    }
  }
});

test("the folder's name goes by the list's width, not the pane's: a 329 px list in a 960 px pane leaves it out", async () => {
  const { v, cx, drawn } = await rowsPane([["Bash", OTHER]]);
  const real = v.rowW;
  for (const w of [329, 330]) {
    v.rowW = () => w;
    frame(v, cx);
    expect([w, named(v, drawn)]).toEqual([w, w === 330]);
  }
  v.rowW = real;
  // The width the rows read is on the list's side of 330 px in every layout: along the bottom
  // it is the list's, and elsewhere the pane's, which a list beside the detail is 600 px of or more.
  for (const bottom of [false, true]) {
    v.trajPane = bottom;
    v.trajDock = bottom ? "bottom" : "right";
    for (const open of [false, true]) {
      v.tdetail = open;
      for (let w = 200; w <= 1400; w++) {
        v.paneW = w;
        const at = [bottom, open, w];
        expect([...at, v.rowW() < 330]).toEqual([...at, v.trajShape().listW < 330]);
      }
    }
  }
});

test("a 1 px size change across 330 px counts both ways, in the Chat's own pane and along the bottom", async () => {
  for (const bottom of [false, true]) {
    for (const [from, to] of [[330, 329], [329, 330]]) {
      const { v, cx, drawn } = await rowsPane([["Bash", OTHER]], { w: from, bottom });
      const c = frame(v, cx);
      const at = [bottom, from, to];
      expect([...at, named(v, drawn)]).toEqual([...at, from === 330]);
      handlerAfterId(c, "threads-root", "on_size_change")({ width: to, height: 400 }, cx);
      expect([...at, v.paneW]).toEqual([...at, to]);
      frame(v, cx);
      expect([...at, named(v, drawn)]).toEqual([...at, to === 330]);
    }
  }
});

const tipsOf = (v, drawn) => callRows(v).map((r) => drawn.get(r.key).calls.filter((e) => e[0] === "tooltip").map((e) => e[1]));

test("a row whose cd goes to another folder has the whole command as its tooltip at every width and dock, and no other row has one", async () => {
  const cut = "cd /work/design-notes2 && ls";
  const path = "cd /work/one/two/three/docs && ls";
  const calls = [
    ["Bash", OTHER], ["Bash", cut], ["Bash", path], ["Bash", "cd ~ && ls"],
    ["Bash", "cd /work/demo && bun test cart"], ["Bash", "bun run build"], ["Bash", "cd .. && ls"], ["Bash", "cd $HOME && ls"],
    ["Read", OTHER], ["Edit", OTHER], ["Grep", OTHER], ["mcp__notes__add", OTHER],
  ];
  const none = calls.slice(4).map(() => []);
  for (const bottom of [false, true]) {
    for (const w of [200, 329, 330, 420, 500, 699, 960]) {
      const { v, cx, drawn } = await rowsPane(calls, { w, bottom });
      frame(v, cx);
      expect([bottom, w, tipsOf(v, drawn)]).toEqual([bottom, w, [[OTHER], [cut], [path], ["cd ~ && ls"], ...none]]);
    }
  }
  // With the detail open, at its right and under the list: the same.
  for (const [w, open] of [[960, true], [960, false], [500, true]]) {
    const { v, cx, drawn } = await rowsPane(calls, { w });
    v.tdetail = open;
    frame(v, cx);
    expect([w, open, tipsOf(v, drawn)]).toEqual([w, open, [[OTHER], [cut], [path], ["cd ~ && ls"], ...none]]);
  }
  // A compact row keeps the tooltip it has.
  const { v, cx, drawn } = await rowsPane(calls, { w: 150 });
  frame(v, cx);
  expect(tipsOf(v, drawn)).toEqual(callRows(v).map((r) => [compactRow(r, 152, 150).tip]));
});

test("a row's tooltip is the command as the reader keeps it: up to 120 characters, a run of spaces or a new line as one space", async () => {
  const typed = `cd  /work/docs-site   &&\n  npm   run lint -- --fix ${"src/panel ".repeat(20)}end`;
  expect(typed.length).toBeGreaterThan(120);
  const kept = typed.slice(0, 120).replace(/\s+/g, " ").trim();
  for (const w of [329, 960]) {
    const { v, cx, drawn } = await rowsPane([["Bash", typed], ["Bash", "cd /work/docs-site && npm run lint"]], { w });
    frame(v, cx);
    const [r] = callRows(v);
    expect([w, r.text, detailOf(r).text]).toEqual([w, kept, kept]);
    expect([w, tipsOf(v, drawn)]).toEqual([w, [[kept], ["cd /work/docs-site && npm run lint"]]]);
    expect(kept.startsWith("cd /work/docs-site && npm run lint -- --fix src/panel")).toBe(true);
    expect([kept.length <= 120, /\s\s|\n/.test(kept)]).toEqual([true, false]);
  }
});
