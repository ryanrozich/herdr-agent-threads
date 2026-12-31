// agent-threads: a search's matches in turns before the ones held (olderhits.js) in the Chat's list,
// its count and its steps, and the way back to such a turn, as methods of the pane. The loop at the
// end of main.js copies each method of HitViewMethods onto the pane's class, so `this` is the
// pane. The pane's own field for it is hitLast: the last result a search had, while it is on.
import { droppedOf } from "./budget.js";
import { apartOf } from "./core/held.js";
import { idFits } from "./core/ids.js";
import { canPage, hitGo, olderHit, olderHits, reach } from "./endwin.js";
import { oldKey, oldParts } from "./ledgerfeed.js";
import { apartKey, hitsHeld } from "./olderhits.js";
import { answerOf } from "./pinload.js";
import { isShown } from "./ui.js";

export class HitViewMethods {
  // What this pane's search has of the turns before the ones held of s (olderhits.js v), or null: only
  // for the Chat's own session, whose server answered.
  hitView(s) {
    const q = !this.traj && !this.pinnedPane && this.view !== "pinned" && s === this.current() && droppedOf(s) ? this.filterText() : "";
    if (!this.query) this.hitLast = null;
    const view = q ? this.hitSet(s, q) : null;
    return view && { set: view.set, less: this.prefs.agentTurns ? null : view.hidden ?? null, pending: Boolean(view.pending) };
  }
  // The server's result of the search for s (searchView). One that is gone, as with a server lost,
  // stays the pane's while older matches are listed by it: they are held, and the reader is at one.
  hitSet(s, q) {
    const view = this.searchView(s, q);
    if (view && !view.pending) { this.hitLast = { s, q, view }; return view; }
    const was = this.hitLast?.s === s && this.hitLast.q === q ? this.hitLast.view : null;
    return was && hitsHeld(s, { set: was.set, less: this.prefs.agentTurns ? null : was.hidden }).length ? was : view;
  }
  // The older matches the list shows of s, oldest first.
  hitsNow(s = this.current()) { const v = s && this.query ? this.hitView(s) : null; return v ? hitsHeld(s, v) : []; }
  // The older matches in the rows on screen. Rows are built over several draws, anew when a page comes, and the
  // old ones show until then: with these turns gone they had holes, for seconds after a search was closed.
  // Not while nothing draws them (the Trajectory in the Chat's place, a pane out of sight): no new rows come then.
  hitsDrawn(s) {
    const apart = this.traj || this.resting ? null : apartOf(s.turns);
    const out = new Set();
    for (const r of apart ? this.baseRows ?? [] : []) {
      if (r.s && r.s !== s) continue;
      if (r.turn?.n > 0) break;
      if (r.turn) out.add(r.turn).add(apart.get(answerOf(r.turn)));
    }
    return [...out].filter(Boolean);
  }
  // Whether the rows on screen are still those of a search closed since. A jump waits for the new ones, also to a turn
  // that these have: taken here, it was spent, and the new rows stayed at their top.
  hitsStay() {
    const st = this.scrollTo;
    return Boolean(st && !st.keep && !st.own && !this.filterText() && this.baseRows?.some((r) => r.kind === "hidden"));
  }
  // For the key of the list's rows: a build goes on over its slices with the same ones.
  hitsKey() { const hits = this.hitsNow(); return `${hits.length}.${hits[0]?.n ?? ""}`; }
  showsHit(s, t) { return isShown(t, { agentTurns: this.prefs.agentTurns, turns: s.turns }); }
  // A search's matches in turns before the ones held of the pane's session, by its server's
  // result (endwin.js olderHits), but for the ones the list has (hitsNow): 0 with none, or with
  // no result. While agent messages are hidden, without the ones the server says are hidden, and
  // those alone with hidden.
  olderMatches(hidden = false) {
    const s = this.current();
    const q = this.filterText();
    const cut = s && q && this.view !== "pinned" ? droppedOf(s) : 0;
    const view = cut ? this.hitSet(s, q) : null;
    const less = this.prefs.agentTurns ? null : view?.hidden;
    return hidden ? olderHits(less, cut) : olderHits(view?.set, cut, less) - this.hitsNow(s).length;
  }
  // The list's rows of s begin with them, each at a place below 0. at: the turn at a place. pre: how many
  // turns there are before the one at place ti that the list has not; none is counted before the
  // oldest one listed while an older match is still to come.
  hitPlaces(s) {
    const hits = this.hitsNow(s);
    const k = hits.length;
    const at = (ti) => (ti < 0 ? hits[k + ti] : s.turns[ti]);
    const pre = (ti) => (!k || ti > 0 || (ti === -k && this.olderMatches()) ? 0 : at(ti).n - (ti > -k ? at(ti - 1).n : -droppedOf(s)) - 1);
    return { from: -k, at, pre };
  }
  // The line over s's turns (endLine), but for a search that lists every match: nothing more comes
  // there as the reader scrolls.
  listLine(s, q) {
    const view = q ? this.hitView(s) : null;
    return view && !view.pending && !this.olderMatches() ? null : this.endLine(s);
  }
  // Adds them to a search's count f, of the pane's session number f.si, newest first.
  countHits(f, s) {
    for (const t of this.hitsNow(s).toReversed()) {
      const k = `${f.si}:${t.n}`;
      f.set.add(k);
      if (this.showsHit(s, t)) { f.hit++; f.newest ??= k; } else f.hidden++;
    }
  }
  // The turn of a pin that such a search lists, found by its number.
  pinHit(s, pin) { return this.pinnedPane ? null : this.hitsNow(s).find((t) => t.n + droppedOf(s) === pin.n && idFits(pin.id, t)) ?? null; }
  // The step past the oldest match listed: the next one by itself, else the turns load back to it.
  stepBack(cx) {
    const s = this.current();
    if (cx && hitGo(this, s)) { this.olderCheck(cx); return true; }
    const view = this.searchView(s, this.filterText());
    const [listed] = this.hitsNow(s);
    return this.reachFor(s, olderHit(view?.set, droppedOf(s) + (listed ? listed.n - 1 : 0), this.prefs.agentTurns ? null : view?.hidden), cx);
  }

