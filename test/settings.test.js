// bun test: the settings file (parse, clamp, defaults, the one write). settings.js imports
// writeTextFile from Herdr, so the module is mocked here and records each write.
import { test, expect, mock } from "bun:test";

const writes = [];
mock.module("herdr", () => ({ writeTextFile: async (path, text, expected) => { writes.push({ path, text, expected }); return null; } }));
const { DEFAULTS, RANGES, LOOK, behindLook, parseSettings, parseExtras, settingsText, settingsPath, saveSettings, defaultLinks, ruleFault, LINK_TEMPLATES, parseLinks, parseTrajectory, TRAJ_MIN_H } = await import("../mods/agent-threads/settings.js");
// The quiet look's settings at their defaults.
const CHAT = { textSize: 14, agentRail: false, bubbleColor: "blue", agentBubbleColor: "amber", viewerReply: true, alwaysShowTime: false, truncate: false, railSide: "right", keyHints: false, statusLine: true };

test("defaults when there is no file, or it is empty", () => {
  expect(DEFAULTS).toEqual({ promptLines: 4, replyLines: 6, agentTurns: false, ...CHAT });
  expect(parseSettings(null)).toEqual({ values: DEFAULTS, error: null });
  expect(parseSettings("  ")).toEqual({ values: DEFAULTS, error: null });
  expect(parseSettings("{}")).toEqual({ values: DEFAULTS, error: null });
});

test("values clamp to their ranges and wrong types take the default", () => {
  expect(RANGES).toEqual({ textSize: [12, 18], promptLines: [1, 10], replyLines: [1, 12] });
  expect(parseSettings('{"textSize": 9}').values.textSize).toBe(12);
  expect(parseSettings('{"textSize": 30}').values.textSize).toBe(18);
  expect(parseSettings('{"textSize": "15"}').values.textSize).toBe(15);
  expect(parseSettings('{"textSize": "big"}').values.textSize).toBe(14);
  expect(parseSettings('{"promptLines": 0, "replyLines": 99, "agentTurns": true}').values).toEqual({ promptLines: 1, replyLines: 12, agentTurns: true, ...CHAT });
  expect(parseSettings('{"promptLines": 11, "replyLines": -3}').values).toMatchObject({ promptLines: 10, replyLines: 1 });
  expect(parseSettings('{"promptLines": 2.6, "replyLines": "4"}').values).toMatchObject({ promptLines: 3, replyLines: 4 });
  expect(parseSettings('{"promptLines": "two", "replyLines": null, "agentTurns": "yes"}').values).toEqual(DEFAULTS);
});

test("invalid JSON keeps the defaults with a one-line note", () => {
  const r = parseSettings('{"promptLines": 1,');
  expect(r.values).toEqual(DEFAULTS);
  expect(r.error).toBe("settings.json is not valid JSON; using defaults");
  expect(parseSettings("[1,2]").error).toContain("not a JSON object");
});

test("the file text keeps unknown keys and clamps what it writes", () => {
  const t = settingsText({ promptLines: 14 }, '{"replyLines": 5, "future": "x"}');
  expect(JSON.parse(t)).toEqual({ replyLines: 5, future: "x", promptLines: 10, agentTurns: false, ...CHAT, look: 4 });
  expect(t.endsWith("\n")).toBe(true);
  expect(JSON.parse(settingsText({ agentTurns: true }, "not json"))).toEqual({ promptLines: 4, replyLines: 6, agentTurns: true, ...CHAT, look: 4 });
});

test("the only write goes to data/agent-threads/settings.json with the expected snapshot", async () => {
  expect(settingsPath("/apphome")).toBe("/apphome/data/agent-threads/settings.json");
  await saveSettings("/apphome", { promptLines: 4 }, null);
  await saveSettings("/apphome", { replyLines: 2 }, '{"promptLines":4}');
  expect(writes.map((w) => [w.path, w.expected])).toEqual([
    ["/apphome/data/agent-threads/settings.json", null],
    ["/apphome/data/agent-threads/settings.json", '{"promptLines":4}'],
  ]);
  expect(JSON.parse(writes[1].text)).toEqual({ promptLines: 4, replyLines: 2, agentTurns: false, ...CHAT, look: 4 });
});

