// agent-threads: the pane's side of the window's memory guard (budget.js), as methods of the pane:
// the guard after each read, the trim and what it lets go of, a session's copy shared between
// panes, and the refusal. Also the wait of rows that come in for their heights (rowsWait). The
// loop at the end of main.js copies each method of HoldMethods onto the pane's class, so `this` is
// the pane, as in a method written there. Nothing here keeps state.
import { newSession } from "./core/turns.js";
import { allHeld, apartOf, firstKey, holds, turnBy } from "./core/held.js";
import { fileKey } from "./remote.js";
import { BUDGET, TRIM_TO, PANE_WEIGHT, measure, sessionBytes, trim, shiftKey, seatKey, movedBy, windowBytes, shedRows, noteFile, letSession, sharers, chatHolds, shareWeight, sharedBytes, readerOf, holdersOf } from "./budget.js";
import { stepBack } from "./endwin.js";
import { landingDue } from "./landdue.js";
// How long what came in at the end waits for its heights (rowsWait): a few draws.
const END_WAIT_MS = 150;
export class HoldMethods {
  // The window's memory guard (budget.js), after each chunk: this pane's estimate in the
  // registry, and past the budget the Chat keeps the newest turns that fit (with a note over
  // them, buildRows) while a Pinned or Trajectory pane lets the session go (refuse). True when
  // the read is to stop.
  guard(s) {
    if (!this.mem) return false;
    measure(s);
    noteFile(s);
    this.rowsFirst();
    // The session is counted once with every pane's view of it (budget.js shareWeight).
    const w = shareWeight(s, this.paneWeight());
    let room = BUDGET - windowBytes(this.mem);
    let mine = this.heldBytes();
    if (mine > room) {
      // Side panes alone on it let it go; with a Chat on it, it keeps its newest turns.
      if (this.mem.kind !== "chat" && !chatHolds(s)) {
        if (this.sideOver(s)) return true;
        this.mem.bytes = this.heldBytes();
        return false;
      }
      this.trimBefore(s);
      room = BUDGET - windowBytes(this.mem);
      mine = this.heldBytes();
      // TRIM_TO of what the pane's other sessions leave: of the whole room, less them, it went
      // below zero once they held more than TRIM_TO of it, and the session kept one turn.
      if (mine > room && this.trimTo(s, Math.floor((room - (mine - sessionBytes(s, w))) * TRIM_TO), w)) mine = this.heldBytes();
    }
    this.mem.bytes = mine;
    return false;
  }
  // Past the budget, the sessions before s (a /clear, a restart) go first, the oldest first, each
  // down to its newest turn at the least: the one the person works in is cut only when that is not
  // enough. The ones of every pane on s: a side pane opened after the /clear holds s alone, and which
  // pane reads or joins must not decide what is cut. Not one that is another pane's current session.
  trimBefore(s) {
    const before = new Map(); // session: how far before s it is, in the pane that has it furthest
    const held = new Set();
    for (const p of new Set([this, ...sharers(s)])) {
      const at = p.sessions.indexOf(s);
      p.sessions.forEach((o, i) => {
        held.add(o);
        if (i < at) before.set(o, Math.max(before.get(o) ?? 0, at - i));
      });
    }
    // Down to TRIM_TO of what the window's sessions in no pane on s leave.
    const all = () => windowBytes(this.mem) + this.heldBytes();
    let room = BUDGET - all();
    for (const o of held) room += sharedBytes(o, this.paneWeight());
    const most = BUDGET - room + Math.floor(room * TRIM_TO);
    for (const [o] of [...before].sort((a, b) => b[1] - a[1])) {
      const over = all() - most;
      if (over <= 0) break;
      if (sharers(o).some((p) => p.current() === o)) continue;
      const w = shareWeight(o, this.paneWeight());
      this.trimTo(o, Math.max(0, sessionBytes(o, w) - over), w);
    }
  }
  // Past the budget, the Inspector's rows of turns not held go before any turn does.
  rowsFirst() { shedRows(windowBytes(this.mem) + this.heldBytes() - BUDGET); }
  // Rows this pane may list went (budget.js shedRows): it draws again. A pane at rest, or a
  // Chat back from its Inspector, draws no list, so the one it built, which still holds them, goes now.
  rowsWent() {
    this.shareDue = true;
    if (this.resting || !this.traj) this.ledgerMemo = this.ledgerShown = this.ledgerJob = null;
  }
  // Trims s to bytes (budget.js trim). Every pane on it moves its keys and rows with the turns, now:
  // none draws a frame with keys of the old numbering (one VM, one thread). Also when the turns
  // beside the run were all that went and no number moved. Whether any turn went.
  trimTo(s, bytes, w) {
    const was = apartOf(s.turns);
    const k = trim(s, bytes, w);
    if (!k && apartOf(s.turns) === was) return false;
    this.trimmedAll(s, k);
    return true;
  }
  // Every pane that holds s, this one first, after trim() let k of its turns go. The keys of all
  // of them first, then each one's rows, which take long in a long session: Herdr can stop the work
  // there, and a pane left with old keys named another turn. The Inspector then sent that turn as
  // its reader's pick, and took the Chat to it, off the way to the first turn (Home).
  trimmedAll(s, k) {
    const all = [this, ...sharers(s).filter((p) => p !== this)];
    for (const p of all) p.trimmedKeys(s, k);
    for (const p of all) {
      p.trimmedRows(s, k);
      if (p !== this && p.mem) p.mem.bytes = p.heldBytes();
    }
  }
  // A pane that joined a copy another pane read in full (adopt): its view is counted now, and
  // past the budget the copy keeps its newest turns (a Chat on it) or the side panes that joined
  // last stand back (sideOver), as a read's guard does after a chunk.
  joined(s) {
    if (!this.mem) return;
    measure(s);
    this.rowsFirst();
    if (this.heldBytes() > BUDGET - windowBytes(this.mem)) {
      if (chatHolds(s)) {
        this.trimBefore(s);
        const room = BUDGET - windowBytes(this.mem);
        const mine = this.heldBytes();
        const w = shareWeight(s, this.paneWeight());
        if (mine > room) this.trimTo(s, Math.max(0, Math.floor((room - (mine - sessionBytes(s, w))) * TRIM_TO)), w);
      } else this.sideOver(s);
    }
    if (this.mem) this.mem.bytes = this.heldBytes();
  }
  // Side panes alone on s, past the budget: the ones that joined last stand back, newest first,
  // while the window is over; when the first one alone is still over, it lets s go (refuse).
  // The order is of joining s (sharers: the copy's holders as they came, a Retry's at the end).
  // The first does not stand back, nor does a pane that holds s as an older session: it has no
  // refusal view to say it went (standBack). Either can be trimmed (trimOlder), or s refused.
  // True when this pane no longer shows s (it stood back, or s was refused): its read stops.
  sideOver(s) {
    const all = sharers(s);
    if (!all.includes(this)) all.push(this);
    const back = all.slice(1).filter((p) => p.current() === s);
    while (back.length && windowBytes() > BUDGET) back.pop().standBack(s);
    if (windowBytes() <= BUDGET) return !this.sessions.includes(s);
    // With a pane that holds s as an older session, s keeps its newest turns that fit (trimOlder),
    // as for a read a /clear left behind: in every pane on it, also one whose current session it is.
    const older = sharers(s).find((p) => p.current() !== s);
    if (older) {
      older.trimOlder(s);
      if (windowBytes() <= BUDGET) return !this.sessions.includes(s);
    }
    // Over even at what a trim leaves (one turn at the least): s goes. A read of it that pane has
    // out stops, or its answer would be applied to the emptied session.
    if (all[0] !== this) all[0].restartView(s);
    all[0].refuse(s);
    return true;
  }
  // This pane alone lets s go: refused, with an empty session of its own in s's place (Retry
  // takes the window's copy again), and the panes still on s read on if it is not read in full.
  // Only for a pane's current session: its refusal view says so (sideOver never asks it of an
  // older one, which would go with nothing on screen to say so).
  standBack(s) {
    const i = this.sessions.indexOf(s);
    if (i < 0 || s !== this.current()) return;
    this.refuseView(s);
    this.restartView(s);
    if (this.mem) letSession(this.mem, s, false);
    const own = newSession(s.id, s.file, s.on ?? null);
    Object.assign(own, { senders: s.senders, reason: s.reason, clock: s.clock ? {} : null });
    this.sessions[i] = own;
    for (const p of sharers(s)) p.readFollowing = true;
    if (this.mem) this.mem.bytes = this.heldBytes();
  }
  // This pane's part of a trim of s: its keys, then its rows.
  trimmed(s, k) {
    this.trimmedKeys(s, k);
    this.trimmedRows(s, k);
  }
  trimmedKeys(s, k) {
    const si = this.sessions.indexOf(s);
    if (si < 0) return;
    stepBack(this, si, k);
    // What it last saw names the newest turn by its old key (newestSig): the same turn's new one,
    // so a reply that came with the trimming chunk is still noted as new (followShared).
    const was = this.shareSeen;
    if (was?.s === s) this.shareSeen = { ...was, n: Math.max(0, was.n - movedBy(k, was.n)), sig: shiftKey(was.sig, si, k, apartOf(s.turns)) };
    // The Trajectory's rows of turns that go, where the session's server gives them (fedBy), keep
    // their place under the keys those rows have from there (feedKeys).
    this.feedKeys(s, si, k, true);
    // Either session: a reader who is not following and has no jump on the way keeps the row at the
    // top, asked once the keys moved: a jump to a turn that went is gone, and the top row is kept
    // instead.
    this.keepRow(s, si, k);
  }
  // The rows of its current session (trimmedCurrent) or of an older one (trimmedOlder), by where s is
  // in its own list.
  trimmedRows(s, k) {
    const si = this.sessions.indexOf(s);
    if (si < 0) return;
    if (s === this.current()) this.trimmedCurrent(s, si, k);
    else this.trimmedOlder(s, si, k);
    this.feedKeys(s, si, k, false);
  }
  trimmedCurrent(s, si, k) {
    // Every turn has a new number: every row and place is built again, and the row window
    // starts over (its keys hold turn numbers, as in restart and pick). The selection,
    // the open turns and the reader's place keep their turns (shiftKeys).
    // The row at the top is kept (trimmedKeys): the list's offset in px would now land on later
    // turns. A held place (a re-wrap's anchor, due or taken) goes with the rows (dropAnchor), so it
    // is no reason not to.
    this.shiftRows(s, si, k);
    this.dropBuilt();
    this.keepTop(si);
    this.dropTexts(s);
    this.rowsOver();
  }
  // Every row is built again, and the held place and the row window start over.
  rowsOver() {
    this.dropAnchor();
    this.win.reset();
    this.capKey = null;
    this.viewEndKey = null;
    this.rowsKey = null;
    this.rowBuild = null;
    this.rowJob = null;
  }
  // The keys moved (shiftKeys), and the row at the top asked for. When its turn went, the first
  // turn left is at the top, from the next draw on (main.js stayPut).
  keepRow(s, si, k) {
    const had = this.stay;
    this.shiftKeys(si, k);
    if (this.follow || this.toBottom || this.scrollTo) return;
    const key = firstKey(s, si);
    // A jump no layout has shown yet goes first: the row at the top is the one it left.
    this.scrollTo = landingDue(this, true) ?? { key: this.topKey ?? key, how: "top", keep: true };
    if (had && !this.stay) this.stay = { key, y: 0, end: 0, off: this.offNow(), rows: null, slots: null, q: had.q };
  }
  // What the list was laid out for, besides its rows (rowsWait).
  endLayout() { return `${this.sigBase()}|${Math.round(this.listH)}|${this.view}|${this.outlined()}|${this.filterText()}|${this.listGen ?? 0}`; }
  // The parts the reader has open, of each kind.
  openParts() { return this.turnSets().map((x) => [...x].join(",")).join("|"); }
  // Whether the list stays as it was last laid out for this draw, as rows that came in have a part
  // with no measure yet. The probe measures it in this draw, and the text then moves once, by what
  // the rows take. Shown at its estimate, which has a spare line, it moved too far and came back a
  // draw or two later. Two cases:
  // - what comes in at the end, for a reader who follows with the end on screen. END_WAIT_MS at
  //   most, so an answer whose text changes in every draw still shows, and not for a part the
  //   reader opens;
  // - a turn the reader just opened (toggle), until its scroll's own time is up (until).
  // fit: what the rows of now are for (rows). Between draws, rows gives the new ones. Decided once
  // a draw (waitNow), which asks for the rows many times.
  rowsWait(fit) {
    const rows = this.endRows;
    if (!this.renderOpen || (rows === this.rowsMemo && this.fitKey === fit)) return false;
    const at = Date.now();
    const wait = () => {
      const st = this.scrollTo;
      if (!rows?.length || this.light) return false;
      if (st ? !(st.opened && at < st.until) : !(this.follow && this.bottomShown) || this.endOpen !== this.openParts() || at - (this.endWaitAt ?? at) >= END_WAIT_MS) return false;
      if (this.anchor || this.openHold || this.openActive() || this.rowJob || this.staleRows?.length || this.shapeLeft > 0) return false;
      if (this.view === "pinned" || this.outlined() || this.endAt !== this.endLayout()) return false;
      // From the first row on screen that is still there, its key still the same turn's (a trim, and
      // older turns coming in, give the turns new numbers). A turn read again is another object.
      const laid = new Map();
      let from = null;
      for (let i = this.viewRange?.[0] ?? 0; i < rows.length; i++) {
        const k = this.baseIndex?.get(rows[i].key);
        if (k == null) continue;
        const [a, b] = [this.baseRows[k].turn, rows[i].turn];
        if (a !== b && (a?.ts !== b?.ts || a?.prompt !== b?.prompt)) return false;
        laid.set(rows[i].key, this.endSlots[i]);
        from ??= k;
      }
      if (from == null) return false;
      if (st) return this.cardWaits(st.key);
      // Not a part on screen already as tall as now: its measure moves it all the same.
      const due = this.baseRows.slice(from).filter((r, i) => laid.get(r.key) !== Math.ceil(this.baseSizes[from + i]));
      return this.partsWaiting(due, 0, due.length);
    };
    if (this.waitNow == null) { this.waitNow = wait(); this.endWaitAt = this.waitNow ? (this.endWaitAt ?? at) : null; }
    if (!this.waitNow || !rows?.length) return false;
    // As they were laid out: their heights, the cut they are of, and not the places the new rows'
    // index gives (rowIndex).
    // fitKey first: the draw can be stopped in here, and the next one is to look again.
    this.fitKey = this.indexedRows = null;
    this.rowsMemo = rows;
    this.sizesMemo = this.slotsMemo = this.endSlots;
    this.capSpan = this.capLaid;
    return true;
  }
  // Whether an open turn has a part with no measure yet among those that show with its top at the
  // top of the pane (by estimates, so a quarter more).
  cardWaits(key) {
    const rows = this.baseRows ?? [];
    const a = this.baseIndex?.get(key) ?? -1;
    if (a < 0) return false;
    const room = this.listH > 0 ? this.listH * 1.25 : Infinity;
    let z = a;
    for (let h = 0; z < rows.length && rows[z].turn === rows[a].turn && h < room; z++) h += this.baseSizes[z];
    return this.partsWaiting(rows, a, z);
  }
  // The terminal went back to session s (claude --resume), which this pane showed before: s moves
  // to the end of the list, so it is the current one, and is read on from where it was. False when
  // the pane does not have it. Keys name a session by its index, so those of s and of every
  // session after it change (seatKey), and nothing kept under the old ones stays: two sessions
  // can be alike in all a memo is checked by (their versions and counts).
  lastAgain(s) {
    const S = this.sessions;
    const file = fileKey(s.on, s.file);
    // By its file: a pane that stood back (standBack) has an empty session of its own in its place.
    const si = S.findIndex((x) => x === s || fileKey(x.on, x.file) === file);
    if (si < 0) return false;
    const last = S.length - 1;
    const [was] = S.splice(si, 1);
    S.push(s);
    if (was !== s && this.mem) letSession(this.mem, was, false);
    // Its divider says so (session.js dividerLabel), but not in another terminal's pane.
    if (sharers(s).every((p) => p === this || p.terminal === this.terminal)) s.reason = "back";
    const at = (i) => (i === si ? (was === s ? last : null) : i > si ? i - 1 : i);
    this.moveKeys((key) => seatKey(key, at));
    // The Inspector's detail finds its row's session by index.
    for (const f of ["dwant", "swant", "twant"]) if (this[f]) this[f].si = at(this[f].si);
    this.seatRows(si, at);
    this.dropBuilt();
    this.keepTop(last);
    this.dropTexts(s);
    this.rowsOver();
    // Where a move to a copy, or a Chat opened in another's stead, was to put the reader.
    this.backTo = null;
    this.keepPlace = null;
    this.stay = null;
    this.stayPad = 0;
    this.shareSeen = null;
    for (const f of ["countsKey", "probeTries", "probeWalk", "railHover", "railQuiet", "railGrow", "hoverPin", "unpinDown", "stickyNow"]) this[f] = null;
    return true;
  }
  // The rows on screen in the sessions' new order (lastAgain), until the rebuild ends, as after a
  // trim (shiftRows). Rows that do not hold every session (the Pinned view's, an older list's) go.
  seatRows(si, at) {
    const rows = this.baseRows;
    if (!rows?.length) return;
    const n = this.sessions.length;
    const starts = [0];
    for (let i = 1; i < n; i++) starts.push(this.baseIndex?.get(`div:${i}`));
    if (starts.includes(undefined)) { this.baseRows = null; this.baseSizes = null; this.baseIndex = null; this.staleRows = null; return; }
    const out = [];
    const sizes = [];
    [...starts.keys()].filter((i) => i !== si).concat(si).forEach((i, j) => {
      if (j) { out.push({ kind: "divider", key: `div:${j}`, s: this.sessions[j] }); sizes.push(this.height(out.at(-1))); }
      for (let x = starts[i] + (i ? 1 : 0); x < (starts[i + 1] ?? rows.length); x++) {
        const r = rows[x];
        const key = seatKey(r.key, at);
        if (key == null) continue;
        out.push({ ...r, key, ...(r.turnKey != null ? { turnKey: seatKey(r.turnKey, at) } : {}), ...(r.si != null ? { si: j } : {}) });
        sizes.push(this.baseSizes?.[x] ?? this.height(r));
      }
    });
    this.putRows(out, sizes, []);
  }
  // Rows put in place of the ones on screen. stale: the places of those with an old shape.
  putRows(rows, sizes, stale) {
    this.baseRows = rows;
    this.baseSizes = sizes;
    this.baseIndex = new Map(rows.map((r, i) => [r.key, i]));
    this.baseVer = (this.baseVer ?? 0) + 1;
    this.staleRows = stale;
    this.buildStale = this.staleRows;
    this.rowsLog = null;
    this.probeList();
    this.fitKey = null;
  }
  // A session a read was reading when another session took the pane (a /clear adopting one),
  // past the budget once its turns are counted: it keeps the newest turns that fit, as the
  // guard trims, so the newer session is not trimmed or refused for bytes it does not hold.
  // In every kind of pane, since the session is no longer the one a side pane refuses. The
  // newer session's rows, keys and place stay as they are: only the keys of the older
  // session's turns move (shiftKeys, shiftRows), and a held place, range or row that names one
  // of them moves too, or starts over.
  trimOlder(s) {
    const si = this.sessions.indexOf(s);
    if (!this.mem || si < 0 || s === this.current()) return;
    this.rowsFirst();
    const w = shareWeight(s, this.paneWeight());
    const room = BUDGET - windowBytes(this.mem);
    const mine = this.heldBytes();
    if (mine <= room) return;
    this.trimTo(s, Math.max(0, Math.floor((room - (mine - sessionBytes(s, w))) * TRIM_TO)), w);
  }
  trimmedOlder(s, si, k) {
    const its = (key) => typeof key === "string" && key.startsWith(`${si}:`);
    // The older session's rows sit above the newer one's, and the list keeps its offset in px: the
    // row at the top is kept, in either session, as in guard (trimmedKeys).
    this.shiftRows(s, si, k);
    this.dropBuilt();
    this.keepTop(si);
    this.dropTexts(s);
    const a = this.anchor;
    if (a && !a.end && (its(a.key) || its(a.turn) || [...(a.held?.keys() ?? [])].some(its))) this.dropAnchor();
    for (const f of ["capKey", "viewEndKey"]) if (its(this[f])) this[f] = shiftKey(this[f], si, k, apartOf(s.turns));
    // The row window's range: a start in the older session whose turn went starts at its
    // first kept turn, so the newer session's rows stay in the window; only an end that went
    // starts the window over.
    if (its(this.win.from) || its(this.win.to)) {
      const from = its(this.win.from) ? (shiftKey(this.win.from, si, k, apartOf(s.turns)) ?? firstKey(s, si)) : this.win.from;
      const to = its(this.win.to) ? shiftKey(this.win.to, si, k, apartOf(s.turns)) : this.win.to;
      if (this.win.to != null && to == null) this.win.reset();
      else { this.win.from = from; this.win.to = to; this.win.at = null; }
    }
    // The window's counts of the rows outside it hold the rows from before the trim.
    this.win.outMemo = null;
    this.rowsKey = null;
    this.rowBuild = null;
    this.rowJob = null;
  }
  // The refusal stands for the session it was made for, not one that came after it.
  refusedNow() { return Boolean(this.refused) && this.refused.file === this.current()?.file; }

