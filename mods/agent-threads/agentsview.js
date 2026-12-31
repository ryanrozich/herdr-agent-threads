// agent-threads: a session's agents in the pane, as methods of the pane. The loop at the end of
// main.js copies each method of AgentViewMethods onto the pane's class, so `this` is the pane.
// The Chat has the count of them at its top. A click opens the list in the Inspector's place: in the
// pane beside the Chat, or in the Chat's own pane when it is narrow. A click on an agent shows its
// session there as a chat like any other, with an arrow back to the list.
// The list is the session server's (op agents) and drawn by agentlist.js. An agent's session is read
// by the pane's own code: it is a transcript like the pane's, named by its path (agentaddr.js).
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { run, setShared, shared, theme } from "herdr";
import { addrOf, agentPath, LISTED, listOk, readOk } from "./agentaddr.js";
import { agentCount, agentGroups, agentPanel, agentStands } from "./agentlist.js";
import { harnessOfFile } from "./harness.js";
import { AGENTS_KEY, TOP_BAND } from "./shared.js";
import { droppedOf, letSession, sharedBytes } from "./budget.js";
import { own } from "./ownpane.js";
import { parseSettings } from "./settings.js";

// How long after a reply the next is asked for, in ms: while the list is open or an agent writes,
// and else. A large session's reply costs its server up to 0.15 s, so no more often than SHARE
// times what the last one took, and at the latest after AGENTS_LAST_MS.
export const AGENTS_AGAIN_MS = 2000;
export const AGENTS_IDLE_MS = 15000;
export const AGENTS_LAST_MS = 30000;
// How long the age of the session's program is kept.
export const AGE_MS = 300000;
const SHARE = 20;
// A question with no answer after this long is lost, and asked again.
const LOST_MS = 30000;
// An open agent or run that wrote this short a time ago is taken to be at it.
const FRESH_MS = 120000;
// How long the pane for the list may take to open.
const OPEN_MS = 8000;

// Whether to ask again. a is what is held: at (when the last answer came, 0 for none yet), took,
// version (the session's then), all (the reply) and busy (when a question went out, or 0). far: on
// another machine, where each question is a process of its own: soon only while the list is shown.
export function agentsDue(a, { now, shown, version, far = false }) {
  if (a.busy) return now - a.busy > LOST_MS;
  const fresh = (x) => x.state === "open" && a.all.now - x.at < FRESH_MS;
  const soon = shown || (!far && (version !== a.version || a.all?.agents.some(fresh) || a.all?.runs?.some(fresh)));
  return now - a.at >= Math.max(soon ? AGENTS_AGAIN_MS : AGENTS_IDLE_MS, Math.min(AGENTS_LAST_MS, SHARE * (a.took ?? 0)));
}

// What the pane holds of its session, for the way back from an agent. OPENED: which turns and parts
// of turns the reader opened, by keys an agent's turns have too (main.js turnSets).
const OPENED = ["open", "full", "lineOpen", "lineTouched", "groupOpen", "groupTouched", "callOpen", "callAll"];
const KEPT = ["pinned", "pinnedOn", "pinnedVia", "sessions", "res", "lost", "sel", "follow", "tsel", "tfollow", "trajFrom", "outline", "outlineBack", ...OPENED];
// The mod's names for what an agent's chat has no use for: pins are the session's, and so is the
// Inspector.
const NOT_IN_AGENT = /^(pin|undoUnpin|unpinSel|pinned|trajectory|go:.*|agents(Quiet|:.*)?|agentRail)$/;
// Every prompt in an agent's chat is from another agent, which the Chat folds or hides by the
// person's settings: here they are the conversation.
const IN_CHAT = { agentTurns: true, agentRail: true };
const NO_PINS = "Pins and the Inspector are for the session itself";
let io = null;
// What still acts while the list is shown; the rest would move the Inspector behind it.
const IN_LIST = new Set(["trajectory", "focus", "terminal", "narrower", "wider"]);

