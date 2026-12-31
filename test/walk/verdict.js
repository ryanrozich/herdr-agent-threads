// What the marks of a window run say (test/walk/marks.js, test/walk/scene.sh): one verdict per run.
//   ok true   what a person sees is as it should be
//   ok false  it is not; say names it
//             (with seen: a fault of this kind comes in only some of the updates, so it was not seen in that many)
//   ok null   the run proves nothing (the case it is for did not come up); say names why
// A verdict goes by what was drawn, not by what was loaded: the Chat can be drawn long after its turns are there.

// The most a person should wait, in ms. test/release-walk.js prints the last release's times beside them.
export const LIMITS = {
  empty: 1000, // a Chat that takes another one's place has no turns (0.1 s; 2 s and more when it reads them again)
  away: 1000, // a pane that has shown its session does not show it
  bar: 1000, // Herdr's red bar is in a pane's place, for a draw it stopped. On a busy machine it stops one now and then
  lost: 2000, // the lost answer is the one to the key (0.6 s)
  far: 8000, // and they are on the screen, on a slow link
  inspector: 15000, // and the Inspector beside it
  turn: 6000, // a new turn is in the panes, in a session of 3,000
  picture: 5000, // Herdr answers with a picture: longer is a frozen window
  update: 12000, // a pane shows its session again, from its last reload after an update (4 to 10 s on a busy
  // machine; 13 and more with the wait for a copy that is gone, which #991 took away)
  all: 16000, // and from the update itself on, with every reload that Herdr adds (7 to 11 s)
};

export function marksOf(out) {
  const marks = [];
  for (const line of String(out).split("\n")) {
    const at = line.indexOf("WALK {");
    if (at < 0) continue;
    let m = null;
    try { m = JSON.parse(line.slice(at + 5)); } catch { continue; /* cut off in the log */ }
    // The number as the pane writes it: "3,001", or "…" (NaN here) while it does not know it yet.
    if (typeof m.n === "string") m.n = Number.parseInt(m.n.replace(/,/g, ""), 10);
    marks.push(m);
  }
  // The steps and the panes' marks come one after the other in the output; their own times put them in order.
  return marks.map((m, i) => [m, i]).sort(([a, i], [b, j]) => (a.at ?? Infinity) - (b.at ?? Infinity) || i - j).map(([m]) => m);
}

const yes = (say, ms = {}) => ({ ok: true, say, ms });
const no = (say, ms = {}) => ({ ok: false, say, ms });
const nothing = (say, ms = {}) => ({ ok: null, say, ms });
const sec = (ms) => (ms == null ? "never" : `${(ms / 1000).toFixed(1)} s`);
const step = (marks, name) => marks.find((m) => m.step === name);
const steps = (marks, name) => marks.filter((m) => m.step === name);
// The first mark of a kind for a view from time on.
const after = (marks, at, mark, view, f = () => true) => marks.find((m) => m.mark === mark && m.view === view && m.at >= at && f(m));

// Whether a mark says that its view shows its session: it has turns, and its list is not covered.
const open = (m) => m?.mark === "turns" && m.n > 0 && !m.cover;
// The first such mark of a view from time on, for which f holds as well.
const shown = (marks, at, view, f = () => true) => marks.find((m) => m.view === view && m.at >= at && open(m) && f(m));
// Whether what a view said last still says so: it can show its session and lose it again.
const stays = (marks, view) => open(marks.filter((m) => m.view === view && m.mark === "turns").at(-1));
// How long a view that showed its session at from was without it after that, the longest time.
export function away(marks, view, from) {
  let most = 0, since = null;
  for (const m of marks) {
    if (m.view !== view || !(m.at >= from) || (m.mark !== "turns" && m.mark !== "init")) continue;
    if (!open(m)) since ??= m.at;
    else if (since != null) { most = Math.max(most, m.at - since); since = null; }
  }
  return most;
}

// The draws that Herdr stopped, the longest red bar first.
const bars = (marks, to) => marks.filter((m) => m.mark === "cut" && (!to || m.mod.startsWith(to))).sort((a, b) => b.ms - a.ms);

// What is wrong with any run, whatever it is for, as a verdict, or null. to: the copies that are judged, when the
// run has others too (update).
function broken(marks, to = null) {
  const end = step(marks, "end");
  if (!end) return no("the run did not come to its end");
  if (end.errors?.length) return no(`Herdr reports errors: ${JSON.stringify(end.errors).slice(0, 300)}`);
  if (end.overlays?.length) return no(`something covers the window: ${JSON.stringify(end.overlays).slice(0, 200)}`);
  const cut = bars(marks, to)[0];
  if (cut?.ms > LIMITS.bar) return no(`Herdr stopped a draw of the ${cut.view} and showed a red bar for ${sec(cut.ms)}`);
  // A line of the log names no copy. It is the copy's that said something before it and after it: when those are
  // two copies, it is unclear whose it was. By the time in the line, or by the mark before it.
  let unclear = null;
  for (const m of marks.filter((x) => x.stopped)) {
    const at = Date.parse(/^\S+Z(?= )/.exec(m.stopped)?.[0]) || null;
    const last = at ? marks.findLast((x) => x.mark && x.at <= at) : m.after;
    const was = last?.mod ?? null, then = marks.find((x) => x.mark && x.at > (last?.at ?? Infinity))?.mod ?? was;
    const what = /interrupted|could not be re-rendered/i.test(m.stopped) ? "Herdr stopped a pane's work for taking too long" : "an error in a pane's code";
    const mine = [was, then].filter((mod) => !to || !mod || mod.startsWith(to)).length;
    if (mine === 2) return no(`${what}: ${m.stopped.trim().slice(0, 240)}`);
    if (mine) unclear ??= nothing(`${what}, between ${was} and ${then}: ${m.stopped.trim().slice(0, 240)}`);
  }
  return unclear;
}

