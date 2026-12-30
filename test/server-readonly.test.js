// bun test: the session server only reads transcripts. No server/*.js line writes a file, makes
// or removes a folder, or renames, except in daemon.js's ownDir, writePid, writeWs (the
// WebSocket's port and token, in the lock folder), dropOwn, takeOver and dropOld, which take
// every path from paths() (built from runDir(): the run folder) and name no other, and in
// searchindex.js's ownFolder, dropFiles and touch, which write only the search index's own
// folder and files in it named as an index is, and follow.js's makeBox, dropBox, takeReq and
// answer, which write only in the box they are given, and pins.js's writePins, which writes only
// the mod's pins.json, and its makeLock, dropLock and clearLock, the lock beside it. core/rpc.sh writes only in that box.
// test/readonly.test.js leaves server/ to this file, since none of it runs in
// Herdr.
import { expect, test, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

setDefaultTimeout(TEST_LIMIT_MS);

const mod = join(import.meta.dir, "../mods/agent-threads");
const ALLOWED = ["ownDir", "writePid", "writeWs", "dropOwn", "takeOver", "dropOld"];
const WRITERS = { "daemon.js": ALLOWED, "searchindex.js": ["ownFolder", "dropFiles", "touch"], "follow.js": ["makeBox", "dropBox", "takeReq", "answer"], "pins.js": ["writePins", "makeLock", "dropLock", "clearLock"] };
const WRITES = /\b(writeFile|writeFileSync|appendFile|appendFileSync|mkdir|mkdirSync|mkdtemp|mkdtempSync|rm|rmSync|rmdir|rmdirSync|unlink|unlinkSync|rename|renameSync|copyFile|copyFileSync|symlink|symlinkSync|chmod|chmodSync|chown|chownSync|truncate|truncateSync|utimes|utimesSync|createWriteStream|fs\/promises|cp|cpSync)\b/;

// [name, first line, last line] of every top-level function in a file.
function functions(lines) {
  const out = [];
  lines.forEach((l, i) => {
    const m = /^(?:export )?(?:async )?function (\w+)\(/.exec(l);
    if (!m) return;
    const end = lines.findIndex((x, j) => j > i && x === "}");
    out.push([m[1], i, end]);
  });
  return out;
}

// Every write outside the allowed functions, as "file:line text".
function serverWrites(dir) {
  const out = [];
  const files = existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith(".js")) : [];
  for (const name of files) {
    const lines = readFileSync(join(dir, name), "utf8").split("\n");
    const fns = functions(lines);
    const inAllowed = (i) => fns.some(([n, a, b]) => (WRITERS[name] ?? []).includes(n) && i > a && i < b);
    lines.forEach((raw, i) => {
      const line = raw.replace(/\/\/.*$/, "").replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""');
      if (/^\s*import\b/.test(raw)) {
        if (!WRITERS[name] && WRITES.test(raw.replace(/from\s+"node:[a-z/_]+"/, "").replace(/"\.\.?\/[^"]*"/g, ""))) out.push(`${name}:${i + 1} imports a write: ${raw.trim()}`);
        return;
      }
      if (WRITES.test(line) && !inAllowed(i)) out.push(`${name}:${i + 1} ${raw.trim()}`);
    });
  }
  return out;
}

test("no server file writes outside daemon.js ownDir, writePid, dropOwn, takeOver and dropOld, and searchindex.js ownFolder, dropFiles and touch", () => {
  const dir = join(mod, "server");
  expect(existsSync(join(dir, "daemon.js"))).toBe(true);
  expect(serverWrites(dir)).toEqual([]);
});

test("ownDir, writePid, dropOwn, takeOver and dropOld take every path from paths(), which is built from runDir()", () => {
  const file = join(mod, "server/daemon.js");
  const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
  const fns = functions(lines);
  for (const name of ALLOWED) {
    const f = fns.find(([n]) => n === name);
    expect(f ? name : null).toBe(name);
    if (!f) continue;
    const body = lines.slice(f[1] + 1, f[2]).map((l) => l.replace(/\/\/.*$/, ""));
    // No parameter that could carry a path in (dropOwn's which names keys, not paths; takeOver's
    // was is an inode and a time).
    expect(lines[f[1]]).toMatch(name === "dropOwn" ? /^function dropOwn\(which = \["sock", "pid", "lock"\]\) \{$/ : new RegExp(`^function ${name}\\(${name === "takeOver" ? "was" : ""}\\) \\{$`));
    expect(body[0].trim()).toBe("const p = paths();");
    for (const l of body) {
      expect(/process\.env|homedir|HOME|tmpdir|"\/|`\//.test(l) ? `${name}: ${l.trim()}` : null).toBe(null);
      // Every path a write takes is one of p's.
      const calls = [...l.matchAll(new RegExp(`${WRITES.source}\\(`, "g"))].length;
      const good = [...l.matchAll(/\b(?:renameSync\((?:p\.lock, p\.old|p\.old, p\.lock)\)|(?:mkdirSync|chmodSync|writeFileSync|unlinkSync|rmdirSync)\(p\.(?:dir|sock|lock|pid|ws|oldWs|oldPid|old)[,)])/g)].length;
      expect(calls === good ? null : `${name}: ${l.trim()}`).toBe(null);
    }
  }
  const paths = fns.find(([n]) => n === "paths");
  expect(paths ? lines.slice(paths[1], paths[2]).join("\n") : "").toContain("runDir(opts)");
});

test("the check catches a write anywhere else in the server", () => {
  const dir = join(mod, "server");
  expect(existsSync(join(dir, "index.js"))).toBe(true);
  const copy = mkdtempSync(join(tmpdir(), "threads-srv-ro-"));
  const put = (name, extra = "") => writeFileSync(join(copy, name), `${readFileSync(join(dir, name), "utf8")}${extra}`);
  for (const n of readdirSync(dir).filter((x) => x.endsWith(".js"))) put(n);
  expect(serverWrites(copy)).toEqual([]);
  put("index.js", '\nwriteFileSync(join(dir, "x"), "y");\n');
  expect(serverWrites(copy).some((x) => x.startsWith("index.js:"))).toBe(true);
  put("index.js");
  put("watch.js", "\nawait rm(dir, { recursive: true });\n");
  expect(serverWrites(copy).some((x) => x.startsWith("watch.js:"))).toBe(true);
  put("watch.js");
  // In daemon.js, outside the three functions.
  put("daemon.js", '\nunlinkSync("/tmp/x");\n');
  expect(serverWrites(copy).some((x) => x.startsWith("daemon.js:"))).toBe(true);
  put("daemon.js");
  // In searchindex.js, outside its three.
  put("searchindex.js", '\nutimesSync("/tmp/x", 0, 0);\n');
  expect(serverWrites(copy).some((x) => x.startsWith("searchindex.js:"))).toBe(true);
});

test("the search index writes only its own folder: files named as an index is, and one database in it", () => {
  const dir = join(mod, "server");
  const lines = existsSync(join(dir, "searchindex.js")) ? readFileSync(join(dir, "searchindex.js"), "utf8").split("\n") : [];
  const fns = functions(lines);
  for (const name of WRITERS["searchindex.js"]) {
    const f = fns.find(([n]) => n === name);
    expect(f ? name : null).toBe(name);
    if (!f) continue;
    const body = lines.slice(f[1] + 1, f[2]).map((l) => l.replace(/\/\/.*$/, ""));
    // A file is touched or removed only under a name that is an index's.
    if (name !== "ownFolder") expect(body[0].trim()).toBe("if (!NAME.test(name)) return;");
    for (const l of body) {
      expect(/process\.env|homedir|HOME|tmpdir|"\/|`\//.test(l) ? `${name}: ${l.trim()}` : null).toBe(null);
      // Every path a write takes is the folder, or a name in it.
      const calls = [...l.matchAll(new RegExp(`${WRITES.source}\\(`, "g"))].length;
      const good = [...l.matchAll(/\b(?:mkdirSync|chmodSync|unlinkSync|utimesSync)\((?:dir\b|join\(dir, (?:name|`\$\{name\}\$\{tail\}`)\))/g)].length;
      expect(calls === good ? null : `${name}: ${l.trim()}`).toBe(null);
    }
  }
  expect(lines.some((l) => /^const NAME = \/\^\(\[0-9a-f\]\{32\}\)\\\.v\(\\d\+\)\\\.sqlite/.test(l))).toBe(true);
  // A database is opened in two places in the whole server: in memory (the probe), and the index's file.
  const opens = [];
  for (const n of readdirSync(dir).filter((x) => x.endsWith(".js")))
    for (const l of readFileSync(join(dir, n), "utf8").split("\n")) for (const m of l.replace(/^\s*\/\/.*$/, "").matchAll(/new (?:Db|DatabaseSync)\(([^;]*?)\);/g)) opens.push(`${n}: ${m[1]}`);
  expect(opens.sort()).toEqual(['searchindex.js: ":memory:"', "searchindex.js: join(dir, name)"]);
  // The folder is the one the daemon names: the user's cache folder, never beside a transcript.
  expect(readFileSync(join(dir, "daemon.js"), "utf8")).toContain("{ dir: cacheDir(), ");
});

test("writePins writes only pins.json: beside it under a name of its own, then in its place", () => {
  const lines = readFileSync(join(mod, "server/pins.js"), "utf8").split("\n");
  const [, from, to] = functions(lines).find(([n]) => n === "writePins");
  const body = lines.slice(from + 1, to).map((l) => l.replace(/\/\/.*$/, "").trim());
  expect(body.slice(0, 2)).toEqual(["let file = pinsFile(appHome);", "try { file = realpathSync(file); } catch { /* no file yet */ }"]);
  expect(body).toContain("const temp = `${file}.${process.pid}.tmp`;");
  const writes = body.flatMap((l) => [...l.matchAll(new RegExp(`${WRITES.source}\\((.*?)[,)]`, "g"))].map((m) => `${m[1]} ${m.at(-1)}`));
  expect(writes).toEqual(["writeFileSync temp", "chmodSync temp", "unlinkSync temp", "renameSync temp", "unlinkSync temp"]);
  expect(body.filter((l) => /^(let |const )?(file|temp) = /.test(l)).length).toBe(2);
  expect(lines).toContain('export const pinsFile = (appHome) => join(appHome, "data/agent-threads/pins.json");');
});

test("the lock's functions write only the folder pins.lock beside pins.json, and one it is moved to", () => {
  const lines = readFileSync(join(mod, "server/pins.js"), "utf8").split("\n");
  const fns = functions(lines);
  const writes = (name) => {
    const [, from, to] = fns.find(([n]) => n === name);
    const body = lines.slice(from + 1, to).map((l) => l.replace(/\/\/.*$/, "").trim());
    expect(body[0]).toBe("const dir = lockDir(appHome);");
    return body.flatMap((l) => [...l.matchAll(new RegExp(`${WRITES.source}\\(((?:join|dirname)\\([^)]*\\)|[^,)]*)`, "g"))].map((m) => `${m[1]} ${m.at(-1)}`));
  };
  expect(writes("makeLock")).toEqual(["mkdirSync dirname(dir)", "mkdirSync dir", "writeFileSync join(dir, token)"]);
  expect(writes("dropLock")).toEqual(["unlinkSync join(dir, token)", "rmdirSync dir"]);
  expect(writes("clearLock")).toEqual(["renameSync dir", "rmSync mine"]);
  expect(lines).toContain('const lockDir = (appHome) => join(dirname(pinsFile(appHome)), "pins.lock");');
  expect(lines).toContain("  const mine = `${dir}.${token}`;");
});

test("core/rpc.sh writes only in the follow box and runs only node", () => {
  const file = join(mod, "core/rpc.sh");
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  expect(text.startsWith("#!/bin/sh\n")).toBe(true);
  expect(text).toContain('box="${HOME%/}/.cache/agent-threads/run/follow-$h"');
  for (const raw of text.split("\n")) {
    const line = raw.replace(/^\s*#.*$/, "");
    for (const m of line.matchAll(/(?<![0-9&])>>?\s*("?[^\s;|&)]+"?)/g)) {
      const to = m[1].replace(/"/g, "");
      expect(["/dev/null", "&2", "&1"].includes(to) || /^\$box\/(q|r)\.\$n$|^\$box\/in$/.test(to) ? "ok" : to).toBe("ok");
    }
    expect(/\b(mv|cp|touch|tee|truncate|mkdir)\b/.test(line)).toBe(false);
    // rm and mkfifo name only this request's two files in the box.
    for (const m of line.matchAll(/\b(?:rm -f|mkfifo)((?: "[^"]*")+)/g)) for (const a of m[1].trim().split(" ")) expect(a).toMatch(/^"\$box\/[qr]\.\$n"$/);
    expect((line.match(/\b(rm|mkfifo)\b/g) ?? []).length).toBe((line.match(/\b(?:rm -f|mkfifo) "\$box\//g) ?? []).length);
  }
  expect(text).toContain('exec "$node" "$here/../server/rpc.js" "$@"');
});
