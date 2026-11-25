// bun test: the Trajectory's rows and detail as drawn, on the render harness
// (test/render-harness.js). A shell call's row leaves out a leading cd to the session's own
// folder and keeps another folder's last name, dim, before the command. Made-up calls only.
import { test, expect } from "bun:test";
import { frame, H, hostReads, scripted, setup } from "./render-harness.js";
import { compactRow, detailOf } from "../mods/agent-threads/ledger.js";

setup();

const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0) + s * 1000).toISOString();
// One turn with a call of each input, in the Trajectory at 960 px with its detail closed. Each
// row's own element calls in the last frame are in drawn, by the row's key.
async function rowsPane(calls, { cwd = "/work/demo" } = {}) {
  const ev = [{ k: "p", o: "human", t: "Run the checks", ts: at(0) }];
  calls.forEach(([n, input], i) => ev.push({ k: "u", n, id: `toolu_${i}`, in: input, ts: at(i + 1) }));
  ev.push({ k: "t", t: "All done." }, { k: "d", ms: 90000, ts: at(90) });
  const { v, cx } = await scripted(ev);
  v.debug = false;
  v.res = { ...v.res, cwd };
  v.width = 960;
  v.paneW = 960;
  v.enterTraj();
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
  const n = (c) => c.filter((e) => e[0] === "child").length;
  expect(n(own.calls)).toBe(n(plain.calls));
  expect(n(other.calls)).toBe(n(plain.calls) + 1);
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
