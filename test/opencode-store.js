// A synthetic OpenCode 1.x database with made-up text, in the shape 1.19.6 writes: each message and
// part is a row, a reply names its prompt (parentID), and what OpenCode writes by itself is a user
// message too. Times are milliseconds from T0.
import { Database } from "bun:sqlite";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newSession } from "../mods/agent-threads/core/turns.js";
import { readSession } from "../mods/agent-threads/core/read.js";

const script = join(import.meta.dir, "../mods/agent-threads/core/opencode.sh");
export const SID = "ses_0001demo";
export const T0 = Date.UTC(2026, 0, 2, 3, 0, 0);
export const GO_ON = "Continue if you have next steps, or stop and ask for clarification if you are unsure how to proceed.";

export function store() {
  const path = join(mkdtempSync(join(tmpdir(), "threads-oc-")), "opencode.db");
  const db = new Database(path);
  db.run("create table session (id text primary key, parent_id text, directory text, title text, time_created integer, time_updated integer, time_archived integer)");
  db.run("create table message (id text primary key, session_id text, time_created integer, data text)");
  db.run("create table part (id text primary key, message_id text, session_id text, data text)");
  db.run("insert into session values (?, null, '/home/dev/shop', 'Cart rounding', ?, ?, null)", [SID, T0, T0]);
  let n = 0;
  const id = (kind) => `${kind}_${String(++n).padStart(4, "0")}`;
  const part = (mid, data) => {
    const pid = id("prt");
    db.run("insert into part values (?, ?, ?, ?)", [pid, mid, SID, JSON.stringify(data)]);
    return pid;
  };
  const message = (t, data) => {
    const mid = id("msg");
    db.run("insert into message values (?, ?, ?, ?)", [mid, SID, T0 + t, JSON.stringify({ time: { created: T0 + t }, ...data })]);
    return mid;
  };
  const user = (t, ...parts) => {
    const mid = message(t, { role: "user", agent: "build", model: { providerID: "acme", modelID: "small" } });
    for (const p of parts) part(mid, p);
    return mid;
  };
  const o = {
    path, db, file: `${path}#${SID}`, part, user,
    prompt: (t, text) => user(t, { type: "text", text }),
    // What OpenCode writes by itself, which no person typed.
    own: (t, text) => user(t, { type: "text", text, synthetic: true }),
    // Changes a message's fields, as OpenCode does when a reply ends.
    set(mid, data) {
      const was = JSON.parse(db.query("select data from message where id = ?").get(mid).data);
      db.run("update message set data = ? where id = ?", [JSON.stringify({ ...was, ...data, time: { ...was.time, ...data.time } }), mid]);
    },
    // A reply from t to end (null while it runs). parts: a text, or a call's { tool, ...state }. One
    // that was stopped or failed (more.error) has no finish.
    reply(parent, t, end, parts, more = {}) {
      const calls = parts.some((p) => typeof p !== "string");
      const mid = message(t, {
        role: "assistant", parentID: parent, mode: "build", agent: "build", modelID: "small", providerID: "acme",
        tokens: { total: 1050, input: 1000, output: 50, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: T0 + t, ...(end == null ? {} : { completed: T0 + end }) },
        ...(end == null || more.error ? {} : { finish: calls ? "tool-calls" : "stop" }), ...more,
      });
      for (const p of parts) part(mid, typeof p === "string" ? { type: "text", text: p } : { type: "tool", tool: p.tool ?? "bash", callID: id("call"), state: { status: "completed", input: {}, output: "ok", ...p } });
      return mid;
    },
    // OpenCode shortens the session: its prompt, and the summary that answers it.
    shorten: (t, auto = true) => user(t, { type: "compaction", auto, overflow: false }),
    summary: (parent, t, end, more = {}) => o.reply(parent, t, end, ["The work so far."], { mode: "compaction", agent: "compaction", modelID: "summarizer", summary: true, ...more }),
  };
  return o;
}

// Reads the store, on from s when it was read before, as the session server does.
export function read(o, s = newSession(SID, o.file)) {
  const steps = readSession(s, { restart: () => newSession(SID, o.file) });
  let r = steps.next();
  while (!r.done) {
    r = r.value.k === "call"
      ? steps.next(execFileSync("sh", [script, "read", o.path, SID, String(r.value.s.offset), "40"], { encoding: "utf8" }))
      : steps.next();
  }
  return r.value.s;
}

// Every field of a session's turns but the version, which says how often a turn changed.
export const fields = (s) => s.turns.map(({ v: _v, ...t }) => ({ ...t, marked: t.after.marked }));
