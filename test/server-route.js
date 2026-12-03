// The session server of a fake machine, for the client's tests: test/server-fake.js's
// fakeServer (one per transcript, made at the first request that names it) behind one hook,
// so a pane's core/rpc.sh calls on that machine are answered by it (render-harness.js rpcHook).
//
//   const srv = fakeServers({ max: 65536 });
//   H.rpcHook = srv.hook("m1");
//
// It answers hello itself, with the hash the pane sent. srv.reqs is every request, in order.
// srv.wake(woke, fresh) reads each transcript again and ends the follows held (server-fake.js
// holds a follow until it is woken or its wait runs out). Set srv.down = 7 for a server that
// can no longer be reached (every call exits 7), and srv.helloV = 2 for a server of another
// protocol version. srv.methods is the methods map its hello names (null for a server from
// before the map), and srv.refuse = { search: "unknown_op" } has it refuse an op with that
// error code. max, when set, is the reply size the server keeps under when a request
// names none (the client never does), so a test can page a small session, and a quarter of it
// the most of a turn one turn reply carries.
import { CAP, OPS, SEARCH_V, V, failure } from "../mods/agent-threads/server/protocol.js";
import { fakeServer } from "./server-fake.js";

export function fakeServers({ max = null, gen = "fake-0001", pid = 4242 } = {}) {
  const fakes = new Map();
  const srv = { reqs: [], down: 0, helloV: V, gen, pid, fakes, methods: { search: SEARCH_V }, refuse: null };
  const of = (req) => {
    let f = fakes.get(req.file);
    if (!f) fakes.set(req.file, (f = fakeServer(req.file, req.harness, { db: req.db ?? null, oid: req.oid ?? null, gen, pid })));
    return f;
  };
  srv.answer = async (req) => {
    srv.reqs.push(req);
    if (srv.down) return { code: srv.down, stdout: "", stderr: "agent-threads: the session server could not be reached\n" };
    if (req?.op === "hello" && req.v === V) return { id: req.id, v: srv.helloV, ok: { server: "agent-threads", v: srv.helloV, hash: req.hash, gen, node: process.versions.node, pid, cap: CAP, ops: OPS, ...(srv.methods ? { methods: srv.methods } : {}) } };
    if (srv.refuse?.[req?.op]) return failure(req.id ?? null, srv.refuse[req.op], `this server refuses ${req.op}`);
    if (!req?.file) return failure(req?.id ?? null, "bad_request", "file must be a non-empty string");
    const f = of(req);
    // The transcript as it is now, as the real server's watcher would have read it.
    if (req.op !== "follow") f.rebuild();
    if (!max) return f.handle(req);
    const r = await f.handle(req.op === "turns" && req.max == null ? { ...req, max } : req);
    // A turn's pieces kept to a quarter of max too, so a test sees more than one.
    if (req.op === "turn" && r.ok) r.ok.json = r.ok.json.slice(0, Math.floor(max / 4));
    return r;
  };
  // The follows held now, over every transcript.
  Object.defineProperty(srv, "held", { get: () => [...fakes.values()].reduce((n, f) => n + f.follows, 0) });
  // Ends every follow held, after reading each transcript again; the number it ended.
  srv.wake = (woke = "change", fresh = []) => {
    const n = srv.held;
    for (const f of fakes.values()) { f.rebuild(); f.wake(woke, fresh); }
    return n;
  };
  srv.hook = (on) => (at, req) => (at === on ? srv.answer(req) : null);
  // Ends every follow held, as timed out, so no timer outlives its test.
  srv.close = () => { for (const f of fakes.values()) f.wake("timeout"); };
  return srv;
}