// Where an agent or the list changes what a method of the pane does, the method is wrapped here:
// main.js has no room for it (test/lint-size.sh).
// got: what this file asks a server with, which is main.js's own.
export function agentHooks(P, got) {
  io = got;
  const { frame, floatTop, action, ledgerAction, togglePin, setPrefs, openTraj, heldBytes } = P;
  P.frame = function (cx, light) { return this.agentsFrame(cx) ?? frame.call(this, cx, light); };
  P.floatTop = function (t, focused) { return this.agentIn ? this.agentTop(t) : floatTop.call(this, t, focused); };
  P.action = function (name, cx) {
    if (!this.agentIn || !NOT_IN_AGENT.test(name)) return action.call(this, name, cx);
    this.say(name.startsWith("agent") ? "Every message is shown in an agent's chat" : NO_PINS, "info", cx);
    return true;
  };
  // A press where the pin button would be under a message, which is not drawn in an agent.
  P.togglePin = function (key, cx) { return this.agentIn ? true : togglePin.call(this, key, cx); };
  P.setPrefs = function (values) { return setPrefs.call(this, this.agentIn ? { ...values, ...IN_CHAT } : values); };
  // The memory guard counts what is held for the way back from an agent too.
  P.heldBytes = function (except = null) {
    let n = heldBytes.call(this, except);
    for (const s of this.agentIn?.was.sessions ?? []) if (s !== except) n += sharedBytes(s, this.paneWeight());
    return n;
  };
  // The list was left another way than by its own (y, a command): the Inspector opens as itself.
  P.openTraj = function (cx) {
    if (this.agentsWant() && !this.trajPane && !this.traj && !this.splitAsk && !this.trajPaneOpen()) this.agentsSet(null);
    return openTraj.call(this, cx);
  };
  P.ledgerAction = function (name, cx) {
    if (this.agentIn || !this.agentsHere() || IN_LIST.has(name)) return ledgerAction.call(this, name, cx);
    return name === "escape" && this.agentsOut(cx);
  };
}

export class AgentViewMethods {
  // The session whose agents these are: the pane's, or while one agent is open, the one it is of.
  agentsOf() { return this.agentIn?.of ?? this.current(); }
  agentsCan(s) { return Boolean(s?.file) && !this.pinnedPane && LISTED.has(harnessOfFile(s.file)) && addrOf(s.file).agent == null; }
  // How this pane asks a session's server (main.js, by agentHooks). On another machine the reads of
  // the session itself find out that its server is gone, and that it is back: a question about
  // agents that fails leaves the server and the machine as they are (rpcOn), and none is asked
  // while the server is off.
  agentsIo(s) { return { caps: s.on && !io.serverOn(s.on) ? null : io.capsOn(s.on), ask: (f) => io.rpcOn(s.on, "agents", { ...io.serverAddr(s.file), ...f }, this) }; }
  agentsRes() { return this.agentIn ? this.agentIn.was.res : this.res; }
  // How long the oldest program that works on the session has run, in ms: an agent that wrote last
  // before it began was cut off (docs/protocol.md, age). null where the terminal only shows what
  // another process runs, where the session is a guess, or where that is not known: then none is
  // called cut off. Asked for again at times, since an older program can end before this one. One
  // that comes to the session later cuts off nothing: its agents write after that.
  // look: whether it may be asked for now. Without it only what is known already is given.
  async agentsAge(s, a, look = true) {
    const res = this.agentsRes();
    const harness = harnessOfFile(s.file);
    const of = { claude: res?.via === "record" && [res.root, res.id], codex: res?.via === "open file" && [s.file], opencode: !res?.attached && !res?.guess && [] }[harness];
    if (!of || !res?.pid || res.file !== s.file || !(io.capsOn(s.on)?.agents?.rev >= 4)) return null;
    // One that fails later leaves what is known. From before the question: a slow link makes no program younger.
    const at = Date.now();
    if (look && (a.pid !== res.pid || at - a.aged >= AGE_MS)) {
      const age = await io.ageOf(s.on, harness, `${res.pid}`, ...of).catch(() => null);
      Object.assign(a, { pid: res.pid, aged: at, began: age != null ? at - age : a.pid === res.pid ? a.began : null });
    }
    return a.pid !== res.pid || a.began == null ? null : Math.max(0, Date.now() - a.began);
  }
  agentsAsk(s) { return this.agentsCan(s) && listOk(this.agentsIo(s).caps, harnessOfFile(s.file)); }
  // Whether an agent with no end on disk is at work: as long as the session's agent runs in its
  // terminal, as for the marks in the Chat (agentWorks). Not by its turn: a background agent goes
  // on after it. While one agent is open, res is that one's: then as it was when it was opened.
  agentsWork() {
    const o = this.agentIn;
    return o ? o.works && Boolean(this.term()) && this.pane()?.program?.key === o.program : !this.res?.ended;
  }
  agentsWant() { return shared(AGENTS_KEY)?.[this.terminal] ?? null; }
  agentsSet(v) {
    const { [this.terminal]: _was, ...rest } = shared(AGENTS_KEY) ?? {};
    setShared(AGENTS_KEY, v ? { ...rest, [this.terminal]: v } : rest);
  }
  // Whether this pane shows the list, or one agent.
  agentsHere() { return Boolean((this.traj || this.agentIn) && this.agentsWant()); }
  // What the pane beside the Chat is named after (ui.js paneTitle).
  agentsPane() { return this.agentsWant() ? "agents" : "trajectory"; }

