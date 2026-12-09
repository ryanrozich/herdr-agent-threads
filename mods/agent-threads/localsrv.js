// agent-threads: whether this computer's sessions are read through its own session server
// (wslink.js, main.js localLink). They are unless the settings file says "serverLocal": false
// (the settings card's switch, under Session server), and unless this computer cannot run the
// server: it needs Node 22.12 or newer, which core/remote.sh hello reports as "node22".
//
// A computer that cannot run it is asked once: the window keeps that answer (localNo) for
// LOCAL_NO_MS, so no pane of the window asks again, nothing is written under
// ~/.cache/agent-threads, and every pane reads with its own reader as it did before the server.
// The answer is let go after that hour, and at once when the switch is turned on by hand (a
// person who has just installed Node). No timers and no Herdr imports here.
import { windowState } from "./budget.js";
import { WsLink, BACKOFF } from "./wslink.js";

export const LOCAL_NO_MS = 60 * 60 * 1000;

// What the settings file says of the switch: on unless it holds false. A file from before the
// switch, or none, reads as on; one a person turned off stays off.
export const serverWanted = (raw) => raw?.serverLocal !== false;

// Whether the computer whose hello this is (remote.js parseHello) can run the session server.
export const canServe = (hello) => Array.isArray(hello?.have) && hello.have.includes("node22");
// Why not, in the words the server's own scripts use (core/rpc.sh: exit 5 and exit 6).
export const noServeWhy = (hello) => (Array.isArray(hello?.have) && hello.have.includes("node") ? "old node" : "no node");
// Whether a hello's reason (main.js SERVER_WHY) is this computer's Node, not its server.
export const isNodeWhy = (why) => why === "no node" || why === "old node";

// Why this window reads this computer's sessions with the panes' own reader ("no node" or "old
// node"), or null when nothing says so, or what said so is older than LOCAL_NO_MS.
export function localNo(now = Date.now()) {
  const w = windowState();
  const no = w.localNo;
  if (!no) return null;
  if (now - no.at < LOCAL_NO_MS) return no.why;
  w.localNo = null;
  return null;
}
export function setLocalNo(why, now = Date.now()) { windowState().localNo = { why, at: now }; }
export function clearLocalNo() { windowState().localNo = null; }

// ---- the window's link ---------------------------------------------------------------------

// One link for the window (windowState().ws): the server is started on this computer as a
// terminal, as on another machine (main.js machineOf(null), startServer), its port and token
// read with core/rpc.sh --ws, and the link opened. A link that went down is not opened again
// for WS_RETRY_MS (as long as the window keeps what it knows of a machine), or until the switch
// is turned off and on; its panes read with their own reader meanwhile.
export const WS_RETRY_MS = 10 * 60 * 1000;
const NO_LINK = { request: () => Promise.reject(Object.assign(new Error("No connection to this computer's session server"), { lost: true })), up: false };
export const localLinkOf = () => windowState().ws ?? NO_LINK;
// The link, opened when the window has none (or one that went down long enough ago). It runs its
// reader on the cx of the pane that opened it (owner): when that pane closes, the link is let
// go and its other panes open a new one on theirs (main.js forget). io: info() (the server's
// host, port and token, asked afresh, its server started when none answers), connect(url)
// (gpui-kit's WebSocket), shown() (whether the window is on screen: a link opened while it
// rests holds its pushes from the first), and the reconnect schedule when a pane has its own.
export function localLink(cx, owner, { info, connect, shown, backoff }) {
  const w = windowState();
  if (w.ws && !(w.ws.state === "down" && Date.now() - (w.ws.downAt ?? 0) > WS_RETRY_MS)) return w.ws;
  w.ws = new WsLink({ info, connect, sleep: (ms) => cx.sleep(ms), spawn: (fn) => cx.spawn(() => fn()), backoff: backoff ?? BACKOFF });
  w.ws.owner = owner;
  w.ws.rest(!shown());
  w.ws.start();
  return w.ws;
}
