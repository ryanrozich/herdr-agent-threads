// The Inspector's Message tab draws the model's own words, a text between calls or the reply, as
// Markdown with the Chat's view (tabview.js modelText, thinkmd.js). Made-up sessions only.
import { expect, test } from "bun:test";
import { frame, frameTree, scripted, setup, views } from "./render-harness.js";
import { MSG_MD, tabMd, words } from "./thinking-words.js";

setup();
const idx = (c, id) => c.findIndex((e) => e[0] === "id" && e[1] === id);
const has = (c, id) => idx(c, id) >= 0;
const press = (c, id, cx) => c.slice(idx(c, id)).find((e) => e[0] === "on_click")[1]({ stop_propagation() {} }, cx);
const ts = (s) => `2026-11-01T09:00:${String(s).padStart(2, "0")}Z`;
const RICH = "**Counted.**\n\n- `shelf-a` has 12\n- shelf-b has 9\n\n## Then\n\n```js\nconst n = 21;\n```\n\nSee [the guide](https://example.com/guide).";
async function pane(reply = RICH, note = "**Looking** at `shelf-b`.") {
  const { v, cx } = await scripted([{ k: "p", o: "human", t: "Count **all** shelves", ts: ts(0) }, { k: "t", t: note },
    { k: "u", n: "Bash", id: "toolu_1", in: "ls", ts: ts(1) }, { k: "x", id: "toolu_1", ts: ts(2), f: false }, { k: "t", t: reply }, { k: "d", ms: 9000, ts: ts(9) }]);
  Object.assign(v, { width: 960, paneW: 960 });
  v.enterTraj();
  Object.assign(v, { rootH: 720, tlistH: 526, tdetail: true });
  frame(v, cx);
  const pick = (lk) => { v.tsel = v.ledgerRows().find((r) => r.lk === lk).key; return frame(v, cx); };
  return { v, cx, pick };
}
const plain = (v, cx) => frameTree(v, cx)("th-traj-detail-text");

test("the reply and a text between calls are drawn with the Chat's view, selectable; a prompt is drawn as it was", async () => {
  const { v, cx, pick } = await pane();
  let c = pick("reply");
  expect(tabMd(c, MSG_MD).map((x) => x.replace(/ {2}$/gm, ""))).toEqual([RICH]);
  expect(views.findLast((x) => x.id?.startsWith(MSG_MD)).calls).toContainEqual(["selectable", true]);
  expect(words(c).some((x) => x.includes("## Then"))).toBe(false);
  c = pick("text");
  expect(tabMd(c, MSG_MD)).toEqual(["**Looking** at `shelf-b`.  "]);
  c = pick("you");
  expect([tabMd(c, MSG_MD), plain(v, cx)]).toEqual([[], ["Count **all** shelves"]]);
});

test("Show more goes on through a code block, and the count is of the characters shown", async () => {
  const long = `Before.\n\n\`\`\`js\n${"const shelf = 1;\n".repeat(1500)}\`\`\`\n\nAfter.`;
  const { v, cx, pick } = await pane(long);
  let c = pick("reply");
  while (v.dthinkN.job) c = frame(v, cx);
  for (const p of tabMd(c, MSG_MD)) expect((p.match(/^```/gm) ?? []).length).toBe(2);
  const { shown } = v.dthinkN;
  expect(shown).toBeLessThanOrEqual(6000);
  expect(words(c)).toContain(`Showing the first ${shown.toLocaleString("en-US")} of ${long.length.toLocaleString("en-US")} characters`);
  for (let k = 0; k < 4 && has(c, "th-traj-detail-all"); k++) { press(c, "th-traj-detail-all", cx); do c = frame(v, cx); while (v.dthinkN.job); }
  expect([tabMd(c, MSG_MD).join("\n").match(/const shelf = 1;/g).length, has(c, "th-traj-detail-all")]).toEqual([1500, false]);
  expect(tabMd(c, MSG_MD).at(-1).endsWith("After.  ")).toBe(true);
});

test("the count is of the Markdown's own cut, at a paragraph's end, and Show more on Thinking outlasts a look at Message", async () => {
  const long = `${"a".repeat(4700)}\n\n${"line of it\n".repeat(400)}`;
  const { v, cx, pick } = await pane(long);
  expect(words(pick("reply"))).toContain(`Showing the first 4,700 of ${long.trimEnd().length.toLocaleString("en-US")} characters`);
  const r = v.ledgerRows().find((x) => x.lk === "reply");
  const t = v.theme?.() ?? new Proxy({}, { get: () => "#000000" });
  v.thinkLines(t, r, 300);
  v.dthinkAt.n *= 4;
  frame(v, cx);
  expect(v.dthinkN.key).toBe(`msg:${r.key}`);
  v.thinkLines(t, r, 300);
  expect([v.dthinkN.key, v.dthinkN.n]).toEqual([r.key, 96000]);
});

test("a long reply gets the draws it still needs from the 120 ms timer, with no Thinking tab open", async () => {
  const { v, cx, pick } = await pane();
  pick("reply");
  v.dthinkN.job = (function* two() { yield "One."; yield "Two."; })();
  v.dthinkN.asked = false;
  let asked = 0;
  const { notify } = cx;
  cx.notify = () => { asked++; };
  try {
    expect([v.twant ?? null, v.thinkBusy()]).toEqual([null, true]);
    v.thinkTick(cx);
    v.thinkTick(cx);
    expect([asked, v.thinkBusy()]).toEqual([1, false]);
  } finally { cx.notify = notify; }
});