  // The status Herdr gives the pane's agent (termStatus). For one agent of the session it is as the
  // list has it: what Herdr says is of the session, which works on after an agent ended, and waits
  // for a person while one goes on. A quote goes to the terminal, and asks after the terminal's.
  status() {
    const o = this.agentIn;
    return !o ? this.termStatus() : o.stands === "working" ? "working" : null;
  }
  // Whether a session named by its path is live (pinnedResult).
  agentLive() { return (this.agentIn?.stands ?? "working") === "working"; }

  // From the 1 s timer.
  agentsTick(cx) {
    const s = this.agentsOf();
    // On the way back from an agent the pane is still finding its session.
    if (!s) return;
    const want = this.agentsWant();
    // The list was put away from the other pane.
    if (this.agentIn && !want) this.agentBack(cx);
    // Its pane was closed another way: the Inspector opens as itself the next time.
    if (want && !this.trajPane && !this.traj && !this.agentIn && !this.trajPaneOpen() && Date.now() - want.at > OPEN_MS) this.agentsSet(null);
    // And one whose Chat is gone, which would have done that. Not in the pane whose own Chat closed:
    // it stays for the next close key as it is, and goes too (sideclose.js).
    if (want && this.trajPane && !this.agentIn && !this.mainSeen && !this.mainPane() && Date.now() - want.at > OPEN_MS) this.agentsSet(null);
    // One with no agents of its own has no list. With no word from its server just now (it starts
    // again, the machine is asked anew) what is known stays.
    const gone = () => { if (this.agv) { this.agv = null; cx.notify(); } };
    if (!this.agentsCan(s)) { gone(); return; }
    const key = `${s.on ?? ""}|${s.file}`;
    // Another session's list goes at once, also where no server can say what this one's is.
    if (this.agv?.key !== key) gone();
    if (!this.agentsAsk(s)) return;
    const here = this.agentsHere();
    if (this.trajPane && !here) return;
    // After an update of the mod the list stands where the build before had an agent open.
    if (here && want?.agent && !this.agentIn) this.agentsSet({ ...want, agent: false });
    if (!this.agv) this.agv = { key, at: 0, more: {}, run: this.agentIn?.run ?? null };
    const a = this.agv;
    // Another program is there: what the one before it left behind is asked for at once.
    if (a.by !== this.agentsRes()?.pid) a.at = 0;
    const version = this.current()?.version;
    // The count above the Chat keeps up with the list that is open beside it.
    if (!agentsDue(a, { now: Date.now(), shown: here || Boolean(want), version, far: Boolean(s.on) })) return;
    this.agentsRead(cx, s, a, version);
  }
  agentsRead(cx, s, a, version) {
    const began = Date.now();
    a.busy = began;
    a.by = this.agentsRes()?.pid;
    const flow = a.run;
    const mine = () => !this.forgotten && this.agv === a && a.busy === began;
    cx.spawn(async (its) => {
      const cx = own(this, its);
      let lost = false;
      let took = 0;
      try {
        const { ask: put } = this.agentsIo(s);
        // Only the server's own time counts for when to ask again, also of one that fails, not the lookup of the age.
        const ask = async (f) => { const from = Date.now(); try { return await put(f); } finally { took += Date.now() - from; } };
        // Made anew for each question: it grows while one is on its way.
        const old = async (look) => { const age = await this.agentsAge(s, a, look); return age == null ? {} : { age }; };
        const first = await old(false);
        const was = a.began;
        let all = await ask(first);
        // Only one that seems to be at work can have been cut off. The lookup can take seconds, so
        // a list that shows nothing yet shows this reply first.
        if (mine() && (all.states?.open || all.runs?.some((r) => r.state === "open"))) {
          if (!a.all) { a.all = all; a.got = Date.now(); cx.notify(); }
          const then = await old(true);
          if (then.age != null && (first.age == null || Math.abs(a.began - was) > 5000) && mine()) all = await ask(then);
        }
        const one = flow && mine() ? await ask({ run: flow, ...(await old(false)) }) : null;
        if (!mine()) return;
        Object.assign(a, { all, got: Date.now(), one: one && { run: flow, reply: one }, err: null });
      } catch (e) {
        lost = Boolean(s.on) && !e?.code;
        if (mine()) a.err = "The agents could not be read";
      }
      if (!mine()) return;
      // Another machine that gave no reply is asked again after the longest wait.
      Object.assign(a, { busy: 0, at: Date.now(), took: lost ? AGENTS_LAST_MS : took, version });
      // Another run, or none, was asked for meanwhile.
      if (a.run !== flow) { a.at = 0; this.agentsTick(cx); }
      // An open agent that ended has no running turn any more (pinnedResult).
      if (this.agentStood()) this.resolve(cx);
      // Drawn again for something new, and while the list, with its times, is shown.
      const news = JSON.stringify([a.err, a.all?.agents, a.all?.runs, a.all?.count]);
      if (news !== a.news || this.agentsHere()) cx.notify();
      a.news = news;
    });
  }
  // The open agent's name and state as the list has them. Whether the state is another one.
  agentStood() {
    const o = this.agentIn;
    const a = this.agv;
    const got = (o?.run ? (a?.one?.run === o.run ? a.one.reply : null) : a?.all)?.agents.find((x) => x.id === o?.agent);
    if (!got) return false;
    const was = o.stands;
    o.name = got.name;
    o.stands = agentStands(got.state, this.agentsWork());
    return o.stands !== was;
  }

