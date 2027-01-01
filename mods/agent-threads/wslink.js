// agent-threads: the window's one connection to this computer's session server, over its
// WebSocket (server/ws.js), for local panes unless the settings turn it off (serverLocal).
// main.js keeps it in the window's state (budget.js windowState) and hands it what it needs:
// info() (the server's host, port, token, pid and gen, starting the server when none runs), connect(url)
// (gpui-kit's WebSocket.connect), sleep(ms) and spawn(fn) (a pane's cx: a Herdr mod has no
// timers of its own), and the reconnect schedule.
//
// What gpui-kit's WebSocket does (measured on Herdr 0.1.18) sets how this is written:
// - A write's promise settles about 60 ms after the reply is already there, so no write is
//   awaited: a request is sent, and its reply is matched by id when the reader reads it.
// - The ninth message that comes with no read waiting closes the connection, so one reader loop
//   always has a read waiting, at most IN_FLIGHT requests are out at once, and the server sends
//   at most CREDITS pushes before an ack (each push is acknowledged as soon as it is read) and
//   one question whether anyone is there.
// - Nothing reconnects by itself. A connection that drops is opened again after BACKOFF (250 ms,
//   1 s, 2 s, 5 s, 10 s), with the server started again if it is gone, and every subscription is
//   sent again with its pane's cursor, so nothing written meanwhile is lost. Once the schedule
//   runs out the link is down, and each subscriber hears lost(): its pane reads with the local
//   reader again.
// - While the window rests (rest(true): Herdr says it is not on screen), pushes are still read,
//   since a read must always be waiting, but they are held, neither given to their panes nor
//   acknowledged. The server sends no more once its credits are used, and a subscription's next
//   push carries everything since the last one it sent (server/index.js take), so on waking
//   (rest(false)) the held pushes go to their panes in order, one ack goes out, and the rest of
//   what changed meanwhile comes as one push. Held pushes of a connection that dropped are
//   stale: the subscriptions are sent again with each pane's cursor.
// - hello's reply says what the server can do (its capabilities, each op by name; a server from
//   before them has an ops list only). cancel(owner) ends the requests a pane has out when it
//   closes: those not sent yet fail here, and those sent are named to the server with cancel,
//   when it has that op, so they stop taking one of the IN_FLIGHT places. A cancel has a reply
//   of its own, so it takes one of those places itself until it is answered, and waits for one
//   when all are taken: the server never owes more than IN_FLIGHT replies. A server without
//   the op is sent nothing, and the requests end by themselves as before.
// - The link is made with the daemon that wrote ws.json and no other: hello's answer must name the
//   process and the run (pid, gen) the file names. A daemon that ended with no time to clean up
//   leaves its file, and another process can have its port since. That one still sees the hello,
//   with the token in it, since only an answer to hello says who is there; the token is the ended
//   daemon's, a new one makes its own, so it opens nothing.
// - A pane whose code no longer runs leaves its socket open, and its subscription would keep the
//   server for good. So hello says that this end answers, and the server's question whether anyone
//   is there, which it asks when nothing else keeps it, is answered as it is read, also while the
//   window rests. The answer is an ack of nothing, which has no reply.
// - A server that is there and says nothing (its process stopped, or another program on its
//   port) closes no socket, so nothing above would ever end. Two waits are bounded, on the
//   pane's own one-shot timer (after(ms, fn), main.js after) and the clock (now()):
//   a request's reply is waited for until REPLY_SLACK_MS after the request's own wait (its
//   deadline_ms or wait_ms, else the server's default) and after the last message read, whichever is later,
//   and then the socket is dropped as if it had closed (the reconnect schedule runs); one try at
//   a connection (the server's info, the socket, its hello) is given OPEN_MS, and one that runs
//   out ends the schedule, since the next would wait as long. A link given no after bounds
//   neither.
// No timer functions here: the module loads in Herdr (test/server-terminal.test.js).
import { CREDITS, V, WAIT_DEFAULT, capsOf } from "./server/protocol.js";

export const BACKOFF = [250, 1000, 2000, 5000, 10000];
export const IN_FLIGHT = 3;
export const REPLY_SLACK_MS = 8000;
export const OPEN_MS = 15000;
// How long past its moment a timer that has not run is taken for one that will not.
const LOST_TIMER_MS = 2000;
// What open() gives for a try that ran out of time.
export const LATE = "late";

