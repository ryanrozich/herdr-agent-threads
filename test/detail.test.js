// bun test: the Trajectory's detail and its rows' words, as data (mods/agent-threads/detail.js).
// Made-up commands and folders only.
import { test, expect } from "bun:test";
import * as detail from "../mods/agent-threads/detail.js";

const { CD_NAME_MAX, cdRow } = detail;

const OWN = "/work/demo";
const HOME = "/home/dev";
const row = (text, own = OWN, home = HOME) => cdRow(text, own, home);

test("cd on a row: a cd to the session's own folder is left out, with && or ;, quoted or not, with a slash at its end", () => {
  for (const text of [
    "cd /work/demo && bun test", "cd /work/demo; bun test", "cd /work/demo;bun test", "cd /work/demo&&bun test",
    "cd /work/demo/ && bun test", "cd /work//demo && bun test", "cd /work/./demo && bun test",
    "cd \"/work/demo\" && bun test", "cd '/work/demo' && bun test", "cd  /work/demo  &&  bun test",
  ]) expect([text, row(text)]).toEqual([text, { dir: null, text: "bun test" }]);
  // The folder as Herdr gives it may end in a slash.
  expect(row("cd /work/demo && bun test", "/work/demo/")).toEqual({ dir: null, text: "bun test" });
  // A quoted folder with a space in its name.
  expect(row("cd \"/work/my demo\" && bun test", "/work/my demo")).toEqual({ dir: null, text: "bun test" });
});

test("cd on a row: a cd to another folder stays as that folder's last name", () => {
  for (const [text, dir] of [
    ["cd /work/docs-site && npm run lint", "docs-site"], ["cd /work/demo/packages/panel && npm run lint", "panel"],
    ["cd packages/panel && npm run lint", "panel"], ["cd ./panel && npm run lint", "panel"], ["cd panel/ ; npm run lint", "panel"],
    ["cd '/work/my docs' && npm run lint", "my docs"], ["cd ~/docs && npm run lint", "docs"],
    ["cd /work/demo-2 && npm run lint", "demo-2"], ["cd /work && npm run lint", "work"], ["cd / && npm run lint", "/"],
  ]) expect([text, row(text)]).toEqual([text, { dir, text: "npm run lint" }]);
  // Only the first cd of a command: what comes after it is the command.
  expect(row("cd /work/demo && cd /work/docs && ls")).toEqual({ dir: null, text: "cd /work/docs && ls" });
  expect(row("cd /work/docs && cd sub && ls")).toEqual({ dir: "docs", text: "cd sub && ls" });
});

test("cd on a row: the home folder itself is ~, never its name, and ~/x is compared as home's", () => {
  expect(row("cd ~ && ls")).toEqual({ dir: "~", text: "ls" });
  expect(row("cd /home/dev && ls")).toEqual({ dir: "~", text: "ls" });
  expect(row("cd /home/dev/ && ls", null)).toEqual({ dir: "~", text: "ls" });
  expect(row("cd ~ && ls", HOME)).toEqual({ dir: null, text: "ls" });
  expect(row("cd ~/code/demo && ls", "/home/dev/code/demo")).toEqual({ dir: null, text: "ls" });
  // A quoted ~ is a folder of that name to the shell, not home.
  expect(row("cd '~/demo' && ls", "/home/dev/demo")).toEqual({ dir: "demo", text: "ls" });
  // With no home known, ~ is still another folder.
  expect(row("cd ~/docs && ls", OWN, null)).toEqual({ dir: "docs", text: "ls" });
});

test("cd on a row: with no session folder known, every folder is another folder, and nothing is guessed", () => {
  expect(row("cd /work/demo && bun test", null)).toEqual({ dir: "demo", text: "bun test" });
  expect(row("cd /work/demo && bun test", "")).toEqual({ dir: "demo", text: "bun test" });
  // A relative folder is never taken for the session's own: where the shell stands is not known.
  expect(row("cd demo && bun test")).toEqual({ dir: "demo", text: "bun test" });
});

