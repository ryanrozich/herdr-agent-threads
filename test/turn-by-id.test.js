// bun test: the session server finds a turn by its stable id (turn { turn_id }, core/ids.js),
// whatever its number is by now, and says what its text is as of.
import { afterAll, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { appendFileSync, chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { turnIds } from "../mods/agent-threads/core/ids.js";
import { createServer } from "../mods/agent-threads/server/index.js";
import { CAP, WAIT_DEFAULT, capabilities, check, fromWire } from "../mods/agent-threads/server/protocol.js";
import { TEST_LIMIT_MS } from "./limits.js";
import { refBuild } from "./server-harness.js";

setDefaultTimeout(TEST_LIMIT_MS);

const dirs = [];
const servers = [];
afterAll(() => {
  for (const s of servers) s.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
function server(env = {}, more = {}) {
  const srv = createServer({ hash: "id-test", env: { ...process.env, ...env }, ...more });
  servers.push(srv);
  let id = 0;
  const ask = async (fields) => {
    const line = await srv.handle({ id: ++id, v: 1, op: "turn", harness: "claude", ...fields });
    return { ...JSON.parse(line), $bytes: Buffer.byteLength(line) + 1 };
  };
  return Object.assign(ask, { srv });
}
// A server that marks every turn of a session in one pass, however slow the machine, so turns a
// new sender rule marks have one version.
const oneMark = () => server({}, { markMs: 1e9 });

// A PATH whose sh runs first before each of the server's reads (with THREADS_SCRIPT_READ).
function shOf(first) {
  const dir = mkdtempSync(join(tmpdir(), "threads-turn-id-sh-"));
  dirs.push(dir);
  writeFileSync(join(dir, "sh"), `#!/bin/sh\n${first}\nexec /bin/sh "$@"\n`);
  chmodSync(join(dir, "sh"), 0o755);
  return { PATH: `${dir}:${process.env.PATH}` };
}

const SID = "00000000-0000-4000-8000-000000000057";
const uuid = (i) => `00000000-0000-4000-9000-${String(i).padStart(12, "0")}`;
const base = (i, sec) => ({ parentUuid: null, cwd: "/w/shop", sessionId: SID, uuid: uuid(i), timestamp: new Date(Date.UTC(2026, 10, 1, 9, 0, sec)).toISOString() });
// One turn: its prompt at second sec, and its reply, or a list of them.
function turn(i, sec, prompt, reply = `Answer ${i}.`) {
  const ask = { ...base(2 * i, sec), type: "user", message: { role: "user", content: prompt } };
  const say = [reply].flat().map((text, k) => ({ ...base(1000 * i + k, sec), type: "assistant", message: { id: `msg_${i}_${k}`, model: "stub-1", role: "assistant", type: "message", content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } } }));
  return [ask, ...say].map((x) => `${JSON.stringify(x)}\n`).join("");
}
function write(body) {
  const dir = mkdtempSync(join(tmpdir(), "threads-turn-id-"));
  dirs.push(dir);
  const file = join(dir, `${SID}.jsonl`);
  writeFileSync(file, body);
  return file;
}
// The ids of a file's turns, oldest first, as a pane makes them.
const idsOf = (file) => [...turnIds(refBuild(file).turns).keys()];
const THREE = turn(1, 0, "One") + turn(2, 10, "Two") + turn(3, 20, "Three");
const promptOf = (r) => fromWire(JSON.parse(r.ok.json)).prompt;

test("a turn is found by its stable id on a server that has not read the session, whatever n says", async () => {
  const file = write(THREE);
  const ids = idsOf(file);
  for (const [i, prompt] of ["One", "Two", "Three"].entries()) {
    const r = await server()({ file, turn_id: ids[i], ...(i === 1 ? { n: 3 } : {}) });
    expect([r.ok.n, promptOf(r), r.ok.loaded, r.ok.missing]).toEqual([i + 1, prompt, true, false]);
  }
});

test("a turn whose number changed is found by the id it had", async () => {
  const ask = server();
  const file = write(THREE);
  const id = idsOf(file)[2];
  expect((await ask({ file, turn_id: id })).ok.n).toBe(3);
  // The file is written again with a turn more at its top.
  writeFileSync(file, turn(9, -10, "Zero, with a head of its own") + THREE);
  await ask({ op: "turns", file });
  const r = await ask({ file, turn_id: id });
  expect([r.ok.n, promptOf(r)]).toEqual([4, "Three"]);
});

test("the same prompt twice in one second gives two ids, each of its own turn", async () => {
  const file = write(turn(1, 0, "Again", "first") + turn(2, 0, "Again", "second"));
  const ids = idsOf(file);
  expect(new Set(ids).size).toBe(2);
  const ask = server();
  expect((await ask({ file, turn_id: ids[0] })).ok.n).toBe(1);
  expect((await ask({ file, turn_id: ids[1] })).ok.n).toBe(2);
});

test("a turn the file gained since the last read is found: the server reads on before it says there is none", async () => {
  const ask = server();
  const file = write(THREE);
  await ask({ op: "turns", file });
  appendFileSync(file, turn(4, 30, "Four"));
  const r = await ask({ file, turn_id: idsOf(file)[3] });
  expect([r.ok.n, promptOf(r)]).toEqual([4, "Four"]);
});

test("an id no turn has answers n null, not an error, and says the session was read to its end", async () => {
  const file = write(THREE);
  const r = await server()({ file, turn_id: "0|none|1" });
  expect(r.error).toBeUndefined();
  expect(r.ok).toMatchObject({ n: null, json: "", at: 0, of: 0, tv: null, loaded: true, missing: false });
  const gone = await server()({ file: `${file}.none`, turn_id: "0|none|1" });
  expect(gone.ok).toMatchObject({ n: null, missing: true });
});

test("the cursor of a turn found by id is what its text is as of: nothing new after it", async () => {
  const ask = server();
  const file = write(THREE);
  const r = await ask({ file, turn_id: idsOf(file)[0] });
  const since = await ask({ op: "turns", file, since: r.ok.cursor, next: null, wait_ms: 0 });
  expect([since.ok.replaced, since.ok.turns]).toEqual([false, []]);
  appendFileSync(file, turn(4, 30, "Four"));
  const more = await ask({ op: "turns", file, since: r.ok.cursor, next: null });
  expect(more.ok.turns.map((t) => t.n)).toContain(4);
});

test("a long turn comes in pieces by id, every line within the limit, the cursor on the first only", async () => {
  const ask = server();
  // 20 replies of 60,000 characters: over the 1 MiB a line may have.
  const long = Array(20).fill("a reply that goes on 🙂 ".repeat(2500));
  const file = write(turn(1, 0, "One") + turn(2, 10, "Two", long));
  const turn_id = idsOf(file)[1];
  let json = "";
  let tv = null;
  let pieces = 0;
  for (let of = 1; json.length < of; pieces++) {
    const r = await ask({ file, turn_id, at: json.length, ...(tv != null ? { tv } : {}) });
    expect(r.$bytes).toBeLessThanOrEqual(CAP);
    expect("cursor" in r.ok).toBe(pieces === 0);
    expect(r.ok.json.length).toBeGreaterThan(0);
    json += r.ok.json;
    ({ of, tv } = r.ok);
  }
  expect(pieces).toBeGreaterThan(1);
  expect(json).toBe((await pieced(ask, { file, n: 2 })));
  expect(fromWire(JSON.parse(json)).prompt).toBe("Two");
});
async function pieced(ask, req) {
  let json = "";
  for (let of = 1, tv = null; json.length < of;) {
    const r = await ask({ ...req, at: json.length, ...(tv != null ? { tv } : {}) });
    json += r.ok.json;
    ({ of, tv } = r.ok);
  }
  return json;
}

test("the pieces of two long turns with the same version, asked in turns, stay each of its own turn", async () => {
  const ask = oneMark();
  const long = (word) => Array(20).fill(`${word} `.repeat(10000));
  const file = write(turn(1, 0, "From ann: one", long("first")) + turn(2, 10, "From bob: two", long("second")));
  const ids = idsOf(file);
  // A new sender rule marks the turns already read at once, so both take the session's next version.
  await ask({ op: "turns", file });
  await ask({ op: "open", file, senders: [{ name: "Team", prefix: "From {name}: " }] });
  const a = await ask({ file, turn_id: ids[0] });
  const b = await ask({ file, turn_id: ids[1] });
  expect(a.ok.tv).toBe(b.ok.tv);
  const rest = await ask({ file, turn_id: ids[0], at: a.ok.json.length, tv: a.ok.tv });
  expect(a.ok.json.length + rest.ok.json.length).toBe(a.ok.of);
  expect([rest.ok.json.includes("first"), rest.ok.json.includes("second")]).toEqual([true, false]);
});

test("a file written again between two pieces: the later piece is still of the same turn, not of the one that has its number now", async () => {
  const ask = oneMark();
  const long = (word) => Array(20).fill(`${word} `.repeat(10000));
  const body = turn(1, 0, "One") + turn(2, 10, "From ann: two", long("second")) + turn(3, 20, "From bob: three", long("third"));
  const file = write(body);
  const [, two, three] = idsOf(file);
  // Both long turns get one version, and the text of each is kept.
  await ask({ op: "turns", file });
  await ask({ op: "open", file, senders: [{ name: "Team", prefix: "From {name}: " }] });
  const other = await ask({ file, turn_id: two });
  const first = await ask({ file, turn_id: three });
  expect(other.ok.tv).toBe(first.ok.tv);
  // A turn less at the top: the third turn is number 2 now, which the second was.
  writeFileSync(file, body.slice(turn(1, 0, "One").length));
  await ask({ op: "turns", file });
  const later = await ask({ file, turn_id: three, at: first.ok.json.length, tv: first.ok.tv });
  expect(later.ok.n).toBe(2);
  expect([later.ok.json.includes("third"), later.ok.json.includes("second")]).toEqual([true, false]);
  expect(first.ok.json.length + later.ok.json.length).toBe(first.ok.of);
  expect(fromWire(JSON.parse(first.ok.json + later.ok.json)).prompt).toBe("From bob: three");
});

test("while what the file gained is still being read, no turn with the id is answered with loaded false", async () => {
  // The read waits while the hold file is there.
  const dir = mkdtempSync(join(tmpdir(), "threads-turn-id-hold-"));
  dirs.push(dir);
  const hold = join(dir, "hold");
  const ask = server({ ...shOf(`while [ -e "${hold}" ]; do sleep 0.05; done`), THREADS_SCRIPT_READ: "1" });
  const file = write(THREE);
  expect((await ask({ op: "turns", file })).ok.loaded).toBe(true);
  appendFileSync(file, turn(4, 30, "Four"));
  const turn_id = idsOf(file)[3];
  writeFileSync(hold, "");
  // The server's own wait of 20 seconds, and no other, is over at once.
  const real = globalThis.setTimeout;
  const spy = spyOn(globalThis, "setTimeout").mockImplementation((fn, ms, ...a) => real(fn, ms === WAIT_DEFAULT ? 1 : ms, ...a));
  let early;
  try { early = await ask({ file, turn_id }); } finally { spy.mockRestore(); }
  expect([early.ok.n, early.ok.loaded]).toEqual([null, false]);
  rmSync(hold);
  const r = await ask({ file, turn_id });
  expect([r.ok.n, r.ok.loaded, promptOf(r)]).toEqual([4, true, "Four"]);
});

test("on a session that is watched and grows all the time, a request's own read is enough to say no turn has the id", async () => {
  // Reads of a tenth of a second and more: the watch asks for the next one as soon as one ends.
  const ask = server({ ...shOf("sleep 0.1"), THREADS_SCRIPT_READ: "1" });
  const file = write(THREE);
  await ask({ op: "turns", file });
  const sub = ask.srv.subscribe({ file, harness: "claude", cursor: null }, () => {});
  let k = 3;
  const grow = setInterval(() => { k++; appendFileSync(file, turn(k, 10 * k, `Prompt ${k}`)); }, 30);
  const said = [];
  try { for (let i = 0; i < 8; i++) said.push((await ask({ file, turn_id: "0|none|1" })).ok?.loaded); } finally { clearInterval(grow); sub.close(); }
  expect(said).toEqual(Array(8).fill(true));
});

test("a turn asked by number answers as before: no cursor, and past the last is an error", async () => {
  const ask = server();
  const file = write(THREE);
  expect(Object.keys((await ask({ file, n: 1 })).ok).sort()).toEqual(["at", "json", "n", "of", "tv"]);
  expect((await ask({ file, n: 4 })).error.code).toBe("bad_request");
});

test("turn is at revision 3, and a request with neither a number nor an id is refused", () => {
  expect(capabilities().turn.rev).toBe(3);
  const req = (fields) => ({ id: 1, v: 2, op: "turn", harness: "claude", file: "/w/s.jsonl", ...fields });
  expect(check(req({ turn_id: "1|a|1" }))).toBe(null);
  expect(check(req({ n: 1, turn_id: null }))).toBe(null);
  for (const bad of [{}, { turn_id: "" }, { turn_id: 7 }, { n: 0 }, { turn_id: null }]) expect(check(req(bad))).toMatchObject({ code: "bad_request" });
});