  // What is said of a reply, made once for it and again as its times grow older.
  agentsSum(reply, works, more) {
    if (!reply) return null;
    const a = this.agv;
    const now = reply.now + Date.now() - a.got;
    const step = Math.floor(now / 5000);
    const k = this.agSum;
    if (k && k.reply === reply && k.works === works && k.more === more && k.step === step) return k.sum;
    const sum = agentGroups(reply, { works, now, more });
    this.agSum = { reply, works, more, step, sum };
    return sum;
  }

  // The count at the top of the Chat, as a list of one, or none.
  agentsChip(t) {
    const a = this.agv;
    if (this.trajPane || this.agentIn || !a?.all) return [];
    const on = Boolean(this.agentsWant() && this.trajPaneOpen());
    const chip = agentCount(t, this.agentsSum(a.all, this.agentsWork(), a.more), { narrow: this.pw() < 440, tiny: this.pw() < 380, on, toggle: (cx) => this.agentsToggle(cx) });
    return chip ? [chip] : [];
  }
  agentsToggle(cx) {
    const open = this.trajPaneOpen();
    const was = this.agentsWant();
    if (was && (open || this.traj)) {
      this.agentsSet(null);
      if (!open) this.leaveTraj();
      else if (was.own) run("pane.close", { pane: open.pane });
    } else {
      // The Inspector's own way to open (its place and width); where it is open already, it only
      // gives its place.
      if (!open) this.openTraj(cx);
      this.agentsSet({ at: Date.now(), own: !open });
    }
    cx.notify();
  }
  agentsClose(cx) {
    const own = this.agentsWant()?.own;
    this.agentsSet(null);
    if (!this.trajPane) this.leaveTraj();
    else if (own) this.closeInspector(cx);
    cx.notify();
  }

