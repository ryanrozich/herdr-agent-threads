// Whose pane a draw and a timer belong to, where panes share an answer.
//
// What waits for an answer goes on inside the timer the answer came in. That is another pane's timer when
// panes share the question (the mod's scripts, a machine asked once, a server's start), or when it comes
// over the window's link, which one of them opened. Tried in Herdr 0.1.21 with two panes of a small mod:
// a plain wait and then cx.notify() draws the pane that waited. A task (cx.spawn) or a timer begun in there
// belongs to the other pane: a draw it asks for goes there, and it ends when that pane closes.

// The cx to ask for draws with in a task or timer of view's: that of a task the pane began itself as it
// opened (main.js init), wherever it is used. its: the task's or timer's own, for a view that has none (the
// gallery, the output viewer).
export const own = (view, its) => view.ownCx ?? its;

// What ask() gives, gone on with in the timer of the pane that calls this, while on() holds, else null: so
// what is begun after it is that pane's. The sleeps begin before the answer is there. Called inside another
// pane's timer, it stays in that one.
// They grow, so that an answer that comes at once is not held for 50 ms (a list that opens waits for it).
const OWN_MS = [8, 8, 16, 32, 50];
export async function ownTurn(cx, on, ask) {
  let end = null;
  ask().then((v) => { end = () => v; }, (e) => { end = () => { throw e; }; });
  for (let i = 0; !end; i++) {
    if (!on()) return null;
    await cx.sleep(OWN_MS[Math.min(i, OWN_MS.length - 1)]);
  }
  return end();
}
