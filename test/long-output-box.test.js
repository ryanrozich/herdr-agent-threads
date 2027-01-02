// bun test: a command's long output in its box under the call. On a slow computer Herdr stops a
// draw that makes an element for each of up to 400 lines, and the box then stayed empty. Made-up
// lines only.
import { expect, test } from "bun:test";
import { OUT, outLines } from "../mods/agent-threads/ui.js";
import { fixture, H, pane, setup, theme } from "./render-harness.js";

setup();

// What the box of an output is drawn with: its words, and how many calls that took.
async function box(out, shown) {
  const { v } = await pane(fixture("--only", "1"));
  const b = outLines(out, true, 0);
  const r = { kind: "cout", key: "co:0:1:0:0", si: 0, id: "toolu_a1", name: "Bash", st: "ok", box: b, rows: b.lines.length, shown: shown ?? Math.min(OUT.SHOW, b.lines.length) };
  let calls;
  H.rec = [];
  try { v.partContent(theme, r); calls = H.rec; } finally { H.rec = null; }
  return { words: calls.filter((c) => c[0] === "child" && typeof c[1] === "string").map((c) => c[1]), calls: calls.length };
}
const lines = (n) => Array.from({ length: n }, (_, i) => `line ${i + 1}: the cart total agrees`);

test("the box of a long output is drawn with the lines in view only, and takes no longer than a short one's", async () => {
  const short = await box(lines(OUT.SHOW).join("\n"));
  const long = await box(lines(OUT.MAX).join("\n"));
  expect(long).toEqual(short);
  expect(long.words).toEqual([lines(OUT.SHOW).join("\n")]);
});

test("Show all draws every line, in one piece", async () => {
  const all = await box(lines(OUT.MAX).join("\n"), OUT.MAX);
  expect(all.words).toEqual([lines(OUT.MAX).join("\n")]);
  expect(all.calls).toBe((await box("one line")).calls);
});

test("empty lines, blanks at a line's start and each line's own folder stay as they are", async () => {
  const { v } = await pane(fixture("--only", "1"));
  const dir = v.workFolder() ?? "/tmp/acme-web";
  const { workFolder } = Object.getPrototypeOf(v);
  Object.getPrototypeOf(v).workFolder = () => dir;
  try {
    const { words } = await box(["first", "", "  two blanks", "\ta tab", `${dir}/cart.ts:1`, `${dir}/cart.ts:2`, dir, dir, `at ${dir}/a.ts`].join("\n"));
    expect(words).toEqual(["first\n\n  two blanks\n    a tab\ncart.ts:1\ncart.ts:2\n.\n.\nat a.ts"]);
  } finally { Object.getPrototypeOf(v).workFolder = workFolder; }
});

test("an output with no words says so", async () => {
  expect((await box("")).words).toEqual(["No output"]);
});