const lostError = () => Object.assign(new Error("The connection to this computer's session server was lost"), { lost: true });
const cancelledError = () => Object.assign(new Error("The request was cancelled"), { code: "cancelled", retry: "no" });

export class WsLink {
  constructor({ info, connect, sleep, spawn, backoff = BACKOFF, after = null, now = Date.now }) {
    Object.assign(this, { info, connect, sleep, spawn, backoff, after, now });
    // The two bounds (see the top), when the last message was read, and when the timers out
    // for an overdue reply are due.
    this.replySlackMs = REPLY_SLACK_MS;
    this.openMs = OPEN_MS;
    this.heardAt = 0;
    this.watches = [];
    // new, opening, up, retrying or down.
    this.state = "new";
    this.sock = null;
    this.ids = 0;
    this.pending = new Map();
    this.queue = [];
    this.out = 0;
    // Subscribers by key (a pane): { addr, cursor(), push(msg), lost(), id: the server's }.
    this.subs = new Map();
    this.waiters = [];
    this.downAt = null;
    // While the window rests: the pushes read and held, and the socket they came on.
    this.resting = false;
    this.held = [];
    this.heldSock = null;
    // For the debug report: every push held so far, and the last rest's count and end.
    this.heldAll = 0;
    this.lastRest = null;
    // What the server said it can do, by op name (hello's capabilities, else its ops list as
    // revision 1): of the connection that is up, null before the first hello.
    this.caps = null;
  }

  // Whether the server has op: only an op its hello listed is ever sent beyond the ones every
  // server has had.
  can(op) { return Boolean(this.caps && Object.hasOwn(this.caps, op)); }

  // Opens the connection once; ready() then resolves to whether it is up.
  start() {
    if (this.state !== "new") return this.ready();
    this.state = "opening";
    this.openAt = Date.now();
    this.spawn(async () => {
      const ok = await this.open().catch(() => false);
      if (this.state !== "opening") return;
      this.settle(ok === true ? "up" : "down");
    });
    return this.ready();
  }
  // true once up, false once down; waits while opening or retrying.
  ready() {
    if (this.state === "up") return Promise.resolve(true);
    if (this.state === "down") return Promise.resolve(false);
    return new Promise((resolve) => this.waiters.push(resolve));
  }
  get up() { return this.state === "up"; }
  settle(state) {
    this.state = state;
    if (state === "down") {
      this.downAt = Date.now();
      // For whoever keeps the link (localsrv.js): when it went down.
      try { this.onDown?.(); } catch { /* the keeper's */ }
      for (const sub of this.subs.values()) { try { sub.lost(); } catch { /* the pane's */ } }
    }
    for (const w of this.waiters.splice(0)) w(state === "up");
  }

  // Runs fn once the clock reads due, on the pane's timer: one that comes early is asked for
  // again.
  at(due, fn) {
    const left = due - this.now();
    if (left <= 0) fn();
    else this.after(left, () => this.at(due, fn));
  }
  // One try at a connection: true, false, or LATE once openMs have passed with no end to it.
  // The socket the try had by then is let go. Whoever asked takes the link down on LATE (start,
  // retry), so what the try gets later finds it down and is closed (openNow).
  open() {
    const tried = this.openNow().catch(() => false);
    if (!this.after) return tried;
    return new Promise((resolve) => {
      let over = false;
      const end = (r) => { if (!over) { over = true; resolve(r); } };
      tried.then(end);
      this.at(this.now() + this.openMs, () => {
        if (over) return;
        if (this.sock) this.drop(this.sock, false);
        end(LATE);
      });
    });
  }
  // A connection: the server's info, the socket, its reader, then hello with the token.
  async openNow() {
    const info = await this.info();
    if (!info || this.state === "down") return false;
    const sock = await this.connect(`ws://${info.host}:${info.port}/`).catch(() => null);
    if (!sock) return false;
    if (this.state === "down") { try { sock.close(); } catch { /* closed */ } return false; }
    this.sock = sock;
    this.spawn(() => this.reader(sock));
    const h = await this.request("hello", { token: info.token, answers: true }).catch(() => null);
    if (h?.v === V && h.pid === info.pid && h.gen === info.gen && this.sock === sock) {
      this.caps = capsOf(h);
      return true;
    }
    this.drop(sock, false);
    return false;
  }