  // The list in the Inspector's place, or null when it does not have it.
  agentsFrame(cx) {
    if (this.agentIn || !this.agentsHere()) return null;
    this.react(cx);
    const t = theme();
    const a = this.agv;
    const flow = a?.run ? a.all?.runs.find((r) => r.run === a.run) : null;
    const reply = a?.run ? (a.one?.run === a.run ? a.one.reply : null) : a?.all;
    const sum = this.agentsSum(reply, this.agentsWork() && (!a?.run || flow?.state === "open"), a?.more);
    const note = reply ? null : a?.err ?? (a || this.agentsAsk(this.agentsOf()) ? null : "The agents are read by the session server, which does not answer");
    const out = (cx) => this.agentsOut(cx);
    return v_flex().id("threads-root").track_focus(this.h).on_key_down((e, cx) => { if (e?.key === "escape") { cx.stop_propagation?.(); out(cx); } })
      .on_size_change((size, cx) => {
        this.rootH = size.height / this.zoom();
        const w = size.width / this.zoom();
        if (this.mem) this.mem.size = { w, h: this.rootH };
        this.measuredWidth = size.width;
        if (!this.forcedWidth && Math.abs(w - (this.paneW ?? -9)) > 1) { this.paneW = w; this.shareWidth(); cx.notify(); }
      })
      .size_full().min_h(0).relative().bg(t.background).text_color(t.foreground).text_size(13)
      .child(agentPanel(t, sum, {
        title: flow ? flow.name ?? "Workflow" : "Agents", narrow: !this.trajPane, back: a?.run ? "Back to the list" : null, note, picked: a?.picked ?? null,
        ...(a?.run ? { empty: "No agents in this run" } : {}),
        act: {
          open: (x, cx) => (x.run ? this.agentsRun(x.run, cx) : this.agentOpen(x.agent, cx)),
          more: (g, cx) => { a.more = { ...a.more, [g]: (a.more[g] ?? 0) + 1 }; cx.notify(); },
          back: out,
          close: (cx) => this.agentsClose(cx),
        },
      }))
      .when(Boolean(this.toast), (el) => el.child(this.toastView(t)));
  }
  // From a run's agents to the list, and from the list to what it stands in place of.
  agentsOut(cx) {
    if (this.agv?.run) this.agentsRun(null, cx);
    else this.agentsClose(cx);
    return true;
  }
  // A run's own agents in place of the list, or (null) back.
  agentsRun(flow, cx) {
    // A row still drawn from a list that went.
    if (!this.agv) return;
    // A question on its way is answered first (agentsRead), so quick clicks send no more of them.
    Object.assign(this.agv, { run: flow, more: {}, at: 0, took: 0 });
    this.agentsTick(cx);
    cx.notify();
  }

