// agent-threads: whether this computer's sessions are read through its own session server
// (wslink.js, main.js localLink). They are unless the settings file says "serverLocal": false
// (the settings card's switch, under Session server), and unless this computer cannot run the
// server: it needs Node 22.12 or newer, which core/remote.sh hello reports as "node22", and a
// Herdr that has the websocket module the link is made with.
//
// A computer that cannot run it is asked once: the window keeps that answer (localNo) for
// LOCAL_NO_MS, so no pane of the window asks again, nothing is written under
// ~/.cache/agent-threads, and every pane reads with its own reader as it did before the server.
// The answer is let go after that hour, and at once when the switch is turned on by hand (a
// person who has just installed Node). No timers and no Herdr imports here.
import { windowPanes, windowState } from "./budget.js";
import { REMOTE_FILES } from "./remote.js";
import { WsLink, BACKOFF } from "./wslink.js";
import { ownTurn } from "./ownpane.js";

export const LOCAL_NO_MS = 60 * 60 * 1000;

// What the settings file says of the switch: on unless it holds false. A file from before the
// switch, or none, reads as on; one a person turned off stays off.
export const serverWanted = (raw) => raw?.serverLocal !== false;
// The same of a file that does not parse, which says nothing as a whole: on, unless its text
// still holds "serverLocal": false in so many words, so a slip elsewhere in the file starts no
// server a person turned off. Every pane reads the same text, so they all agree.
export const serverWantedIn = (text) => !/"serverLocal"\s*:\s*false\b/.test(String(text ?? ""));

// Whether the computer whose hello this is (remote.js parseHello) can run the session server.
export const canServe = (hello) => Array.isArray(hello?.have) && hello.have.includes("node22");
// Why not, in the words the server's own scripts use (core/rpc.sh: exit 5 and exit 6).
export const noServeWhy = (hello) => (Array.isArray(hello?.have) && hello.have.includes("node") ? "old node" : "no node");
// Whether a hello's reason (main.js SERVER_WHY) is this computer's Node, not its server.
export const isNodeWhy = (why) => why === "no node" || why === "old node";

// Why this window reads this computer's sessions with the panes' own reader ("no node", "old
// node" or "no websocket"), or null when nothing says so, or what said so is older than
// LOCAL_NO_MS.
export function localNo(now = Date.now()) {
  const w = windowState();
  const no = w.localNo;
  if (!no) return null;
  if (now - no.at < LOCAL_NO_MS) return no.why;
  w.localNo = null;
  return null;
}
export function setLocalNo(why, now = Date.now()) { windowState().localNo = { why, at: now }; }
// By hand (the switch turned on): the answer is let go, and so are the count of links that
// never came up and the wait since the last one went down (retryAfter). A down link the window
// still holds (another pane is on it) has its own time of going down, which localLink reads:
// that goes too, so the next pane to ask opens a new link now.
export function clearLocalNo() {
  const w = windowState();
  w.localNo = null;
  w.wsFails = 0;
  w.wsDownAt = null;
  w.wsLate = null;
  if (w.ws?.state === "down") w.ws.downAt = null;
}

// The one call that opens the link while the server runs: this shell text goes before
// core/remote.sh's own (sh -c, with that script's arguments, hello <hash>). With the scripts in
// place it asks core/rpc.sh --ws, and ends there with the server's line (exit 0), or with the
// scripts' folder when no server runs (exit 7). Anything else goes on to hello, which says what
// is missing: the scripts, or the Node to run them.
export const WS_FIRST = 'd="$HOME/.cache/agent-threads/core-$2"; if [ "$(cat "$d/.hash" 2> /dev/null)" = "$2" ]; then sh "$d/core/rpc.sh" --ws; c=$?; [ $c = 7 ] && printf "%s\\n" "$d"; case $c in 0 | 7) exit $c ;; esac; fi\n';
// The call before that one, while this evaluation of the mod has not read its scripts: to read all
// of them and work out their hash takes a pane about 2 s. sh -c WS_SAME same <mod's folder>
// <name> ... compares each script with the copy in one of the three newest folders here, by size
// and checksum. Where all are the same, it says that folder, then ends as above: 0 with the
// server's line, 7 with none. Anything else (an update, a script gone, no Node) is exit 1, and
// the scripts are read. It writes nothing.
const WS_SAME = 'm=$1; shift; a=$(cd "$m" && cksum "$@" 2> /dev/null) || exit 1; c="$HOME/.cache/agent-threads"; for f in $(cd "$c" 2> /dev/null && ls -td core-* 2> /dev/null | head -n 3); do d="$c/$f"; [ "core-$(cat "$d/.hash" 2> /dev/null)" = "$f" ] && [ "$(cd "$d" && cksum "$@" 2> /dev/null)" = "$a" ] || continue; printf "%s\\n" "$d"; sh "$d/core/rpc.sh" --ws; r=$?; case $r in 0 | 7) exit $r ;; esac; exit 1; done; exit 1';
// The hash that call found, kept for this evaluation: a link opened again asks for the same
// version (WS_FIRST), also when the mod's folder holds another one by then.
let sameHash = null;
export const sameArgs = (folder) => (sameHash ? ["-c", `${WS_FIRST}exit 1`, "same", "again", sameHash] : ["-c", WS_SAME, "same", folder, ...REMOTE_FILES]);
// What it said: { info } (the server's line), { dir, hash } with no server running, or null.
export function sameSaid(r) {
  if (r?.code !== 0 && r?.code !== 7) return null;
  const at = /^(\/.*\/core-([0-9a-f]+))$/m.exec(String(r.stdout));
  if (at) sameHash = at[2];
  const info = parseWsInfo({ ...r, stdout: String(r.stdout).trim().split("\n").pop() });
  return info ? { info } : at && r.code === 7 ? { dir: at[1], hash: at[2] } : null;
}
// The server's host, port and token in what core/rpc.sh --ws gave, with its process and run (pid,
// gen), which the link holds hello's answer against (wslink.js), or null. A daemon writes all of
// them, so a line without one is no server's.
export function parseWsInfo(r) {
  let j = null;
  if (r?.code === 0) { try { j = JSON.parse(String(r.stdout).trim()); } catch { j = null; } }
  return j && j.host === "127.0.0.1" && Number.isInteger(j.port) && typeof j.token === "string" && Number.isInteger(j.pid) && typeof j.gen === "string" ? j : null;
}