test("cd on a row: a command whose folder is not plain, or with nothing after it, is left as it is", () => {
  for (const text of [
    "cd \"$HOME/x\" && ls", "cd $HOME && ls", "cd `pwd` && ls", "cd - && ls", "cd -P /work/demo && ls", "cd .. && ls", "cd ../demo && ls",
    "cd /work/../demo && ls", "cd . && ls", "cd ~other/x && ls", "cd && ls", "cd ; ls", "cd /work/demo", "cd /work/demo &&", "cd /work/demo && ",
    "cd /work/demo ;", "cd /work/demo || exit 1; ls", "cd /work/demo & ls", "cd /work/demo | cat", "cd /work/de*o && ls", "cd /work/{a,b} && ls",
    "cd /work/my\\ demo && ls", "cd \"/work/a\\\"b\" && ls", "cd '/work/demo && ls", "cd /work/demo ls && ls", "cd '' && ls",
    "cd /work/demo > out && ls", "(cd /work/demo && ls)", "cdx /work/demo && ls", "bun test && cd /work/demo && ls", "", "ls",
    // The folder's end and the && after it were past the 120 characters the reader keeps.
    `cd /work/${"long-folder-name/".repeat(7)}`.slice(0, 120),
    // A cd on its own line: the row's spaces are one, so where the folder ends is not known.
    "cd /work/demo bun test",
    // A word that starts with # starts a comment: no folder, or no command after it.
    "cd #docs && ls", "cd /work/demo && # comment", "cd /work/demo &&#x", "cd /work/demo ; #x",
  ]) expect([text, row(text)]).toEqual([text, { dir: null, text }]);
  // A # inside a word is the word's own.
  expect(row("cd docs#old && ls")).toEqual({ dir: "docs#old", text: "ls" });
  expect(row("cd /work/demo-2 && ls#x")).toEqual({ dir: "demo-2", text: "ls#x" });
});

test("cd on a row: a folder's name past CD_NAME_MAX characters is cut, and no string is half a character", () => {
  const long = "a-folder-with-a-very-long-name-indeed";
  const got = row(`cd /work/${long} && ls`);
  expect(got.text).toBe("ls");
  expect(got.dir).toBe(`${long.slice(0, CD_NAME_MAX - 1)}…`);
  expect(got.dir.length).toBe(CD_NAME_MAX);
  const exact = "x".repeat(CD_NAME_MAX);
  expect(row(`cd /work/${exact} && ls`).dir).toBe(exact);
  expect(row(`cd /work/${exact}x && ls`).dir).toBe(`${"x".repeat(CD_NAME_MAX - 1)}…`);
  const astral = "𝒹".repeat(CD_NAME_MAX);
  const cut = row(`cd /work/${astral} && ls`).dir;
  expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(cut)).toBe(false);
});

test("cd on a row: in a list under 330 px the folder's name is left out and the command stands alone, and from 330 px the name shows", () => {
  expect(detail.CD_LIST_MIN).toBe(330);
  const at = (text, listW, own = OWN) => cdRow(text, own, HOME, listW);
  for (const [text, dir] of [
    ["cd /work/docs-site && ls", "docs-site"], ["cd packages/panel; ls", "panel"], ["cd '/work/my docs' && ls", "my docs"], ["cd ~ && ls", "~"],
    ["cd /home/dev && ls", "~"], ["cd / && ls", "/"], ["cd /work/design-notes && ls", "design-notes"], ["cd /work/design-notes2 && ls", "design-note…"],
  ]) {
    expect([text, at(text, 329)]).toEqual([text, { dir: null, text: "ls" }]);
    expect([text, at(text, 330)]).toEqual([text, { dir, text: "ls" }]);
  }
  // With no session folder known, and with no home: the same.
  expect([at("cd /work/demo && ls", 329, null), at("cd /work/demo && ls", 330, null)]).toEqual([{ dir: null, text: "ls" }, { dir: "demo", text: "ls" }]);
  expect([cdRow("cd ~ && ls", OWN, null, 329), cdRow("cd ~ && ls", OWN, null, 330)]).toEqual([{ dir: null, text: "ls" }, { dir: "~", text: "ls" }]);
  // Own folder, a command with no cd, and one whose folder is not plain: alike at both widths.
  for (const w of [200, 329, 330, 960]) {
    expect([w, at("cd /work/demo && ls", w)]).toEqual([w, { dir: null, text: "ls" }]);
    for (const text of ["ls", "cd .. && ls", "cd $HOME && ls", "cd /work/docs"]) expect([w, at(text, w)]).toEqual([w, { dir: null, text }]);
  }
  // A width with a part of a px, as at zoom 1.25, is rounded as the pane's other widths are.
  expect([at("cd docs && ls", 329.4).dir, at("cd docs && ls", 329.5).dir]).toEqual([null, "docs"]);
});

