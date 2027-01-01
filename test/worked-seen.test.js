// The Inspector's status line: a Cursor turn, whose length is only what the pane saw, gives
// nothing to the time worked, which would be the figure of a part of the session. Made-up
// sessions only.
import { expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addTotals, dropLast, ledgerTotals, newTotals, workedAt } from "../mods/agent-threads/core/ledger.js";
import { ledgerBuild, ledgerStatus } from "../mods/agent-threads/ledger.js";
import { apply, newSession } from "../mods/agent-threads/core/turns.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { TEST_LIMIT_MS } from "./limits.js";

setDefaultTimeout(TEST_LIMIT_MS);

const T = Date.UTC(2026, 10, 5, 18, 43);
const line = (o) => `${JSON.stringify(o)}\n`;
const says = (role, t) => line({ role, message: { content: [{ type: "text", text: t }] } });
const asked = (q) => says("user", `<user_query>\n${q}\n</user_query>`);
const answered = (q) => says("assistant", `Answer to ${q}.`) + line({ type: "turn_ended", status: "success" });
const words = (totals, going = false, now = null) => ledgerStatus(totals, 900, going, now).map((g) => g.text);

// One session's rows with nothing but the reader. turns: { at: when the pane saw the prompt, ts:
// the time the agent wrote, took: ms to its end, or null for a turn still running }.
function built(harness, turns) {
  const s = newSession(harness, "/w/chat.jsonl");
  if (harness === "cursor") s.clock = {};
  turns.forEach(({ at = null, ts = null, took = 4000 }, i) => {
    apply(s, { k: "p", o: "human", t: `Count shelf ${i}`, ...(ts != null ? { ts: new Date(ts).toISOString() } : {}), ...(at != null ? { at } : {}) });
    // Cursor's reader gives an end no time (extract-cursor.jq).
    const end = harness !== "cursor" && ts != null && took != null ? { ts: new Date(ts + took).toISOString() } : {};
    apply(s, { k: "t", t: `Shelf ${i} has 12 boxes.`, ...end });
    if (took != null) apply(s, { k: "d", ...(at != null ? { at: at + took } : {}), ...end });
  });
  return ledgerBuild([s]);
}

test("turns only first seen give nothing to the time worked, and it is not shown", () => {
  const { rows, totals } = built("cursor", [{}, {}, {}, {}, { at: T }, { at: T + 60000 }, { at: T + 120000 }]);
  // The turns do have a length: their headings say it.
  expect(totals.heads.map((h) => h.total)).toEqual([null, null, null, null, 4000, 4000, 4000]);
  expect(words(totals)).toEqual(["7 turns · 14 steps"]);
  // The newest turn out of the totals and in again leaves them as they were.
  const last = totals.heads.at(-1);
  dropLast(totals);
  expect(totals.worked).toBe(0);
  addTotals(totals, last);
  expect(totals).toEqual(ledgerTotals(rows));
});

test("a running turn only first seen does not count on either", () => {
  const { totals } = built("cursor", [{}, { at: T, took: null }]);
  const h = { ...totals.heads[1], going: true };
  expect(h.t0).toBe(T);
  const t = newTotals();
  addTotals(t, totals.heads[0]);
  addTotals(t, h);
  expect(workedAt(t, true, T + 90000)).toBe(0);
  expect(words(t, true, T + 90000)).toEqual(["2 turns · 4 steps"]);
});

test("a time the agent wrote counts as before; a Cursor prompt's own time does not, as its end is only what was seen", () => {
  expect(words(built("claude", [{ ts: T }, { ts: T + 60000 }]).totals)).toEqual(["2 turns · 4 steps", "8s worked"]);
  const { totals } = built("cursor", [{ ts: T }, { ts: T + 60000, at: T + 80000 }]);
  expect(totals.heads.map((h) => h.total)).toEqual([null, 4000]);
  expect(words(totals)).toEqual(["2 turns · 4 steps"]);
});

test("through the session server the headings say it too", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "threads-worked-seen-")), "chat.jsonl");
  writeFileSync(file, ["a", "b", "c", "d"].map((q) => asked(q) + answered(q)).join(""));
  let ms = T;
  const srv = createServer({ now: () => ms });
  const ask = async (o) => {
    const r = JSON.parse(await srv.handle(JSON.stringify({ id: 1, v: 1, file, harness: "cursor", ...o })));
    expect(r.error).toBeUndefined();
    return r.ok;
  };
  const read = () => ask({ op: "turns", since: null, next: null, wait_ms: 20000 });
  try {
    await read();
    for (const q of ["e", "f", "g"]) {
      appendFileSync(file, asked(q));
      await read();
      ms += 4000;
      appendFileSync(file, answered(q));
      await read();
    }
    const r = await ask({ op: "ledger", lv: 1, limit: 100, wait_ms: 20000 });
    const heads = r.rows.filter((x) => x.kind === "trh");
    expect(heads.map((h) => h.total)).toEqual([null, null, null, null, 4000, 4000, 4000]);
    expect(r.totals.worked).toBe(0);
    // The pane adds up the headings it was sent (ledgerfeed.js feedList).
    const t = newTotals();
    for (const h of heads) addTotals(t, h);
    expect(words(t)).toEqual(["7 turns · 14 steps"]);
  } finally { srv.close(); }
});
