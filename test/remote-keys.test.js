// bun test: sessions on another machine, part 0. The pure helpers in remote.js (the address
// split, the keys, the scripts' hash, the hello answer), and the render harness's stand-in for
// a machine: exec and readTextFile given { on }.
import { test, expect, describe } from "bun:test";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { setup, fakeMachine, H } from "./render-harness.js";
import { splitAddress, fileKey, sessionKeyOn, coreHash, hasher, hashOrder, sharedRun, REMOTE_FILES, parseHello } from "../mods/agent-threads/remote.js";
import { parsePins } from "../mods/agent-threads/pins.js";

setup();
const herdr = await import("herdr");

describe("splitAddress", () => {
  test("a remote terminal's address gives its machine and its terminal", () => {
    expect(splitAddress("m1/t4")).toEqual({ on: "m1", term: "t4" });
    expect(splitAddress("peer.test/t7")).toEqual({ on: "peer.test", term: "t7" });
  });
  test("it splits at the last slash, so a machine name with a slash stays whole", () => {
    expect(splitAddress("lab/box.local/t12")).toEqual({ on: "lab/box.local", term: "t12" });
  });
  test("a local address, or one with nothing on a side of the slash, has no machine", () => {
    expect(splitAddress("t4")).toEqual({ on: null, term: "t4" });
    expect(splitAddress("/t4")).toEqual({ on: null, term: "/t4" });
    expect(splitAddress("m1/")).toEqual({ on: null, term: "m1/" });
    expect(splitAddress("")).toEqual({ on: null, term: "" });
    expect(splitAddress(null)).toEqual({ on: null, term: "" });
    expect(splitAddress(undefined)).toEqual({ on: null, term: "" });
  });
});

describe("fileKey", () => {
  const path = "/home/a/.claude/projects/-w/00000000-0000-4000-8000-000000000009.jsonl";
  test("a local file's key is its path, as before", () => {
    expect(fileKey(null, path)).toBe(path);
    expect(fileKey(undefined, path)).toBe(path);
    expect(fileKey(null, "/db/opencode.db#ses_1")).toBe("/db/opencode.db#ses_1");
  });
  test("a remote file's key names its machine, so the same path on two machines gives two keys", () => {
    expect(fileKey("m1", path)).toBe(`m1:${path}`);
    expect(fileKey("m2", path)).toBe(`m2:${path}`);
    expect(fileKey("m1", path)).not.toBe(fileKey("m2", path));
  });
  test("no remote key equals a local one", () => {
    // A local key starts with "/" (a path) or is an OpenCode "<db>#<id>" whose db is a path.
    for (const on of ["m1", "peer.test", "a/b"]) {
      for (const f of [path, "/db/opencode.db#ses_1"]) {
        const k = fileKey(on, f);
        expect(typeof k === "string" && !k.startsWith("/") && k !== f).toBe(true);
      }
    }
  });
});

describe("sessionKeyOn", () => {
  test("a local session's pins key is unchanged", () => {
    expect(sessionKeyOn(null, "claude", "00000000-0000-4000-8000-000000000009")).toBe("claude:00000000-0000-4000-8000-000000000009");
    expect(sessionKeyOn(undefined, "codex", "x1")).toBe("codex:x1");
  });
  test("a remote session's pins key names its machine", () => {
    expect(sessionKeyOn("m1", "claude", "s1")).toBe("m1|claude:s1");
    expect(sessionKeyOn("m2", "claude", "s1")).toBe("m2|claude:s1");
  });
  test("a pins file with a remote key and a local one loads both", () => {
    const pin = { id: "1794000000|abc|1", n: 1, text: "p", at: 1 };
    const { store, error } = parsePins(JSON.stringify({ version: 1, sessions: { "claude:s1": { at: 1, pins: [pin] }, "m1|claude:s1": { at: 1, pins: [pin] } } }));
    expect(error).toBe(null);
    expect(Object.keys(store.sessions).sort()).toEqual(["claude:s1", "m1|claude:s1"]);
  });
});

test("a run is shared while it is under way, and one that never ends does not hold up the next", async () => {
  let t = 0;
  let runs = 0;
  const share = sharedRun(10000, () => t);
  const lost = () => { runs++; return new Promise(() => {}); };
  const good = async () => { runs++; return "ok"; };
  const first = share(lost);
  t = 9999;
  expect([share(good) === first, runs]).toEqual([true, 1]);
  t = 10000;
  expect([await share(good), runs]).toEqual(["ok", 2]);
  // Ended, well or not: the next to ask starts its own.
  await expect(share(async () => { runs++; throw new Error("no"); })).rejects.toThrow("no");
  expect([await share(good), runs]).toEqual(["ok", 4]);
  // Those who waited for the first run have the answer of the one that took its place.
  expect(await first).toBe("ok");
});

