// bun test: two saves from the panel with the settings file changed in an editor, on the render
// harness (test/render-harness.js). Each save writes its change on top of the file it replaces,
// so the second, made while the first is still reading the file again, keeps the editor's values.
import { test, expect } from "bun:test";
import { fixture, H, pane, recordFiles, settingsWrites, setup } from "./render-harness.js";

setup();

const settleAll = async (cx) => { for (let i = 0; i < 3; i++) { const p = cx.pending; cx.pending = []; await Promise.all(p); } };

test("a panel save queued behind one that is retrying keeps the editor's text size and applies both changes", async () => {
  const { v, cx } = await pane(fixture("--extra", "2"));
  try {
    H.keepSettings = true;
    v.applyPrefs(JSON.stringify({ textSize: 15 }));
    recordFiles[v.prefsPath()] = v.prefsRaw;
    cx.pending = []; // the folder watch never ends: wait only for what follows
    const rail = v.prefs.agentRail === true;
    const hints = v.prefs.keyHints === true;
    // An editor writes text size 16 while the panel still shows 15.
    H.settingsStale = true;
    recordFiles[v.prefsPath()] = JSON.stringify({ textSize: 16 });
    settingsWrites.length = 0;
    v.changePrefs({ agentRail: !rail }, cx);
    v.changePrefs({ keyHints: !hints }, cx);
    expect(v.prefs.textSize).toBe(15);
    await settleAll(cx);
    const f = JSON.parse(recordFiles[v.prefsPath()]);
    expect([f.textSize, f.agentRail === true, f.keyHints === true]).toEqual([16, !rail, !hints]);
    expect(settingsWrites.map((t) => JSON.parse(t).textSize)).toEqual([16, 16]);
    expect([v.prefs.textSize, v.prefs.agentRail === true, v.prefs.keyHints === true]).toEqual([16, !rail, !hints]);
  } finally {
    H.keepSettings = false;
    H.settingsStale = false;
    delete recordFiles[v.prefsPath()];
  }
});

test("a save after one that could not be written leaves the pane showing what the file holds", async () => {
  const { v, cx } = await pane(fixture("--extra", "2"));
  const push = settingsWrites.push;
  try {
    H.keepSettings = true;
    v.applyPrefs(JSON.stringify({ textSize: 15 }));
    recordFiles[v.prefsPath()] = v.prefsRaw;
    cx.pending = [];
    const rail = v.prefs.agentRail === true;
    const hints = v.prefs.keyHints === true;
    // The first write fails, and its retry too; the next one lands.
    let fails = 2;
    settingsWrites.push = function (t) { if (fails-- > 0) throw new Error("disk full"); return push.call(this, t); };
    v.changePrefs({ agentRail: !rail }, cx);
    v.changePrefs({ keyHints: !hints }, cx);
    await settleAll(cx);
    const f = JSON.parse(recordFiles[v.prefsPath()]);
    expect([f.agentRail === true, f.keyHints === true]).toEqual([rail, !hints]);
    expect([v.prefs.agentRail === true, v.prefs.keyHints === true]).toEqual([rail, !hints]);
  } finally {
    settingsWrites.push = push;
    H.keepSettings = false;
    delete recordFiles[v.prefsPath()];
  }
});
