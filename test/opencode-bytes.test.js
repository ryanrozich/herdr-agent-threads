// bun test: opencode.sh read holds its output limit in bytes, not characters. The script runs
// with bash in a UTF-8 locale, where ${#var} counts characters (dash, CI's sh, counts bytes).
import { test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { Database } from "bun:sqlite";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseChunk } from "../mods/agent-threads/core/turns.js";

setDefaultTimeout(TEST_LIMIT_MS);

const script = join(import.meta.dir, "..", "mods/agent-threads/core/opencode.sh");
const SID = "ses_0001demo";
const TURNS = 40;
const LIMIT = 4194304; // a read of a session on another machine
const REPLY = "字".repeat(60000); // 180,000 bytes

test("a read of multibyte text stays under its byte limit", () => {
  const dir = mkdtempSync(join(tmpdir(), "threads-oc-bytes-"));
  try {
    const path = join(dir, "opencode.db");
    const db = new Database(path);
    db.run("create table session (id text primary key, parent_id text, directory text, title text, time_created integer, time_updated integer, time_archived integer)");
    db.run("create table message (id text primary key, session_id text, time_created integer, data text)");
    db.run("create table part (id text primary key, message_id text, session_id text, data text)");
    db.run("insert into session values (?, null, '/home/dev/shop', 'Long replies', 1000, 9000, null)", [SID]);
    const msg = (id, t, data, text) => {
      db.run("insert into message values (?, ?, ?, ?)", [id, SID, t, JSON.stringify(data)]);
      db.run("insert into part values (?, ?, ?, ?)", [`prt_${id}`, id, SID, JSON.stringify({ type: "text", text })]);
    };
    for (let i = 0; i < TURNS; i++) {
      const u = `msg_u${String(i).padStart(2, "0")}`, t = 1000 * (i + 1);
      msg(u, t, { role: "user" }, `Question ${i}`);
      msg(`msg_a${String(i).padStart(2, "0")}`, t + 1, { role: "assistant", parentID: u, finish: "stop", time: { created: t + 1, completed: t + 2 } }, REPLY);
    }
    db.close();

    let turns = 0;
    for (let offset = 0; offset < TURNS; ) {
      const out = execFileSync("bash", [script, "read", path, SID, String(offset), String(TURNS), String(LIMIT)],
        { encoding: "utf8", env: { ...process.env, LC_ALL: "C.UTF-8" }, maxBuffer: 4 * LIMIT });
      expect(Buffer.byteLength(out)).toBeLessThanOrEqual(LIMIT);
      const r = parseChunk(out);
      expect(r.used).toBeGreaterThan(0);
      turns += r.events.filter((e) => e.k === "p").length;
      offset += r.used;
    }
    expect(turns).toBe(TURNS);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);
