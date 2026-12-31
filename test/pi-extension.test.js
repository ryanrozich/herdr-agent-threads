// bun test: what Pi does after an extension's message is a row of its own (custom_message,
// core/extract-pi.jq). Made-up sessions, in the shape Pi 1.12.0 writes.
import { test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { reply } from "../mods/agent-threads/core/turns.js";
import { kindWords, noticeTurn } from "../mods/agent-threads/core/words.js";
import { both, call, entry, failed, lineEvents, omit, result, said, shortened, user } from "./pi-session.js";

setDefaultTimeout(TEST_LIMIT_MS);

function read(lines) {
  const { a, b, s } = both(lines);
  expect(b).toEqual(a);
  expect(lines.flatMap(lineEvents)).toEqual(a);
  return { a, s };
}

const note = (sec, more = {}) => { const { id, parentId, timestamp } = entry(sec, "x", {}); return { type: "custom_message", customType: "watch", content: "The build is done.", display: true, id, parentId, timestamp, ...more }; };
const rows = (s) => s.turns.map((t) => [t.prompt, t.sender.kind, reply(t), t.done]);

test("work an extension starts is a row of its own, with no message", () => {
  const { s } = read([user(1, "Build it"), said(2, ["Building."]), note(10), said(12, [call("c1", "ls")], "toolUse"), result(13, "c1"), said(15, ["It is built."]), user(20, "Thanks"), said(21, ["Sure."])]);
  expect(rows(s)).toEqual([["Build it", "you", "Building.", true], ["", "extension", "It is built.", true], ["Thanks", "you", "Sure.", true]]);
  expect([s.turns[0].durationMs, s.turns[1].durationMs, s.turns[1].tools]).toEqual([1000, 5000, 1]);
  expect([noticeTurn(s.turns[1]), kindWords(s.turns[1].sender)]).toEqual([true, "Extension"]);
  // One that starts the session.
  expect(rows(read([note(1), said(2, ["Hello."])]).s)).toEqual([["", "extension", "Hello.", true]]);
});

test("an extension's message that started nothing leaves no row", () => {
  // Between two turns, after the prompt it goes with, and while the turn runs.
  const { s } = read([user(1, "One"), said(2, ["First."]), note(3), user(4, "Two"), note(4.01), said(5, [call("c1", "ls")], "toolUse"), result(6, "c1"), note(6.5), said(7, ["Second."]), note(8)]);
  expect(rows(s)).toEqual([["One", "you", "First.", true], ["Two", "you", "Second.", true]]);
});

test("a turn Pi tries again stays one turn when an extension puts a message in", () => {
  for (const bad of [failed(2), failed(2, [], "prompt is too long")]) {
    const go = [user(1, "Go"), bad, omit(2.01, 2)];
    expect(rows(read([...go, note(2.5), shortened(3), said(4, ["Done."])]).s)).toEqual([["Go", "you", "Done.", true]]);
    // One written as the failed response ended, before Pi's line about it.
    expect(rows(read([user(1, "Go"), bad, note(2.005), omit(2.01, 2), said(4, ["Done."])]).s)).toEqual([["Go", "you", "Done.", true]]);
    // One that tells the model what the shortening took away.
    expect(rows(read([...go, shortened(3), note(3.01), said(4, ["Done."]), note(9), said(10, ["More."])]).s)).toEqual([["Go", "you", "Done.", true], ["", "extension", "More.", true]]);
  }
  // After one that failed for good, the work is the extension's, and the failure stays.
  const { s } = read([user(1, "Go"), failed(2, ["Half"], "no credit"), note(5), said(6, ["Again."])]);
  expect(rows(s)).toEqual([["Go", "you", "Half", true], ["", "extension", "Again.", true]]);
  expect(s.turns[0].errors.length).toBe(1);
  const long = read([user(1, "Go"), failed(2, [], "prompt is too long"), omit(2.01, 2), note(600), said(601, ["Again."])]).s;
  expect(rows(long)).toEqual([["Go", "you", "", true], ["", "extension", "Again.", true]]);
});
