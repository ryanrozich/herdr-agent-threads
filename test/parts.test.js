// bun test: the methods of the pane that are written outside main.js. After its class, main.js
// copies each method of the classes its loop names (card.js CardMethods and the others) onto
// the pane's class, with the method's own descriptor. A name written both in the class and in
// one of those files, or in two of them, would be replaced without a word, since the copy made
// last wins. So no name is written twice, and such a file holds nothing the loop would leave
// behind: a static, a field or a class it extends.
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Threads, modDir, setup } from "./render-harness.js";
// The classes the loop names and the file of each (namedIn, fileOf) are read in
// test/pane-files.js, which the tests that read the pane's whole text use too.
import { fileOf, importsOf, methodOn, namedIn, paneFiles, partFiles } from "./pane-files.js";

setup();

// The lines of a class, from the one that opens it to the `}` that closes it, both left out.
function classLines(text, head) {
  const lines = text.split("\n");
  const a = lines.findIndex((l) => l.startsWith(head) && l.endsWith("{"));
  const z = lines.findIndex((l, i) => i > a && l === "}");
  return a < 0 ? [] : lines.slice(a + 1, z);
}
// The methods a class writes, read from its text: `  name(` at the class's own indent, or the
// name in quotes (pane-files.js methodOn).
const written = (text, head) => classLines(text, head).map(methodOn).filter((n) => n != null);
// The private fields and methods a class writes at its own indent. A method copied onto the
// pane's class still reads them from the class it was written in, so on the pane it throws. No
// loaded class shows them, so they are read from the text.
const privates = (text, head) => classLines(text, head).map((l) => /^ {2}(?:async |get |set |static )*\*?(#[A-Za-z_$][\w$]*)\s*(?:[=;(]|\/[/*]|$)/.exec(l)?.[1]).filter(Boolean);
// Every method name the pane's class and the files write, sorted, and each one written more
// than once, with the two places.
function scan(mainText, files) {
  const where = new Map();
  const twice = [];
  const note = (n, at) => { if (where.has(n)) twice.push(`${n}: ${where.get(n)} and ${at}`); else where.set(n, at); };
  for (const n of written(mainText, "export default class Threads ")) note(n, "main.js");
  for (const f of files) for (const n of written(f.text, `export class ${f.name} `)) note(n, f.file);
  return { names: [...where.keys()].sort(), twice };
}
// What a class holds that the loop does not copy onto the pane.
function leftBehind(cls) {
  const out = [];
  const statics = Object.getOwnPropertyNames(cls).filter((k) => !["length", "name", "prototype"].includes(k));
  if (statics.length) out.push(`static ${statics.join(", ")}`);
  if (Object.getOwnPropertySymbols(cls.prototype).length) out.push("a method named by a symbol");
  if (Object.getPrototypeOf(cls.prototype) !== Object.prototype) out.push("a class it extends");
  const fields = Reflect.ownKeys(new cls());
  if (fields.length) out.push(`field ${fields.map(String).join(", ")}`);
  return out;
}

const main = readFileSync(join(modDir, "main.js"), "utf8");
const files = partFiles(main);
// The pane's methods as the loaded class has them.
const paneNames = () => Object.getOwnPropertyNames(Threads.prototype).filter((k) => k !== "constructor").sort();

test("no method of the pane is written twice: in main.js's class and in a file it copies from, or in two such files", () => {
  expect(files.length).toBeGreaterThan(0);
  expect(files.filter((f) => !f.file).map((f) => f.name)).toEqual([]);
  const { names, twice } = scan(main, files);
  expect(twice).toEqual([]);
  // The scan misses no method, and the loop none either: the names read from the files are the
  // ones the class has once the module is loaded.
  expect(names).toEqual(paneNames());
  // A test that reads the pane's whole text reads main.js, each of these files and shared.js,
  // then every other file main.js loads: one it imports itself, one only a file of its methods
  // imports, one two imports away, and build.js, which it loads with import(). Not a file only
  // the session server loads.
  const read = paneFiles().map((f) => f.file);
  const first = ["main.js", ...files.map((f) => f.file), "shared.js"];
  expect(read.slice(0, first.length)).toEqual(first);
  expect(read.slice(first.length)).toEqual(read.slice(first.length).sort());
  expect(new Set(read).size).toBe(read.length);
  expect(read).toEqual(expect.arrayContaining(["ui.js", "budget.js", "server/protocol.js", "core/turns.js", "core/ids.js", "build.js"]));
  expect(read.filter((f) => f.startsWith("server/") && f !== "server/protocol.js")).toEqual([]);
  // Every file any of them imports is one of them, so none is left unread.
  expect(paneFiles().flatMap((f) => importsOf(f.text, f.file).filter((n) => !read.includes(n)).map((n) => `${f.file}: ${n}`))).toEqual([]);
  // Each way a file can be loaded is read: names over one line or several, an export from,
  // no names at all, import(), either quote, and a folder up.
  const forms = 'import { a } from "./a.js";\nimport {\n  b,\n} from "./b.js";\nexport * from "./c.js";\nimport "./d.js";\nimport(\'./e.js\').then(() => {});\nimport { f } from "../f.js";\nimport { View } from "gpui-kit";\n';
  expect(importsOf(forms, "core/x.js")).toEqual(["core/a.js", "core/b.js", "core/c.js", "core/d.js", "core/e.js", "f.js"]);
});

test("the check catches a name written in the class and in a file, a name written in two files, and a method the scan cannot read", () => {
  const [f] = files;
  const n = written(f.text, `export class ${f.name} `)[0];
  const inClass = main.replace(/^export default class Threads [^\n]*\{\n/m, (m) => `${m}  ${n}() {}\n`);
  expect(scan(inClass, files).twice).toEqual([`${n}: main.js and ${f.file}`]);
  const other = { name: "Other", file: "other.js", text: `export class Other {\n  async ${n}(a) {\n    return a;\n  }\n}\n` };
  expect(scan(main, [...files, other]).twice).toEqual([`${n}: ${f.file} and other.js`]);
  // A name in quotes is the same method, in the class and in a file.
  for (const q of [`"${n}"`, `'${n}'`, `["${n}"]`]) {
    const quoted = main.replace(/^export default class Threads [^\n]*\{\n/m, (m) => `${m}  ${q}() {}\n`);
    expect(scan(quoted, files).twice).toEqual([`${n}: main.js and ${f.file}`]);
    expect(scan(main, [...files, { ...other, text: other.text.replace(`${n}(`, `${q}(`) }]).twice).toEqual([`${n}: ${f.file} and other.js`]);
  }
  // A method at another indent is not read, so the names fall short of the pane's.
  const lines = f.text.split("\n");
  const at = lines.findIndex((l) => new RegExp(`^ {2}(?:async )?${n}\\(`).test(l));
  lines[at] = `  ${lines[at]}`;
  const moved = files.map((x) => (x === f ? { ...f, text: lines.join("\n") } : x));
  expect(scan(main, moved).names).toEqual(paneNames().filter((k) => k !== n));
  // Without the loop, or with a class imported from nowhere, there is nothing to read.
  expect(namedIn(main.replace(/^for \(const part of /m, "for (const x of "))).toEqual([]);
  expect(fileOf(main, "Other")).toBe(null);
});

test("a file of the pane's methods holds nothing the loop leaves behind: no static, no field and no class it extends", async () => {
  for (const f of files) {
    const mod = await import(join(modDir, f.file));
    expect([f.file, leftBehind(mod[f.name])]).toEqual([f.file, []]);
    expect([f.file, privates(f.text, `export class ${f.name} `)]).toEqual([f.file, []]);
  }
  // Written at the class's own indent, each kind of private name is found; one inside a method,
  // in a string or in a comment is not one.
  const secret = 'export class Secret {\n  #n = 1;\n  #bare;\n  #said // how many\n  #why /* made */ = 1;\n  static #s = 2;\n  async #go() {}\n  // #388\n  a() {\n    #n in this;\n    return "#x(";\n  }\n}\n';
  expect(privates(secret, "export class Secret ")).toEqual(["#n", "#bare", "#said", "#why", "#s", "#go"]);
  class Plain { a() {} async b() {} }
  class Static { a() {} static s() {} }
  class Field { n = 1; a() {} }
  class Made { constructor() { this.n = 1; } a() {} }
  class Child extends Plain { c() {} }
  class Marked { [Symbol.iterator]() { return [][Symbol.iterator](); } }
  expect([Plain, Static, Field, Made, Child, Marked].map(leftBehind)).toEqual([[], ["static s"], ["field n"], ["field n"], ["a class it extends"], ["a method named by a symbol"]]);
});
