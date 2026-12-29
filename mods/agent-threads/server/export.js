// agent-threads session server: a session in the trajectory form (ATIF, core/atif.js), in pages
// by step. The trajectory is made by the command line's export (core/atif.js), run as a process of its own
// (exportrun.js), so the two are one piece of code, and so a session that takes seconds to
// write holds up no other request. That process prints the trajectory in parts, a line each:
// { before, after, big }, the JSON text on both sides of the steps and the names of the fields
// left out of it as large, then the JSON text of each of those, in that order, then one step a
// line. The server keeps the parts of the last exports for the pages after the first, and
// writes nothing.
//
// createExports({ gen, run, env, now, later, cancel, keepMs, runMs, ReadFailed }) returns
// { answer(req, signal), kept(), sweep(), close() }: answer resolves to the reply line, or null
// for a request that was ended. close ends the export being written, whose process would run on
// after the server, and every one that waits.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CAP, failure, nextToken, parseNext, parseSeq, reply, seqOf } from "./protocol.js";

const RUNNER = join(dirname(fileURLToPath(import.meta.url)), "exportrun.js");
// How many exports are kept for their later pages, the characters they may hold between them
// (the newest is kept whatever its size), and how long one is kept after its last request.
export const EXPORTS = 2;
export const EXPORT_CHARS = 64 * 1024 * 1024;
export const EXPORT_KEEP_MS = 120000;
// How long one export may take to write. A client that waits less sends deadline_ms.
export const EXPORT_MS = 600000;
// exportrun.js's own exit codes: no transcript there, and a session with no turns.
const NO_FILE = 3;
const NO_TURNS = 5;
// Room for a step's marker in a page that has no room for the step.
const MARKER = 64;

