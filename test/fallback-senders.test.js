// bun test: a sender rule saved while a pane reads its session again into a copy (its server
// stopped for good, or the end of a file on another machine is read first) marks the turns that
// read brings in (issue 418). The copy is begun with the rules of that moment.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setup, fakeMachine, localMachine, H } from "./render-harness.js";
import { cleanup, localPane, onReader, onServer, refuseStart, servers, settled, sleep, waitFor } from "./local-harness.js";
import { claudeOn, turnLines } from "./endwin-harness.js";

setup();
afterEach(cleanup);

const RULE = JSON.stringify({ senders: [{ name: "Seats", pattern: "^(?<sender>seat-[a-z]+):" }] });
const prompt = (k) => (k === 2 ? "seat-one: 3 changes open" : `prompt ${k}`);
const labels = (s) => s.turns.map((t) => t.sender?.name ?? null);

test("a rule saved while the pane falls back to its own reader marks the prompt it matches once the read ends", async () => {
  localMachine();
  const file = join(mkdtempSync(join(tmpdir(), "threads-rules-")), "00000000-0000-4000-8000-000000000009.jsonl");
  writeFileSync(file, turnLines(1, 4, { prompt }));
  const { v, cx } = localPane(file);
  expect(await waitFor(() => onServer(v))).toBe(true);
  expect(labels(v.current())).toEqual([null, null, null, null]);
  // The fallback's own read of the file is held while the rule is saved.
  let free = null;
  let held = false;
  const gate = new Promise((r) => { free = r; });
  H.extractHook = async () => { held = true; await gate; return null; };
  refuseStart();
  for (const child of servers()) child.kill("SIGTERM");
  expect(await waitFor(() => held, 40000)).toBe(true);
  v.applyPrefs(RULE, cx);
  // The turns on screen are marked at once.
  expect(await waitFor(() => labels(v.current())[1] === "seat-one")).toBe(true);
  free();
  expect(await waitFor(() => onReader(v) && v.current().srv === false)).toBe(true);
  expect(labels(v.current())).toEqual([null, "seat-one", null, null]);
  expect(v.current().turns[1].agent).toBe(true);
}, 90000);

test("a rule taken away while the pane falls back leaves none of its marks", async () => {
  localMachine();
  const file = join(mkdtempSync(join(tmpdir(), "threads-rules-")), "00000000-0000-4000-8000-000000000009.jsonl");
  writeFileSync(file, turnLines(1, 4, { prompt }));
  const { v, cx } = localPane(file);
  expect(await waitFor(() => onServer(v))).toBe(true);
  v.applyPrefs(RULE, cx);
  expect(await waitFor(() => labels(v.current())[1] === "seat-one")).toBe(true);
  let free = null;
  let held = false;
  const gate = new Promise((r) => { free = r; });
  H.extractHook = async () => { held = true; await gate; return null; };
  refuseStart();
  for (const child of servers()) child.kill("SIGTERM");
  expect(await waitFor(() => held, 40000)).toBe(true);
  v.applyPrefs("{}", cx);
  free();
  expect(await waitFor(() => onReader(v) && v.current().srv === false)).toBe(true);
  expect(labels(v.current())).toEqual([null, null, null, null]);
}, 90000);

test("a rule saved while the end of a long session on another machine is read marks the turns shown first", async () => {
  const m1 = fakeMachine("m1");
  // Past one chunk (2 MiB), so the end of the file is read first.
  const src = join(mkdtempSync(join(tmpdir(), "threads-rules-")), "long.jsonl");
  const n = 60;
  const long = "word ".repeat(16000);
  writeFileSync(src, turnLines(1, n, { prompt: (k) => (k % 2 ? `prompt ${k}` : "seat-one: 3 changes open"), reply: (k) => `${k} ${long}` }));
  const there = claudeOn(m1, src);
  const { v, cx } = localPane(there, () => { H.state.props.transcriptOn = "m1"; });
  const reads = () => H.log.filter((e) => e[0] === "exec-on" && String(e[3]).endsWith("/core/extract.sh")).length;
  for (const end = Date.now() + 20000; Date.now() < end && !reads();) await sleep(1);
  expect(reads()).toBe(1);
  v.applyPrefs(RULE, cx);
  // The first turns shown, before the whole file is in.
  let first = null;
  expect(await waitFor(() => { const s = v.current(); if (!first && s?.endTail && s.turns.length) first = s.turns.map((t) => [t.prompt.startsWith("seat-one:"), t.sender?.name ?? null]); return Boolean(first); }, 30000)).toBe(true);
  expect(first.some(([is]) => is)).toBe(true);
  expect(first.filter(([is, label]) => is !== (label === "seat-one"))).toEqual([]);
  expect(await waitFor(() => settled(v) && !v.current().endTail && v.current().turns.length === n, 30000)).toBe(true);
  expect(v.current().turns.filter((t) => t.prompt.startsWith("seat-one:") !== (t.sender?.name === "seat-one"))).toEqual([]);
}, 90000);