  // The rows on screen stay until the trim's rebuild ends (buildStep), over several frames in a
  // long session: as copies under their turns' new keys, without the rows of turns that went,
  // so what is drawn agrees with every key the pane keeps, and a frame mid-build (winPlace, the
  // list) writes keys back in the new numbering. With no rows at all, those frames would draw
  // an empty list. A row's only keys are key and turnKey; its turn's number is read from the
  // turn (rowTurnKey). A page that takes a tail's place, or a whole session a window's, brings its
  // turns as new objects: the row of the same turn takes the new one. Without them the Chat was
  // blank until the build ended.
  shiftRows(s, si, k) {
    const rows = this.baseRows;
    if (!rows?.length) return;
    const apart = apartOf(s.turns);
    const out = [];
    const sizes = [];
    const moved = new Map();
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const key = shiftKey(r.key, si, k, apart);
      const turnKey = r.turnKey == null ? r.turnKey : r.turnKey === r.key ? key : shiftKey(r.turnKey, si, k, apart);
      let turn = r.turn;
      if (turn && r.si === si && !holds(s, turn)) {
        turn = turnBy(s.turns, Number(/(?:^|:)\d+:(-?\d+)(?=:|$)/.exec(turnKey ?? key)?.[1]));
        // A turn cut by the tail's start has no prompt there.
        if (!turn || (r.turn.prompt && (turn.ts !== r.turn.ts || turn.prompt !== r.turn.prompt))) continue;
      }
      if (key == null || (r.turnKey != null && turnKey == null)) continue;
      moved.set(i, out.length);
      out.push(key === r.key && turnKey === r.turnKey && turn === r.turn ? r : { ...r, key, ...(turn ? { turn } : {}), ...(r.turnKey != null ? { turnKey } : {}) });
      sizes.push(this.baseSizes?.[i] ?? this.height(r));
    }
    this.putRows(out, sizes, (this.staleRows ?? []).map((i) => moved.get(i)).filter((i) => i != null));
  }

  // What a trim leaves holding the rows or turns from before it, besides the rows on screen
  // (shiftRows): the memos of the list as fitted and of the day bands, a build's rail and new
  // kept rows, the closed turns' rows kept per width (dropKept), the status and usage marks,
  // the rail's reply, and the Trajectory's ledger and timeline (its rows, a build of them, the
  // model and what it painted: the Trajectory shows its waiting line until they are built
  // again), and the rows its last read of the scroll was of (trajRead: a refused session draws
  // no list to replace them). Each is made again from the rows or the session on the next
  // frame. The
  // rail's ticks (railMemo) are read by handlers between frames: they go when the next frame
  // makes them again from the moved railTurns. The day pill's band (stickyNow, a day row,
  // which holds no turn) stays, so the pill does not go for a frame.
  dropBuilt() {
    this.dropKept();
    this.rowsMemo = null;
    this.slotsMemo = null;
    this.indexedRows = null;
    this.stickRows = null;
    this.dayOfRows = null;
    this.dayOf = null;
    this.dayAbove = null;
    this.railSeen = null;
    this.buildRail = null;
    this.cacheNew = [];
    this.statusMemo = null;
    this.usageMemo = null;
    this.railReplyMemo = null;
    this.ledgerMemo = null;
    this.ledgerShown = null;
    this.ledgerJob = null;
    this.tposLast = null;
    this.tpos = null;
    this.tlModel = null;
    this.tlJob = null;
    this.tlKeep = null;
    this.tlHatch = null;
    this.tlFails = null;
  }
  // The closed turns' rows kept per width (keptFor), emptied in place: a width not drawn since
  // would keep the turns a trim let go, or a closed pane's, for as long as it is kept.
  dropKept() {
    for (const k of this.keptBases?.values() ?? []) { k.rows.clear(); k.meas.clear(); }
    this.keptBases?.clear();
  }
  // What holds a session's text or turns besides the rows (dropBuilt), after a trim or a
  // refusal of s: the memos keyed by text (the link rules on replies, the Markdown heights,
  // splits and table widths), the running answer's cut, the sender rule's count (it holds the
  // last turn it read), the pins' turns, and the calls read for turns that went (all of the
  // session's, all). Each is made again on demand from the turns kept.
  dropTexts(s, all = false) {
    this.linkMemo = null;
    this.mdHeights = null;
    this.mdMemo = null;
    this.tableMemo = null;
    this.cutKept = null;
    this.senderHits = null;
    this.pinMemo = null;
    this.pinMemoKey = null;
    this.pinTurns = new Set();
    const pre = `${fileKey(s.on, s.file)}#`;
    // The walk over every step of the session only with calls of it to look at: in a session of
    // thousands of turns it took more than half of a draw's time, for each page of older turns.
    const read = [...this.calls.keys()].filter((k) => k.startsWith(pre));
    if (!read.length) return;
    const kept = new Set();
    if (!all) for (const t of allHeld(s.turns)) for (const st of t.steps ?? []) for (const id of st.ids ?? []) if (id) kept.add(id);
    for (const k of read) if (!kept.has(k.slice(pre.length))) this.calls.delete(k);
  }

  paneWeight() { return PANE_WEIGHT[this.mem?.kind ?? "chat"]; }
  // What this pane's sessions hold, but except's.
  // ---- one copy of a session per window (budget.js holdSession) ----
  // What a pane last saw of its current session, to tell what another pane's read changed.
  // follower: made while following another pane's read (followShared), not after its own.
  shareMark(s, follower = false) { return { s, v: s.version, off: s.offset, n: s.turns.length, loaded: Boolean(s.loaded), sig: this.newestSig(), follower }; }
  // The reader, after a chunk or a read: every other pane on s draws again (the 120 ms timer).
  tellSharers(s) { for (const p of sharers(s)) if (p !== this) p.shareDue = true; }
  // A pane that follows another's read of its session does what the end of its own read does
  // (read): on the newest turn while following, at the bottom as the reply grows, or the new
  // turns noted. True when something moved.
  followShared(cx) {
    // The launcher, the gallery and the output viewer hold no sessions and no registry entry.
    if (!this.mem || !this.sessions) return false;
    const s = this.current();
    if (!s || this.reading || readerOf(s) === this) return false;
    // A copy this pane moved to (moveOn) that another pane read.
    this.arrive();
    const was = this.shareSeen;
    // A pane alone on its session follows no one, unless it was following a reader that has
    // just closed: what that reader read last is still noted.
    if (!(was?.s === s && was.follower) && holdersOf(s) < 2) return false;
    if (was && was.s === s && was.v === s.version && was.off === s.offset && was.n === s.turns.length && was.loaded === Boolean(s.loaded)) return false;
    if (!was || was.s !== s) {
      // Marked once the jump is made: a draw Herdr stops in it makes it again.
      if (s.loaded && this.follow) this.followNewest();
      this.shareSeen = this.shareMark(s, holdersOf(s) > 1);
      return true;
    }
    if (s.loaded) {
      const grew = was.v !== s.version || was.off !== s.offset;
      if ((s.turns.length !== was.n || !this.sel) && this.follow) this.followNewest();
      else if (this.follow && was.loaded && grew && this.view !== "pinned" && !this.outlined()) this.toBottom = true;
      else if (was.loaded) this.noteNew(was.sig);
      // Its own last stat: the reader's is lost when that pane closes before it is answered.
      if (!was.loaded && cx && this.openActive() && this.opening.list === this.sessions) this.openStat(s, cx);
      this.readStalls = 0;
    }
    // Alone on s now (the reader closed), the pane follows no one after this: a change it makes
    // itself (its sender rules marked again) is not another pane's read.
    this.shareSeen = this.shareMark(s, holdersOf(s) > 1);
    return true;
  }
  // Each counted once with every pane's view of it (budget.js sharedBytes).
  heldBytes(except = null) { const w = this.paneWeight(); let n = 0; for (const x of this.sessions) if (x !== except) n += sharedBytes(x, w); return n; }
  // Past the budget with no Chat on s: every pane on it lets it go (refuseView), then it starts
  // over empty, once.
  refuse(s) {
    for (const p of [this, ...sharers(s).filter((p) => p !== this)]) p.refuseView(s);
    this.restart(s, true);
  }
  refuseView(s) {
    // A pane that holds s as an older session keeps its own refusal, or none.
    if (s === this.current()) this.refused = { file: s.file };
    // What was built from the session's turns goes with them, as on a trim: the refusal view
    // draws none of it, so nothing would build it again, and the pane's estimate drops now.
    // The rows, the Trajectory's ledger and timeline, the rail, the pins' turns and the memos
    // of shaped text, and the session's code editors and Select view.
    const si = this.sessions.indexOf(s);
    this.dropBuilt();
    if (si >= 0) {
      this.dropCode(`${si}:`);
      if (this.selEditor?.key?.startsWith(`${si}:`)) this.endSelect();
    }
    this.rowsKey = null;
    this.rowBuild = null;
    this.rowJob = null;
    this.rowsLog = null;
    this.baseRows = null;
    this.baseSizes = null;
    this.baseIndex = null;
    this.staleRows = null;
    this.stickyNow = null;
    this.railTurns = null;
    this.railMemo = null;
    this.fillMemo = null;
    this.bubbleMemo = null;
    // The memos keyed by or holding the session's text and turns (dropTexts, with all its
    // calls), its calls' output editors, and the loading state's newest prompt: the loading
    // state is a new one, so a preview still being read for the session is not kept
    // (openPeek). Retry builds them again; the pins and what the person wrote stay.
    this.dropTexts(s, true);
    if (this.opening) this.opening = { ...this.opening, newest: null };
    for (const e of this.outEds?.values() ?? []) this.letGoEditor(e);
    this.outEds = null;
  }
}
