// bun test: a prompt a sender rule marked, in the Inspector: its row and its detail tell it from
// a message another agent sent, whether the pane made the row or the session's server did. The
// words and the tag are the Chat's (test/render.test.js). Made-up messages only.
import { test, expect } from "bun:test";
import { frame, H, rec, scripted, setup, theme } from "./render-harness.js";
import { compactRow, detailOf, LEDGER_KINDS, rowLook, rowWho, trajInks } from "../mods/agent-threads/ledger.js";
import { wireRow } from "../mods/agent-threads/server/protocol.js";

setup();
const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0, s)).toISOString();
const peer = (text) => `<teammate-message teammate_id="helper-a">\n${text}\n</teammate-message>`;
const SENDERS = { senders: [{ prefix: "From {name}:" }, { name: "Nightly", pattern: "^\\[(?<sender>[a-z-]+)\\] " }] };

// A session of four turns in the Inspector, w px wide: the person's own prompt, one a rule
// marked by its start, one a rule marked by a pattern, and one an agent sent.
async function inspector(w = 700) {
  const turn = (o, t, s) => [{ k: "p", o, t, ts: at(s) }, { k: "t", t: "Thanks." }, { k: "d", ms: 500, ts: at(s + 1) }];
  const { v, cx } = await scripted([...turn("human", "Rename the cart helper", 0), ...turn("human", "From helper-a: the cart tests are green", 2),
    ...turn("human", "[nightly] all green", 4), ...turn("peer", peer("The cart tests are green"), 6)]);
  v.applyPrefs(JSON.stringify(SENDERS));
  v.debug = false;
  v.width = w;
  v.paneW = w;
  v.enterTraj();
  v.trajPane = false;
  v.trajDock = "right";
  v.tdetail = false;
  frame(v, cx);
  const rows = v.ledgerRows().filter((r) => r.lk === "you" || r.lk === "agent");
  return { v, cx, rows };
}
const from = (r) => new Map(detailOf(r).fields).get("From");
const recOf = (fn) => { H.rec = []; try { fn(); return rec; } finally { H.rec = null; } };
const tags = (c) => c.filter((e) => e[0] === "svg" && String(e[1]).endsWith("tag.svg")).length;
const words = (c) => c.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);

test("a row of a prompt a rule marked says so, and one an agent sent and the person's own are as before", async () => {
  const { rows: [you, named, nightly, sent] } = await inspector();
  expect([you, named, nightly, sent].map((r) => [r.lk, r.rule ?? null])).toEqual([["you", null], ["agent", true], ["agent", true], ["agent", null]]);
  expect(rowWho(you)).toBe("Rename the cart helper");
  expect(rowWho(named)).toStartWith("helper-a · matched by rule · ");
  expect(rowWho(nightly)).toStartWith("nightly · matched by rule · ");
  expect(rowWho(sent)).toBe("helper-a · The cart tests are green");
  expect([you, named, nightly, sent].map((r) => rowLook(r).mark)).toEqual(["user", "tag", "tag", "bot"]);
  // Nothing else of the kind's look changes, so filters, colours and lanes are as they were.
  expect({ ...rowLook(named), mark: "bot", label: "Agent message" }).toEqual({ ...LEDGER_KINDS.agent });
});

test("the detail never says another agent sent a prompt that was typed in the terminal", async () => {
  const { rows: [you, named, nightly, sent] } = await inspector();
  expect(from(you)).toBe("the user");
  for (const r of [named, nightly]) {
    expect(from(r)).toContain("matched by rule: typed in the terminal");
    expect(from(r)).not.toContain("not the user");
  }
  expect(from(named)).toStartWith("helper-a · ");
  expect(from(sent)).toBe("helper-a · another agent, not the user");
  expect([you, named, nightly, sent].map((r) => detailOf(r).title)).toEqual(["User message", "Matched by rule", "Matched by rule", "Agent message"]);
});

test("a row the session's server made has the mark too, and one from a server of before is as it was", async () => {
  const { rows: [, named, , sent] } = await inspector();
  const far = JSON.parse(JSON.stringify(wireRow(named)));
  expect("turn" in far).toBe(false);
  expect([rowWho(far), rowLook(far).mark, from(far)]).toEqual([rowWho(named), "tag", from(named)]);
  const { rule, ...old } = far;
  expect(rule).toBe(true);
  expect([rowWho(old), rowLook(old).mark]).toEqual([`helper-a · ${named.text}`, "bot"]);
  expect("rule" in wireRow(sent)).toBe(false);
});

test("the list draws the words and the tag, and a narrow list's tooltip has the words", async () => {
  const { v, cx, rows: [, named, , sent] } = await inspector(700);
  const c = frame(v, cx);
  expect(words(c)).toEqual(expect.arrayContaining(["helper-a", " · matched by rule · ", named.text, rowWho(sent)]));
  expect(tags(c)).toBe(2);
  // The words keep their width, so a long name is cut before them.
  const at = c.findIndex((e) => e[0] === "child" && e[1] === " · matched by rule · ");
  expect(c.slice(Math.max(0, at - 3), at).map((e) => e[0])).toContain("flex_none");
  const who = c.findLastIndex((e, i) => i < at && e[0] === "child" && e[1] === "helper-a");
  expect(c.slice(Math.max(0, who - 2), who).map((e) => e[0])).toEqual(["min_w", "truncate"]);
  expect(compactRow(named, 150, 150).tip).toContain("helper-a · matched by rule · ");
  // The narrow row itself has the tag too.
  const n = recOf(() => v.ledgerCompact(theme, named, false, trajInks(theme, true), compactRow(named, 150, 150)));
  expect(tags(n)).toBe(1);
  // A sent message's tip has no such words.
  expect(compactRow(sent, 150, 150).tip).not.toContain("matched by rule");
});

test("a list under 300 px has the name alone in the row, the tag, and the words in the tooltip", async () => {
  for (const [w, whole] of [[299, false], [210, false], [300, true]]) {
    const { v, cx, rows: [, named] } = await inspector(w);
    expect(v.rowW()).toBe(w);
    const c = frame(v, cx);
    expect(words(c).includes(" · matched by rule · ")).toBe(whole);
    expect(words(c).includes(`helper-a · ${named.text}`)).toBe(!whole);
    expect(c.some((e) => e[0] === "tooltip" && e[1] === rowWho(named))).toBe(!whole);
    expect(tags(c)).toBe(2);
  }
});