// A pane whose fallback read is held, with a rule saved meanwhile: run(s) before the read goes on.
async function heldFallback() {
  localMachine();
  const file = join(mkdtempSync(join(tmpdir(), "threads-rules-")), "00000000-0000-4000-8000-000000000009.jsonl");
  writeFileSync(file, turnLines(1, 4, { prompt }));
  const { v, cx } = localPane(file);
  expect(await waitFor(() => onServer(v))).toBe(true);
  let free = null;
  let held = false;
  const gate = new Promise((r) => { free = r; });
  H.extractHook = async () => { held = true; await gate; return null; };
  refuseStart();
  for (const child of servers()) child.kill("SIGTERM");
  expect(await waitFor(() => held, 40000)).toBe(true);
  v.applyPrefs(RULE, cx);
  expect(await waitFor(() => labels(v.current())[1] === "seat-one")).toBe(true);
  return { v, cx, free };
}
// Calls at(n) at the nth look at the session's rules from here on.
function onRules(s, at) {
  let rules = s.senders;
  let n = 0;
  Object.defineProperty(s, "senders", { configurable: true, enumerable: true, get() { at(++n, (x) => { rules = x; }); return rules; }, set(x) { rules = x; } });
}

test("rules saved just after the copy's turns were marked are not missed: nothing waits between the last look and the copy shown", async () => {
  const { v, free } = await heldFallback();
  const s = v.current();
  const seen = [];
  const real = v.shadowIn.bind(v);
  v.shadowIn = (x, t) => { delete s.senders; s.senders = last; seen.push(t.senders === last); return real(x, t); };
  let last = s.senders;
  // The third look finds the rules the copy was marked by: others are saved right after it.
  onRules(s, (n, set) => { if (n === 3) queueMicrotask(() => { last = [...last]; set(last); }); });
  free();
  expect(await waitFor(() => seen.length > 0)).toBe(true);
  expect(seen).toEqual([true]);
}, 90000);

test("a read superseded while the copy's turns are marked does not show the copy", async () => {
  const { v, free } = await heldFallback();
  const s = v.current();
  let shown = 0;
  v.shadowIn = () => { shown++; };
  let over = false;
  onRules(s, (n) => { if (n === 2) queueMicrotask(() => { over = true; v.readGen++; }); });
  free();
  expect(await waitFor(() => over)).toBe(true);
  await sleep(500);
  expect(shown).toBe(0);
}, 90000);

test("a read superseded while the turns of a file's end are marked does not show them", async () => {
  const m1 = fakeMachine("m1");
  const src = join(mkdtempSync(join(tmpdir(), "threads-rules-")), "long.jsonl");
  writeFileSync(src, turnLines(1, 60, { prompt, reply: (k) => `${k} ${"word ".repeat(16000)}` }));
  const { v, cx } = localPane(claudeOn(m1, src), () => { H.state.props.transcriptOn = "m1"; });
  const reads = () => H.log.filter((e) => e[0] === "exec-on" && String(e[3]).endsWith("/core/extract.sh")).length;
  for (const end = Date.now() + 20000; Date.now() < end && !reads();) await sleep(1);
  const s = v.current();
  v.applyPrefs(RULE, cx);
  let over = false;
  onRules(s, (n) => { if (n === 2) queueMicrotask(() => { over = true; v.readGen++; }); });
  expect(await waitFor(() => over, 30000)).toBe(true);
  await sleep(300);
  expect([s.turns.length, Boolean(s.endTail), Boolean(s.loaded)]).toEqual([0, false, false]);
}, 90000);
