// bun test: in a session over several days, a tool result that comes late for a turn far back
// reaches that turn's row (mods/agent-threads/main.js lateChange). The read through the session
// server puts a new copy of the turn in the old one's place, and the row kept the old one: turn 360
// showed as "#10", its place among the turns held. Made-up sessions only.
import { afterEach, expect, test } from "bun:test";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { draw, fakeMachine, frame, setup } from "./render-harness.js";
import { claudeOn, cleanup, endServer, paneOn, session, waitFor } from "./endwin-harness.js";
import { droppedOf } from "../mods/agent-threads/budget.js";
import { holds } from "../mods/agent-threads/core/held.js";

setup();
afterEach(cleanup);

const DAY = 864e5;
// 400 turns over three days (to 370, to 385, to 400). Turn 360 ran a command with no result yet.
function threeDays() {
  const src = session(400);
  const lines = readFileSync(src, "utf8").trimEnd().split("\n").map((l, i) => {
    const o = JSON.parse(l);
    const n = Math.floor(i / 2) + 1;
    if (o.timestamp) o.timestamp = new Date(Date.parse(o.timestamp) - (n <= 370 ? 2 : n <= 385 ? 1 : 0) * DAY).toISOString();
    return JSON.stringify(o);
  });
  const ask = JSON.parse(lines[718]);
  const say = JSON.parse(lines[719]);
  lines.splice(719, 0, JSON.stringify({ ...say, message: { ...say.message, id: "msg_call", stop_reason: "tool_use", content: [{ type: "tool_use", id: "toolu_a", name: "Bash", input: { command: "ls" } }] } }));
  writeFileSync(src, `${lines.join("\n")}\n`);
  const late = JSON.stringify({ ...ask, timestamp: new Date(Date.UTC(2026, 10, 1, 12)).toISOString(), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_a", content: "late words", is_error: true }] } });
  return { src, late };
}
// Its reader looks at turn 360, the tenth of the 50 held.
function paint(v, cx) {
  for (let i = 0; i < 12; i++) {
    Object.assign(v, { follow: false, sel: "0:10", topKey: "0:9", toBottom: false, scrollTo: null, bottomShown: false });
    draw(v, cx);
    v.rows();
  }
}
const words = (v, cx) => frame(v, cx).filter((c) => c[0] === "child" || c[0] === "children").flatMap((c) => c.slice(1).flat()).filter((x) => typeof x === "string");

for (const open of [false, true]) {
  test(`a late result far back in a session over several days leaves the turn its number, ${open ? "open" : "closed"}`, async () => {
    const { src, late } = threeDays();
    const file = claudeOn(fakeMachine("m1"), src);
    endServer("m1");
    const { v, cx } = await paneOn("m1/t4");
    const s = v.current();
    expect(droppedOf(s)).toBe(350);
    if (open) v.open.add("0:10");
    paint(v, cx);
    const numbers = () => words(v, cx).filter((x) => /^#(10|360)\b/.test(x)).map((x) => x.split(" ")[0]);
    const was = numbers();
    expect([v.rowBuild.multi, was.length > 0, new Set(was)]).toEqual([true, true, new Set(["#360"])]);
    const { seq } = s.cursor;
    const old = s.turns[9];
    appendFileSync(file, `${late}\n`);
    v.read(cx);
    expect(await waitFor(() => s.cursor.seq !== seq && !v.reading)).toBe(true);
    paint(v, cx);
    expect(s.turns[9] === old).toBe(false);
    expect(numbers()).toEqual(was);
    expect(v.rows().filter((r) => r.turn && !holds(s, r.turn)).map((r) => r.key)).toEqual([]);
  });
}
