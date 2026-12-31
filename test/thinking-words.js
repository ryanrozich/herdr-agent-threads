// The words of a drawn frame c (render-harness.js frame), for tests of the Inspector's Thinking
// tab: plain strings as they are, and the tab's Markdown (thinkmd.js) as the text it was made
// from, in one piece: a long one is several views, a paragraph apart.
import { mdSources } from "./render-harness.js";

export const TAB_MD = "th-traj-think-md:";
const source = (id) => mdSources.findLast(([x]) => x === id)?.[1] ?? "";
export const MSG_MD = "th-traj-detail-md:"; // the Message tab's
// The tab's Markdown views in the frame, in order: their sources.
export const tabMd = (c, of = TAB_MD) => c.filter((e) => e[0] === "TextView" && String(e[1]).startsWith(of)).map((e) => source(e[1]));
export function words(c) {
  const out = [];
  let md = null;
  for (const e of c) {
    if (e[0] === "TextView" && String(e[1]).startsWith(TAB_MD)) {
      const text = source(e[1]).replace(/ {2}$/gm, "");
      if (md == null) md = out.push(text) - 1;
      else out[md] += `\n\n${text}`;
    } else if (e[0] === "child" && typeof e[1] === "string") out.push(e[1]);
  }
  return out;
}
