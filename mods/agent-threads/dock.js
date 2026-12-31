// agent-threads: the Inspector's dock move, as methods of the pane. e, or the dock button, moves
// the Inspector's pane from the right of the Chat to the bottom of the tab and back, and the
// dock and the height it was dragged to are kept in the settings file. The loop at the end of
// main.js copies each method of DockMethods onto the pane's class, so `this` is the pane, as in
// a method written there. The steps of a move are worked out in ledger.js (dockMode, dockStep).
// Nothing here runs in a draw: a key, a button or a timer starts every write.
import { panes, props, run, shared, setShared } from "herdr";
import { MOD } from "./name.js";
import { PANE_FRAME } from "./shared.js";
import { droppedOf, mapKey } from "./budget.js";
import { DOCK_HEAD, dockFresh, dockMode, dockSize, dockSplit, dockStep } from "./ledger.js";
import { TRAJ_MIN_H, trajectoryExtra } from "./settings.js";
import { takeSession } from "./takeover.js";
import { anchorOf, placeOver, placeStep } from "./place.js";
import { noteSent, seatSide, sideDue, takeSide, viewOf } from "./placeside.js";

// shared("threads.dockMove"): terminal -> the move under way, { id, to, mode, phase, at, from,
// chat, pin, term, before, view, asked }, written by the key that asked for it and carried out by the
// pane it opened, whose props carry the id (dockTick). before: the panes open when it began,
// so the new pane knows itself; view: what the old pane showed (dockView);
// asked: whether that pane has asked for the Chat (ledger.js dockStep).
const DOCK_KEY = "threads.dockMove";
// shared("threads.chatKeep"): terminal -> the Chat's place as it closed for a move (keepState),
// which the Chat opened in its stead takes when it is at most KEEP_FRESH_MS old.
const KEEP_KEY = "threads.chatKeep";
const KEEP_FRESH_MS = 30000;
// shared("threads.dockView"): terminal -> { at, view }, what the Inspector along the bottom
// showed as it closed for one at the right of its Chat (dockView). That one is split off by the
// Chat, as y splits it, so no move names it: it takes the view when it opens within VIEW_MS.
const VIEW_KEY = "threads.dockView";
const VIEW_MS = 10000;
// The move's own resize has landed by then: a change of height after it is the reader's drag.
const DOCK_SETTLE_MS = 1500;
// A dragged height is written once it has held still this long.
const DOCK_STILL_MS = 1200;

// The sets of keys a kept place holds (keepState).
const KEEP_SETS = ["open", "full", "lineOpen", "lineTouched", "groupOpen", "groupTouched", "callOpen", "callAll"];

const moveId = () => `${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 8)}`;

export class DockMethods {
  dockPlan() { return this.terminal ? shared(DOCK_KEY)?.[this.terminal] ?? null : null; }
  // A move for this terminal is under way: y, v, e and the Inspector's other keys wait, and a
  // side pane whose Chat is gone stays open (autoPinned).
  dockMoving() { return dockFresh(this.dockPlan(), Date.now()); }
  // Writes the move (null: takes it away), with the other terminals' moves that are not stale.
  dockPut(plan) {
    const now = Date.now();
    const map = {};
    for (const [k, v] of Object.entries(shared(DOCK_KEY) ?? {})) if (k !== this.terminal && dockFresh(v, now)) map[k] = v;
    if (plan) map[this.terminal] = plan;
    setShared(DOCK_KEY, map);
  }
  // The props of a pane a move splits off for this terminal: this pane's, less what says which
  // pane and which view it is.
  dockProps(more = {}) {
    const { open: _o, alone: _a, view: _v, dock: _d, move: _m, pane: _p, stead: _s, ...rest } = props() ?? {};
    return { ...rest, terminal: this.terminal, ...more };
  }
  // The pane a move opened, before any map names it: the one Threads pane the move did not see
  // when it began. undefined with no move of this pane's under way.
  dockSelf() {
    const plan = this.dockPlan();
    if (!this.moveId || this.moveDone || plan?.id !== this.moveId || !Array.isArray(plan.before)) return undefined;
    return panes().find((p) => p.mod === MOD && !plan.before.includes(p.pane)) ?? null;
  }