test("a save never replaces a file that does not parse (F5)", async () => {
  const { writable, NOT_SAVED } = await import("../mods/agent-threads/settings.js");
  expect(writable(null)).toBe(true);
  expect(writable("")).toBe(true);
  expect(writable('{"promptLines": 3}')).toBe(true);
  expect(writable('{"promptLines": 1, "custom": 5,')).toBe(false);
  expect(writable("[1,2]")).toBe(false);
  const before = writes.length;
  await expect(saveSettings("/apphome", { agentTurns: true }, '{"promptLines": 1, "custom": 5,')).rejects.toThrow(NOT_SAVED);
  expect(writes.length).toBe(before);
});

test("a settings file saved under an earlier name is adopted once, the old file left as it is", async () => {
  const { adoptPrevious, settingsPath } = await import("../mods/agent-threads/settings.js");
  const { PREVIOUS } = await import("../mods/agent-threads/name.js");
  const old = '{ "promptLines": 4, "links": [{ "name": "Issue", "pattern": "\\\\bACME-(\\\\d+)\\\\b", "url": "https://linear.app/acme/issue/ACME-$1" }] }\n';
  const reads = [];
  const read = async (p) => { reads.push(p); if (p === `/h/data/${PREVIOUS[0]}/settings.json`) return old; throw new Error("missing"); };
  writes.length = 0;
  expect(await adoptPrevious("/h", read)).toBe(old);
  expect(reads).toEqual([`/h/data/${PREVIOUS[0]}/settings.json`]);
  expect(writes).toEqual([{ path: settingsPath("/h"), text: old, expected: null }]);
  writes.length = 0;
  expect(await adoptPrevious("/h", async () => { throw new Error("missing"); })).toBe(null);
  expect(await adoptPrevious("/h", async () => "  \n")).toBe(null);
  expect(writes).toEqual([]);
});

test("a file from before the chat look holding the old defaults reads as the new ones, once", () => {
  // Written by an earlier build, which saved every value on any change.
  expect(parseSettings('{"promptLines": 2, "replyLines": 3, "agentTurns": true}').values).toEqual({ promptLines: 4, replyLines: 6, agentTurns: true, ...CHAT });
  // Any other pair was chosen, and stays.
  expect(parseSettings('{"promptLines": 2, "replyLines": 5}').values).toMatchObject({ promptLines: 2, replyLines: 5 });
  // Once the file carries the mark, 2 and 3 are the person's choice.
  expect(parseSettings('{"promptLines": 2, "replyLines": 3, "look": 2}').values).toMatchObject({ promptLines: 2, replyLines: 3 });
  // Choosing 2 and 3 from the panel writes the mark with them, so they hold.
  const t = settingsText({ promptLines: 2, replyLines: 3 }, '{"promptLines": 4, "replyLines": 3}');
  expect(JSON.parse(t)).toMatchObject({ promptLines: 2, replyLines: 3, look: 4 });
  expect(parseSettings(t).values).toMatchObject({ promptLines: 2, replyLines: 3 });
});

test("bubble colours take a preset name or #rrggbb, and anything else the default", () => {
  const v = (j) => parseSettings(JSON.stringify(j)).values;
  expect(v({ bubbleColor: "Teal", agentBubbleColor: "plain" })).toMatchObject({ bubbleColor: "teal", agentBubbleColor: "plain" });
  expect(v({ bubbleColor: "#1a2b3c", agentBubbleColor: "#abc" })).toMatchObject({ bubbleColor: "#1A2B3C", agentBubbleColor: "#AABBCC" });
  for (const bad of ["navy", "#12345", "rgb(1,2,3)", 7, null, "toString"]) expect(v({ bubbleColor: bad }).bubbleColor).toBe("blue");
  expect(JSON.parse(settingsText({ bubbleColor: "green" }, null))).toMatchObject({ bubbleColor: "green", agentBubbleColor: "amber" });
  // A file that holds a colour that is no longer the default keeps it, also through a save.
  expect(JSON.parse(settingsText({ textSize: 15 }, '{"agentBubbleColor": "plum", "look": 3}')).agentBubbleColor).toBe("plum");
  expect(v({ bubbleColor: "plain", look: 3 }).bubbleColor).toBe("plain");
  expect(v({ bubbleColor: "Blue", agentBubbleColor: "purple" })).toMatchObject({ bubbleColor: "blue", agentBubbleColor: "purple" }); // the bright pair
});

