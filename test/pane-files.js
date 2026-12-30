// The files the pane is written in, for the tests that read its text (docs/develop.md):
// - methodFiles(): main.js and each file whose class the loop at the end of main.js copies onto
//   the pane's class. method(name) finds a method in whichever of them it is written, so a test
//   that reads one keeps working when the method moves.
// - paneFiles(): those, shared.js and every other file main.js loads. A test that shows
//   something is written in one place only reads all of them.
import { existsSync, readFileSync } from "node:fs";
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
// The files of the mod a file's text names in an import, by their path in the mod: `from
// "./x.js"` over one line or several (an export from too), `import "./x.js"` with no names, and
// `import("./x.js")`, in either kind of quote. Read as text, so one named in a comment counts:
// that reads a file too many, never one too few.
export const importsOf = (text, rel) => [...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.{1,2}\/[^"']+)["']/g)].map((m) => join(rel, "..", m[1]));
// The files main.js loads: itself and every file it or a file it loads imports. build.js is
// one (main.js loads it with import(), and it may be missing from an install).
function loaded(dir) {
  const texts = new Map();
  const visit = (rel) => {
    if (texts.has(rel) || !existsSync(join(dir, rel))) return;
    const text = readFileSync(join(dir, rel), "utf8");
    texts.set(rel, text);
    for (const next of importsOf(text, rel)) visit(next);
  };
  visit("main.js");
  return texts;
}
// Every file the pane's code is in, each as { file, text }: main.js first, then the files
// its loop copies methods from, then shared.js, then every other file main.js loads, by name
// (the functions handed the pane, the modules with no Herdr in them, build.js). A test that
// shows something is written in one place only reads all of them.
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
// the line before the class's next method, or to the class's end. So it holds the comment
// written over the next method too, and never stops short of the method's own end, whatever
// the method holds (a template's line that reads as a closing brace, a default of `{}`). Read
// as text, the way test/parts.test.js reads the names.
const METHOD = /^ {2}(?:async |get |set |static )*\*?(?:([A-Za-z_$][\w$]*)|\[?(["'`])([^"'`]+)\2\]?)\(/;
// The name of the method a line of a class starts, or null: `  name(`, or the name in quotes,
// with or without brackets (`  "name"(`, `  ["name"](`), which is the same method.
export const methodOn = (line) => { const m = METHOD.exec(line); return m ? m[1] ?? m[3] : null; };
export function methodsNamed(name, files = methodFiles()) {
  const out = [];
  for (const f of files) {
    const lines = f.text.split("\n");
    const a = lines.findIndex((l) => l.startsWith(f.head) && l.endsWith("{"));
    const z = lines.findIndex((l, i) => i > a && l === "}");
    for (let i = a + 1; a >= 0 && i < z; i++) {
      if (methodOn(lines[i]) !== name) continue;
      let end = i + 1;
      while (end < z && methodOn(lines[end]) == null) end++;
      out.push({ file: f.file, line: i + 1, text: lines.slice(i, end).join("\n") });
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
// The whole text of the files the pane's methods are written in, together: for a test that
// looks for one expression the pane must use, whichever method uses it and wherever that is
// written. As loose as reading main.js whole was: a comment that holds the expression counts.
export const methodFilesText = (files = methodFiles()) => files.map((f) => f.text).join("\n");
// A number the pane's code declares once at a file's top level, `const NAME = 2 * 1024;` with
// or without export, in whichever loaded file: its value. Null when no file declares the name,
// when more than one top-level declaration of it is found in them (so not a second one that
// main.js would use in place of the first), or when the one is not written as plain numbers.
export function constant(name, files = paneFiles()) {
  const found = files.flatMap((f) => [...f.text.matchAll(new RegExp(`^(?:export )?(?:const|let|var) ${name}\\b(.*)$`, "gm"))]);
  const m = found.length === 1 ? /^ = ([0-9 *]+);$/.exec(found[0][1]) : null;
  return m ? m[1].split("*").reduce((a, b) => a * Number(b), 1) : null;
}