test("a run that ended with its pane is made again for those who wait, once another pane's timer says so", async () => {
  const share = sharedRun(10000, () => 0);
  let runs = 0;
  const outs = [];
  const start = () => { runs++; return new Promise((yes, no) => { outs.push({ yes, no }); }); };
  share.again();
  expect(runs).toBe(0);
  const waits = [share(start), share(start)];
  share.left = true;
  share.again();
  expect([runs, share.left]).toEqual([2, false]);
  // The first was not dead after all: it failing is no answer while the second is out.
  outs[0].no(new Error("no"));
  await Promise.resolve();
  expect(share(start)).toBe(waits[0]);
  outs[1].yes("ok");
  expect([await Promise.all(waits), runs]).toEqual([["ok", "ok"], 2]);
  // Its answer coming late changes nothing for the next.
  const next = share(start);
  outs[2].no(new Error("later"));
  await expect(next).rejects.toThrow("later");
});

describe("coreHash", () => {
  // The pane hashes each script as its read brings it, with a break between two (main.js
  // readCore), so a file at a time has to give what all of them at once do.
  test("the mod's scripts hashed one at a time give the same value as all at once", () => {
    const texts = REMOTE_FILES.map((n) => [n, readFileSync(join(import.meta.dir, "../mods/agent-threads", n), "utf8")]);
    const h = hasher();
    for (const [n, t] of [...texts].sort((x, y) => hashOrder(x[0], y[0]))) { h.add(n); h.add(t); }
    expect(h.hex()).toBe(coreHash(texts));
  });
  test("it is the 64-bit FNV-1a of each name and text, sorted by name, each ended with a NUL", () => {
    // Worked out apart from the mod: FNV-1a 64 over "a\0" "1\0" "b\0" "2\0".
    expect(coreHash([["b", "2"], ["a", "1"]])).toBe("ba7ba27f8aa4322d");
    expect(coreHash([["locate.sh", "echo hi\n"]])).toBe("877a5df5c25c199a");
    expect(coreHash([])).toBe("cbf29ce484222325");
  });
  test("a list and an object of the same scripts, in any order, give one hash", () => {
    const h = coreHash([["a", "1"], ["b", "2"]]);
    expect(coreHash({ b: "2", a: "1" })).toBe(h);
    expect(coreHash([["b", "2"], ["a", "1"]])).toBe(h);
  });
  test("a changed byte, or a byte moved from a name to its text, changes it", () => {
    const h = coreHash([["ab", "c"]]);
    expect(coreHash([["a", "bc"]])).not.toBe(h);
    expect(coreHash([["ab", "d"]])).not.toBe(h);
    expect(coreHash([["ab", "c"], ["x", ""]])).not.toBe(h);
  });
  test("it is 16 hex digits, and reads text past ASCII as UTF-8", () => {
    const h = coreHash([["n", "é"]]);
    expect(/^[0-9a-f]{16}$/.test(String(h))).toBe(true);
    expect(h).not.toBe(coreHash([["n", "e"]]));
  });
  // Herdr's runtime has no TextEncoder (bun does), so the mod must not need one, nor BigInt.
  // The same FNV-1a 64 worked out here with both, for the hash the mod must still give.
  const ref = (pairs) => {
    const enc = new TextEncoder();
    let h = 0xcbf29ce484222325n;
    for (const [n, t] of [...pairs].sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0))) {
      for (const part of [n, t]) {
        for (const b of enc.encode(part)) h = ((h ^ BigInt(b)) * 0x100000001b3n) & 0xffffffffffffffffn;
        h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
      }
    }
    return h.toString(16).padStart(16, "0");
  };
  const texts = [
    [["a", "1"], ["b", "2"]],
    [["n", "é ü ß"], ["m", "日本語"]],
    [["emoji", "a 🙂 b 👩‍💻"]],
    [["lone", "x\ud800y\udc00z"]],
    [["long", "#!/bin/sh\n".repeat(5000) + "ok"]],
    [["ctl", "\u0000\u0001\u007f\u0080\u07ff\u0800\uffff"]],
  ];
  test("with no TextEncoder in the runtime, it gives the same hash as with one", () => {
    const want = texts.map(ref);
    const was = globalThis.TextEncoder;
    let got;
    try {
      delete globalThis.TextEncoder;
      got = texts.map((t) => { try { return coreHash(t); } catch { return null; } });
    } finally {
      globalThis.TextEncoder = was;
    }
    expect(got).toEqual(want);
  });
  test("the mod's file names neither TextEncoder nor BigInt", () => {
    const src = readFileSync(new URL("../mods/agent-threads/remote.js", import.meta.url), "utf8").replace(/\/\/.*$/gm, "");
    expect(/TextEncoder|BigInt|\b0x[0-9a-f]+n\b/i.test(src)).toBe(false);
  });
});

