// bun test: the Trajectory's rows and detail as drawn, on the render harness
// (test/render-harness.js). A shell call's row leaves out a leading cd to the session's own
// folder and keeps another folder's last name, dim, before the command. Made-up calls only.
import { test, expect } from "bun:test";
import { frame, H, handlerAfterId, hostReads, overlays, scripted, setup } from "./render-harness.js";
import { compactRow, detailOf } from "../mods/agent-threads/ledger.js";
import { callView, dollarText } from "../mods/agent-threads/detail.js";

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
  // The detail has tabs: the whole command is on its Input tab.
  v.dtab = "input";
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
      // Under the list the detail has tabs: the command is on its Input tab.
      v.dtab = "input";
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
  // At 200 px the 15 characters of the MCP tool's name have 12 columns, so the row cuts the name
  // and has it whole as its tooltip (detail.js rowTool); every wider row shows it whole.
  const at200 = [...none.slice(0, -1), ["mcp__notes__add"]];
  for (const bottom of [false, true]) {
    for (const w of [200, 329, 330, 420, 500, 699, 960]) {
      const { v, cx, drawn } = await rowsPane(calls, { w, bottom });
      frame(v, cx);
      expect([bottom, w, tipsOf(v, drawn)]).toEqual([bottom, w, [[OTHER], [cut], [path], ["cd ~ && ls"], ...(w === 200 ? at200 : none)]]);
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

// ---- slice 2: a call's Input and Output in the detail ----
// The Trajectory w px wide with the detail open on the first call (under the list below 900 px,
// with tabs), its read landed as entry (or not, with none).
async function callDetailPane(entry, { w = 600, rootH = 720, i = 0 } = {}) {
  const { v, cx } = await rowsPane([["Bash", "cd /work/docs-site && npm run lint"], ["Read", "src/cart.ts"], ["Bash", "bun run build"]], { w });
  v.rootH = rootH;
  v.tdetail = true;
  // A call opens on Summary; what is tested here is Output.
  v.dtab = "result";
  frame(v, cx);
  v.tsel = callRows(v)[i].key;
  frame(v, cx);
  if (entry) v.calls.set(v.dwant.key, { ...entry, view: callView(entry, v.dwant.shell) });
  return { v, cx };
}
const LINT = { st: "ok", input: "cd /work/docs-site && npm run lint", whole: "cd /work/docs-site && npm run lint", wholeLen: 34, out: "src/a.ts: 2 problems\nsrc/b.ts: clean\n2 problems", lines: 3, err: false };
const after = (c, id) => c.slice(Math.max(0, c.findIndex((e) => e[0] === "id" && e[1] === id)));
const has = (c, id) => c.some((e) => e[0] === "id" && e[1] === id);

test("under the list a call's detail has its heading line, Input and Output tabs with the line count, and Output has the $ line and the text", async () => {
  const { v, cx } = await callDetailPane(LINT);
  const c = frame(v, cx);
  expect(has(c, "th-traj-tabs")).toBe(true);
  expect(words(after(c, "th-traj-tab-input"))[0]).toBe("Input");
  expect(words(after(c, "th-traj-tab-result"))[0]).toBe("Output 3");
  // The heading: the tag, the tool's name, then the figures; no line count there.
  const head = words(after(c, "th-traj-detail")).slice(0, 4);
  expect(head[0]).toBe("Tool");
  expect(head[1]).toBe("Bash");
  expect(head.some((x) => /lines?$/.test(x))).toBe(false);
  // Output: the dim $ line, then the output.
  const body = words(after(c, "th-traj-detail-body"));
  expect(body[0]).toBe("$ cd /work/docs-site && npm run lint");
  expect(body).toContain(LINT.out);
  expect(v.trajReport().call).toMatchObject({ tabs: true, tab: "result", labels: { input: "Input", result: "Output 3" } });
});

test("] and [ step the tabs, Input shows the whole input, and the tab picked stays for the next call", async () => {
  const { v, cx } = await callDetailPane(LINT);
  frame(v, cx);
  // ] from Output is Timing, then Thinking (no text comes before this call), then round to Summary and Input.
  expect(v.ledgerAction("ltabNext", cx)).toBe(true);
  expect(v.dtab).toBe("timing");
  expect(v.ledgerAction("ltabNext", cx)).toBe(true);
  expect(v.dtab).toBe("thinking");
  expect(v.ledgerAction("ltabNext", cx)).toBe(true);
  expect(v.dtab).toBe("summary");
  expect(v.ledgerAction("ltabNext", cx)).toBe(true);
  let c = frame(v, cx);
  // The body's words: the input alone (the call's fields are the Timing tab's), tall or short.
  const at = (id) => c.findIndex((e) => e[0] === "id" && e[1] === id);
  const parts = () => {
    expect(at("th-traj-detail-fields")).toBe(-1);
    expect(at("th-traj-detail-body")).toBeGreaterThan(-1);
    return words(c.slice(at("th-traj-detail-body")));
  };
  const whole = () => {
    const b = parts();
    expect(b[0]).toBe(LINT.whole);
    expect([b.filter((x) => x === LINT.whole).length, b.filter((x) => x.includes(LINT.out.split("\n")[0]))]).toEqual([1, []]);
  };
  whole();
  const sizes = [v.tlistH, v.rootH];
  [v.tlistH, v.rootH] = [165, 400];
  c = frame(v, cx);
  whole();
  [v.tlistH, v.rootH] = sizes;
  c = frame(v, cx);
  expect(words(after(c, "th-traj-detail-body")).some((x) => x.startsWith("$ "))).toBe(false);
  v.tsel = callRows(v)[1].key;
  c = frame(v, cx);
  expect(v.dtab).toBe("input");
  // Not read yet: the row's own text, and that it is reading.
  expect(parts().slice(0, 2)).toEqual(["src/cart.ts", "Reading…"]);
  expect(parts().filter((x) => x === "src/cart.ts").length).toBe(1);
  expect(v.ledgerAction("ltabPrev", cx)).toBe(true);
  expect(v.dtab).toBe("summary");
  expect(v.ledgerAction("ltabPrev", cx)).toBe(true);
  expect(v.dtab).toBe("thinking");
  expect(v.ledgerAction("ltabPrev", cx)).toBe(true);
  expect(v.dtab).toBe("timing");
  expect(v.ledgerAction("ltabPrev", cx)).toBe(true);
  expect(v.dtab).toBe("result");
});

test("Copy on Output copies the output only, never the $ line; on Input the whole input", async () => {
  const { v, cx } = await callDetailPane(LINT);
  let c = frame(v, cx);
  handlerAfterId(c, "th-traj-detail-copy", "on_click")(null, cx);
  expect(cx.clip).toBe(LINT.out);
  v.dtab = "input";
  c = frame(v, cx);
  handlerAfterId(c, "th-traj-detail-copy", "on_click")(null, cx);
  expect(cx.clip).toBe(LINT.whole);
});

test("o and Open in viewer open the call's output in the viewer; with no result they do nothing", async () => {
  const { v, cx } = await callDetailPane(LINT);
  const c = frame(v, cx);
  const n = overlays.length;
  expect(v.ledgerAction("lview", cx)).toBe(true);
  expect(overlays.length).toBe(n + 1);
  expect(overlays.at(-1).props.output.text).toBe(LINT.out);
  handlerAfterId(c, "th-traj-detail-view", "on_click")(null, cx);
  expect(overlays.length).toBe(n + 2);
  const none = await callDetailPane(null);
  frame(none.v, none.cx);
  const m = overlays.length;
  expect(none.v.ledgerAction("lview", none.cx)).toBe(false);
  expect(overlays.length).toBe(m);
  // With the detail closed, o, [ and ] pass on.
  none.v.tdetail = false;
  frame(none.v, none.cx);
  expect(["lview", "ltabNext", "ltabPrev"].map((k) => none.v.ledgerAction(k, none.cx))).toEqual([false, false, false]);
});

test("a tab with nothing to show says why, drawn from the entry", async () => {
  const say = async (entry, tab = "result") => {
    const { v, cx } = await callDetailPane(entry);
    v.dtab = tab;
    return words(after(frame(v, cx), "th-traj-detail-body"));
  };
  expect(await say(null)).toContain("Reading…");
  expect(await say({ st: "err" })).toContain("Could not read this call");
  expect(await say({ ...LINT, out: "", lines: 1 })).toContain("No output");
  expect(await say({ ...LINT, out: undefined, lines: undefined })).toContain("No result yet");
  // No whole input (an agent calls.sh reads none for): the summary, said so.
  const sum = await say({ st: "ok", whole: null, input: "cd /work/docs-site && npm run lint", out: "ok", lines: 1 }, "input");
  expect(sum).toContain("The summary only: Threads does not read this agent's whole input");
});

test("the $ line takes two lines in a tall detail and one in the 291 px pane's", async () => {
  const cmd = `npm run lint -- ${"src/panel ".repeat(40)}`.trim();
  const entry = { ...LINT, input: cmd, whole: cmd, wholeLen: cmd.length };
  for (const [rootH, rows] of [[720, 2], [291, 1]]) {
    const { v, cx } = await callDetailPane(entry, { rootH });
    const body = words(after(frame(v, cx), "th-traj-detail-body"));
    expect([rootH, body[0]]).toEqual([rootH, dollarText(cmd, v.pw(), rows)]);
  }
});

test("a turn's heading row has no call: its detail opens on its fields, with Turn and Timing as its tabs", async () => {
  const { v, cx } = await callDetailPane(LINT);
  v.tsel = v.ledgerRows().find((r) => r.kind === "trh").key;
  const c = frame(v, cx);
  expect(v.dwant).toBe(null);
  expect(has(c, "th-traj-detail")).toBe(true);
  expect(v.trajReport().tabs).toMatchObject({ kind: "turn", list: ["turn", "timing"], tab: "turn" });
  expect(has(c, "th-traj-tab-input")).toBe(false);
});
