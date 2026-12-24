// bun test: sessions on another machine, part 0. The pure helpers in remote.js (the address
// split, the keys, the scripts' hash, the hello answer).
import { test, expect, describe } from "bun:test";
import { readFileSync } from "node:fs";
import { setup } from "./render-harness.js";
import { splitAddress, fileKey, coreHash, parseHello } from "../mods/agent-threads/remote.js";
import { parsePins } from "../mods/agent-threads/pins.js";

setup();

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
  test("a pins file with a remote key and a local one loads both", () => {
    const pin = { id: "1794000000|abc|1", n: 1, text: "p", at: 1 };
    const { store, error } = parsePins(JSON.stringify({ version: 1, sessions: { "claude:s1": { at: 1, pins: [pin] }, "m1|claude:s1": { at: 1, pins: [pin] } } }));
    expect(error).toBe(null);
    expect(Object.keys(store.sessions).sort()).toEqual(["claude:s1", "m1|claude:s1"]);
  });
});

describe("coreHash", () => {
  test("it is the 64-bit FNV-1a of each name and text, sorted by name, each ended with a NUL", () => {
    // Worked out apart from the mod: FNV-1a 64 over "a\0" "1\0" "b\0" "2\0".
    expect(coreHash([["b", "2"], ["a", "1"]])).toBe("ba7ba27f8aa4322d");
    expect(coreHash([["locate.sh", "echo hi\n"]])).toBe("877a5df5c25c199a");
    expect(coreHash([])).toBe("cbf29ce484222325");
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
