// bun test: the Pinned column with nothing pinned says how to pin a turn, also while agent messages
// are hidden (#1008). It said "No user messages yet" beside a Chat full of them. Made-up text only.
import { expect, test } from "bun:test";
import { frame, scripted, setup } from "./render-harness.js";

setup();

const at = (k) => Date.UTC(2026, 10, 1, 9, k, 0);
const peer = (t) => `<teammate-message teammate_id="helper-a">\n${t}\n</teammate-message>`;
const drawnText = (calls) => calls.filter(([n, x]) => n === "child" && typeof x === "string").map(([, x]) => x).join("\n");
const said = (v, cx) => { for (let i = 0; i < 4; i++) { frame(v, cx); v.report(); cx.flush(16); } return drawnText(frame(v, cx)); };
// Ended with no reply: one still running shows, and so does one with a reply.
const HIDDEN = [{ k: "p", o: "peer", t: peer("Tests are green"), ts: at(2) }, { k: "d", ms: 500, ts: at(3) }];
const MINE = [{ k: "p", o: "human", t: "Add a total to the cart", ts: at(0) }, { k: "t", t: "The cart shows a total." }, { k: "d", ms: 800, ts: at(1) }];

test("the Pinned column with no pins says how to pin while an agent message is hidden", async () => {
  const { v, cx } = await scripted([...MINE, ...HIDDEN]);
  v.prefs.agentTurns = false;
  expect(v.counts().hiddenAll).toBe(1);
  expect(said(v, cx)).not.toContain("No user messages yet");
  v.view = "pinned";
  const text = said(v, cx);
  expect(text).toContain("No pins yet.");
  expect(text).not.toContain("No user messages yet");
});

test("a Chat whose every turn is hidden still says so, with the button that shows them", async () => {
  const { v, cx } = await scripted(HIDDEN);
  v.prefs.agentTurns = false;
  expect(v.counts().hiddenAll).toBe(1);
  const text = said(v, cx);
  expect(text).toContain("No user messages yet");
  expect(text).toContain("Show them");
});
