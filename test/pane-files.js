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
// Every file the pane is written in, main.js first, each as { file, text }.
export function paneFiles(dir = modDir) {
  const main = readFileSync(join(dir, "main.js"), "utf8");
  const parts = partFiles(main, dir).filter((f) => f.file).map(({ file, text }) => ({ file, text }));
  return [{ file: "main.js", text: main }, ...parts, { file: SHARED, text: readFileSync(join(dir, SHARED), "utf8") }];
}
