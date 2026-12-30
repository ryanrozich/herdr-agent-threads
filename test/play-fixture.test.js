// The fixture player (play-fixture.js): a synthetic session (make-fixture.js) played into a file
// one turn at a time. Made-up sessions only.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apply, newSession, parseChunk } from "../mods/agent-threads/core/turns.js";
import { turnStarts } from "./fixture-lines.js";
import { TEST_LIMIT_MS } from "./limits.js";

setDefaultTimeout(TEST_LIMIT_MS);

const player = join(import.meta.dir, "play-fixture.js");
const dir = mkdtempSync(join(tmpdir(), "threads-play-test-"));
const running = new Set();
afterAll(() => {
  for (const p of running) p.kill();
  rmSync(dir, { recursive: true, force: true });
});

let n = 0;
const path = (name = `f${++n}.jsonl`) => join(dir, name);
function made(...flags) {
  const file = path();
  execFileSync("bun", [join(import.meta.dir, "make-fixture.js"), file, "00000000-0000-4000-8000-000000000047", "/tmp/threads-demo", ...flags], { stdio: "ignore" });
  return file;
}
const twelve = made("--only", "12");

// A run of the player: its markers as they come, then how it ended.
function play(...args) {
  const p = Bun.spawn(["bun", player, ...args], { stdout: "pipe", stderr: "pipe" });
  running.add(p);
  const stderr = new Response(p.stderr).text();
  const reader = p.stdout.getReader();
  let text = "";
  const marker = async () => {
    while (!text.includes("\n")) {
      const { value, done } = await reader.read();
      if (done) return null;
      text += new TextDecoder().decode(value);
    }
    const line = text.slice(0, text.indexOf("\n"));
    text = text.slice(line.length + 1);
    return line;
  };
  const end = async () => {
    const markers = [];
    for (let line = await marker(); line !== null; line = await marker()) markers.push(line);
    const status = await p.exited;
    running.delete(p);
    return { status, markers, stderr: await stderr };
  };
  return { marker, end };
}

// The file at each step of a run at this pace, each step held until it has been read.
async function steps(pace) {
  const out = path();
  const holds = Array.from({ length: 12 }, (_, i) => path(`${out.split("/").pop()}-at-${i + 1}`));
  // A hold file is named as its step, so each step is named for its hold file.
  const flags = holds.flatMap((file, i) => {
    writeFileSync(file, "");
    return ["--name", `${i + 1}=${file.split("/").pop()}`, "--hold", file];
  });
  const run = play(twelve, out, "--pace", String(pace), ...flags);
  const seen = [];
  const started = Date.now();
  for (const file of holds) {
    expect(await run.marker()).toEndWith(file.split("/").pop());
    seen.push(readFileSync(out, "utf8"));
    rmSync(file);
  }
  const ms = Date.now() - started;
  expect((await run.end()).status).toBe(0);
  seen.push(readFileSync(out, "utf8"));
  return { seen, ms };
}

test("the same fixture and pace give the same file at every step", async () => {
  const [a, b] = await Promise.all([steps(1.5), steps(1.5)]);
  expect(a.seen).toEqual(b.seen);
  // Empty at the first marker, then one turn more at each: 13 files, each the start of the next.
  expect(a.seen).toHaveLength(13);
  expect(a.seen[0]).toBe("");
  for (let i = 1; i < 13; i++) {
    expect(a.seen[i]).toStartWith(a.seen[i - 1]);
    expect(turnStarts(a.seen[i].trim().split("\n").map((l) => JSON.parse(l)))).toHaveLength(i);
  }
  expect(a.seen[12]).toBe(readFileSync(twelve, "utf8"));
  // Eleven waits of 1.5 s, one between each two pieces.
  expect(a.ms).toBeGreaterThanOrEqual(11 * 1400);
});

test("a run at pace 0 reproduces the fixture, with a marker named by each prompt", async () => {
  const out = path();
  const r = await play(twelve, out, "--pace", "0").end();
  expect(r.status).toBe(0);
  expect(readFileSync(out).equals(readFileSync(twelve))).toBe(true);
  expect(r.markers).toHaveLength(12);
  expect(r.markers[0]).toBe("step 1/12: Add alt text to the product images");
  expect(r.markers[11]).toBe("step 12/12: Why does the cart badge show 0 after refresh?");
});

test("a player with a step file waits at that step until the file is removed", async () => {
  const out = path();
  const hold = path("reply grows past the screen");
  writeFileSync(hold, "");
  const run = play(twelve, out, "--pace", "0", "--name", "3=reply grows past the screen", "--hold", hold);
  await run.marker();
  await run.marker();
  expect(await run.marker()).toBe("step 3/12: reply grows past the screen");
  const size = statSync(out).size;
  await Bun.sleep(500);
  expect(statSync(out).size).toBe(size);
  expect(turnStarts(readFileSync(out, "utf8").trim().split("\n").map((l) => JSON.parse(l)))).toHaveLength(2);
  rmSync(hold);
  expect((await run.end()).status).toBe(0);
  expect(readFileSync(out).equals(readFileSync(twelve))).toBe(true);
});

test("a session the private-content scan flags is refused and nothing is written", async () => {
  const flagged = path();
  // Put together here, so this file is not flagged itself.
  writeFileSync(flagged, `${readFileSync(twelve, "utf8")}${JSON.stringify({ type: "mode", mode: ["someone", "example.org"].join("@") })}\n`);
  const out = path();
  const r = await play(flagged, out, "--pace", "0").end();
  expect(r.status).toBe(1);
  expect(r.stderr).toContain("refused by the private-content scan (test/scan-private.sh)");
  expect(r.markers).toEqual([]);
  expect(existsSync(out)).toBe(false);
});

test("a hold that names no step, or has no file, and a target with something in it are errors", async () => {
  const out = path();
  const typo = path("no such step");
  writeFileSync(typo, "");
  for (const [args, why] of [
    [["--hold", typo], "no step is named"],
    [["--name", "2=gone", "--hold", path("gone")], "there is no such file"],
    [["--name", "13=past the end"], "with N from 1 to 12"],
  ]) {
    const r = await play(twelve, out, ...args).end();
    expect([r.status, r.stderr]).toEqual([1, expect.stringContaining(why)]);
    expect(existsSync(out)).toBe(false);
  }
  writeFileSync(out, "kept\n");
  const r = await play(twelve, out).end();
  expect([r.status, r.stderr]).toEqual([1, expect.stringContaining("is not empty")]);
  expect(readFileSync(out, "utf8")).toBe("kept\n");
});

test("a piece is one turn of the Chat, as the mod's own reader counts them", () => {
  const extractor = join(import.meta.dir, "../mods/agent-threads/core/extract.sh");
  for (const flags of [[], ["--clear", "--usage", "--skill"], ["--peer", "--notify", "--agents"], ["--commands", "--subagents", "--latest"], ["--blocks", "--images", "--quotes"]]) {
    const file = made(...flags);
    const session = newSession("s", file);
    const out = execFileSync("sh", [extractor, file, "0", String(1 << 26)], { encoding: "utf8", maxBuffer: 1 << 28 });
    for (const e of parseChunk(out).events) apply(session, e);
    const lines = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect([flags, turnStarts(lines).length]).toEqual([flags, session.turns.length]);
  }
});
