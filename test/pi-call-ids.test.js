// bun test: a Pi call keeps an id of up to 1,000 characters, and one with "+", "/" or "=" in it,
// so its time, result and failed mark are found by both readers and calls.sh reads its detail. An
// id with a quote, a backslash, a space or a control character is still refused, and other agents'
// ids go by the narrower rule. Made-up sessions only.
import { test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { newSession } from "../mods/agent-threads/core/turns.js";
import { read as readStore, store } from "./opencode-store.js";
import { applied, call, events, file, ms, result, rowsOf, said, user } from "./pi-session.js";

setDefaultTimeout(TEST_LIMIT_MS);

const calls = join(import.meta.dir, "../mods/agent-threads/core/calls.sh");
// The detail's script, with jq (nojq "0") or with the programs under Node ("1").
function detail(f, id, nojq) {
  const r = spawnSync("sh", [calls, "--detail", f, "pi", id], { encoding: "utf8", env: { ...process.env, THREADS_NOJQ: nojq } });
  return { code: r.status, err: r.stderr.trim(), parts: r.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l)) };
}
// One call that ran for 2 seconds and failed.
const lines = (id) => [
  user(1, "Why does the cart test fail?"),
  said(2, [call(id, "bun test cart")], "toolUse"),
  result(4, id, "1 fail\nexpected 3", { isError: true, durationMs: 2000 }),
  said(5, ["It rounds tax per line."]),
];
// Applied under the file's own name, which is what says it is Pi's.
const read = (f, opts) => applied(events(f, opts), newSession("s", f));
const group = (s) => s.turns[0].steps.find((x) => x.k === "group");

for (const [name, id] of [
  ["an id of 300 characters", "c".repeat(300)],
  ["an id of 1,000 characters", "c".repeat(1000)],
  ['an id with "+", "/" and "="', "call+a/b="],
]) {
  test(`a Pi call with ${name} has its time, result, failed mark and detail`, () => {
    const f = file(lines(id));
    const a = events(f);
    expect(events(f, { jq: false })).toEqual(a);
    const s = read(f);
    expect(a.filter((e) => e.k === "x").map((e) => [e.id, e.f, e.ms, e.o])).toEqual([[id, true, 2000, "1 fail"]]);
    expect(group(s).ids).toEqual([id]);
    expect(rowsOf(s).steps.filter((r) => r.tool).map((r) => [r.dur, r.failed, r.out])).toEqual([[2000, true, "1 fail"]]);
    for (const nojq of ["0", "1"]) {
      const d = detail(f, id, nojq);
      expect([d.code, d.err]).toEqual([0, ""]);
      expect(d.parts.map((p) => [p.id, p.k])).toEqual([[id, "in"], [id, "whole"], [id, "out"]]);
      expect(d.parts[1].in).toBe("bun test cart");
      expect([d.parts[2].out, d.parts[2].err, d.parts[2].ms, d.parts[2].ts]).toEqual(["1 fail\nexpected 3", true, 2000, new Date(ms(4)).toISOString()]);
    }
  });
}

test("a Pi call with an id of 1,001 characters keeps no id", () => {
  const f = file(lines("c".repeat(1001)));
  const a = events(f);
  expect(events(f, { jq: false })).toEqual(a);
  const s = read(f);
  expect(a.filter((e) => e.k === "x")).toEqual([]);
  expect(group(s).ids).toBeUndefined();
});

test("a Pi call whose id has a quote, a backslash, a space or a control character keeps no id, and the detail's script refuses it", () => {
  for (const id of ['call"a', "call\\a", "call a", "call\ta", "call\na", "call\u0001a", "call\u007fa"]) {
    const session = [user(1, "Go"), said(2, [call("good", "ls"), call(id, "pwd")], "toolUse"), result(3, "good"), result(4, id, "no", { isError: true }), said(5, ["Done."])];
    const f = file(session);
    for (const jq of [true, false]) expect(group(read(f, { jq })).ids).toEqual(["good", null]);
    for (const nojq of ["0", "1"]) expect(detail(f, id, nojq)).toEqual({ code: 2, err: "bad call id", parts: [] });
  }
});

test('an OpenCode group keeps no id with "+", "/" or "=", so its other calls are still read', () => {
  const o = store();
  o.reply(o.prompt(0, "Fix the rounding"), 100, 3000, [{ input: { command: "ls" }, output: "src" }, { input: { command: "pwd" }, output: "/home/dev/shop" }]);
  o.db.run("update part set data = json_set(data, '$.callID', 'call+a/b=') where json_extract(data, '$.state.input.command') = 'pwd'");
  const ids = group(readStore(o)).ids;
  expect(ids).toEqual([expect.stringMatching(/^call_\d+$/), null]);
  const r = spawnSync("sh", [calls, o.file, "opencode", ...ids.filter(Boolean)], { encoding: "utf8" });
  expect([r.status, r.stderr]).toEqual([0, ""]);
  expect(r.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l)).map((x) => [x.id, x.k])).toEqual([[ids[0], "in"], [ids[0], "out"]]);
});
