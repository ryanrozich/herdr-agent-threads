// bun test: the Trajectory's detail and its rows' words, as data (mods/agent-threads/detail.js).
// Made-up commands and folders only.
import { test, expect } from "bun:test";
import { CD_NAME_MAX, cdRow } from "../mods/agent-threads/detail.js";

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
  ]) expect([text, row(text)]).toEqual([text, { dir: null, text }]);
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