describe("parseHello", () => {
  const hello = { home: "/home/u", os: "Linux", hash_ok: true, missing: ["lsof"], have: ["jq", "perl"] };
  test("the machine's answer gives its home, its tools and whether its scripts are in place", () => {
    expect(parseHello(JSON.stringify(hello))).toEqual({ home: "/home/u", os: "Linux", hashOk: true, missing: ["lsof"], have: ["jq", "perl"], ok: true });
  });
  test("a machine without jq cannot be read", () => {
    expect(parseHello(JSON.stringify({ ...hello, missing: ["jq", "lsof"], have: [] }))?.ok).toBe(false);
  });
  test("a home with a slash at its end loses it, and / stays /", () => {
    expect(parseHello(JSON.stringify({ ...hello, home: "/home/u/" }))?.home).toBe("/home/u");
    expect(parseHello(JSON.stringify({ ...hello, home: "/" }))?.home).toBe("/");
  });
  test("hash_ok is true only when it says true", () => {
    expect(parseHello(JSON.stringify({ ...hello, hash_ok: "yes" }))?.hashOk).toBe(false);
    expect(parseHello(JSON.stringify({ home: "/h" }))).toEqual({ home: "/h", os: "", hashOk: false, missing: [], have: [], ok: true });
  });
  test("names that are not tool names are left out", () => {
    expect(parseHello(JSON.stringify({ ...hello, missing: ["jq", 3, "a b", "$(x)", "sqlite3"] }))?.missing).toEqual(["jq", "sqlite3"]);
  });
  test("anything else is not a hello answer", () => {
    for (const out of ["", "hc exec: failed", "[]", "null", "3", JSON.stringify({ home: "home/u" }), JSON.stringify({ home: 3 }), JSON.stringify({ os: "Linux" }), undefined, null]) {
      expect(parseHello(out)).toBe(null);
    }
  });
});

describe("the harness's machines", () => {
  test("an exec given { on } runs on that machine's home and is logged with its machine", async () => {
    const m = fakeMachine("m1");
    const r = await herdr.exec("sh", ["-c", 'printf "%s|" "$HOME"; pwd -P'], { on: "m1" });
    const real = execFileSync("sh", ["-c", "pwd -P"], { cwd: m.root, encoding: "utf8" }).trim();
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe(`${m.root}|${real}`);
    expect(H.log).toEqual([["exec-on", "m1", "sh", "-c", 'printf "%s|" "$HOME"; pwd -P']]);
  });
  test("an exec given a working folder runs there", async () => {
    const m = fakeMachine("m1");
    mkdirSync(join(m.root, "w"));
    const r = await herdr.exec("sh", ["-c", "basename \"$(pwd)\""], { on: "m1", cwd: join(m.root, "w") });
    expect(r.stdout.trim()).toBe("w");
  });
  test("a machine with its own PATH runs with it, so a tool missing there is missing", async () => {
    const bin = join(fakeMachine("tmp").root, "bin");
    mkdirSync(bin);
    symlinkSync(execFileSync("sh", ["-c", "command -v sh"], { encoding: "utf8" }).trim(), join(bin, "sh"));
    fakeMachine("bare", { path: bin });
    const r = await herdr.exec("sh", ["-c", "command -v jq || echo none"], { on: "bare" });
    expect(r.stdout.trim()).toBe("none");
  });
  test("an exec on a machine that is not there fails, and is still logged", async () => {
    await expect(herdr.exec("sh", ["-c", "true"], { on: "m9" })).rejects.toThrow(/m9 is not connected/);
    expect(H.log).toEqual([["exec-on", "m9", "sh", "-c", "true"]]);
  });
  test("an exec with no machine runs here and logs nothing", async () => {
    const r = await herdr.exec("sh", ["-c", 'printf %s "$HOME"'], {});
    expect(r.stdout).toBe(process.env.HOME ?? "");
    expect(H.log).toEqual([]);
  });
  test("readTextFile given { on } reads that machine's files, not this one's", async () => {
    const m = fakeMachine("m1");
    const f = join(m.root, "s.json");
    writeFileSync(f, "on disk");
    H.recordFiles = { [f]: "here", "/x": "local" };
    H.remoteFiles = { m1: { "/x": "given" } };
    expect(await herdr.readTextFile(f, { on: "m1" })).toBe("on disk");
    expect(await herdr.readTextFile("/x", { on: "m1" })).toBe("given");
    expect(await herdr.readTextFile(join(m.root, "none"), { on: "m1" })).toBe(null);
    expect(await herdr.readTextFile("/etc/hostname", { on: "m1" })).toBe(null);
    expect(await herdr.readTextFile("/x")).toBe("local");
    expect(await herdr.readTextFile(f)).toBe("here");
  });
  test("readTextFile on a machine that is not there fails", async () => {
    await expect(herdr.readTextFile("/x", { on: "m9" })).rejects.toThrow(/m9 is not connected/);
  });
  test("a file given for a machine that is not there fails too, as an exec there does", async () => {
    H.remoteFiles = { m9: { "/x": "given" } };
    await expect(herdr.readTextFile("/x", { on: "m9" })).rejects.toThrow(/m9 is not connected/);
  });
  test("hc get on a remote terminal answers from hcBy", async () => {
    H.hcBy = { "m1/t4": JSON.stringify({ foreground: { name: "claude", pid: 7 } }) };
    const r = await herdr.hc(["get", "m1/t4", "--json"]);
    expect(JSON.parse(r.stdout).foreground.pid).toBe(7);
  });
});