  // One read always waiting, for as long as the socket lives.
  async reader(sock) {
    for (;;) {
      let text;
      try { text = await sock.read(); } catch { break; }
      if (this.sock !== sock) return;
      this.take(text, sock);
    }
    this.drop(sock, true);
  }
  take(text, sock) {
    this.heardAt = this.now();
    let m = null;
    try { m = JSON.parse(typeof text === "string" ? text : String(text)); } catch { return; }
    if (!m || typeof m !== "object") return;
    if (m.ask != null) { this.put(sock, { v: V, op: "ack", upto: 0 }); return; }
    if (m.push != null) {
      if (this.resting) {
        if (this.heldSock !== sock) { this.held = []; this.heldSock = sock; }
        this.held.push(m);
        this.heldAll++;
        return;
      }
      // Read: acknowledged at once, so the server may send the next.
      this.put(sock, { v: V, op: "ack", upto: m.push });
      this.give(m);
      return;
    }
    const p = m.id != null ? this.pending.get(m.id) : null;
    if (!p) return;
    this.pending.delete(m.id);
    this.out--;
    if (m.error) p.reject(Object.assign(new Error(`This computer's session server said ${m.error.code}: ${m.error.message}`), { code: m.error.code, retry: m.error.retry ?? null }));
    else {
      // Before any later message is read: a subscribe's id, so its first push finds it.
      try { p.onOk?.(m.ok); } catch { /* the caller's */ }
      p.resolve(m.ok);
    }
    this.pump();
  }
  give(m) {
    const sub = [...this.subs.values()].find((x) => x.id === m.sub);
    if (sub) { try { sub.push(m); } catch { /* the pane's */ } }
  }
  // The window rests (true) or is on screen again (false).
  rest(on) {
    on = Boolean(on);
    if (on === this.resting) return;
    this.resting = on;
    if (on) return;
    const held = this.held;
    const sock = this.heldSock;
    this.held = [];
    this.heldSock = null;
    this.lastRest = { held: held.length, at: Date.now() };
    if (!held.length || !sock || sock !== this.sock) return;
    for (const m of held) this.give(m);
    this.put(sock, { v: V, op: "ack", upto: held[held.length - 1].push });
  }
  // A write, never awaited; false when the socket refuses it (closed).
  put(sock, msg) {
    try {
      const w = sock.write(JSON.stringify(msg));
      if (w && typeof w.catch === "function") w.catch(() => {});
      return true;
    } catch { return false; }
  }

  // One request: its ok, or a throw (an error reply, with its code and retry; a lost
  // connection, lost). onOk(ok) runs as the reply is read, before the next message is. owner:
  // whose request it is (a pane), for cancel.
  request(op, fields = {}, onOk = null, owner = null) {
    if (!this.sock || this.state === "down") return Promise.reject(lostError());
    return new Promise((resolve, reject) => {
      this.queue.push({ msg: { id: ++this.ids, op, v: V, ...fields }, resolve, reject, onOk, owner, sock: this.sock });
      this.pump();
    });
  }
  // Whether a request made now would wait for the ones before it.
  get busy() { return this.out >= IN_FLIGHT || this.queue.length > 0; }
  // Ends owner's requests: one not sent yet fails here with the code cancelled; one already
  // sent is named to the server, which answers it cancelled (a server with no cancel op is
  // told nothing, and the request ends when it would have). How many it ended or named.
  cancel(owner) {
    if (owner == null) return 0;
    let n = 0;
    const waiting = this.queue.filter((q) => q.owner === owner);
    this.queue = this.queue.filter((q) => q.owner !== owner);
    for (const q of waiting) { q.reject(cancelledError()); n++; }
    if (!this.sock || !this.can("cancel")) return n;
    const named = [];
    for (const q of this.pending.values()) {
      if (q.owner !== owner || q.sock !== this.sock || q.cancelling) continue;
      q.cancelling = true;
      // The server answers a cancel too, so it goes out as a request does, in one of the
      // IN_FLIGHT places and ahead of what waits: more replies than that are never owed.
      named.push({ msg: { id: ++this.ids, op: "cancel", v: V, target: q.msg.id }, resolve() {}, reject() {}, onOk: null, owner: null, sock: this.sock, target: q.msg.id });
      n++;
    }
    this.queue.unshift(...named);
    this.pump();
    return n;
  }
  pump() {
    while (this.out < IN_FLIGHT && this.queue.length) {
      const q = this.queue.shift();
      if (q.sock !== this.sock) { q.reject(lostError()); continue; }
      // A cancel whose request was answered while it waited for a place has nothing to end.
      if (q.target != null && !this.pending.has(q.target)) continue;
      this.pending.set(q.msg.id, q);
      this.out++;
      // When the server's own wait for this request is over.
      q.due = this.now() + ([q.msg.deadline_ms, q.msg.wait_ms].find(Number.isInteger) ?? WAIT_DEFAULT);
      if (!this.put(q.sock, q.msg)) { this.drop(q.sock, true); return; }
    }
    this.watch();
  }
  // While a request is out, a timer for the moment its reply is overdue: replySlackMs after
  // the earliest wait among them ends, or after the last message read when that is later. Then
  // the server is not answering, and the socket is dropped as one that closed. A timer already
  // out for that moment or sooner asks again when it runs, so there is one at most times, and
  // none while the link is idle.
  watch() {
    if (!this.after || !this.sock) return;
    let due = Infinity;
    for (const q of this.pending.values()) due = Math.min(due, q.due);
    if (due === Infinity) return;
    const at = Math.max(due, this.heardAt) + this.replySlackMs;
    const now = this.now();
    if (at <= now) { this.drop(this.sock, true); return; }
    if (this.watches.some((t) => t <= at)) return;
    this.watches.push(at);
    this.after(at - now, () => {
      const i = this.watches.indexOf(at);
      if (i >= 0) this.watches.splice(i, 1);
      this.watch();
    });
  }