  // e, or the dock button, in the Inspector's pane: to the bottom of the tab, or back.
  dockMove(cx) {
    if (!this.trajPane) return false;
    if (this.dockMoving() || this.closing) return true;
    return this.trajDock === "bottom" ? this.dockToRight(cx) : this.dockToBottom(cx, false);
  }
  // What the new pane shows of this one: the filters, the selected row (auto: the list's follow
  // selected it), the newest turn seen and whether the list follows it (main.js followTraj).
  // Without the newest turn, the new pane takes it for one that just came in, and selects it in
  // place of the row. The keys are this pane's, so its sessions go along (dockSeat).
  dockView() {
    return {
      row: this.tsel ?? null, auto: this.tsel != null && this.tselAuto === this.tsel, newest: this.tnewest ?? null, follow: this.tfollow !== false,
      filter: { ...this.tfilter }, sessions: this.keySessions(),
    };
  }
  // The same over an update (place.js). The pane's own, as the turns it does not hold are counted by its build.
  sideView(now) { return viewOf(this, now); }
  leaveView(view) {
    const now = Date.now();
    const map = Object.fromEntries(Object.entries(shared(VIEW_KEY) ?? {}).filter(([k, v]) => k !== this.terminal && now - (v?.at ?? 0) < VIEW_MS));
    setShared(VIEW_KEY, view ? { ...map, [this.terminal]: { at: now, view } } : map);
  }
  // What the pane before this one showed (dockView), from its move or its leaveView.
  takeView(view) {
    this.dockSaw = view;
    if (view.filter) this.tfilter = { ...this.tfilter, ...view.filter };
    this.dockSeat();
  }
  // The row and the newest turn of dockView, as this pane names them, once it knows its sessions.
  // A row of a session this pane does not show is dropped, and the list goes to its newest turn.
  // Not over a move the reader made here first. true: it waits for the session of a place kept over an update.
  dockSeat() {
    const k = this.dockSaw;
    if (k?.over) {
      const e = shared("threads.turnSel")?.[this.terminal];
      return seatSide(this, e?.pane === "chat" && !e.auto ? e.at : 0);
    }
    if (!k || !this.sessions.length) return;
    const mk = this.keyMap(k.sessions);
    const row = this.tmoved ? null : mk(k.row);
    if (row != null) {
      this.tsel = row;
      this.tscrollTo = row;
      this.tselAuto = k.auto ? row : null;
      this.tnewest = mk(k.newest) ?? this.tnewest ?? null;
      if (!k.follow) this.tfollow = false;
    }
    // Last, so a draw Herdr stops in here is done over by the next one.
    this.dockSaw = null;
  }
  // The bottom dock: a new Inspector pane split down from the terminal's pane (under the whole
  // tab, or alone under the terminal) or from the Chat's (a tab with another terminal). The new
  // pane does the rest (dockTick). fromChat: y in a Chat whose Inspector was last left at the
  // bottom; there the Chat keeps its place at once, and nothing is written to the file.
  dockToBottom(cx, fromChat) {
    const me = this.me();
    const chat = fromChat ? me : this.mainPane();
    const all = panes();
    const m = dockMode(all, this.terminal, chat?.pane ?? null);
    if (!m || !me) return false;
    const pin = chat ? this.pinnedPaneOpen() : null;
    const id = moveId();
    if (fromChat && m.mode === "tab") this.putKeep();
    const plan = {
      id, to: "bottom", mode: m.mode, term: m.term, at: Date.now(), phase: m.mode === "tab" && !fromChat ? "save" : "saved",
      from: fromChat ? null : me.pane, chat: chat?.pane ?? null, pin: pin?.pane ?? null, before: all.map((p) => p.pane),
      view: fromChat ? null : this.dockView(),
    };
    this.dockPut(plan);
    // Under the Chat and its column: the column closes first and the Chat opens it again once
    // the bottom pane is up, so the split down runs under both.
    if (m.mode === "chat" && pin) run("pane.close", { pane: pin.pane });
    const alone = m.mode === "alone" || this.alone === true;
    run("pane.split", { ...dockSplit(plan), mod: MOD, props: this.dockProps({ view: "trajectory", dock: "bottom", move: id, ...(alone ? { alone: true } : {}) }) });
    if (!fromChat) this.saveTraj({ dock: "bottom" }, cx);
    return true;
  }
  // Back to the side. With a Chat, the Chat is asked for its Inspector as y asks it (its split,
  // its room probe and its widths), on the right whatever the file says by then, and this pane
  // closes. With none, the terminal is split right for a new pane, which closes this one.
  dockToRight(cx) {
    const me = this.me();
    if (!me) return false;
    const chat = this.mainPane();
    if (chat) {
      // The selected turn went to the Chat as it was picked (syncSel); its step goes along here.
      this.leaveView(this.dockView());
      this.saveTraj({ dock: "right" }, cx);
      this.askChat({ dock: "right" });
      run("pane.focus", { pane: chat.pane });
      this.closing = true;
      run("pane.close", { pane: me.pane });
      return true;
    }
    const all = panes();
    const m = dockMode(all, this.terminal, null);
    if (!m) return false;
    const id = moveId();
    this.dockPut({ id, to: "right", mode: "alone", term: m.term, at: Date.now(), phase: "saved", from: me.pane, chat: null, pin: null, before: all.map((p) => p.pane), view: this.dockView() });
    run("pane.split", { pane: m.term, direction: "right", mod: MOD, props: this.dockProps({ view: "trajectory", alone: true, move: id }) });
    this.saveTraj({ dock: "right" }, cx);
    return true;
  }
  // y in the Chat with no Inspector open, where it was last left at the bottom: it opens there.
  // False where it opens on the right as before (openTraj goes on).
  dockOpen(cx) {
    if (this.trajPane || this.dockAsk === "right" || this.trajPrefs?.dock !== "bottom") return false;
    return this.dockToBottom(cx, true);
  }
  // The file's "trajectory" object with a change on top, from a key, a button or a timer. The
  // object is read from the file when the save writes (trajectoryExtra), not when it is asked for.
  saveTraj(patch, cx) {
    this.trajPrefs = { ...this.trajPrefs, ...patch };
    return this.changePrefs({}, cx, trajectoryExtra(patch));
  }