  // Loads back to the turn of key, one of the turns before the ones held, and selects it. When none can
  // come (no room, or a server that does not page) the reader is at the oldest turn held that the
  // pane shows, the nearest to it. Whether the turns load.
  goBackTo(key) {
    const [si, n] = key.split(":").map(Number);
    const s = this.sessions[si];
    const { caps, room } = s ? this.endOpts(s) : {};
    const comes = Boolean(room && canPage(s, caps) && reach(s, n + droppedOf(s), null, this));
    const near = comes ? null : s?.turns.find((t) => this.showsHit(s, t));
    if (!comes && !near) { this.jumpLatest(true); return false; }
    Object.assign(this, { sel: comes ? key : `${si}:${near.n}`, follow: false, toBottom: false });
    if (near) this.scrollTo = { key: this.sel, how: "center" };
    return comes;
  }
  // The Trajectory left (leaveTraj) on turn k: whether that is one not held (yet), and the Chat goes
  // back to it. With no way there it stays at the turn it has. A Chat with none (its turn went, and no row has
  // it) has none selected until that one has come (endwin.js paneLand): it may never.
  leftOld(k) {
    const old = oldParts(k);
    if (!old) return false;
    const was = this.sel;
    const stays = was && this.findTurn(was);
    const { scrollTo, follow, toBottom } = this;
    this.openWait = null;
    const comes = this.goBackTo(`${old.si}:${old.n - droppedOf(this.sessions[old.si])}`);
    if (!comes && stays) Object.assign(this, { sel: was, scrollTo, follow, toBottom });
    else if (comes && !stays) this.sel = null;
    return true;
  }
  // The Inspector's key for the Chat's turn key: a turn held beside the run has the row the server gives.
  ledgerKey(key) {
    if (!apartKey(key)) return key;
    const [si, n] = key.split(":").map(Number);
    return oldKey(si, n + droppedOf(this.sessions[si]));
  }
}
