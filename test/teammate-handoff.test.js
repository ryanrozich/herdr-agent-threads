// bun test: the message a teammate hands to the session that started it when it ends its turn.
// Claude Code writes it as a record, a JSON object in the message's tags, and the reader shows
// the reply the record carries (core/turns.js handoff). Read through each reader: the
// extractor with jq, the same with Node, and the session server. Every name and word is made up.
import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { draw, H, modDir, scripted, setup } from "./render-harness.js";

setup();

const { apply, newSession, parseChunk, senderOf } = await import("../mods/agent-threads/core/turns.js");
const { createServer } = await import("../mods/agent-threads/server/index.js");

const dir = mkdtempSync(join(tmpdir(), "threads-handoff-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const REPLY = "Two fixes are ready.\n\n**Merge both?** Yes.";
const record = (more) => ({ type: "idle_notification", from: "reviewer", timestamp: "2026-11-02T09:04:00.000Z", idleReason: "available", ...more });
const wrap = (body) => `<teammate-message teammate_id="reviewer" color="blue">\n${body}\n</teammate-message>`;
const HAND = `Another Claude session sent a message:\n${wrap(JSON.stringify(record({ result: REPLY })))}`;

// A session of 4 turns, the third the hand-off.
const SID = "00000000-0000-4000-8000-000000000623";
const at = (i) => `2026-11-02T09:0${i}:00.000Z`;
const uuid = (i) => `00000000-0000-4000-9000-${String(i).padStart(12, "0")}`;
const file = join(dir, `${SID}.jsonl`);
const base = { parentUuid: null, cwd: "/w/shop", sessionId: SID };
writeFileSync(file, `${["Start a reviewer", "What is left?", HAND, "Merge them"].flatMap((text, i) => [
  { ...base, type: "user", ...(text === HAND ? { isMeta: true, origin: { kind: "peer", from: "reviewer" } } : {}), message: { role: "user", content: text }, uuid: uuid(2 * i), timestamp: at(2 * i) },
  { ...base, type: "assistant", message: { id: `msg_${i}`, model: "stub-1", role: "assistant", content: [{ type: "text", text: `Answer ${i + 1}.` }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }, uuid: uuid(2 * i + 1), timestamp: at(2 * i + 1) },
]).map((l) => JSON.stringify(l)).join("\n")}\n`);

function extracted(nojq) {
  const r = spawnSync("sh", [join(modDir, "core/extract.sh"), file, "0", String(1 << 22)], { encoding: "utf8", env: { ...process.env, THREADS_NOJQ: nojq } });
  return parseChunk(r.stdout).events;
}
function read(nojq) {
  const s = newSession(SID, file);
  for (const e of extracted(nojq)) apply(s, e);
  return s.turns;
}
async function served() {
  const srv = createServer({ hash: "handoff-test" });
  try {
    return JSON.parse(await srv.handle({ id: 1, v: 1, op: "turns", harness: "claude", file })).ok.turns;
  } finally { srv.close(); }
}
const hasJq = spawnSync("sh", ["-c", "command -v jq"]).status === 0;

for (const [name, turns] of [...(hasJq ? [["jq", () => read("0")]] : []), ["no jq", () => read("1")], ["the session server", served]]) {
  test(`a teammate's hand-off reads as the reply it carries, through ${name}`, async () => {
    const got = await turns();
    expect(got.map((t) => t.n)).toEqual([1, 2, 3, 4]);
    expect(got[2]).toMatchObject({ prompt: REPLY, sender: { kind: "peer", name: "reviewer" }, agent: true });
  });
}

test("the hand-off's bubble shows the reply's two paragraphs under the teammate's name, and copies the reply alone", async () => {
  const { v, cx } = await scripted(extracted(hasJq ? "0" : "1"));
  v.prefs = { ...v.prefs, agentTurns: true };
  H.rec = [];
  draw(v, cx);
  const drawn = H.rec.filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
  H.rec = null;
  // The closed row: the paragraphs with an empty line between. The bold marks are not
  // shown: test/teammate-bold.test.js has how the words between them are drawn.
  expect(v.rows().find((r) => r.key === "0:3").shape.prompt).toEqual(["Two fixes are ready.", "", "Merge both? Yes."]);
  expect(drawn).toContain("reviewer");
  expect(drawn).toContain("Two fixes are ready.");
  expect(drawn.filter((l) => /\\n|[{}]|idle_notification/.test(l))).toEqual([]);
  // Open, the bubble's text is the reply, and its copy has the marks.
  v.sel = "0:3";
  v.action("open", cx);
  expect(v.youMd(v.rows().find((r) => r.kind === "you" && r.turn.n === 3)).text).toBe(REPLY.replaceAll("**", ""));
  v.copyPrompt("0:3", cx);
  expect(cx.clip).toBe(REPLY);
});

test("only a hand-off's record is opened: a notice with no reply and JSON a teammate wrote stay as they are", () => {
  const body = (text) => senderOf("peer", wrap(text)).body;
  const plain = JSON.stringify(record());
  // The reply under another name, last in the record.
  expect(body(JSON.stringify(record({ summary: "s", finalText: REPLY })))).toBe(REPLY);
  // A field after the reply does not hide it.
  expect(body(JSON.stringify(record({ result: REPLY, truncated: true })))).toBe(REPLY);
  for (const text of [
    plain, JSON.stringify(record({ summary: "Checked the cart" })), JSON.stringify(record({ result: "" })), JSON.stringify(record({ result: { a: 1 } })),
    '{"result":"Two fixes"}', '{"type":"report","result":"idle_notification"}', '{"type":"idle_notification","result":"cut sho', `Look: ${plain}`,
  ]) expect(body(text)).toBe(text);
  // Beside a plain message in the same prompt.
  expect(senderOf("peer", `${wrap(JSON.stringify(record({ result: REPLY })))}\n<teammate-message teammate_id="docs">Docs are done.</teammate-message>`))
    .toEqual({ sender: { kind: "peer", name: "reviewer +1" }, body: `${REPLY}\n\nDocs are done.` });
});
