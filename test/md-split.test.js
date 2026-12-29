// A long Markdown block split for Herdr (mdChunks) reads as the whole block does: a blank
// first or last line of a fenced block is kept, a fence closes only as CommonMark closes it,
// and a rule line with no pipe makes no table. The other readers of fences (escapeDollars,
// replyBlocks) close them by the same rule. Made-up text only.
import { expect, test } from "bun:test";
import { escapeDollars, MD_MAX, mdChunks, replyBlocks, splitTables } from "../mods/agent-threads/ui.js";

const lines = (n, at = 0) => Array.from({ length: n }, (_, i) => `line ${i + at} of made-up code`);
const bytes = (s) => Buffer.byteLength(s);
// The code inside parts that must each be one block between `open` and `close`.
const code = (parts, open, close) => parts.flatMap((p) => {
  const ls = p.split("\n");
  expect([ls[0], ls.at(-1)]).toEqual([open, close]);
  expect(bytes(p)).toBeLessThanOrEqual(MD_MAX);
  return ls.slice(1, -1);
});

test("a fenced block whose first line is blank keeps that line", () => {
  const body = ["", ...lines(145)];
  const md = ["```", ...body, "```"].join("\n");
  expect(bytes(md)).toBe(3523);
  const parts = mdChunks(md);
  expect(parts.length).toBe(2);
  expect(code(parts, "```", "```")).toEqual(body);
});

test("blank lines at a part's edge inside a fenced block are kept", () => {
  for (let n = 130; n < 160; n++) {
    for (const body of [[...lines(n), ""], [...lines(n), "", ...lines(150, n)], ["", "", ...lines(n)]]) {
      expect(code(mdChunks(["```", ...body, "```"].join("\n")), "```", "```")).toEqual(body);
    }
  }
});

test("a fence of four backticks is not closed by a line of three", () => {
  const long = (l) => `${l}, padded`;
  const body = [...lines(3).map(long), "```", ...lines(116, 3).map(long), "```"];
  const md = ["````md", ...body, "````"].join("\n");
  expect(bytes(md)).toBeGreaterThan(MD_MAX);
  const parts = mdChunks(md);
  expect(parts.length).toBe(2);
  expect(code(parts, "````md", "````")).toEqual(body);
});

test("a fence is closed only by its own character, at least as long, with nothing after it", () => {
  for (const [open, close, inner] of [
    ["```", "```", "```js"], ["```", "`````", "~~~"], ["~~~~", "~~~~", "~~~"], ["```", "```  ", "    ```"],
  ]) {
    const body = [...lines(3), inner, "", ...lines(150, 3)];
    const parts = mdChunks([open, ...body, close].join("\n"));
    expect(parts.length).toBe(2);
    expect(code(parts, open, close)).toEqual(body);
  }
});

test("a fence indented as in a list item is opened and closed", () => {
  const block = ["      ````sh", "      ```", "", "      echo $HOME", "      ````"].join("\n");
  const after = "It costs $5.";
  const md = `- item\n\n  - inner\n\n${block}\n\n${after}`;
  expect(escapeDollars(md)).toBe(md.replace("$5", "\\$5"));
  expect(replyBlocks(md).join("\n")).toContain(block);
  expect(replyBlocks(md).at(-1)).toBe(after);
  const long = `${"word ".repeat(800).trim()}`;
  expect(mdChunks(`${block}\n\n${long}`)[0]).toBe(block);
});

test("escapeDollars and replyBlocks keep a four-backtick block whole", () => {
  const block = ["````md", "```sh", "", "echo $A", "```", "", "cost $B", "````"].join("\n");
  const md = `${block}\n\npay $5`;
  expect(escapeDollars(md)).toBe(`${block}\n\npay \\$5`);
  expect(replyBlocks(md)).toEqual([block, "pay $5"]);
});

test("a rule line with no pipe makes no table, so the header lines show once", () => {
  const md = ["| Summary |", "---", ...Array.from({ length: 240 }, (_, i) => `| detail ${i} |`)].join("\n");
  expect(bytes(md)).toBe(3505);
  const parts = mdChunks(md);
  expect(parts.length).toBe(2);
  expect(parts.join("\n")).toBe(md);
  expect(parts.flatMap(splitTables).some((p) => p.table)).toBe(false);
});

test("a rule line with its pipe after the first cell still heads each part of a table", () => {
  const head = "| name | total |\n--- | ---";
  const md = [head, ...Array.from({ length: 240 }, (_, i) => `| row ${i} | ${i} |`)].join("\n");
  const parts = mdChunks(md);
  expect(parts.length).toBeGreaterThan(1);
  expect(parts.every((p) => p.startsWith(`${head}\n| row `))).toBe(true);
});

test("a fence indented with tabs, as in a nested list item, is closed", () => {
  for (const indent of ["\t", "\t\t", "\t\t\t", "  \t", "\t  "]) {
    const block = [`${indent}\`\`\`sh`, `${indent}echo $HOME`, `${indent}\`\`\``].join("\n");
    const md = `- a\n\t- b\n\n${block}\n\nIt costs $5 and $10.`;
    expect(escapeDollars(md)).toBe(md.replace("$5 and $10", "\\$5 and \\$10"));
    expect(replyBlocks(md).at(-1)).toBe("It costs $5 and $10.");
    const body = lines(150);
    const parts = mdChunks(`${block}\n\n${["```", ...body, "```"].join("\n")}`);
    expect(code(parts.slice(1), "```", "```")).toEqual(body);
  }
});

test("a line that starts with inline triple backticks opens no fence", () => {
  const prose = "```npm test``` runs the tests.\n\n```npm run lint``` lints.";
  for (const start of [prose, "````a ``` b```` shows backticks."]) {
    const md = `${start}\n\nIt costs $5 and $10.`;
    expect(escapeDollars(md)).toBe(md.replace("$5 and $10", "\\$5 and \\$10"));
    expect(replyBlocks(md).at(-1)).toBe("It costs $5 and $10.");
  }
  const body = lines(300);
  const parts = mdChunks(`${prose}\n\n${["```", ...body, "```"].join("\n")}`);
  expect(parts[0]).toBe(prose);
  expect(code(parts.slice(1), "```", "```")).toEqual(body);
});

test("a tilde fence may have backticks after it", () => {
  const block = "~~~ `sh`\n\necho $HOME\n~~~";
  expect(replyBlocks(`${block}\n\nend`)).toEqual([block, "end"]);
  expect(escapeDollars(block)).toBe(block);
});
