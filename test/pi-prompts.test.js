// bun test: a Pi skill shows as it was typed (core/extract-pi.jq as_typed). Made-up sessions, in the
// shape Pi 1.12.0 writes.
import { test, expect, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEST_LIMIT_MS } from "./limits.js";
import { both, lineEvents, user } from "./pi-session.js";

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