  // The pane goes to other sessions: what it keeps by their versions and counts alone is made again,
  // as in main.js moveOn, and a card about a turn closes.
  agentsAnew() {
    this.rowsKey = null;
    this.pinMemoKey = null;
    this.ledgerMemo = null;
    this.ledgerShown = null;
    this.ledgerJob = null;
    this.detailsOpen = false;
  }
  // One agent's session in this pane, and back to the list.
  agentOpen(agent, cx) {
    // The second press of a double click, before the list is drawn away: what is kept for the way
    // back would be the agent's own.
    if (this.agentIn) return;
    const s = this.agentsOf();
    const flow = this.agv?.run ?? null;
    const harness = harnessOfFile(s?.file);
    const path = s && agentPath(s.file, harness, (flow ? this.agv.one?.reply : this.agv?.all)?.agents.find((x) => x.id === agent) ?? { id: agent }, flow);
    if (!path || !readOk(this.agentsIo(s).caps, harness)) { this.say("This session server cannot read an agent yet", "info", cx); return; }
    this.agentIn = { agent, run: flow, of: { file: s.file, on: s.on ?? null }, name: "", stands: null, works: this.agentsWork(), program: this.pane()?.program?.key, was: Object.fromEntries(KEPT.map((k) => [k, this[k]])), dropped: this.sessions.map(droppedOf) };
    // Held through the visit, with the reader's place in it: pick lets go of what is listed.
    this.sessions = [];
    for (const k of OPENED) this[k] = new Set();
    this.outline = false;
    this.outlineBack = null;
    // Back in the list, the row the reader came from is marked.
    if (this.agv) this.agv.picked = `a:${agent}`;
    this.traj = false;
    this.agentStood();
    this.setPrefs(this.prefs);
    this.agentsAnew();
    const want = this.agentsWant();
    if (want) this.agentsSet({ ...want, agent: true });
    // The session's machine, also after a lookup that found none (pick).
    this.res = { ...this.res, on: s.on ?? null, found: null };
    this.pick({ path }, cx);
  }
  agentBack(cx) {
    const o = this.agentIn;
    if (!o) return false;
    if (this.filtering || this.query) this.clearSearch();
    this.agentIn = null;
    const { agentTurns, agentRail } = parseSettings(this.prefsRaw).values;
    this.setPrefs({ ...this.prefs, agentTurns, agentRail });
    this.traj = this.trajPane || Boolean(this.agentsWant());
    // pick lets go of the agent's session and begins a lookup; the one below takes its place, and
    // finds the session as it was left, or one the terminal went on to since.
    this.pick({ path: o.was.pinned }, cx);
    for (const s of this.sessions) if (this.mem && !o.was.sessions.includes(s)) letSession(this.mem, s, false);
    Object.assign(this, o.was);
    this.agentsAnew();
    const want = this.agentsWant();
    if (want) this.agentsSet({ ...want, agent: false });
    // Where the search that was open in the agent wanted to go (clearSearch).
    this.scrollTo = null;
    // Another pane on the session can have read older turns meanwhile, or let some go: the keys
    // held name the same turns by their new numbers, as in main.js arrive.
    this.sessions.forEach((s, i) => { const k = droppedOf(s) - o.dropped[i]; if (k) this.shiftKeys(i, k); });
    this.resolveGen++;
    this.resolve(cx);
    return true;
  }
  // What floats over the top of an agent's session in place of the pane's own (floatTop): the way
  // back, its name and its state. The Inspector and the pins are the pane's session's, so their
  // buttons are left out.
  agentTop(t) {
    const o = this.agentIn;
    const word = { working: "Working", failed: "Failed", stopped: "Stopped", done: "Done" }[o.stands] ?? "";
    const button = (...b) => this.iconButton(t, ...b).bg(t.background);
    return div().id("th-float").absolute().top(0).left(0).right(0).h(TOP_BAND)
      .child(this.fadeLayer(t))
      .child(h_flex().absolute().top(0).left(0).right(0).h(TOP_BAND).pl(8).pr(10).gap(6).items_center()
        .child(button("th-agent-back", "chevron-left", "Back to the agents (Esc)", (_e, cx) => this.agentBack(cx)))
        .child(div().id("th-agent-name").min_w(0).truncate().bg(t.background).text_size(13).font_semibold().child(o.name || "Agent"))
        .child(div().flex_none().bg(t.background).text_size(12).text_color(o.stands === "failed" ? t.blocked : t.dim).child(word))
        .child(div().flex_1())
        .child(button("th-search", "search", "Search (/)", this.headerClick("filterToggle"))));
  }
}