// ---- the window's link ---------------------------------------------------------------------

// One link for the window (windowState().ws): the server is started on this computer as a
// terminal, as on another machine (main.js localWsInfo, startServer), its port and token
// read with core/rpc.sh --ws, and the link opened. A link that went down is not opened again
// for WS_RETRY_MS (as long as the window keeps what it knows of a machine), or until the switch
// is turned off and on; its panes read with their own reader meanwhile.
//
// A link that never came up (an hc that cannot run, a cache folder that cannot be written, a
// server that does not start or does not answer) is a failure that may not clear, and each try
// costs a hello, a server terminal started and a wait: the window counts those in a row
// (wsFails) and doubles the wait for each after the first, up to WS_RETRY_MAX. A link that
// comes up ends the count, and so does the switch turned on by hand (clearLocalNo). The window
// keeps when the last link went down (wsDownAt) as well as the link does: a down link is let
// go when the pane that opened it closes, and the wait holds for the panes that stay.
export const WS_RETRY_MS = 10 * 60 * 1000;
export const WS_RETRY_MAX = 4 * 60 * 60 * 1000;
export const retryAfter = (fails) => Math.min(WS_RETRY_MS * 2 ** Math.max(0, fails - 1), WS_RETRY_MAX);
// A server Herdr did start, and that gave no answer in the start's time (main.js startServerNow),
// may be about to: a busy computer, right after an update. So the window asks once more,
// WS_LATE_MS after that link went down, before the long wait, and the first try is no failure.
// wsLate: "due" until that one more try, then "asked" until it ends.
export const WS_LATE_MS = 2000;
export function startedLate() {
  const w = windowState();
  if (w.wsLate !== "asked") w.wsLate = "due";
}
// A pane begins to read session s without the server: where that one more try is due it asks again
// then, and once the link is up the pane goes over to the server. A first read still going on starts
// over, as with Retry (the server gives the newest turns first); one that has ended keeps its turns.
export function lateServer(pane, s, cx) {
  if (windowState().wsLate === "due" && pane.localOn()) pane.after(cx, WS_LATE_MS + 100, (cx) => goOver(pane, s, cx));
}
// The pane goes over with session s once the link is up. Also from main.js serverSet, for settings that come
// after a first read began without them, which in a long session goes on for long: there the server can be late.
export async function goOver(pane, s, cx) {
  if (pane.current() !== s || !pane.localOn()) return;
  const up = await pane.wsUp(cx);
  if (pane.forgotten || pane.current() !== s || s.srv) return;
  if (!up) lateServer(pane, s, cx);
  else if (s.loaded) pane.read(cx);
  else pane.retryRead(cx);
}
const NO_LINK = { request: () => Promise.reject(Object.assign(new Error("No connection to this computer's session server"), { lost: true })), up: false, ready: () => Promise.resolve(false) };
export const localLinkOf = () => windowState().ws ?? NO_LINK;
// The link, opened when the window has none (or one that went down long enough ago; inside
// that wait the down link is given, or one that is never up when it was let go). It runs its
// reader and its timers on the cx of the pane that opened it (owner): when that pane closes,
// the link is let go and its other panes open a new one on theirs (main.js forget). io: info()
// (the server's host, port and token, asked afresh, its server started when none answers),
// mod() (the import of Herdr's websocket module, gpui-kit's WebSocket), shown() (whether the
// window is on screen: a link opened while it rests holds its pushes from the first), and the
// reconnect schedule when a pane has its own.
//
// The module is asked for before anything else: a Herdr without it can never open the link, so
// nothing is written on this computer and no server is started for it, and the window keeps
// that answer as it keeps a missing Node (localNo, "no websocket").
export function localLink(cx, owner, { info, mod, shown, backoff }) {
  const w = windowState();
  const was = w.ws;
  if (was && was.state !== "down") return was;
  const downAt = (was ? was.downAt : w.wsDownAt) ?? 0;
  if (Date.now() - downAt <= (w.wsLate === "due" ? WS_LATE_MS : retryAfter(w.wsFails ?? 0))) return was ?? NO_LINK;
  if (w.wsLate) w.wsLate = "asked";
  const ws = async () => {
    const m = await Promise.resolve().then(mod).catch(() => null);
    return typeof m?.WebSocket?.connect === "function" ? m.WebSocket : null;
  };
  // info's own steps go on past the link's limit while the window has one: a server that starts slowly is
  // there for the next link.
  const step = (ask) => ownTurn(cx, () => w.ws != null, ask);
  const link = new WsLink({
    info: () => ownTurn(cx, () => link.state !== "down", async () => {
      if (await ws()) return info(step);
      setLocalNo("no websocket");
      return null;
    }),
    connect: async (url) => (await ws()).connect(url),
    sleep: (ms) => cx.sleep(ms),
    spawn: (fn) => cx.spawn(() => fn()),
    after: (ms, fn) => owner.after(cx, ms, fn),
    backoff: backoff ?? BACKOFF,
  });
  w.ws = link;
  link.owner = owner;
  link.onDown = () => { w.wsDownAt = link.downAt; };
  link.rest(!shown());
  // Up: the count of failures ends, and the wait with it. Down with no answer kept for the hour
  // (localNo, which has its own wait): one more. A link closed before either (the switch, its
  // pane) counts as neither.
  link.start().then((up) => {
    if (link.left) return;
    if (up) { w.wsFails = 0; w.wsDownAt = null; w.wsLate = null; }
    else if (w.wsLate === "due") return;
    else if (link.downAt != null && !w.localNo) { w.wsFails = (w.wsFails ?? 0) + 1; w.wsLate = null; }
  });
  return link;
}

