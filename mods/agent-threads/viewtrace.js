// What moved the Chat's view, kept in memory for the log: the last moves of the list, each with who
// asked (a jump, the wheel, the pane's own scroll, the rows' new heights), the turn asked for, and
// the top turn with its px from the top edge, before and after. One line of it goes to the log when
// the view goes many turns away and neither a jump the reader asked for nor their wheel explains it
// (viewNoted). Turn numbers, px and times only: no text, path or session. It reads the place the
// list notes (main.js noteStay) and changes nothing.
import { now, rowTurnKey } from "./shared.js";

const KEEP = 50; // moves kept
const MANY = 10; // turns away, which with more than a view's height makes a move worth a line
const LAND_MS = 700; // a landing's later asks, and the draws that show them
const DUE_MS = 10000; // the longest a landing's turn is waited for: a stopped draw's pause is 5 s
const SAME_MS = 1000; // moves of one kind this close are one entry
const EVERY_MS = 60000; // between two lines in the log
const SAID = 12; // moves a line tells

// A move is a row of numbers in one block of fixed size: its time, who (WHO), the turn asked for, the
// turn and px before and after, and whether it was not asked for. NaN: not known.
const WHO = ["jump", "end", "wheel", "pane", "bar", "rows"];
const T = 0, BY = 1, TO = 2, FROM = 3, AT = 5, OWN = 7, WIDE = 8;
const SI = 1e7; // a turn is its number on screen, and SI more for each session before its own

const traceOf = (p) => (p.viewTrace ??= { ring: new Float64Array(KEEP * WIDE), n: 0, wheel: 0, asks: 0, jump: null, wheelAct: null, saidAt: -Infinity });
// How often the reader did something other than turn the wheel (main.js readerMoved).
const acts = (p) => (p.readerMoves ?? 0) - (p.wheelN ?? 0);
// Whether the scroll st is one the reader asked for: not the pane's own for the row at its top
// (rowCut own, keepRow keep), and not one that comes after their wheel, which drops a jump on its way.
const wanted = (p, v, st) => !st.own && !st.keep && acts(p) !== v.wheelAct;
function turnOf(p, key) {
  const k = /(\d+):(-?\d+)/.exec(key ?? "");
  const turn = k && p.findTurn(k[0]);
  return turn ? k[1] * SI + Number(p.no(turn)) : NaN; // no() is text, "…" while the number is not known
}
// "41", or "1/41" in the second session shown.
const named = (x) => (Number.isNaN(x) ? "?" : `${x >= SI ? `${Math.floor(x / SI)}/` : ""}${x % SI}`);
const rowAt = (v, k) => v.ring.subarray((k % KEEP) * WIDE, ((k % KEEP) + 1) * WIDE);

// A move in the ring, or the last one going on.
function keep(v, who, was, at, to = NaN, own = false) {
  const t = now();
  const last = v.n && rowAt(v, v.n - 1);
  if (last && last[BY] === WHO.indexOf(who) && who !== "jump" && !own && !last[OWN] && t - last[T] < SAME_MS) { last[T] = t; last[AT] = at.turn; last[AT + 1] = at.y; }
  else rowAt(v, v.n++).set([t, WHO.indexOf(who), to, was?.turn ?? NaN, was?.y ?? NaN, at?.turn ?? NaN, at?.y ?? NaN, own ? 1 : 0]);
}
// The moves kept, oldest first.
export function viewMoves(p) {
  const v = traceOf(p);
  const place = (x, k) => (Number.isNaN(x[k + 1]) ? "?" : `${named(x[k])}@${Math.round(x[k + 1])}`);
  return Array.from({ length: Math.min(v.n, KEEP) }, (_, k) => rowAt(v, v.n - Math.min(v.n, KEEP) + k))
    .map((x) => ({ t: x[T], who: WHO[x[BY]], to: named(x[TO]), from: place(x, FROM), at: place(x, AT), own: x[OWN] > 0 }));
}

// The reader's wheel moved the list down by px (main.js listWheel).
export function viewWheel(p, px) {
  const v = traceOf(p);
  v.wheel += px;
  v.wheelAct = acts(p);
}
// The scroll st is taken in this draw (main.js render).
export function viewJump(p, st) {
  const v = traceOf(p);
  v.jump = { want: wanted(p, v, st), to: turnOf(p, st.key), wheels: p.wheelN ?? 0, t: now() };
  keep(v, "jump", p.viewAt, null, v.jump.to, !v.jump.want);
}

