// bun test: a call's Input and Output keep their lines in the Trajectory's detail and scroll
// sideways, in every place the detail is drawn (issue 392). Render harness, made-up calls only.
import { test, expect } from "bun:test";
import { frame, ownOf, scripted, setup } from "./render-harness.js";
import { callView } from "../mods/agent-threads/detail.js";

setup();

const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0) + s * 1000).toISOString();
// A command's help: 42 lines in columns, the longest 96 characters.
const HELP = [
  "Usage: acme-cli [options] <command> [args]",
  "",
  "Commands:",
  ...Array.from({ length: 36 }, (_, i) => `  ${`task-${String(i + 1).padStart(2, "0")}`.padEnd(14)}${`--flag-${i + 1}`.padEnd(16)}Runs step ${i + 1} of the build for the acme-web storefront`.slice(0, 96)),
  "",
  "Options:",
  "  -h, --help    Show this help",
].join("\n");
const CMD = `bun run build --filter acme-web --out dist/storefront --sourcemap --minify --target es2022 ${"--define FLAG=1 ".repeat(3)}`.trim().padEnd(140, "x");
// The places a detail is drawn in: [name, width, in a Trajectory pane, its dock].
const PLACES = [["under", 600, false, "right"], ["right", 960, false, "right"], ["right, own pane", 1094, true, "right"], ["bottom", 1213, true, "bottom"]];
// A Trajectory with its detail open on one Bash call, read: input cmd, result out.
async function detailPane([, w, trajPane, dock], { cmd = "acme-cli --help", out = HELP, rootH = 720 } = {}) {
  const ev = [{ k: "p", o: "human", t: "Show the help", ts: at(0) },
    { k: "u", n: "Bash", id: "toolu_1", in: cmd, ts: at(1) }, { k: "x", id: "toolu_1", ts: at(1.5), f: false },
    { k: "t", t: "Done." }, { k: "d", ms: 9000, ts: at(9) }];
  const { v, cx } = await scripted(ev);
  v.debug = false;
  v.res = { ...v.res, cwd: "/work/demo" };
  v.width = w;
  v.paneW = w;
  v.enterTraj();
  v.trajPane = trajPane;
  v.trajDock = dock;
  v.rootH = rootH;
  v.tlistH = 526;
  v.tdetail = true;
  // Selected twice, a frame apart: a Trajectory pane's first frame follows the newest row.
  for (let k = 0; k < 2; k++) {
    v.tsel = v.ledgerRows().find((r) => r.tool).key;
    frame(v, cx);
  }
  const e = { st: "ok", input: cmd, whole: cmd, wholeLen: cmd.length, out, lines: out.split("\n").length, err: false };
  v.calls.set(v.dwant.key, { ...e, view: callView(e, true) });
  return { v, cx };
}
const has = (c, id) => c.some((e) => e[0] === "id" && e[1] === id);
const names = (c, id) => (has(c, id) ? ownOf(c, id).map((e) => e[0]) : []);
const childOf = (c, id) => (has(c, id) ? ownOf(c, id).find((e) => e[0] === "child")?.[1] ?? null : null);
const scrollOf = (c) => c.find((e) => e[0] === "id" && String(e[1]).startsWith("th-traj-detail-scroll"))?.[1] ?? null;
const SIDEWAYS = ["overflow_scrollbar", "overflow_scroll", "overflow_x_scrollbar", "overflow_x_scroll"];

test("A result laid out in columns keeps its lines, and the detail scrolls sideways to their ends", async () => {
  for (const p of PLACES) {
    const { v, cx } = await detailPane(p);
    v.dtab = "result";
    const c = frame(v, cx);
    // Each line of the result is one line: the text is the source lines as they are, drawn
    // without wrapping, and its box is as wide as its longest line.
    expect([p[0], childOf(c, "th-traj-out-text")]).toEqual([p[0], HELP]);
    const text = names(c, "th-traj-out-text");
    expect([p[0], text.includes("whitespace_nowrap"), text.includes("flex_none")]).toEqual([p[0], true, true]);
    const box = names(c, "th-traj-out-box");
    expect([p[0], box.includes("self_start"), box.includes("flex_none"), box.includes("min_w")]).toEqual([p[0], true, true, false]);
    // The reader can scroll sideways to see the end of a long line.
    const scroll = names(c, scrollOf(c));
    expect([p[0], scroll.some((n) => SIDEWAYS.includes(n))]).toEqual([p[0], true]);
  }
});

test("The Input tab keeps a 140 character command on one line that scrolls sideways", async () => {
  for (const p of PLACES) {
    const { v, cx } = await detailPane(p, { cmd: CMD });
    v.dtab = "input";
    const c = frame(v, cx);
    expect([p[0], CMD.length, childOf(c, "th-traj-in-text")]).toEqual([p[0], 140, CMD]);
    const text = names(c, "th-traj-in-text");
    expect([p[0], text.includes("whitespace_nowrap"), text.includes("flex_none"), text.includes("self_start")]).toEqual([p[0], true, true, true]);
    expect([p[0], names(c, scrollOf(c)).some((n) => SIDEWAYS.includes(n))]).toEqual([p[0], true]);
  }
});

test("Around a text wider than the detail, the Timing tab's rows, the line that says which rows are shown and the $ line keep the detail's width", async () => {
  // 200 lines: more than the detail's window of 160 rows, so a line under them says which rows
  // these are, once the pane's 120 ms timer has made the result's pages (pagepane.js pageTick).
  const long = Array.from({ length: 200 }, (_, i) => `${String(i + 1).padStart(3)}  ${"wide column ".repeat(12)}`).join("\n");
  for (const p of PLACES) {
    const { v, cx } = await detailPane(p, { out: long });
    v.dtab = "result";
    v.dwant.at -= 200;
    cx.everies.find((x) => x.ms === 120).fn(cx);
    let c = frame(v, cx);
    const want = (id) => ownOf(c, id).find((e) => e[0] === "w")?.[1] ?? null;
    // That line stays in the detail's width while the lines run past it.
    expect([p[0], childOf(c, "th-traj-out-text")]).toEqual([p[0], long.split("\n").slice(0, 160).join("\n")]);
    const cutW = want("th-traj-out-page");
    const dollarW = want("th-traj-out-dollar");
    expect([p[0], typeof cutW, cutW === dollarW, cutW > 0 && cutW < p[1]]).toEqual([p[0], "number", true, true]);
    // Under the list the detail is the pane's width, less 12 px of padding at each side.
    if (p[0] === "under") expect(cutW).toBe(600 - 24);
    v.dtab = "timing";
    c = frame(v, cx);
    expect([p[0], want("th-traj-sheet-row-0-0")]).toEqual([p[0], cutW]);
    v.dtab = "input";
    c = frame(v, cx);
    // The button line (Copy and Open in viewer) is outside the area that scrolls sideways.
    const scroll = c.findIndex((e) => e[0] === "id" && String(e[1]).startsWith("th-traj-detail-scroll"));
    const buttons = c.findIndex((e) => e[0] === "id" && e[1] === "th-traj-detail-buttons");
    if (buttons >= 0) expect([p[0], buttons > scroll, names(c, "th-traj-detail-buttons").some((n) => SIDEWAYS.includes(n))]).toEqual([p[0], true, false]);
  }
});