// The pane that opened the window's link closes (main.js forget). The window's other panes hear of
// it from timers of their own (endLeft), not from here: what a pane asks Herdr for while another
// one closes (a read, the next link's server, a timer) counts as the closing one's, and never gets
// an answer. e in the Inspector closes the Chat to open it anew: its new panes began a link in
// there that stayed opening for good, and a minute later both said that the read had stopped.
export function leaveLink(owner) {
  const w = windowState();
  const link = w.ws;
  w.ws = null;
  if (w.wsLate) w.wsLate = "due"; // the one more try ends with this pane: another pane's to make
  // Left, it is no failure, and what it says from now on is no answer: its start gives up by itself, often before
  // another pane's timer ends it, since the window has no link then (main.js startServerNow). Whoever waits for
  // it hears that in a timer that is not its own.
  link.left = true;
  link.onDown = null;
  if (link.waiters.length) for (const p of windowPanes()) if (p !== owner) p.linkHeld = true;
  // It follows nothing for this pane when it connects again before it is let go.
  link.subs.delete(owner);
  if (windowPanes().some((p) => p !== owner)) (w.wsLeft ??= []).push(link);
  else link.close();
}
// The same holds for what a pane begins inside another pane's timer, as a read does that goes on
// when its request ends in there: it goes with the pane whose timer it was. In Herdr 0.1.21 a link
// a Chat opened in its Inspector's timer said "up" and read nothing more once the Inspector
// closed. So after a left link has been ended, each other pane asks for the next one from its own
// next timer (linkTurn: null when it need not wait, else what again() gives then).
export function linkTurn(pane, again) {
  if (!pane.linkHeld) return null;
  return new Promise((resolve) => { (pane.linkWaits ??= []).push(() => resolve(again())); });
}
// Whether link is up, once it says so. One that its pane left while others waited for it (leaveLink) has not
// failed: again() asks for the next one, each pane in its own timer (linkTurn). Told no, a pane would first read
// a long session whole by itself. An update makes each pane twice, and the first link can be a pane's that
// closes at once.
export const upOrNext = (link, again) => link.ready().then((up) => (link.left ? again() : up));
// How long past its own limit (WsLink.open) a link may still be opening.
const STUCK_MS = 3000;
// From each pane's 1 s timer (by): ends the links left by their panes. A pane that followed its session
// over one reads on its own next tick (linkLost), so that the link it opens then is its own. And a
// link still opening long after its limit is let go, since the timer for it went with a pane: its
// waiters go on with their own reader, and the next read, or Retry, opens another. The pane that
// opened the link looks after its timers (WsLink.tend).
export function endLeft(by) {
  const w = windowState();
  by.linkHeld = false;
  for (const go of by.linkWaits?.splice(0) ?? []) go();
  for (const l of w.wsLeft?.splice(0) ?? []) {
    for (const p of windowPanes()) if (p !== by) p.linkHeld = true;
    for (const p of l.subs.keys()) if (!p.forgotten) { p.wsSubbed = null; p.linkLost = true; }
    l.close();
  }
  const l = w.ws;
  if (l?.state === "opening" && Date.now() - l.openAt > l.openMs + STUCK_MS) { w.ws = null; l.close(); }
  else if (l && l.owner === by) l.tend();
}
