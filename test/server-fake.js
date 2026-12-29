// A stand-in for the session server, for the client's tests before (and beside) the real one:
// fakeServer(file, harness) answers hello, open, turns, turn, calls, detail, follow and image from
// refBuild (test/server-harness.js) and protocol.js, in the same reply shapes as server/index.js.
// follow is driven by the test: it waits until fake.wake("change" | "new" | "missing", fresh)
// or its wait_ms. fake.rebuild() reads the file again (after the test appends to it), and the
// versions come out as the real server's would: a rebuild of a longer file gives the old turns
// their old v. fake.log holds every request.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { CAP, OPS, V, check, cursorOf, failure, nextToken, parseNext, parseSeq, reply, toWire, utf8Length, wireSession, callOf } from "../mods/agent-threads/server/protocol.js";
import { SEARCH_V, SEARCH_PAGE } from "../mods/agent-threads/server/protocol.js";
import { matchPlace, searchHead } from "../mods/agent-threads/core/turns.js";
import { modDir, refBuild } from "./server-harness.js";

export function fakeServer(file, harness = "claude", { db = null, oid = null, hash = "fake", gen = "fake-0001", pid = 4242 } = {}) {
  let s = refBuild(file, harness, { db, oid });
  const follows = new Set();
  const log = [];
  let images = null;
  const stale = (c) => {
    const q = c && parseSeq(c.seq);
    return !q || q.gen !== gen || q.version > s.version || (c.head ?? null) !== (s.head ?? null) || c.offset > s.offset;
  };
  const state = () => ({ loaded: true, missing: Boolean(s.missing) });
  const ops = {
    hello: (req) => reply(req.id, { server: "agent-threads", v: V, hash, gen, node: process.versions.node, pid, cap: CAP, ops: OPS }),
    open: (req) => reply(req.id, { session: wireSession(s), count: s.turns.length, ...state(), offset: s.offset, size: s.size ?? null, cursor: cursorOf(s, gen) }),
    turns: (req) => {
      const max = req.max ?? CAP;
      const t = req.next != null ? parseNext(req.next) : null;
      if (req.next != null && (!t || t.gen !== gen)) return failure(req.id, "bad_cursor", "a next token from another server");
      const repl = req.since != null && stale(req.since);
      const since = req.since == null || repl ? null : parseSeq(req.since.seq).version;
      const v1 = t ? t.version : s.version;
      const ok = { session: wireSession(s), count: s.turns.length, turns: [], next: null, cursor: t ? { head: s.head ?? null, offset: s.offset, seq: `${gen}.${v1}` } : cursorOf(s, gen), ...state(), replaced: repl };
      const base = utf8Length(JSON.stringify(reply(req.id, ok))) + 64;
      let used = base;
      let n = t ? t.n : 1;
      for (; n <= s.turns.length; n++) {
        const turn = s.turns[n - 1];
        if (since != null && !(turn.v > since)) continue;
        let w = toWire(turn);
        let size = utf8Length(JSON.stringify(w)) + 1;
        if (base + size > max) { w = { n, big: true }; size = 30; }
        if (used + size > max && ok.turns.length) break;
        ok.turns.push(w);
        used += size;
      }
      ok.next = n <= s.turns.length ? nextToken(gen, v1, n) : null;
      return reply(req.id, ok);
    },
    turn: (req) => {
      if (req.n > s.turns.length) return failure(req.id, "bad_request", "past the last turn");
      // No snapshot of a turn here: a turn that changed between two pieces comes with its new
      // tv, and the client starts it over.
      const t = s.turns[req.n - 1];
      const all = JSON.stringify(toWire(t));
      const at = Math.min(req.at ?? 0, all.length);
      const json = all.slice(at, at + Math.floor((CAP - 1024) / 6));
      return reply(req.id, { n: req.n, json, at, of: all.length, tv: t.v });
    },
    calls: (req, detail = false) => {
      const ids = detail ? [callOf(req)] : req.ids;
      const args = [join(modDir, "core/calls.sh"), ...(req.tail ? ["--tail"] : []), ...(detail ? ["--detail"] : []), req.file, req.harness, ...ids];
      try { return reply(req.id, { code: 0, stdout: execFileSync("sh", args, { encoding: "utf8", maxBuffer: 1 << 28 }), stderr: "", rest: [] }); }
      catch (e) { return reply(req.id, { code: e.status ?? 1, stdout: String(e.stdout ?? ""), stderr: String(e.stderr ?? "").slice(0, 2000), rest: [] }); }
    },
    detail: (req) => ops.calls(req, true),
    // The real server's own image pages (server/image.js), loaded when first asked for.
    image: async (req) => {
      const { imagePage, imageStore } = await import("../mods/agent-threads/server/image.js");
      images ??= imageStore();
      try {
        const ok = await imagePage(req, images);
        return ok ? reply(req.id, ok) : failure(req.id, "read_failed", "the prompt's line or its images were not found", V, { retry: "no" });
      } catch (e) { return failure(req.id, e instanceof RangeError ? "bad_request" : "internal", e.message); }
    },
    // search, as server/index.js answers it for a session it has read to its end. A test can
    // set fake.searchState to stand for one it has not ({ loaded: false, turns: 3 }).
    search: (req) => {
      const limit = req.limit ?? SEARCH_PAGE;
      const st = { turns: s.turns.length, loaded: true, changed: false, ...(api.searchState ?? {}) };
      const matches = [];
      const from = req.after ? req.after : req.since != null && !stale(req.since) ? searchHead(s.turns, parseSeq(req.since.seq).version) : 0;
      let n = from;
      while (n < st.turns && matches.length < limit) {
        const place = matchPlace(s.turns, s.turns[n++], req.q);
        if (place) matches.push({ n, in: place });
      }
      return reply(req.id, { sv: SEARCH_V, q: req.q, matches, count: matches.length, from, scanned: n, turns: st.turns, next: n < st.turns ? n : null, cursor: cursorOf(s, gen), changed: st.changed, loaded: st.loaded, missing: Boolean(s.missing) });
    },
    follow: (req) => {
      const done = (woke, fresh = []) => {
        const page = woke === "change" && req.page != null && !stale(req.cursor) ? { page: ops.turns({ ...req, since: req.cursor, max: req.page }).ok } : {};
        return reply(req.id, { woke, cursor: cursorOf(s, gen), count: s.turns.length, fresh, replaced: stale(req.cursor), ...page });
      };
      if (stale(req.cursor) || s.version > parseSeq(req.cursor.seq).version) return done("change");
      return new Promise((resolve) => {
        const f = { resolve: (woke, fresh) => { clearTimeout(f.t); follows.delete(f); resolve(done(woke, fresh)); } };
        f.t = setTimeout(() => f.resolve("timeout"), req.wait_ms);
        follows.add(f);
      });
    },
  };
  const api = {
    log,
    searchState: null,
    get session() { return s; },
    get follows() { return follows.size; },
    // One request (an object or a line) to its reply object.
    async handle(req) {
      if (typeof req === "string") {
        try { req = JSON.parse(req); } catch { return failure(null, "bad_json", "the line is not JSON"); }
      }
      log.push(req);
      const bad = check(req);
      if (bad) return failure(req?.id ?? null, bad.code, bad.message);
      return ops[req.op](req);
    },
    rebuild() { s = refBuild(file, harness, { db, oid }); },
    wake(woke = "change", fresh = []) { for (const f of [...follows]) f.resolve(woke, fresh); },
  };
  return api;
}