// Whether the jump j is what moved this layout. Until one has shown its row (main.js landDue, which a
// landing that was given up leaves set: a newer scroll has its own landN): but after the reader's
// wheel, which ends its asks, not for long. Then, for its later asks, while its turn stays in view (shown).
function landing(p, j, t, shown) {
  const still = j.wheels === (p.wheelN ?? 0);
  const soon = t - j.t < LAND_MS;
  const due = p.landDue && (p.landDue.landN ?? 0) === (p.landN ?? 0) && t - j.t < DUE_MS;
  return due ? still || soon : still && soon && shown();
}
// Whether turn to is among the rows in view, from row k (y: a row's top from the list's). One whose
// number is not known counts as there.
function inView(p, to, rows, k, y) {
  if (Number.isNaN(to)) return true;
  for (; k < rows.length && y(k) < p.listH; k++) if (turnOf(p, rowTurnKey(rows[k])) === to) return true;
  return false;
}

// The place of this layout (p.stay, just noted), held against the one before (p.viewAt), which it
// gives back as the new one. The one before is found again in the rows there are now: how far it
// went from its px is the move.
export function viewNoted(p, rows, slots) {
  const s = p.stay;
  const v = traceOf(p);
  const was = p.viewAt;
  const h = s ? p.rowIndex(s.head) : -1;
  const row = rows[h];
  // No turn in this layout (blank px alone): the next one with a turn is held against the same place,
  // with all the wheel's px since. The pins and the outline are other lists.
  if (!row) return p.view === "pinned" || p.outlined() ? null : was;
  const wheel = v.wheel;
  const asked = (p.askN ?? 0) !== v.asks;
  v.wheel = 0;
  v.asks = p.askN ?? 0;
  const at = { key: s.head, y: s.headY, off: s.off, q: s.q, si: row.si, file: p.sessions[row.si]?.file, n: row.turn?.n, turn: turnOf(p, rowTurnKey(row)) };
  if (!was || was.q !== at.q || p.sessions[was.si]?.file !== was.file) return at;
  const i = p.rowIndex(was.key);
  const pre = p.slotPre(slots);
  // What row 0 is taller by for this one layout (main.js anchorLift) is in the heights, not in the places.
  const lift = h > 0 && i > 0 ? pre[h] - s.off - s.headY : 0;
  const went = i < 0 ? null : was.y - (pre[i] - lift - s.off);
  if (went != null && Math.abs(went) < 1) return at;
  const t = now();
  const j = v.jump && landing(p, v.jump, t, () => inView(p, v.jump.to, rows, h, (k) => pre[k] - lift - s.off)) ? v.jump : null;
  const st = p.scrollTo;
  const end = p.follow || p.toBottom || Date.now() < (p.pinningUntil ?? 0);
  const last = v.n && rowAt(v, v.n - 1);
  if (j && last && WHO[last[BY]] === "jump") { last[T] = t; last[AT] = at.turn; last[AT + 1] = at.y; }
  // What the wheel leaves unexplained. The list's own bar tells the pane nothing, so a move of the
  // offset alone is taken for it. No move is far before the list has its height.
  const over = went == null ? Infinity : Math.max(went - Math.max(0, wheel), Math.min(0, wheel) - went);
  const far = p.listH > 0 && over > p.listH && (at.si !== was.si || Math.abs(at.n - (rows[i]?.turn?.n ?? was.n)) >= MANY);
  // Far beyond the wheel's own px, the wheel is not who moved it: what else did is told.
  const who = j || st ? "jump" : end ? "end" : wheel && !far ? "wheel" : asked ? "pane" : went != null && Math.abs(went - s.off + was.off) < 1 ? "bar" : "rows";
  const odd = far && !(j ? j.want : st ? wanted(p, v, st) : end || (who === "bar" && !wheel));
  if (!j && (!st || odd)) keep(v, who, was, at, NaN, odd);
  if (odd && t - v.saidAt >= EVERY_MS) {
    v.saidAt = t;
    const tell = (m) => `${((m.t - t) / 1000).toFixed(1)}s ${m.who}${m.who === "jump" ? `${m.own ? " not asked for" : ""} to ${m.to}` : ""} ${m.from}>${m.at}`;
    console.log(`agent-threads: the view went from turn ${named(was.turn)} to ${named(at.turn)} by itself (${who}, ${went == null ? "its row is gone" : `${Math.round(went)} px`}, wheel ${Math.round(wheel)} px); turn@px, moves before: ${viewMoves(p).slice(-SAID).map(tell).join("; ")}`);
  }
  return at;
}