test("cd on a row: the tooltip is the whole command for a cd to another folder at every width, and none for the session's own or a command left as it is", () => {
  // The rule has no width in it: a width given is not looked at.
  for (const w of [undefined, 200]) {
    const tip = (text, own = OWN, home = HOME) => detail.cdTip(text, own, home, w);
    // The name whole, cut to 12 characters, and a long path's last name; ~ and /, quoted or not.
    for (const text of [
      "cd /work/docs-site && ls", "cd /work/design-notes2 && ls", "cd /work/one/two/three/docs && ls", "cd packages/panel; ls", "cd '/work/my docs' && ls",
      "cd ~ && ls", "cd ~/docs && ls", "cd /home/dev && ls", "cd / && ls",
    ]) expect([w, tip(text)]).toEqual([w, text]);
    // The session's own folder, spelled each way, the home folder when it is the session's, and
    // with no folder known every folder is another.
    for (const [text, own] of [["cd /work/demo && ls"], ["cd /work/demo/ && ls"], ["cd '/work/demo' && ls"], ["cd ~ && ls", HOME], ["cd /home/dev && ls", HOME], ["cd ~/x && ls", "/home/dev/x"]]) {
      expect([w, text, tip(text, own)]).toEqual([w, text, null]);
    }
    expect([w, tip("cd /work/demo && ls", null), tip("cd ~ && ls", OWN, null)]).toEqual([w, "cd /work/demo && ls", "cd ~ && ls"]);
    // No cd, one left as it is, or nothing after it.
    for (const text of ["ls", "", "cd .. && ls", "cd ../x && ls", "cd $HOME && ls", "cd - && ls", "cd /work/docs", "bun test && cd /work/docs && ls"]) {
      expect([w, text, tip(text)]).toEqual([w, text, null]);
    }
  }
});

// ---- slice 2: a call's Input and Output in the detail, as data ----
const { callView, tabLabels, stepTab, bodyState, callHead } = detail;

test("a call's view: the whole input when calls.sh gave it, else the summary, the result, and a shell call's command", () => {
  const v = callView({ st: "ok", input: "cd /work/demo && bun test", whole: "cd /work/demo && bun test   --watch", wholeLen: 35, out: "ok\nfine", lines: 2 }, true);
  expect(v).toMatchObject({ summary: false, inputOf: null, command: "cd /work/demo && bun test --watch" });
  expect(v.input.text).toBe("cd /work/demo && bun test   --watch");
  expect(v.result).toMatchObject({ text: "ok\nfine", total: 2 });
  // No whole input (OpenCode, or an entry the Chat read): the summary, said as such.
  expect(callView({ st: "ok", input: "src/a.ts", out: "x" })).toMatchObject({ summary: true, command: null });
  // An input cut at 16,384 characters keeps its whole length.
  expect(callView({ st: "ok", whole: "z".repeat(16384), wholeLen: 41200, out: "" }).inputOf).toBe(41200);
  // Not a shell call: no command for a "$" line.
  expect(callView({ st: "ok", whole: "{\"file_path\":\"a.ts\"}", out: "" }, false).command).toBe(null);
  expect(callView(null)).toBe(null);
});

test("the tabs are Input and Output, Output with its line count, and [ and ] step them round", () => {
  expect(tabLabels(callView({ st: "ok", input: "ls", out: "a\nb", lines: 36 }))).toEqual({ input: "Input", result: "Output 36" });
  expect(tabLabels(null)).toEqual({ input: "Input", result: "Output" });
  expect([stepTab("result", 1), stepTab("result", -1), stepTab("input", 1), stepTab("input", -1), stepTab(undefined, 1)])
    .toEqual(["input", "input", "result", "result", "result"]);
});

test("a tab with nothing to show says why: reading, could not read, no result yet, no output", () => {
  expect(bodyState(null, "result")).toBe("Reading…");
  expect(bodyState({ st: "wait" }, "result")).toBe("Reading…");
  expect(bodyState({ st: "err" }, "result")).toBe("Could not read this call");
  expect(bodyState({ st: "none" }, "result")).toBe("Could not read this call");
  expect(bodyState({ st: "none" }, "result", { open: true })).toBe("No result yet");
  expect(bodyState({ st: "ok", input: "ls" }, "result")).toBe("No result yet");
  expect(bodyState({ st: "ok", input: "ls", out: "" }, "result")).toBe("No output");
  expect(bodyState({ st: "ok", input: "ls", out: "  \n" }, "result")).toBe("No output");
  expect(bodyState({ st: "ok", input: "ls", out: "a" }, "result")).toBe(null);
  expect(bodyState({ st: "ok", input: "ls" }, "input")).toBe(null);
  expect(bodyState({ st: "none" }, "input")).toBe("No input recorded");
  // A read again (the session grew) keeps what it had on screen.
  expect(bodyState({ st: "wait", input: "ls", out: "a" }, "result")).toBe(null);
});

test("the heading line has the call's time and start, and leaves out what was not recorded", () => {
  expect(callHead([["Turn", "4"], ["Started", "0:12 into the turn"], ["Took", "2.1s"], ["Result", "ok"]])).toEqual(["took 2.1s", "at 0:12"]);
  expect(callHead([["Started", "not recorded"], ["Took", "not recorded"]])).toEqual([]);
  expect(callHead([["Started", "1:05 into the turn"], ["Took", "still running"]])).toEqual(["still running", "at 1:05"]);
  expect(callHead([["Started", "no times in this turn"]])).toEqual([]);
});