  // ---- the pane a move opened ----
  // Every 150 ms until the move is over (main.js start): it finds itself, shows the row the old
  // pane showed, and runs the next step (ledger.js dockStep). A pane Herdr restored with the id
  // of a move long over has nothing to do.
  dockTick(cx) {
    if (this.forgotten || !this.moveId || this.moveDone) return;
    const plan = this.dockPlan();
    const now = Date.now();
    if (plan?.id !== this.moveId) {
      // The move went from the shared state with the Chat closed and none back: this pane
      // stays, as the terminal's Inspector with no Chat.
      if (this.moveSt?.stage === "chat") this.alone = true;
      this.dockEnd(now);
      return;
    }
    this.findSelf(cx);
    // The Chat's session, before the Chat closes: the turns stay in the window (takeover.js).
    this.takeSession(cx);
    const all = panes();
    const self = this.myPane ?? null;
    if (self && !this.moveSt && plan.view) this.takeView(plan.view);
    const before = new Set(plan.before);
    const made = all.some((p) => p.mod === MOD && p.pane !== self && !before.has(p.pane));
    const px = shared(KEEP_KEY)?.[this.terminal]?.px;
    const out = dockStep({ ...plan, chatPx: Number.isFinite(px) ? px : null }, this.moveSt ?? null, { alive: new Set(all.map((p) => p.pane)), self, chat: this.mainPane()?.pane ?? null, made, now });
    this.moveSt = out.st;
    for (const [what, a, b] of out.cmds) {
      if (what === "close") run("pane.close", { pane: a });
      else if (what === "chat") {
        this.dockPut({ ...plan, asked: true });
        run("pane.split", { pane: a, direction: "right", mod: MOD, props: this.dockProps({ stead: true }) });
      }
      else if (what === "resize") run("layout.resize", { id: a, ...b });
      else if (what === "pinned") this.askChat({ what: "pinned" });
      else if (what === "size") this.dockHeight(cx);
      else if (what === "fit") { this.aloneFit = true; this.holdTrajWidth(5000); }
      else if (what === "focus") run("pane.focus", { pane: a });
      else if (what === "alone") this.alone = true;
    }
    if (out.done) {
      this.dockEnd(now);
      if (this.dockPlan()?.id === this.moveId) this.dockPut(null);
    }
    if (out.cmds.length || out.done) cx.notify();
  }
  // The session this pane starts with (takeover.js), for a move and for the first lookup of any pane.
  takeSession(cx) { takeSession(this, cx); }
  dockEnd(now) {
    this.moveDone = true;
    this.dockSetAt = now;
  }
  // The bottom pane's height: the one the reader left it at, or 45% of the tab (a weight beside
  // the top row's), and never under TRAJ_MIN_H, checked once it has drawn at its size.
  dockHeight(cx, tries = 0) {
    const me = this.myPane;
    if (!me) return;
    // The kept height is in the settings file: read first, for up to 3 s.
    if (!this.prefsLoaded && tries < 20) { this.after(cx, 150, (cx) => this.dockHeight(cx, tries + 1)); return; }
    this.dockSetAt = Date.now();
    const size = dockSize(this.trajPrefs?.height, TRAJ_MIN_H);
    this.dockAsked = size.px ?? null;
    run("layout.resize", { id: me, ...size });
    this.after(cx, DOCK_STILL_MS, () => {
      if (!(this.rootH > 0)) return;
      // Sized by px: what Herdr's height adds to the pane's own is now known.
      if (this.dockAsked != null) { this.dockHead = Math.max(0, Math.round(this.dockAsked - this.rootH)); return; }
      if (this.rootH + this.dockHeadPx() < TRAJ_MIN_H) { this.dockSetAt = Date.now(); run("layout.resize", { id: me, px: TRAJ_MIN_H }); }
    });
  }
  dockHeadPx() { return this.dockHead ?? DOCK_HEAD; }
  // The bottom pane's height as its frame measures it (trajFrame's size callback). The first
  // height seen, and one within DOCK_SETTLE_MS of the move's own resize, is not the reader's.
  // Any later one is their drag: written once it has held still for DOCK_STILL_MS, from a
  // timer, never from the callback or a draw.
  noteDockH(h) {
    if (!this.trajPane || this.trajDock !== "bottom" || !(h > 0)) return;
    const was = this.dockSeenH;
    this.dockSeenH = h;
    if (was == null || Math.abs(h - was) <= 1) return;
    if ((this.moveId && !this.moveDone) || Date.now() - (this.dockSetAt ?? 0) < DOCK_SETTLE_MS) return;
    this.dragH = { px: Math.max(TRAJ_MIN_H, Math.round(h + this.dockHeadPx())), at: Date.now() };
  }
  // From poll, in the Inspector's pane, each on a timer of its own: a dragged height that has
  // held still is written, and an Inspector the opener made with no Chat, on the right, moves
  // to the bottom once when it was last left there.
  dockOwn(cx) {
    if (!cx?.timer) return;
    if (!this.viewSought) {
      const left = this.moveId ? null : shared(VIEW_KEY)?.[this.terminal];
      if (left?.view && Date.now() - (left.at ?? 0) < VIEW_MS) {
        this.takeView(left.view);
        this.after(cx, 0, () => this.leaveView(null));
      }
      this.viewSought = true;
    }
    const d = this.dragH;
    if (d && Date.now() - d.at >= DOCK_STILL_MS) {
      this.dragH = null;
      if (d.px !== this.trajPrefs?.height) this.after(cx, 0, (cx) => { if (!this.closing) this.saveTraj({ height: d.px }, cx); });
    }
    if (this.dockNew && this.prefsLoaded && this.myPane) {
      this.dockNew = false;
      if (this.alone && this.trajDock !== "bottom" && this.trajPrefs?.dock === "bottom") this.after(cx, 0, (cx) => { if (!this.dockMoving() && !this.closing) this.dockToBottom(cx, false); });
    }
  }

