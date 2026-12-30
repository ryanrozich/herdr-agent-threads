// Plays a synthetic session (make-fixture.js, make-hero.js) into a file one turn at a time, so a
// growing chat is pictured the same way twice. The pieces are the session file's own bytes.
// Usage: bun test/play-fixture.js <session.jsonl> <target.jsonl> [flags]
//   --pace S        seconds to wait between pieces (default 1.5)
//   --name N=NAME   name step N (from 1); a step's name is else the first line of its prompt
//   --hold FILE     at the step named as FILE is (its last path part), append nothing until FILE
//                   is removed; FILE must exist at the start. May be given more than once
// The target must be empty or not there yet. Before each piece, the player prints its marker,
// "step N/TOTAL: NAME". A session that test/scan-private.sh flags is refused: nothing is written.
import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { turnStarts } from "./fixture-lines.js";

function fail(why) {
  console.error(`play-fixture: ${why}`);
  process.exit(1);
}

const args = process.argv.slice(2);
const flags = (name) => {
  const values = [];
  for (let i = args.indexOf(name); i >= 0; i = args.indexOf(name)) {
    const [, value] = args.splice(i, 2);
    if (value === undefined) fail(`${name} needs a value`);
    values.push(value);
  }
  return values;
};
const pace = Number(flags("--pace").at(-1) ?? 1.5);
const names = flags("--name");
const holds = flags("--hold");
const [session, target] = args;
if (args.length !== 2 || args.some((a) => a.startsWith("--"))) fail("usage: bun test/play-fixture.js <session.jsonl> <target.jsonl> [--pace S] [--name N=NAME] [--hold FILE]");
if (!(pace >= 0 && pace < Infinity)) fail("--pace takes a number of seconds, 0 or more");

// The scan reads only its own repository, so it and the session go into one made for this.
// What is scanned is the bytes read here, which are the bytes played.
function scan(bytes) {
  // git grep passes over a file with a NUL byte, so the scan could not read it.
  if (bytes.includes(0)) return "the file is binary";
  const repo = mkdtempSync(join(tmpdir(), "threads-play-"));
  try {
    mkdirSync(join(repo, "test"));
    copyFileSync(join(import.meta.dir, "scan-private.sh"), join(repo, "test", "scan-private.sh"));
    writeFileSync(join(repo, "session.jsonl"), bytes);
    // A hook's GIT_DIR and the like would point git at another repository.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
    const run = (cmd, argv) => spawnSync(cmd, argv, { cwd: repo, env, encoding: "utf8" });
    // Added by force: a person's own ignore rules must not hide the session from the scan.
    for (const argv of [["init", "-q"], ["add", "-f", "session.jsonl"]]) {
      if (run("git", argv).status !== 0) return `git ${argv[0]} failed`;
    }
    const r = run("sh", [join("test", "scan-private.sh")]);
    return r.status === 0 ? null : `${r.stdout}${r.stderr}`.trim();
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}

const bytes = readFileSync(session);
const found = scan(bytes);
if (found !== null) fail(`${session} is refused by the private-content scan (test/scan-private.sh):\n${found}`);

// Each line with its newline, as offsets, so the pieces join back into the file.
const offsets = [];
const lines = [];
for (let from = 0; from < bytes.length; ) {
  const newline = bytes.indexOf(10, from);
  const to = newline < 0 ? bytes.length : newline + 1;
  const text = bytes.toString("utf8", from, to).trim();
  offsets.push(from);
  try {
    lines.push(text ? JSON.parse(text) : null);
  } catch {
    fail(`${session}: line ${lines.length + 1} is not JSON`);
  }
  from = to;
}

const turns = turnStarts(lines);
if (!turns.length) fail(`${session} holds no turn`);
const steps = turns.map((t, i) => ({
  name: t.text.trim().split("\n")[0].trim(),
  // What comes before the first prompt goes with the first piece.
  piece: bytes.subarray(i ? offsets[t.at] : 0, i + 1 < turns.length ? offsets[turns[i + 1].at] : bytes.length),
}));
for (const given of names) {
  const [, n, name] = /^(\d+)=(.+)$/.exec(given) ?? [];
  if (!steps[n - 1]) fail(`--name ${given}: expected N=NAME, with N from 1 to ${steps.length}`);
  steps[n - 1].name = name;
}
for (const file of holds) {
  if (!steps.some((s) => s.name === basename(file))) fail(`--hold ${file}: no step is named "${basename(file)}"`);
  if (!existsSync(file)) fail(`--hold ${file}: there is no such file`);
}
if (existsSync(target) && statSync(target).size > 0) fail(`${target} is not empty`);

writeFileSync(target, "");
for (const [i, step] of steps.entries()) {
  if (i) await Bun.sleep(pace * 1000);
  console.log(`step ${i + 1}/${steps.length}: ${step.name}`);
  const held = holds.filter((file) => basename(file) === step.name);
  while (held.some((file) => existsSync(file))) await Bun.sleep(50);
  appendFileSync(target, step.piece);
}