// A judge with that asked first. Work that stopped between two copies is said only when nothing else is wrong.
const judged = (judge) => (marks, to = null, o) => {
  const bad = broken(marks, to);
  if (bad?.ok === false) return bad;
  const v = judge(marks, to ?? undefined, o);
  if (v.ok === false) return v;
  if (bad) return bad;
  // A short one is no fault, and is said: more of them than in the last release would be worth a look.
  const cut = bars(marks, to);
  return cut.length ? { ...v, say: `${v.say}; Herdr stopped ${cut.length === 1 ? "a draw" : `${cut.length} draws`}, a red bar for ${sec(cut[0].ms)} at the most` } : v;
};

// The Inspector's key with the Inspector along the bottom, on a slow link, and the first answer lost.
export const far = judged((marks) => {
  const key = steps(marks, "do").find((m) => m.what === "agent-threads.inspector");
  const lost = step(marks, "lost")?.when ?? null;
  if (!key || !marks.some((m) => m === shown(marks, 0, "chat") && m.at < key.at)) return nothing("the Chat did not show its session before the key");
  if (lost == null || lost < step(marks, "arm")?.at) return nothing("no answer was lost");
  if (lost - key.at > LIMITS.lost) return nothing(`the answer was lost ${sec(lost - key.at)} after the key, not at it`);
  const had = marks.filter((m) => m.mark === "turns" && m.view === "chat" && m.at < key.at).at(-1)?.n;
  const from = after(marks, key.at, "init", "chat")?.at ?? null;
  // The Inspector along the bottom puts a new Chat in the old one's place.
  if (from == null) return nothing("no new Chat came for the old one after the key");
  const chat = shown(marks, from, "chat", (m) => m.n === had)?.at ?? null;
  const turns = after(marks, from, "turns", "chat", (m) => m.n > 0)?.at;
  const ms = { chat: chat == null ? null : chat - key.at, empty: turns == null ? null : turns - from, inspector: null };
  const insp = shown(marks, key.at, "inspector", (m) => m.n === had);
  if (insp) ms.inspector = insp.at - key.at;
  if (ms.chat == null || ms.chat > LIMITS.far) return no(`the Chat has its turns again after ${sec(ms.chat)}`, ms);
  if (ms.empty > LIMITS.empty) return no(`the Chat lost its turns and was empty for ${sec(ms.empty)}`, ms);
  if (ms.inspector == null || ms.inspector > LIMITS.inspector) return no(`the Inspector has its turns after ${sec(ms.inspector)}`, ms);
  for (const [view, at] of [["chat", chat], ["inspector", insp.at]]) {
    if (!stays(marks, view)) return no(`the ${view} showed its session and lost it again`, ms);
    const gone = away(marks, view, at);
    if (gone > LIMITS.away) return no(`the ${view} showed its session, and then not for ${sec(gone)}`, ms);
  }
  return yes(`Chat after ${sec(ms.chat)}, Inspector after ${sec(ms.inspector)}`, ms);
});

// New turns in a session of 3,000 with the Inspector open.
export const long = judged((marks) => {
  const adds = steps(marks, "add");
  const before = marks.filter((m) => open(m) && m.view === "inspector" && m.at < adds[0]?.at).at(-1)?.n;
  if (!adds.length || !before) return nothing("the Inspector did not have the session before the first new turn");
  const ms = { turn: 0, picture: Math.max(...steps(marks, "look").map((m) => m.ms)) };
  for (const [i, add] of adds.entries()) {
    for (const view of ["chat", "inspector"]) {
      const there = shown(marks, add.at, view, (m) => m.n > before + i);
      if (!there) return no(`new turn ${i + 1} never came to the ${view === "chat" ? "Chat" : "Inspector"}`, ms);
      ms.turn = Math.max(ms.turn, there.at - add.at);
    }
  }
  for (const view of ["chat", "inspector"]) {
    const last = marks.filter((m) => m.mark === "turns" && m.view === view).at(-1);
    if (!open(last) || last.n !== before + adds.length) return no(`at the end the ${view} ${open(last) ? `has ${last.n} turns, not ${before + adds.length}` : "does not show its session"}`, ms);
    const gone = away(marks, view, adds[0].at);
    if (gone > LIMITS.away) return no(`the ${view} did not show its session for ${sec(gone)}`, ms);
  }
  if (ms.turn > LIMITS.turn) return no(`a new turn took ${sec(ms.turn)}`, ms);
  if (ms.picture > LIMITS.picture) return no(`the window stood still for ${sec(ms.picture)}`, ms);
  return yes(`a new turn after ${sec(ms.turn)} at the most, a picture after ${sec(ms.picture)}`, ms);
});

