// agent-threads: the shapes of rows out of view, made between the draws.
//
// A draw gives the rows left with an old or blank shape a part of its time (shapeMax in main.js),
// and asks for the next draw to go on. Where a draw alone takes longer than it should, that part is
// the least there is, two or three turns, and each of those draws is painted as well. 3,000 turns
// kept Herdr busy for two to three minutes after Home, with nothing on screen changing. So there the
// timer that would ask for the next draw shapes them itself, and a draw takes them in now and then.

// Time for shapes in one timer, in ms: a key or the wheel waits no longer than that for its draw.
const APART_MS = 10;
// Between two of them, so that whatever came in meanwhile goes first.
const APART_GAP_MS = 4;
// The longest without a draw that takes in the rows shaped so far.
const APART_DRAW_MS = 400;
// What a draw has over for shapes, under which they are made here.
const APART_ROOM_MS = 12;

// Whether the rows that wait for a shape can get it apart from a draw: no draw has the time, and
// nothing waits for them there (a scroll to a turn, a place that is held, an opening, a build). A
// reader who follows is held to the end in each draw, and between two of them nothing moves.
function canApart(p) {
  if (p.light || p.frameRoom() >= APART_ROOM_MS || !p.staleRows?.length || p.otherLeft) return false;
  return !(p.rowJob || p.splicing || p.rowsKey == null || p.scrollTo || p.anchor || p.openActive() || p.openHold || p.view === "pinned");
}

// Whether a row in view has no shape yet, as after a turn of the wheel to rows not reached so far.
const bareInView = (p) => (p.rowsMemo ?? []).slice(...(p.viewRange ?? [0, 0])).some((r) => r.shape?.blank);

// One timer's share. True when it was taken here, and the next timer is asked for or a draw is; false
// when the next draw is to do it, as ever. again: asks for the next timer, after some ms.
export function shapeApart(p, cx, again) {
  const no = () => { p.apartAt = null; p.apart = false; return false; };
  if (!canApart(p)) return no();
  // Only rows of what is asked for now, as in a draw (rows): with a setting changed since, the old ones
  // would be kept as if they were the new (closedCached), such as agent messages that were hidden.
  const status = p.openStatus();
  if (p.rowsKey !== p.rowsAsk(status).key) return no();
  p.apartAt ??= Date.now();
  // They come first (shapeInView), and their draw at once.
  const bare = bareInView(p);
  // Read by shapeMax outside a draw only: Herdr can stop a script with no finally run, and what was
  // left here would then be the time of every draw.
  p.apartMs = APART_MS;
  p.shapeSpent = 0;
  // What the rows are made of changed (pasted images): the next draw builds them all.
  if (!p.reshapeStale(status)) p.rowsKey = null;
  p.apartMs = null;
  p.apart = p.rowsKey != null && p.staleRows?.length > 0;
  if (p.apart && !bare && Date.now() - p.apartAt < APART_DRAW_MS) again(APART_GAP_MS);
  else { p.apartAt = null; cx.notify(); }
  return true;
}

// Whether the probe waits with the replies out of view until these shapes are made. Each part it
// measures brings a draw, and with one after another only one timer's share fitted between two. What
// is in view is measured first, and so is everything a held place or a scroll waits for.
export function apartFirst(p) {
  if (!p.apart || !canApart(p)) return false;
  const [a, b] = p.viewRange ?? [0, 0];
  return !p.partsWaiting(p.rowsMemo ?? [], a, b);
}
export const apartDraw = (p) => (p.apart && p.staleRows?.length ? APART_DRAW_MS : 16);