export function createExports({ gen, run, env, now, later, cancel, keepMs, runMs = EXPORT_MS, ReadFailed }) {
  const kept = new Map();
  let last = 0;
  let timer = null;
  // One export is written at a time: each may hold a whole session in memory.
  let line = Promise.resolve();
  const closing = new AbortController();
  const keep = Math.min(keepMs, EXPORT_KEEP_MS);

  function sweep() {
    const t = now();
    for (const [tok, x] of kept) if (t - x.used >= keep) kept.delete(tok);
    cancel(timer);
    timer = null;
    if (!kept.size) return;
    const first = Math.min(...[...kept.values()].map((x) => x.used));
    timer = later(Math.max(1, first + keep - t), sweep);
    timer.unref?.();
  }
  // The one asked for last is the last to be let go.
  function hold(x) {
    x.used = now();
    kept.delete(x.tok);
    kept.set(x.tok, x);
    let chars = 0;
    for (const y of kept.values()) chars += y.chars;
    for (const [tok, y] of kept) {
      if (y === x || (kept.size <= EXPORTS && chars <= EXPORT_CHARS)) break;
      kept.delete(tok);
      chars -= y.chars;
    }
    sweep();
  }

  const keyOf = (req) => JSON.stringify([req.harness, req.file, req.db ?? null, req.oid ?? null]);

  // The export written now, or null when the request was ended meanwhile.
  async function write(req, own) {
    const signal = own ? AbortSignal.any([own, closing.signal]) : closing.signal;
    const before = line;
    let free;
    line = new Promise((r) => { free = r; });
    try {
      await before;
      if (signal.aborted) return null;
      const source = req.harness === "opencode" ? `${req.db}#${req.oid}` : req.file;
      // run starts an sh, which hands over to the runner.
      const r = await run(["-c", 'exec "$@"', "sh", process.execPath, RUNNER, ...(req.reasoning === false ? ["--no-reasoning"] : []), source, req.harness], env, runMs, signal);
      if (signal.aborted) return null;
      if (r.over) return { over: r.over };
      const x = { tok: ++last, key: keyOf(req), missing: r.code === NO_FILE, none: r.code === NO_FILE || r.code === NO_TURNS, before: "", after: "", big: [], parts: new Map(), steps: [], chars: r.stdout.length, used: now() };
      if (x.none) return x;
      if (r.code !== 0) throw new ReadFailed(r.code, r.stderr);
      const lines = r.stdout.split("\n");
      const head = JSON.parse(lines[0]);
      Object.assign(x, { before: head.before, after: head.after, big: head.big });
      let i = 1;
      for (const name of head.big) x.parts.set(name, lines[i++]);
      for (; i < lines.length; i++) if (lines[i]) x.steps.push(lines[i]);
      return x;
    } finally {
      free();
    }
  }

  const badCursor = (req) => JSON.stringify(failure(req.id, "bad_cursor", "an export of another server run, or one no longer kept", req.v));

  async function answer(req, signal) {
    sweep();
    if (req.part != null) {
      const q = parseSeq(req.export);
      const x = q && q.gen === gen ? kept.get(q.version) : null;
      if (!x || x.key !== keyOf(req)) return badCursor(req);
      hold(x);
      return piece(req, x);
    }
    if (req.next != null) {
      const t = parseNext(req.next);
      const x = t && t.gen === gen ? kept.get(t.version) : null;
      if (!x || x.key !== keyOf(req) || t.n >= x.steps.length) return badCursor(req);
      hold(x);
      return page(req, x, t.n);
    }
    const x = await write(req, signal);
    if (!x) return null;
    // The next try would come to the same, and hold up the others as long again.
    if (x.over) return JSON.stringify(failure(req.id, "read_failed", `the export is over ${x.over} characters, the most the server takes in`, req.v, { retry: "no" }));
    if (x.none) return JSON.stringify(reply(req.id, { export: null, trajectory: null, first: null, count: 0, big: [], next: null, missing: x.missing }, req.v));
    // An export whose first page is all of it is not kept: nothing can ask for more of it.
    const out = page(req, x, 0);
    if (x.more) hold(x);
    return out;
  }

  // One page: whole steps from index `from` on, as many as fit. A step that no page can hold
  // goes as { step_id, big: true }.
  function page(req, x, from) {
    const max = req.max ?? CAP;
    const mark = `@@${Math.random().toString(36).slice(2)}@@`;
    const lineOf = (body, next) => JSON.stringify(reply(req.id, { export: seqOf(gen, x.tok), trajectory: mark, first: from + 1, count: x.steps.length, big: x.big, next, missing: false }, req.v))
      .replace(JSON.stringify(mark), () => (from === 0 ? `${x.before}[${body}]${x.after}` : `{"steps":[${body}]}`));
    const room = max - 1 - Buffer.byteLength(lineOf("", nextToken(gen, x.tok, x.steps.length)));
    const parts = [];
    let used = 0;
    let i = from;
    let cut = false;
    for (; i < x.steps.length; i++) {
      let s = x.steps[i];
      let size = Buffer.byteLength(s) + 1;
      if (size > room) {
        s = JSON.stringify({ step_id: i + 1, big: true });
        size = MARKER;
        cut = true;
      }
      if (used + size > room && parts.length) break;
      parts.push(s);
      used += size;
    }
    const next = i < x.steps.length ? nextToken(gen, x.tok, i) : null;
    x.more ||= cut || next != null || x.big.length > 0;
    return lineOf(parts.join(","), next);
  }

  // A piece of one part's JSON text, as the op turn gives a turn's: a step by its step_id, or a
  // field named in `big`.
  function piece(req, x) {
    const all = typeof req.part === "number" ? x.steps[req.part - 1] : x.parts.get(req.part);
    if (all === undefined) return JSON.stringify(failure(req.id, "bad_request", "part must be a step_id of the export or a field its big names", req.v));
    const max = req.max ?? CAP;
    const at = Math.min(req.at ?? 0, all.length);
    const lineOf = (json) => JSON.stringify(reply(req.id, { export: seqOf(gen, x.tok), part: req.part, json, at, of: all.length }, req.v));
    let len = Math.min(all.length - at, max - 1 - Buffer.byteLength(lineOf("")));
    for (;;) {
      // Never half a surrogate pair.
      if (len > 1 && at + len < all.length) {
        const c = all.charCodeAt(at + len - 1);
        if (c >= 0xd800 && c <= 0xdbff) len--;
      }
      const out = lineOf(all.slice(at, at + len));
      const size = Buffer.byteLength(out) + 1;
      if (size <= max || len <= 1) return out;
      len = Math.max(1, Math.floor(len * (max - 1024) / size));
    }
  }

  return { answer, sweep, kept: () => kept.size, close: () => closing.abort() };
}
