// bun test: a Pi skill shows as it was typed (core/extract-pi.jq as_typed). Made-up sessions, in the
// shape Pi 1.12.0 writes.
import { test, expect, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEST_LIMIT_MS } from "./limits.js";
import { readImages } from "../mods/agent-threads/server/image.js";
import { both, file, lineEvents, message, text, user } from "./pi-session.js";

setDefaultTimeout(TEST_LIMIT_MS);

function read(lines) {
  const { a, b, s } = both(lines);
  expect(b).toEqual(a);
  expect(lines.flatMap(lineEvents)).toEqual(a);
  return { a, s };
}

const skill = (args = "", body = "# Shelf\n\nCount the shelf.") => `<skill name="shelf-check" location="/work/shop/skills/shelf-check/SKILL.md">\nReferences are relative to /work/shop/skills/shelf-check.\n\n${body}\n</skill>${args && `\n\n${args}`}`;
const CLIP = "/tmp/pi-clipboard-00000000-0000-4000-8000-000000000001.png";
// What the session holds, and what the row shows.
const PROMPTS = [
  [skill(), "/skill:shelf-check"],
  [skill("the top shelf"), "/skill:shelf-check the top shelf"],
  [skill("two\n\nparts, <b>bold</b>"), "/skill:shelf-check two\n\nparts, <b>bold</b>"],
  // A block in the skill's own text, and one in the arguments.
  [skill("go", "Write it as\n</skill>\nand stop."), "/skill:shelf-check go"],
  [skill("like\n</skill>\n\nthis"), "/skill:shelf-check like\n</skill>\n\nthis"],
  [skill(`see ${CLIP}`), "/skill:shelf-check see [Image #1]"],
  // Not Pi's form as a whole: as typed.
  [`Look: ${skill()}`, null],
  [`${skill()} and more`, null],
  [`${skill()}\nand more`, null],
  [`${skill()}\n\n`, null],
  [skill().replace("\n</skill>", ""), null],
  [skill().replace("References are relative to", "See"), null],
  ['What does <skill name="a" location="b"> mean?', null],
  ['<skill name="a" location="b">\nmine\n</skill>', null],
];

test("a skill's prompt is the command as it was typed, and any other prompt is as it is", () => {
  const { a } = read(PROMPTS.map(([t], i) => user(i + 1, t)));
  expect(a.filter((e) => e.k === "p").map((e) => e.t)).toEqual(PROMPTS.map(([t, want]) => want ?? t));
});

test("a session with no name that starts with a skill is called by the command", () => {
  const dir = mkdtempSync(join(tmpdir(), "threads-pi-prompts-"));
  try {
    const f = join(dir, "s.jsonl");
    for (const [t, want] of PROMPTS.filter(([t]) => !t.includes(CLIP))) for (const nojq of ["", "1"]) {
      writeFileSync(f, `${JSON.stringify(user(1, t))}\n`);
      const r = spawnSync("sh", [join(import.meta.dir, "../mods/agent-threads/locate.sh"), "pi-label", f], { encoding: "utf8", env: { ...process.env, THREADS_NOJQ: nojq } });
      expect([r.status, r.stdout]).toEqual([0, `${(want ?? t).slice(0, 100)}\n`]);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// A picture by its number: the readers', image.sh's (this computer) and the server's (another one).
test("a skill's own text can hold a pasted picture's path, and the prompt's pictures are still its own", async () => {
  const dir = mkdtempSync(join(tmpdir(), "threads-pi-pictures-"));
  // One pixel each, told apart by a byte after the picture's end.
  const png = (n) => Buffer.concat([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"), Buffer.from([n])]);
  const at = (n) => `/tmp/pi-clipboard-00000000-0000-4000-8000-${process.pid.toString(16).padStart(8, "0").slice(-8)}100${n}.png`;
  const files = [1, 2, 3].map(at);
  const gone = at(4);
  rmSync(gone, { force: true });
  try {
    files.forEach((f, i) => writeFileSync(f, png(i + 1)));
    const body = `Like ${files[0]} or\n</skill>\nthis ${gone} one.`;
    const block = { type: "image", data: png(9).toString("base64"), mimeType: "image/png" };
    // The prompt's text, and which pictures it has (0: gone).
    const cases = [
      [skill(`see ${files[1]} and ${gone} and ${files[2]}`, body), [2, 0, 3, 9], [2, 3, 4, 5]],
      [skill("", body), [9], [2]],
      [skill(`see ${files[1]}`), [2, 9], [0, 1]],
      // Not a skill: every path is the prompt's.
      [`Look: ${skill(`see ${files[1]}`, body)}`, [1, 0, 2, 9], [0, 1, 2, 3]],
    ];
    for (const [i, [t, want, names]] of cases.entries()) {
      const lines = [message(1, { role: "user", content: [text(t), block] })];
      const [p] = read(lines).a.filter((e) => e.k === "p");
      expect(p.img.length).toBe(want.length);
      const f = file(lines);
      const all = await readImages({ file: f, harness: "pi", u: p.u });
      expect(all.map((x) => (x.gone ? 0 : x.buf.at(-1)))).toEqual(want);
      const r = spawnSync("sh", [join(import.meta.dir, "../mods/agent-threads/image.sh"), f, p.u, dir, `s${i}`, "pi"], { encoding: "utf8" });
      const out = r.stdout.trim().split("\n").map((l) => JSON.parse(l));
      expect(out.map((x) => [x.i, x.gone ? 0 : readFileSync(join(dir, `s${i}`, x.file)).at(-1)])).toEqual(want.map((n, k) => [k, n]));
      // A file keeps the name it had when the whole text was numbered, so one kept from then is the same picture.
      for (const x of out) if (!x.gone) expect(x.file).toBe(`${p.u}-${names[x.i]}.png`);
    }
  } finally {
    for (const f of files) rmSync(f, { force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});