// Updates to and from the last release with three panes open. to: which copies are judged ("new" or "old").
// grow: the lines added on the way are the parts of one turn, not a turn each.
const updates = judged((marks, to, { grow = false } = {}) => {
  const swaps = steps(marks, "swap"), adds = steps(marks, "add");
  const views = ["chat", "inspector", "pinned"].filter((v) => (shown(marks, 0, v)?.at ?? Infinity) < swaps[0]?.at);
  if (views.length < 3) return nothing(`only ${views.join(" and ") || "no pane"} showed the session before the first update`);
  const had = marks.filter((m) => m.mark === "turns" && m.n > 0 && m.at < Math.min(swaps[0].at, adds[0]?.at ?? Infinity)).at(-1).n;
  const ms = { update: 0, all: 0, turn: 0 };
  let count = 0;
  for (const [i, swap] of swaps.entries()) {
    if (!swap.what.startsWith(to)) continue;
    const until = swaps[i + 1]?.at ?? Infinity;
    // Replaced by the next one before its panes could show anything: that one is judged.
    if (until - swap.at < LIMITS.update) continue;
    const own = marks.filter((m) => m.at >= swap.at && m.at < until && m.mod === swap.what);
    if (!own.length) return no(`the update to ${swap.what} was not taken up`, ms);
    for (const view of views) {
      const init = own.filter((m) => m.mark === "init" && m.view === view).at(-1);
      const drawn = init && shown(own, init.at, view, (m) => m.n >= had);
      if (!drawn) return no(`after the update to ${swap.what} the ${view} never showed its session`, ms);
      if (!stays(own, view)) return no(`after the update to ${swap.what} the ${view} showed its session and lost it again`, ms);
      const gone = away(own, view, drawn.at);
      if (gone > LIMITS.away) return no(`after the update to ${swap.what} the ${view} showed its session, and then not for ${sec(gone)}`, ms);
      ms.update = Math.max(ms.update, drawn.at - init.at);
      ms.all = Math.max(ms.all, drawn.at - swap.at);
      // What was written since is there too: the turn, or the running turn's call.
      for (const [k, add] of adds.entries()) {
        if (add.at < swap.at || add.at >= until) continue;
        const n = had + (grow ? 1 : k + 1), calls = grow ? Math.min(k, adds.length - 2) : 0;
        const there = shown(own, init.at, view, (m) => m.n > n || (m.n === n && m.calls >= calls));
        if (!there) return no(`after the update to ${swap.what} ${add.what} never came to the ${view}`, ms);
        ms.turn = Math.max(ms.turn, there.at - Math.max(add.at, drawn.at));
      }
    }
    count++;
  }
  if (!count) return nothing(`no update to a ${to} copy`);
  // Nothing twice and nothing left out, at the end of the last one.
  const n = had + (grow ? 1 : adds.length);
  if (adds.length && swaps.at(-1).what.startsWith(to)) for (const view of views) {
    const last = marks.filter((m) => m.mark === "turns" && m.view === view).at(-1);
    if (last?.n !== n || !last.done) return no(`at the end the ${view} has ${last?.n} turns${last?.done ? "" : ", the last one running"}, not ${n}`, ms);
  }
  const times = `${sec(ms.update)} at the most until every pane showed its session${adds.length ? `, new work after ${sec(ms.turn)}` : ""}`;
  const say = `${count} updates, ${times}`;
  if (ms.all > LIMITS.all) return no(`${say}, and ${sec(ms.all)} from the update on`, ms);
  if (ms.update > LIMITS.update || ms.turn > LIMITS.turn) return no(say, ms);
  return { ...yes(`no fault seen in ${count} updates: ${times}`, ms), seen: count };
});
export const update = (marks, to = "new", o = {}) => updates(marks, to, o);

// A link pressed and text copied, with a pointer and keys. want: { link, text } for each place by its name.
export const links = (marks, want) => judged(() => {
  const said = [];
  for (const m of steps(marks, "press")) {
    if (!m.opened.length) return no(`a press on the link in ${m.what} opened nothing`);
    if (m.opened.length > 1 || m.opened[0] !== want[m.what]?.link) return no(`a press on the link in ${m.what} opened ${JSON.stringify(m.opened)}`);
    said.push(`link in ${m.what}`);
  }
  for (const m of steps(marks, "mark")) {
    if (m.text.trim() !== want[m.what]?.text) return no(`the text copied in ${m.what} is ${JSON.stringify(m.text.slice(0, 120))}`);
    said.push(`text in ${m.what}`);
  }
  const places = Object.keys(want);
  const missed = places.flatMap((p) => [`link in ${p}`, `text in ${p}`]).filter((s) => !said.includes(s));
  return missed.length ? nothing(`not tried: ${missed.join(", ")}`) : yes(`link and text in ${places.join(", ")}`);
})(marks);
