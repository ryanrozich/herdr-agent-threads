import { reply } from "./core/turns.js";
import { sharers } from "./budget.js";
import { ownTs } from "./core/ids.js";

// The turns that take the place of those a session s showed (endwin.js pullEnd) are often the same
// ones, read again. A turn's laid out text is kept by its object (main.js shapes), so all of it was
// laid out again, a row or two a draw on a slow computer, and the turns on screen went blank until
// then. Here a turn with the prompt and the reply it had keeps its text, in every pane that shows s.
// Not one with pasted images, whose tiles are the old turn's, nor one answered with another turn,
// whose text says that one's number: not known before. shape() checks the rest as ever.
const apart = (t) => t.images?.length || t.answeredBy || t.answeredIn;
export function keepText(s, old, fresh) {
  const panes = sharers(s).filter((p) => p.shapes);
  if (!panes.length) return;
  const was = new Map(old.map((t) => [ownTs(t), t]));
  for (const t of fresh) {
    const w = was.get(ownTs(t));
    if (!w || w === t || ownTs(t) == null || apart(w) || apart(t) || w.prompt !== t.prompt || reply(w) !== reply(t)) continue;
    for (const p of panes) if (!p.shapes.has(t) && p.shapes.has(w)) p.shapes.set(t, p.shapes.get(w));
  }
}