test("each on/off setting: its default, the other value, a value of the wrong type, and a save keeps what was chosen", () => {
  for (const [key, def] of [["agentRail", false], ["alwaysShowTime", false], ["truncate", false], ["keyHints", false], ["statusLine", true]]) {
    const v = (j) => parseSettings(JSON.stringify(j)).values[key];
    expect([key, v({}), v({ [key]: !def }), v({ [key]: def }), v({ [key]: "yes" })]).toEqual([key, def, !def, def, def]);
    expect([key, JSON.parse(settingsText({ textSize: 15 }, JSON.stringify({ [key]: !def })))[key]]).toEqual([key, !def]);
  }
});

test("the quiet look: slate in a file from before it was the old default and reads as plain; any other colour, or slate chosen since, is kept", () => {
  const v = (j) => parseSettings(JSON.stringify(j)).values;
  expect(v({ bubbleColor: "slate" }).bubbleColor).toBe("blue");
  expect(v({ bubbleColor: "slate", look: 2 }).bubbleColor).toBe("blue");
  expect(v({ bubbleColor: "teal", look: 2 }).bubbleColor).toBe("teal");
  expect(v({ bubbleColor: "#1a2b3c" }).bubbleColor).toBe("#1A2B3C");
  expect(v({ bubbleColor: "slate", look: 3 }).bubbleColor).toBe("slate");
  // Choosing slate writes the new mark with it, so it holds.
  const t = settingsText({ bubbleColor: "slate" }, '{"bubbleColor": "plain", "look": 3}');
  expect(JSON.parse(t)).toMatchObject({ bubbleColor: "slate", look: 4 });
  expect(parseSettings(t).values.bubbleColor).toBe("slate");
  // The agent's bubble keeps its default.
  expect(v({}).agentBubbleColor).toBe("amber");
});

test("the card's quote key is written as an extra: the values and every other key stay as they were", async () => {
  const before = '{"links": [{"pattern": "x-(\\\\d+)", "url": "https://x.example/$1"}], "quoteKey": "q", "textSize": 15}';
  const t = JSON.parse(settingsText({ ...parseSettings(before).values }, before, { quoteKey: "y" }));
  expect(t.quoteKey).toBe("y");
  expect(t.textSize).toBe(15);
  expect(t.links).toEqual(JSON.parse(before).links);
  expect(parseExtras(JSON.stringify(t)).quoteKey).toBe("y");
  writes.length = 0;
  await saveSettings("/apphome", parseSettings(before).values, before, { quoteKey: "z" });
  expect(JSON.parse(writes[0].text).quoteKey).toBe("z");
  expect(writes[0].expected).toBe(before);
});

