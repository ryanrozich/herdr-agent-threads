// bun test: the Inspector detail's Schema tab in the pane, on the render harness: where it shows,
// that it reads a tool's definition only while it is the tab shown, and what it draws. Made-up
// transcript lines only, read by the real scripts.
import { test, expect } from "bun:test";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { frame, modDir, scripted, setup } from "./render-harness.js";
import { newSession, apply, parseChunk } from "../mods/agent-threads/core/turns.js";
import { callView } from "../mods/agent-threads/detail.js";

setup();

const dir = mkdtempSync(join(tmpdir(), "threads-schema-tab-"));
const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0) + s * 1000).toISOString();
const user = (s, text) => ({ type: "user", timestamp: at(s), sessionId: "s", message: { role: "user", content: text } });
const said = (s, id, content, stop = "tool_use") => ({ type: "assistant", timestamp: at(s), sessionId: "s", message: { id, role: "assistant", model: "model-a", content, stop_reason: stop } });
const result = (s, id) => ({ type: "user", timestamp: at(s), sessionId: "s", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } });
const use = (id, name) => ({ type: "tool_use", id, name, input: { command: "ls" } });
const LONG = `Runs a command.\n${"It says how, at length. ".repeat(60)}THE END`;
const TOOLS = {
  type: "attachment", timestamp: at(1), attachment: { type: "prompt_snapshot", systemPrompt: ["SYSTEM PROMPT"], tools: [
    { name: "Bash", description: LONG, schema: { name: "Bash", description: LONG, input_schema: { type: "object", required: ["command"], properties: { command: { type: "string", description: "What to run" }, opts: { type: "object", properties: { quiet: { type: "boolean", default: false } } } } } } },
    { name: "Read", description: "Reads a file.", schema: { name: "Read", description: "Reads a file.", input_schema: { type: "object", properties: {} } } },
  ] },
};
const calls = [said(2, "m1", [use("t1", "Bash")]), result(3, "t1"), said(4, "m2", [use("t2", "Read")]), result(5, "t2"), said(6, "m3", [use("t3", "Ghost")]), result(7, "t3"), said(8, "m4", [{ type: "text", text: "Done." }], "end_turn")];
const write = (name, lines) => { const f = join(dir, name); writeFileSync(f, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`); return f; };
const WITH = write("with.jsonl", [user(0, "First"), TOOLS, ...calls]);
const WITHOUT = write("without.jsonl", [user(0, "First"), ...calls]);
function plain(file) {
  const s = newSession("00000000-0000-4000-8000-00000000000a", file);
  const r = parseChunk(execFileSync("sh", [join(modDir, "core/extract.sh"), file, "0", String(1 << 20), "claude"], { encoding: "utf8" }));
  for (const e of r.events) apply(s, e);
  s.size = r.size;
  s.offset = r.used;
  s.loaded = true;
  return s;
}
async function pane(file = WITH, w = 960) {
  const { v, cx } = await scripted([]);
  v.sessions = [plain(file)];
  v.debug = false;
  v.res = { ...v.res, cwd: "/work/demo" };
  v.width = w;
  v.paneW = w;
  v.enterTraj();
  v.trajDock = "right";
  v.rootH = 720;
  v.tlistH = 526;
  v.tdetail = true;
  // What each run of the script asked, in order.
  const asked = [];
  const real = v.schemaRun;
  v.schemaRun = function (on, args) { asked.push(args[0] === "one" ? args[3] : args[0]); return real.call(this, on, args); };
  frame(v, cx);
  const row = (id) => v.ledgerRows().find((r) => r.call === id);
  const call = (id) => {
    v.tsel = row(id).key;
    frame(v, cx);
    const e = { st: "ok", input: "ls", whole: "ls", wholeLen: 2, out: "ok", lines: 1, err: false };
    v.calls.set(v.dwant.key, { ...e, view: callView(e, true) });
    return frame(v, cx);
  };
  // The 120 ms timer until nothing is left to read, the detail having stayed put (or not).
  const tick = async (settled = true) => {
    for (let k = 0; k < 400; k++) {
      if (settled && v.cwant) v.cwant.at -= 1000;
      cx.everies.find((x) => x.ms === 120).fn(cx);
      if (!v.schemaHas?.get(v.cwant?.skey)?.busy && !v.dschema?.busy && !v.schemaDue()) break;
      if (!settled) break;
      await Bun.sleep(5);
    }
    return frame(v, cx);
  };
  return { v, cx, asked, row, call, tick };
}
const idx = (c, id) => c.findIndex((e) => e[0] === "id" && e[1] === id);
const has = (c, id) => idx(c, id) >= 0;
const words = (c) => c.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
// The words of the detail's body: those after its id, up to the pane's own head line.
const body = (c) => { const w = words(c.slice(idx(c, "th-traj-detail-body"))); const end = w.indexOf("Inspector"); return end < 0 ? w : w.slice(0, end); };
const tabs = (c) => words(c.slice(idx(c, "th-traj-tabs"), idx(c, "th-traj-detail-body"))).filter((x) => /^[A-Z]/.test(x)).map((x) => x.split(" ")[0]);
const press = (c, id, cx) => c.slice(idx(c, id)).find((e) => e[0] === "on_click")[1]({ stop_propagation() {} }, cx);

test("a call has a Schema tab once the session is known to keep definitions, asked once, and none in a session without", async () => {
  const { v, asked, row, call, tick } = await pane();
  expect(tabs(call("t1"))).not.toContain("Schema");
  // Passed by at once: nothing is asked.
  await tick(false);
  expect(asked).toEqual([]);
  let c = await tick();
  expect([tabs(c).includes("Schema"), v.rowTabs(row("t1")).tabs]).toEqual([true, ["summary", "input", "result", "schema", "timing", "thinking"]]);
  c = call("t2");
  await tick();
  expect([tabs(c).includes("Schema"), asked]).toEqual([true, ["has"]]);
  // A text the model wrote has none.
  expect(v.rowTabs(v.ledgerRows().find((r) => r.text === "Done.")).tabs).not.toContain("schema");
  const old = await pane(WITHOUT);
  old.call("t1");
  c = await old.tick();
  old.call("t2");
  await old.tick();
  expect([tabs(c).includes("Schema"), old.asked]).toEqual([false, ["has"]]);
});

test("a definition is read only while the tab is shown, one tool at a time, and drawn with its parameters", async () => {
  const { v, cx, asked, call, tick } = await pane();
  call("t1");
  let c = await tick();
  expect(asked).toEqual(["has"]);
  press(c, "th-traj-tab-schema", cx);
  c = frame(v, cx);
  expect(body(c)).toEqual(["Reading…"]);
  // Passed by before it settled: not read.
  await tick(false);
  expect(asked).toEqual(["has"]);
  c = await tick();
  expect(asked).toEqual(["has", "t1"]);
  const said1 = body(c);
  expect(said1[0]).toBe("Bash");
  expect([said1[1].startsWith("Runs a command.\nIt says how"), said1[1].includes("THE END"), said1[1].length <= 300]).toEqual([true, false, true]);
  expect(said1.slice(2)).toEqual([`First ${said1[1].length} of ${LONG.length.toLocaleString("en-US")} characters`, "Show more", "Parameters",
    "command", "string, required", "What to run", "opts", "object", "quiet", "boolean", "Default false"]);
  expect(JSON.stringify([...said1, v.tabReport(v.ledgerRows().find((r) => r.call === "t1"))])).not.toContain("SYSTEM");
  press(c, "th-traj-schema-all", cx);
  c = frame(v, cx);
  expect([body(c)[1], has(c, "th-traj-schema-more")]).toEqual([LONG, false]);
  // Drawn again and again: read once. No buttons, as the other sheets.
  await tick();
  expect([asked, has(c, "th-traj-detail-buttons"), v.schemaBrief(v.ledgerRows().find((r) => r.call === "t1"))]).toEqual([["has", "t1"], false, { name: "Bash", line: "Runs a command.", takes: ["command", "opts"] }]);
  // The next call keeps the tab and reads its own tool; the one before it is let go.
  call("t2");
  c = await tick();
  expect([asked, body(c), v.schemaBrief(v.ledgerRows().find((r) => r.call === "t1"))]).toEqual([["has", "t1", "t2"], ["Read", "Reads a file.", "Parameters", "None listed"], null]);
  call("t3");
  c = await tick();
  expect(body(c)).toEqual(["This session keeps no definition of this tool"]);
  // Out of the Inspector nothing is held.
  v.traj = false;
  v.schemaTick(cx);
  expect(v.dschema).toBe(null);
});

test("a read that failed says so, is not tried again by itself, and Retry reads it", async () => {
  const { v, cx, asked, call, tick } = await pane();
  call("t1");
  await tick();
  v.dtab = "schema";
  frame(v, cx);
  const good = v.schemaRun;
  let tries = 0;
  v.schemaRun = async () => { tries++; throw new Error("gone"); };
  let c = await tick();
  await tick();
  expect([body(c), tries]).toEqual([["The tool's definition could not be read", "Retry"], 1]);
  v.schemaRun = good;
  press(c, "th-traj-schema-retry", cx);
  c = await tick();
  expect([body(c)[0], asked]).toEqual(["Bash", ["has", "t1"]]);
});

test("Summary names the tool with what the Schema tab has read, and reads nothing itself", async () => {
  const { v, cx, asked, call, tick } = await pane();
  call("t1");
  v.dtab = "summary";
  await tick();
  expect([body(frame(v, cx)).includes("Runs a command."), asked]).toEqual([false, ["has"]]);
  v.dtab = "schema";
  frame(v, cx);
  await tick();
  v.dtab = "summary";
  expect([body(frame(v, cx)).includes("Runs a command."), asked]).toEqual([true, ["has", "t1"]]);
});

test("a session without definitions is looked at again only once it has grown, and only what it grew by; a restart starts over", async () => {
  const { v, cx, call, tick } = await pane(WITHOUT);
  const args = [];
  const real = v.schemaRun;
  v.schemaRun = function (on, a) { args.push(a); return real.call(this, on, a); };
  const s = v.sessions[0];
  call("t1");
  await tick();
  const h = v.schemaHas.get(v.cwant.skey);
  expect([args.map((a) => a[3]), h.has]).toEqual([["0"], false]);
  h.at -= 100000;
  frame(v, cx);
  // Long ago, and nothing new in it: not looked at, and the timer has no work.
  expect([v.schemaDue(), v.schemaBusy()]).toEqual([null, false]);
  const size = s.size;
  appendFileSync(WITHOUT, `${JSON.stringify(TOOLS)}\n`);
  s.size = size + 10;
  frame(v, cx);
  expect(v.schemaDue()).toBe("has");
  const c = await tick();
  expect([args.at(-1)[3], tabs(c).includes("Schema")]).toEqual([String(size), true]);
  v.dschema = { key: v.cwant.key, st: "ok", tool: { none: true } };
  v.schemaForget(s);
  expect([v.schemaKept(s), v.dschema]).toEqual([false, null]);
});

test("an answer that comes after the selection moved on is for no one", async () => {
  const { v, cx, call, tick } = await pane();
  call("t1");
  await tick();
  v.dtab = "schema";
  let give;
  v.schemaRun = () => new Promise((r) => { give = r; });
  frame(v, cx);
  v.cwant.at -= 1000;
  v.schemaTick(cx);
  const first = give;
  call("t2");
  v.schemaTick(cx);
  first('{"k":"schema","name":"Bash","ns":null,"d":"late","dlen":4,"s":null,"f":null,"after":false}');
  await Bun.sleep(5);
  expect([v.schemaEntry(), v.dschema]).toEqual([null, null]);
  expect(body(frame(v, cx))).toEqual(["Reading…"]);
});
