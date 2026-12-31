// bun test: the pane counts the Inspector's totals (core/ledger.js ledgerTotals) from the
// turns' headings, with no pass over every row: in a whole build, in the part listed before
// the first build is done, and with the turns a session's server gave the rows of
// (ledgerfeed.js), which come with their totals.
import { afterEach, expect, test } from "bun:test";
import { setup, fakeMachine, fixture, pane, unsliced } from "./render-harness.js";
import { claudeOn, cleanup, endServer, idle, paneOn, session, waitFor } from "./endwin-harness.js";
import { droppedOf } from "../mods/agent-threads/budget.js";
import { ledgerTotals } from "../mods/agent-threads/core/ledger.js";
import { feedOf, feedReady } from "../mods/agent-threads/ledgerfeed.js";

setup();
afterEach(cleanup);

// The ledger built anew, any walk of the rows its join made throwing until it is done.
// Returns the ledger, and the array the join was given to take the headings.
function builtWithoutWalking(v) {
  for (const f of ["ledgerMemo", "ledgerJob"]) v[f] = null;
  const join = v.ledgerJoin;
  let made = null;
  let heads = null;
  v.ledgerJoin = function (...a) {
    made = join.apply(this, a);
    heads = a[3];
    made[Symbol.iterator] = () => { throw new Error("a pass over every row"); };
    return made;
  };
  try { return { L: v.ledger(), heads }; } finally {
    delete v.ledgerJoin;
    if (made) delete made[Symbol.iterator];
  }
}
const headings = (L) => L.rows.filter((r) => r.kind === "trh");
// The totals are those of every row, and the join collected each heading listed, in order.
function counted({ L, heads }) {
  expect(heads.length).toBe(headings(L).length);
  expect(heads.every((h, i) => h === headings(L)[i])).toBe(true);
  expect(L.totals).toEqual(ledgerTotals(L.rows));
}

test("a whole build and the part listed before it count their totals from the headings", async () => {
  const { v } = await pane(fixture("--extra", "6"));
  v.enterTraj();
  unsliced(v);
  const whole = builtWithoutWalking(v);
  expect(whole.L.partial).toBe(false);
  expect(whole.L.totals.turns).toBeGreaterThan(1);
  counted(whole);
  // A slice that ends after its first turn, with no list built before: the part.
  v.turnLedger = null;
  v.buildMax = () => -1;
  const part = builtWithoutWalking(v);
  expect(part.L.partial).toBe(true);
  expect(part.L.totals.turns).toBe(1);
  counted(part);
}, 60000);

test("the turns whose rows came from the server are in the totals, with no pass over every row", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, session(130));
  endServer("m1");
  const { v, cx } = await paneOn("m1/t4", undefined, "trajectory");
  const s = v.current();
  expect(droppedOf(s)).toBe(80);
  for (let i = 0; i < 40 && !feedReady(s); i++) {
    v.olderCheck(cx);
    await waitFor(() => !feedOf(s).out && idle(v), 5000);
  }
  expect(feedReady(s)).toBe(true);
  unsliced(v);
  const got = builtWithoutWalking(v);
  expect(got.L.feeding).toBe(false);
  expect(got.L.totals.turns).toBe(130);
  expect(headings(got.L).filter((h) => h.old).length).toBe(80);
  expect(got.L.totals).toEqual(ledgerTotals(got.L.rows));
}, 60000);