test("look 4: agentRail true in a file from an earlier build reads as off, once; a file with the mark, or with no mark at all, keeps its value", () => {
  const v = (o) => parseSettings(JSON.stringify(o)).values.agentRail;
  expect(LOOK).toBe(4);
  // Every build that wrote agentRail wrote look 3, and before this default it wrote true.
  expect(v({ agentRail: true, look: 3 })).toBe(false);
  expect(v({ agentRail: true, look: 2 })).toBe(false);
  expect(v({ agentRail: true, look: "3" })).toBe(false);
  expect(v({ agentRail: true, look: "x" })).toBe(false);
  expect(v({ agentRail: false, look: 3 })).toBe(false);
  expect(v({ look: 3 })).toBe(false);
  // Marked: the person's choice, made since.
  expect(v({ agentRail: true, look: 4 })).toBe(true);
  expect(v({ agentRail: true, look: 5 })).toBe(true);
  expect(v({ agentRail: false, look: 4 })).toBe(false);
  // No mark: written by hand, kept.
  expect(v({ agentRail: true })).toBe(true);
  // Only agentRail is stepped: the file's other values read as they were.
  expect(parseSettings(JSON.stringify({ agentRail: true, agentTurns: true, railSide: "left", look: 3 })).values).toMatchObject({ agentRail: false, agentTurns: true, railSide: "left" });
  // Which files a load writes again with the mark: a settings object with an older mark.
  expect(behindLook('{"agentRail": true, "look": 3}')).toBe(true);
  expect(behindLook('{"look": 2}')).toBe(true);
  expect(behindLook('{"look": "x"}')).toBe(true);
  expect(behindLook('{"agentRail": true, "look": 4}')).toBe(false);
  expect(behindLook('{"look": 5}')).toBe(false);
  expect(behindLook('{"agentRail": true}')).toBe(false);
  expect(behindLook("{}")).toBe(false);
  expect(behindLook(null)).toBe(false);
  expect(behindLook("")).toBe(false);
  expect(behindLook("{ half an edit")).toBe(false);
  expect(behindLook("[3]")).toBe(false);
  expect(behindLook("null")).toBe(false);
  // The write that marks it: off, look 4, and the keys this build does not know kept.
  const t = JSON.parse(settingsText(parseSettings('{"agentRail": true, "look": 3, "future": 1}').values, '{"agentRail": true, "look": 3, "future": 1}'));
  expect(t).toMatchObject({ agentRail: false, look: 4, future: 1 });
  expect(behindLook(JSON.stringify(t))).toBe(false);
  // Turned on after that: written true with the mark, and read back true.
  const on = settingsText({ ...parseSettings(JSON.stringify(t)).values, agentRail: true }, JSON.stringify(t));
  expect(JSON.parse(on)).toMatchObject({ agentRail: true, look: 4 });
  expect(parseSettings(on).values.agentRail).toBe(true);
});


// Settings that are gone: youName, and the Width setting with "Keep the pane at this width" (the
// column steps with the pane now, ui.js columnStep). A save keeps them, as any key it does not know.
test("a file holding the old youName, width and keep-width keys reads with no error or note, and a save keeps them", () => {
  for (const old of [{ youName: "Sam" }, { width: "wide", readingWidth: false }, { width: 90, readingWidth: "yes" }]) {
    const text = JSON.stringify({ ...old, textSize: 15 });
    const r = parseSettings(text);
    expect(r).toEqual({ values: { ...DEFAULTS, textSize: 15 }, error: null });
    expect(parseExtras(text).notes).toEqual([]);
    expect(JSON.parse(settingsText({ ...r.values, promptLines: 5 }, text))).toMatchObject({ ...old, promptLines: 5 });
  }
});

