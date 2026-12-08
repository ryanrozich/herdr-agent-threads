// bun test: the session server only reads transcripts. No server/*.js line writes a file, makes
// or removes a folder, or renames, except in daemon.js's ownDir, writePid, writeWs (the
// WebSocket's port and token, in the lock folder) and dropOwn, which take
// every path from paths() (built from runDir(): the run folder) and name no other, and in
// follow.js's makeBox, dropBox, takeReq and answer, which write only in the box they are given.
// core/rpc.sh writes only in that box. test/readonly.test.js leaves server/ to this file, since none of it runs in
// Herdr.
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const mod = join(import.meta.dir, "../mods/agent-threads");
const ALLOWED = ["ownDir", "writePid", "writeWs", "dropOwn"];
const ALLOWED_IN = { "daemon.js": ALLOWED, "follow.js": ["makeBox", "dropBox", "takeReq", "answer"] };
const WRITES = /\b(writeFile|writeFileSync|appendFile|appendFileSync|mkdir|mkdirSync|mkdtemp|mkdtempSync|rm|rmSync|rmdir|rmdirSync|unlink|unlinkSync|rename|renameSync|copyFile|copyFileSync|symlink|symlinkSync|chmod|chmodSync|chown|chownSync|truncate|truncateSync|createWriteStream|fs\/promises|cp|cpSync)\b/;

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
    const inAllowed = (i) => fns.some(([n, a, b]) => (ALLOWED_IN[name] ?? []).includes(n) && i > a && i < b);
    lines.forEach((raw, i) => {
      const line = raw.replace(/\/\/.*$/, "").replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""');
      if (/^\s*import\b/.test(raw)) {
        if (!ALLOWED_IN[name] && WRITES.test(raw.replace(/from\s+"node:[a-z/_]+"/, "").replace(/"\.\.?\/[^"]*"/g, ""))) out.push(`${name}:${i + 1} imports a write: ${raw.trim()}`);
        return;
      }
      if (WRITES.test(line) && !inAllowed(i)) out.push(`${name}:${i + 1} ${raw.trim()}`);
    });
  }
  return out;
}

test("no server file writes outside daemon.js ownDir, writePid and dropOwn", () => {
  const dir = join(mod, "server");
  expect(existsSync(join(dir, "daemon.js"))).toBe(true);
  expect(serverWrites(dir)).toEqual([]);
});

test("ownDir, writePid and dropOwn take every path from paths(), which is built from runDir()", () => {
  const file = join(mod, "server/daemon.js");
  const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
  const fns = functions(lines);
  for (const name of ALLOWED) {
    const f = fns.find(([n]) => n === name);
    expect(f ? name : null).toBe(name);
    if (!f) continue;
    const body = lines.slice(f[1] + 1, f[2]).map((l) => l.replace(/\/\/.*$/, ""));
    // No parameter that could carry a path in (dropOwn's which names keys, not paths).
    expect(lines[f[1]]).toMatch(name === "dropOwn" ? /^function dropOwn\(which = \["sock", "pid", "lock"\]\) \{$/ : new RegExp(`^function ${name}\\(\\) \\{$`));
    expect(body[0].trim()).toBe("const p = paths();");
    for (const l of body) {
      expect(/process\.env|homedir|HOME|tmpdir|"\/|`\//.test(l) ? `${name}: ${l.trim()}` : null).toBe(null);
      // Every path a write takes is one of p's.
      if (WRITES.test(l)) expect(/\((p\.(dir|sock|lock|pid|ws))[,)]/.test(l) ? null : `${name}: ${l.trim()}`).toBe(null);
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
