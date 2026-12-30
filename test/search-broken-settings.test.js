// A pane opened on a settings file that does not parse has read no sender rules yet. Its search is
// asked of the session server as any other: it threw, and nothing was found.
import { test, expect, afterEach } from "bun:test";
import { join } from "node:path";
import { H, app, draw, fakeMachine, setup } from "./render-harness.js";
import { claudeOn, cleanup, endServer, idle, paneOn, session, waitFor } from "./endwin-harness.js";

setup();
const SETTINGS = join(app, "data/agent-threads/settings.json");
afterEach(() => { cleanup(); delete H.recordFiles[SETTINGS]; });

for (const [name, text] of [["does not parse", '{ "textSize": 15, }\n'], ["is whole", '{ "textSize": 15 }\n']]) {
  test(`a search finds its turns, also those not loaded, when the settings file ${name}`, async () => {
    H.recordFiles[SETTINGS] = text;
    const st = {};
    claudeOn(fakeMachine("m1"), session(300, { reply: (k) => (k === 40 || k === 290 ? "a quokka" : `reply ${k}`) }));
    endServer("m1", st);
    const { v, cx } = await paneOn("m1/t4");
    expect(Boolean(v.prefsError)).toBe(name === "does not parse");
    v.width = 600; v.paneW = 628; v.rootH = 700;
    v.setQuery("quokka", cx);
    const asked = () => st.reqs.filter((r) => r.op === "search");
    expect(await waitFor(() => { draw(v, cx); cx.flush(300); return idle(v) && !v.searchPending("quokka") && asked().length > 0; }, 10000)).toBe(true);
    expect(asked()[0].senders).toEqual([]);
    expect(v.sessions.map((s) => v.searchView(s, "quokka")?.set?.size ?? null)).toEqual([2]);
  }, 60000);
}