// TRD-24: the Trajectory's own object, read and checked; nothing writes it yet.
test("the trajectory object: where y docks it and the bottom height, read with defaults and a note for each value it cannot use; a chat save keeps it as written", () => {
  expect(TRAJ_MIN_H).toBe(270);
  for (const text of [null, "", "{}", '{"textSize": 15}']) expect(parseExtras(text).trajectory).toEqual({ dock: "right", height: null });
  expect(parseExtras('{"trajectory": {"dock": "bottom", "height": 412}}').trajectory).toEqual({ dock: "bottom", height: 412 });
  expect(parseExtras('{"trajectory": {"dock": "bottom", "height": 412}}').notes).toEqual([]);
  expect(parseExtras('{"trajectory": {"dock": "right"}}').trajectory).toEqual({ dock: "right", height: null });
  // A height is whole px, never under 270. A null value is unset, with no note, as a null
  // trajectory, quoteKey, links or senders is: a null height is none, a null dock the default.
  expect(parseTrajectory({ height: 300.6 })).toEqual({ dock: "right", height: 301, notes: [] });
  expect(parseTrajectory({ height: null })).toEqual({ dock: "right", height: null, notes: [] });
  expect(parseTrajectory({ height: 270 })).toEqual({ dock: "right", height: 270, notes: [] });
  expect(parseTrajectory({ height: 120 })).toEqual({ dock: "right", height: 270, notes: ["trajectory.height 120 is under 270 px; using 270"] });
  for (const h of ["400", 0, -5, true, [300]]) {
    const r = parseTrajectory({ height: h });
    expect(r.height).toBeNull();
    expect(r.notes).toEqual([`trajectory.height ${JSON.stringify(h)} is not a px height; using the default`]);
  }
  expect(parseTrajectory({ dock: null, height: 400 })).toEqual({ dock: "right", height: 400, notes: [] });
  expect(parseTrajectory({ dock: null, height: null })).toEqual({ dock: "right", height: null, notes: [] });
  for (const d of ["left", "Bottom", 1, false]) {
    const r = parseTrajectory({ dock: d, height: 400 });
    expect([r.dock, r.height]).toEqual(["right", 400]);
    expect(r.notes).toEqual([`trajectory.dock ${JSON.stringify(d)} is not "right" or "bottom"; using "right"`]);
  }
  for (const t of ["bottom", 3, ["bottom"]]) expect(parseTrajectory(t)).toEqual({ dock: "right", height: null, notes: ["trajectory is not an object; using its defaults"] });
  // Its notes join the file's other notes, and are given apart too (the card's rule edits rebuild the rest).
  expect(parseExtras('{"trajectory": {"height": "x"}}').trajNotes).toEqual(['trajectory.height "x" is not a px height; using the default']);
  expect(parseExtras("{}").trajNotes).toEqual([]);
  const text = JSON.stringify({ quoteKey: "j", trajectory: { dock: "top" } });
  expect(parseExtras(text).notes).toEqual([expect.stringContaining("quoteKey"), 'trajectory.dock "top" is not "right" or "bottom"; using "right"']);
  // Not a chat setting: a chat save keeps the object as written, unknown keys and all.
  const kept = JSON.stringify({ textSize: 15, trajectory: { dock: "bottom", height: 412, later: 1 } });
  expect(parseSettings(kept).values.trajectory).toBeUndefined();
  expect(JSON.parse(settingsText({ ...parseSettings(kept).values, textSize: 16 }, kept)).trajectory).toEqual({ dock: "bottom", height: 412, later: 1 });
});

test("a fresh install (no file, or an empty one) has the pull request rule, on; the first write records it; a file of its own keeps its links or none", () => {
  for (const text of [null, "", "  \n"]) {
    const x = parseExtras(text);
    expect(x.linkList.map((r) => [r.name, r.type, r.on, r.why])).toEqual([["Pull request", "pull-request", true, null]]);
    expect(x.links.length).toBe(1);
  }
  expect(JSON.parse(settingsText(DEFAULTS, null)).links).toEqual(defaultLinks());
  expect(JSON.parse(settingsText(DEFAULTS, "")).links).toEqual(defaultLinks());
  expect(JSON.parse(settingsText(DEFAULTS, "{}")).links).toBe(undefined);
  expect(parseExtras("{}").linkList).toEqual([]);
  expect(JSON.parse(settingsText(DEFAULTS, null, { links: [] })).links).toEqual([]);
  // Copies: changing one never changes the next.
  defaultLinks()[0].name = "x";
  expect(defaultLinks()[0].name).toBe("Pull request");
});

test("the two filled types are rules the mod runs, and ruleFault says why one would not", () => {
  const l = parseLinks([LINK_TEMPLATES.ticket.rule, LINK_TEMPLATES["pull-request"].rule]);
  expect(l.list.map((r) => r.why)).toEqual([null, null]);
  expect(LINK_TEMPLATES.custom.rule).toBe(null);
  expect(ruleFault({ pattern: "x(", url: "https://x.example/$1" })).toBe("pattern not valid");
  expect(ruleFault({ pattern: "x(\\d)", url: "ftp://x/$1" })).toMatch(/^url must start/);
  expect(ruleFault({ pattern: "x(\\d)", url: "https://x.example/$1" })).toBe(null);
});