  // ---- the Chat ----
  // From poll (a draw or the 1 s timer, so each write is on a timer of its own): a move under the whole tab asks this Chat for its place before it is closed
  // (written from a timer the poll starts, not in the draw), and a Chat asked to open its
  // Inspector on the right again does so once the bottom pane is gone.
  dockWatch(cx) {
    if (!this.terminal) return;
    // A session this pane took as another pane's read left it: no read of its own ended.
    if (this.keepBack) this.keepLand();
    if (!cx?.timer) return;
    if (this.trajPane) { this.dockOwn(cx); return; }
    if (this.pinnedPane) return;
    const plan = this.dockPlan();
    if (plan?.phase === "save" && this.keepFor !== plan.id && plan.chat === this.me()?.pane) {
      this.keepFor = plan.id;
      this.after(cx, 0, () => {
        const now = this.dockPlan();
        if (now?.id !== plan.id || now.phase !== "save") return;
        this.putKeep();
        this.dockPut({ ...now, phase: "saved" });
      });
    }
    const back = this.dockBack;
    if (back && (!this.trajPaneOpen() || Date.now() - back.at > 2000)) {
      this.dockBack = null;
      this.after(cx, 0, (cx) => {
        if (this.forgotten || this.trajPaneOpen()) return;
        this.dockAsk = "right";
        try { this.showInspector(cx); } finally { this.dockAsk = null; }
      });
    }
  }
  // The Chat's place, for the Chat opened in its stead: the selected turn, what is open in it,
  // the item at the top, the first one whole on the screen and its height there, whether it
  // followed the newest turn, whether its Pinned column was open, and the width it has with no
  // Inspector beside it.
  keepState() {
    const px = this.trajChatBack?.px ?? (this.paneW != null ? Math.round(this.paneW) + PANE_FRAME : null);
    return {
      at: Date.now(), px, sel: this.sel ?? null, open: [...this.open], full: [...this.full], lineOpen: [...this.lineOpen], lineTouched: [...this.lineTouched],
      groupOpen: [...this.groupOpen], groupTouched: [...this.groupTouched], callOpen: [...this.callOpen], callAll: [...this.callAll],
      topKey: this.topKey ?? null, anchor: anchorOf(this), follow: Boolean(this.follow), pinOpen: Boolean(this.pinnedPaneOpen()),
      // Which session each key's index names, and how many of its oldest turns this pane does
      // not hold: the Chat opened in this one's stead may show fewer sessions, or other turns.
      sessions: this.keySessions(),
    };
  }
  keySessions() { return this.sessions.map((s) => ({ id: s.id ?? null, dropped: droppedOf(s), ...(s.endTail ? { tail: s.endTail.size } : {}) })); }
  // A key of a pane that showed these sessions, as this one names the same turn, or null (keepKeys).
  keyMap(sessions) {
    const to = sessions.map((was) => {
      const si = was?.id == null ? -1 : this.sessions.findIndex((s) => s.id === was.id);
      return si < 0 ? null : { si, by: (was.dropped ?? 0) - droppedOf(this.sessions[si]) };
    });
    return (key) => mapKey(key, to);
  }
  // Whether a Chat a move opened is still on its newest turn, on its way to the one it had
  // (keepLand): it sends that turn to nobody (main.js syncSel). Over with the reader's own pick,
  // and when no read brings the turns within KEEP_FRESH_MS.
  keepDue() {
    if (this.trajPane) return sideDue(this);
    return Boolean(this.follow && (this.keepPlace || (this.keepBack && Date.now() - (this.keepBack.at ?? 0) < KEEP_FRESH_MS)));
  }
  putKeep() {
    const now = Date.now();
    const map = {};
    for (const [k, v] of Object.entries(shared(KEEP_KEY) ?? {})) if (k !== this.terminal && now - (v?.at ?? 0) < KEEP_FRESH_MS) map[k] = v;
    map[this.terminal] = this.keepState();
    setShared(KEEP_KEY, map);
  }
  // A new Chat for a terminal whose Chat a move just closed (main.js start): its column comes
  // back, or stays closed, as it was, and its place is taken once its session is read (keepLand).
  restoreKeep() {
    // A pane a move opened keeps the move's id after it. While the move runs its own word holds (dockTick).
    const moving = this.moveId && this.dockPlan()?.id === this.moveId;
    const side = this.trajPane && this.terminal && !moving ? placeOver(this.terminal, Date.now(), true) : null;
    if (side) takeSide(this, side);
    if (this.sideKey() || !this.terminal) return;
    // Closed for a move, or replaced by an update (place.js): what was kept last.
    const [moved, over] = [shared(KEEP_KEY)?.[this.terminal], placeOver(this.terminal)];
    const k = (over?.at ?? 0) > (moved?.at ?? 0) ? over : moved;
    if (!k || Date.now() - (k.at ?? 0) > KEEP_FRESH_MS) return;
    this.keepBack = k;
    // The Chat a move opened stands in for the one that closed, and keeps its session as that one
    // did (takeover.js). One a person opens soon after has the place, not the session.
    if (this.stead) this.taken = false;
    // An update leaves the panes beside this one where they are, and what the Inspector picked before it is old.
    if (k.over) { this.selSeenAt = k.at; return; }
    this.pinAutoDone = true;
    if (k.pinOpen) this.openPin = Date.now();
    else this.pinColClosed = true;
  }
  // The keys the closed Chat kept, as this pane names the same turns (budget.js mapKey): each
  // session is found by its id, since this pane may show fewer sessions (after a /clear only
  // the newest) or hold other turns of one. A key of a session this pane does not show is
  // dropped, never read as another session's. A place kept with no sessions is taken as it is.
  keepKeys(k) {
    if (!Array.isArray(k.sessions)) return k;
    const mk = this.keyMap(k.sessions);
    const out = { ...k, sel: mk(k.sel), topKey: mk(k.topKey), anchor: k.anchor ? { ...k.anchor, key: mk(k.anchor.key) } : null };
    for (const name of KEEP_SETS) out[name] = (Array.isArray(k[name]) ? k[name] : []).map(mk).filter((x) => x != null);
    return out;
  }
  // The read ended (main.js read): the place the closed Chat had. Its turns open as they were;
  // a Chat that was not following is back on its selected turn, with the item it had at its top
  // at the top again. Also called from a draw (dockWatch), so it makes no editor: an opened
  // turn's code blocks are made from flushCode's timer (codeDue).
  keepLand() {
    const was = this.keepBack;
    if (!was || !this.sessions.length || !this.sessions.every((x) => x.loaded)) return;
    // It can wait for its turns (place.js). A reader who moves meanwhile stays where they went.
    const step = placeStep(this, was);
    if (step === "wait") return;
    this.keepBack = null;
    if (step === "gone") return;
    const k = this.keepKeys(was);
    // The item at the top is a turn's row or a part of one ("md:0:12:3"): its turn is held.
    const live = (key) => { const m = typeof key === "string" ? /(^|:)(\d+):(\d+)(?=:|$)/.exec(key) : null; return Boolean(m && this.findTurn(`${m[2]}:${m[3]}`)); };
    for (const key of k.open ?? []) if (typeof key === "string" && this.findTurn(key) && !this.open.has(key)) { this.open.add(key); (this.codeDue ??= new Set()).add(key); }
    for (const name of KEEP_SETS) {
      if (name === "open") continue;
      for (const key of k[name] ?? []) if (typeof key === "string") this[name].add(key);
    }
    if (k.follow || !k.sel || !this.findTurn(k.sel)) return;
    // The height is that of a pane as high as this one: a move under the whole tab makes it lower.
    const at = k.over && k.anchor && live(k.anchor.key) ? k.anchor : null;
    const place = { was, sel: k.sel, scrollTo: at ? { key: at.key, how: "land", at: at.y, or: [k.topKey, k.sel].filter(Boolean) }
      : k.topKey && live(k.topKey) ? { key: k.topKey, how: "land", or: [k.sel] } : { key: k.sel, how: "center" } };
    // The list is still opening under its loading state, which holds it at its end until it is
    // measured: the place is taken as the opening ends (main.js openOver), not written over by it.
    if (this.openActive()) { this.keepPlace = place; return; }
    this.keepAt(place);
  }
  keepAt(place) {
    this.readerMoved();
    this.keepWent = place.was ? { was: place.was, moves: this.readerMoves, at: Date.now(), landN: this.landN ?? 0, sel: place.sel } : null;
    this.openWait = null;
    this.sel = place.sel;
    this.follow = false;
    // An Inspector that kept its own place is not sent this one's.
    if (place.was?.over && placeOver(this.terminal, place.was.at, true)?.row) noteSent(this, this.sel, false);
    this.toBottom = false;
    this.openHold = false;
    this.scrollTo = place.scrollTo;
  }
}
