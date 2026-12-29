// The private-name scan (test/scan-private.sh) and the login it runs under. A copy of the
// script scans a small git repository of its own, with stand-ins first in the PATH: id reports
// a made-up login, and tesseract "reads" a PNG by printing the file's bytes.
import { test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

setDefaultTimeout(TEST_LIMIT_MS);

const SCAN = join(import.meta.dir, "scan-private.sh");
const SERVICE = ["catalyst", "node", "root", "runner", "ubuntu"];
const PERSON = "quillfeather";

function scan(login, files) {
  const dir = mkdtempSync(join(tmpdir(), "threads-scan-"));
  try {
    const repo = join(dir, "repo");
    const bin = join(dir, "bin");
    for (const d of [join(repo, "test"), bin]) mkdirSync(d, { recursive: true });
    copyFileSync(SCAN, join(repo, "test", "scan-private.sh"));
    for (const [name, text] of Object.entries(files)) writeFileSync(join(repo, name), text);
    for (const [name, body] of [["id", `echo '${login}'`], ["tesseract", 'cat "$1"']]) {
      writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
      chmodSync(join(bin, name), 0o755);
    }
    expect(spawnSync("git", ["init", "-q", repo]).status).toBe(0);
    const r = spawnSync("sh", [join(repo, "test", "scan-private.sh")], {
      encoding: "utf8",
      env: { ...process.env, HOME: dir, PATH: `${bin}:${process.env.PATH}` },
    });
    return { status: r.status, lines: r.stdout.split("\n").filter(Boolean) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const skipped = (login) => `login name rule skipped: "${login}" is a service login, not a person's name`;

for (const login of SERVICE) {
  test(`the scan passes under the service login ${login} and says it skipped the name rule`, () => {
    const r = scan(login, { "README.md": `made with ${login}\n`, "shot.png": `made with ${login}\n` });
    expect(r.lines).toEqual([skipped(login), "scan: clean"]);
    expect(r.status).toBe(0);
  });
}

test("a person's login name in the text is reported with its file and line", () => {
  const r = scan(PERSON, { "notes.md": `first\nwritten by ${PERSON}\n` });
  expect(r.lines).toEqual([`name: notes.md:2:written by ${PERSON}`]);
  expect(r.status).toBe(1);
});

test("a person's login name in a PNG is reported", () => {
  const r = scan(PERSON, { "shot.png": `written by ${PERSON}\n` });
  expect(r.lines).toContain("png: shot.png names a private path, user or email");
  expect(r.status).toBe(1);
});

test("a service login still has its PNGs checked for the other private strings", () => {
  const r = scan("catalyst", { "shot.png": `${["", "Users", "someone"].join("/")}\n` });
  expect(r.lines).toEqual(["png: shot.png names a private path, user or email", skipped("catalyst")]);
  expect(r.status).toBe(1);
});
