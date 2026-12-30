// bun test: the mod's own code uses no built-in that Herdr's JavaScript engine lacks. Bun has
// them all, so every other test passes with one in place, and in Herdr the code throws where it
// is reached (a key typed on the settings card was never saved: structuredClone). The names were
// asked of the engine in Herdr 0.1.21 on Linux (typeof, in a pane). The session server
// (server/) runs on Node and is left out, but for protocol.js, which the pane loads too. It sees
// names, not methods, and not one taken from globalThis.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const MOD = join(import.meta.dir, "..", "mods", "agent-threads");
const LACKS = ["structuredClone", "setImmediate", "TextEncoder", "TextDecoder", "Intl", "AbortController", "AbortSignal", "EventTarget", "FormData", "ReadableStream", "MessageChannel", "BroadcastChannel", "Temporal", "reportError", "Bun", "Deno"];
// The code alone: comments, strings and patterns out, as Bun's own reader prints it.
const bare = new Bun.Transpiler({ loader: "js" });
const used = (text) => {
  const code = bare.transformSync(text).replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, '""');
  return LACKS.filter((n) => new RegExp(`(?<![\\w$"]|(?<!\\.\\.)\\.)${n}\\b(?!\\s*:)`).test(code));
};

test("the reader of names finds one that is used, and not one in a comment, a string or a property", () => {
  expect(used("export const a = structuredClone({});")).toEqual(["structuredClone"]);
  expect(used("export const a = (x) => ({ ...structuredClone(x) });")).toEqual(["structuredClone"]);
  expect(used("export const a = new Intl.NumberFormat();")).toEqual(["Intl"]);
  expect(used('// structuredClone\nexport const a = "Intl", b = { Bun: 1 }, c = b.Bun;')).toEqual([]);
});

test("no file of the mod uses a built-in that Herdr's engine lacks", () => {
  const files = ["", "core/", "vendor/"].flatMap((d) => readdirSync(join(MOD, d)).filter((f) => f.endsWith(".js")).map((f) => d + f)).concat("server/protocol.js");
  expect(files).toContain("keysfile.js");
  expect(files.filter((f) => f.startsWith("core/")).length).toBeGreaterThan(0);
  expect(files).toContain("vendor/mermaid-ascii.js");
  expect(files.flatMap((f) => used(readFileSync(join(MOD, f), "utf8")).map((n) => `${f}: ${n}`))).toEqual([]);
});