  // On the 1 s timer of the pane that opened the link: a timer whose moment is past and that never
  // ran went with another pane, in whose callback it was asked for. It is asked for again.
  tend() {
    const late = this.now() - LOST_TIMER_MS;
    if (!this.watches.some((t) => t < late)) return;
    this.watches = this.watches.filter((t) => t >= late);
    this.watch();
  }

  // The socket is gone: every request out fails, and an up link tries again (retry).
  drop(sock, retry) {
    if (this.sock !== sock) return;
    this.sock = null;
    try { sock.close(); } catch { /* closed */ }
    const failed = [...this.pending.values(), ...this.queue];
    this.pending.clear();
    this.queue = [];
    this.out = 0;
    for (const sub of this.subs.values()) sub.id = null;
    for (const q of failed) q.reject(lostError());
    if (retry && this.state === "up") {
      this.state = "retrying";
      this.spawn(() => this.retry());
    }
  }
  async retry() {
    for (const ms of this.backoff) {
      await this.sleep(ms);
      if (this.state !== "retrying") return;
      const ok = await this.open().catch(() => false);
      if (this.state !== "retrying") return;
      // A try that ran out of time ends the schedule: the next would wait as long.
      if (ok === LATE) break;
      if (!ok) continue;
      const sock = this.sock;
      for (const [key, sub] of this.subs) await this.subscribeNow(key, sub);
      if (this.sock !== sock) continue;
      this.settle("up");
      return;
    }
    if (this.state === "retrying") this.settle("down");
  }

  // Follows one session for key (a pane), replacing what it followed before.
  subscribe(key, sub) {
    this.unsubscribe(key);
    this.subs.set(key, { ...sub, id: null });
    if (this.up) this.subscribeNow(key, this.subs.get(key));
  }
  async subscribeNow(key, sub) {
    const mine = () => this.subs.get(key) === sub;
    const r = await this.request("subscribe", { ...sub.addr, cursor: sub.cursor() ?? null, credits: CREDITS }, (ok) => { if (mine()) sub.id = ok.sub; }).catch(() => null);
    if (r && !mine()) this.request("unsubscribe", { sub: r.sub }).catch(() => {});
  }
  // Whether the server holds key's subscription now: up, and the subscribe was answered with an
  // id on this socket. One still out, or one the server refused, is not followed.
  following(key) { return this.up && this.subs.get(key)?.id != null; }
  unsubscribe(key) {
    const sub = this.subs.get(key);
    if (!sub) return;
    this.subs.delete(key);
    // An id is on the current socket (drop clears them), so the server hears it while the link
    // restores the other subscriptions too.
    if (sub.id != null) this.request("unsubscribe", { sub: sub.id }).catch(() => {});
  }

  // Closes it for good (the window let it go).
  close() {
    const sock = this.sock;
    this.state = "down";
    this.subs.clear();
    this.held = [];
    this.heldSock = null;
    if (sock) this.drop(sock, false);
    for (const w of this.waiters.splice(0)) w(false);
  }
}
