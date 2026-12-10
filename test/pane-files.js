// The files the pane is written in: main.js, each file whose class the loop at the end of
// main.js copies onto the pane's class, and shared.js, the constants and small helpers both
// sides use (docs/develop.md). A test that reads the pane's text to show something is written
// in one place only reads all of them, since a method in any of them runs as the pane's.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const modDir = join(import.meta.dir, "../mods/agent-threads");
const SHARED = "shared.js";

// The classes the loop in main.js names, in its order.
export const namedIn = (text) => /^for \(const part of \[([\w$, ]+)\]\) /m.exec(text)?.[1].split(", ") ?? [];
// The file main.js imports a name from, or null.
export function fileOf(text, name) {
  for (const m of text.matchAll(/^import \{ ([^}]+) \} from "\.\/([\w.-]+\.js)";$/gm)) if (m[1].split(", ").includes(name)) return m[2];
  return null;
}
// The files the loop copies from, in its order, each with its class's name and its text. One
// whose class main.js imports from nowhere has no file and no text (test/parts.test.js fails
// on it, and on a loop that names none).
export function partFiles(main, dir = modDir) {
  return namedIn(main).map((name) => {
    const file = fileOf(main, name);
    return { name, file, text: file ? readFileSync(join(dir, file), "utf8") : "" };
  });
}
// The files main.js loads: itself and every file reached through a relative import, its own
// and those of each file it loads (`from "./x.js"`, over one line or several). A dynamic
// import() is not followed, so build.js is not one of them.
function loaded(dir) {
  const texts = new Map();
  const visit = (rel) => {
    if (texts.has(rel)) return;
    const text = readFileSync(join(dir, rel), "utf8");
    texts.set(rel, text);
    for (const m of text.matchAll(/\bfrom\s+"(\.{1,2}\/[^"]+)"/g)) visit(join(rel, "..", m[1]));
  };
  visit("main.js");
  return texts;
}
// Every file the pane's code is in, each as { file, text }: main.js first, then the files
// its loop copies methods from, then shared.js, then every other file main.js loads, by name
// (the functions handed the pane and the modules with no Herdr in them). A test that shows
// something is written in one place only reads all of them.
export function paneFiles(dir = modDir) {
  const texts = loaded(dir);
  const first = ["main.js", ...partFiles(texts.get("main.js"), dir).filter((f) => f.file).map((f) => f.file), SHARED];
  const rest = [...texts.keys()].filter((f) => !first.includes(f)).sort();
  return [...first, ...rest].map((file) => ({ file, text: texts.get(file) ?? readFileSync(join(dir, file), "utf8") }));
}
// The files a method of the pane may be written in, each as { file, head, text }: main.js,
// whose class is the pane's, and the files its loop copies from. head is the start of the line
// that opens the class.
export function methodFiles(dir = modDir) {
  const main = readFileSync(join(dir, "main.js"), "utf8");
  const parts = partFiles(main, dir).filter((f) => f.file).map((f) => ({ file: f.file, head: `export class ${f.name} `, text: f.text }));
  return [{ file: "main.js", head: "export default class Threads ", text: main }, ...parts];
}
// Each place a method of this name is written in these files' classes, as { file, line, text }:
// line is its first line's number, and text runs from `  name(` at the class's own indent to
// the `  }` that closes it (one line, for a method written on one). Read as text, the way
// test/parts.test.js reads the names.
export function methodsNamed(name, files = methodFiles()) {
  const out = [];
  for (const f of files) {
    const lines = f.text.split("\n");
    const a = lines.findIndex((l) => l.startsWith(f.head) && l.endsWith("{"));
    const z = lines.findIndex((l, i) => i > a && l === "}");
    for (let i = a + 1; a >= 0 && i < z; i++) {
      const m = /^ {2}(?:async |get |set |static )*\*?([A-Za-z_$][\w$]*)\(/.exec(lines[i]);
      if (m?.[1] !== name) continue;
      let end = i;
      if (!lines[i].endsWith("}")) { end = lines.findIndex((l, j) => j > i && l === "  }"); if (end < 0 || end > z) end = z - 1; }
      out.push({ file: f.file, line: i + 1, text: lines.slice(i, end + 1).join("\n") });
    }
  }
  return out;
}
// The one place a method of the pane is written, whichever of its files that is, or null when
// it is written nowhere or more than once. A test that reads a method's text asks here, so the
// method may move between the pane's files, and expects an answer, so a method renamed or gone
// fails the test instead of leaving it with nothing to read.
export function method(name, files = methodFiles()) {
  const found = methodsNamed(name, files);
  return found.length === 1 ? found[0] : null;
}
// The text of the pane's methods, all its files together: for a test that looks for one
// expression the pane must use, wherever the method that uses it is written.
export const methodsText = (files = methodFiles()) => files.map((f) => f.text).join("\n");
// A number the pane's code declares once at a file's top level, `const NAME = 2 * 1024;` with
// or without export, in whichever loaded file: its value, or null when no file or more than
// one declares it.
export function constant(name, files = paneFiles()) {
  const found = files.flatMap((f) => [...f.text.matchAll(new RegExp(`^(?:export )?const ${name} = ([0-9 *]+);$`, "gm"))]);
  return found.length === 1 ? found[0][1].split("*").reduce((a, b) => a * Number(b), 1) : null;
}
