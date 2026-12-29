// bun test: what a test file must ask for itself, since bun runs every file in one process and a
// file cannot count on the one before it. A file whose tests start programs asks for the longer
// limit (limits.js), or its tests fail for time on a busy machine. A file that uses the pane of
// render-harness.js calls setup(): without it the pane keeps the stand-in for Herdr that another
// file put in, and test/quote-remote.test.js then never ended, taking memory until it was killed.
import { test, expect } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const files = readdirSync(import.meta.dir, { recursive: true }).filter((f) => f.endsWith(".test.js"));
// What a file with this text lacks. Read as bun prints it again: no comments, double quotes, and
// a call at the top of the file at the start of its line.
const bun = new Bun.Transpiler({ loader: "js" });
function lacks(source) {
  const text = bun.transformSync(source);
  const setup = /^setup\(\);/m.test(text);
  const limit = setup || /^setDefaultTimeout\(/m.test(text);
  const programs = /^import [^"]* from "(node:child_process|[^"]*server\/(index|daemon)\.js|\.\.?\/server-harness\.js)"|import\("node:child_process"\)|\bBun\.(spawn|spawnSync|\$)/m.test(text);
  const harness = /^import \{([^}]*)\} from "\.\.?\/render-harness\.js"/m.exec(text)?.[1].split(",").map((s) => s.trim()).filter(Boolean) ?? [];
  const out = [];
  if (programs && !limit) out.push("setDefaultTimeout(TEST_LIMIT_MS)");
  // modDir is a path, nothing of the pane.
  if (harness.some((n) => n !== "modDir") && !setup) out.push("setup()");
  return out;
}

test("every test file that starts programs asks for the longer limit, and every one that uses the pane calls setup()", () => {
  expect(files.length).toBeGreaterThan(200);
  expect(files.flatMap((f) => lacks(readFileSync(join(import.meta.dir, f), "utf8")).map((w) => `${f} needs ${w}`))).toEqual([]);
});

test("the check names a file that asks for neither, and passes one that needs neither", () => {
  expect(lacks('import { spawnSync } from "node:child_process";\n')).toEqual(["setDefaultTimeout(TEST_LIMIT_MS)"]);
  expect(lacks('import { spawnSync } from "node:child_process";\nsetDefaultTimeout(TEST_LIMIT_MS);\n')).toEqual([]);
  expect(lacks('import { H, pane } from "./render-harness.js";\n')).toEqual(["setup()"]);
  expect(lacks('import { H, pane, setup } from "./render-harness.js";\nsetup();\n')).toEqual([]);
  expect(lacks('import { modDir } from "./render-harness.js";\n')).toEqual([]);
  expect(lacks('import { readFileSync } from "node:fs";\n')).toEqual([]);
  // A call in a comment is none, and an import over several lines is one.
  expect(lacks('import { spawnSync } from "node:child_process";\n/*\nsetDefaultTimeout(TEST_LIMIT_MS);\n*/\n')).toEqual(["setDefaultTimeout(TEST_LIMIT_MS)"]);
  expect(lacks('import { H, pane, setup } from "./render-harness.js";\n/*\nsetup();\n*/\n')).toEqual(["setup()"]);
  expect(lacks('import {\n  spawnSync,\n} from "node:child_process";\n')).toEqual(["setDefaultTimeout(TEST_LIMIT_MS)"]);
  expect(lacks('import {\n  serve,\n} from "./server-harness.js";\n')).toEqual(["setDefaultTimeout(TEST_LIMIT_MS)"]);
});
