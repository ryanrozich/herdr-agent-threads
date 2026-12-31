// bun test: a call's Output that fits the Inspector's detail does not scroll (issue 904). What
// Herdr does with an area is not in the harness: Herdr 0.1.21 counts the space an area has around
// its content twice, so the area has none, and the element in it has it.
import { expect, test } from "bun:test";
import { callView, dollarText } from "../mods/agent-threads/detail.js";
import { frame, ownOf, scripted, setup } from "./render-harness.js";

setup();

const at = (s) => new Date(Date.UTC(2026, 10, 1, 9, 0) + s * 1000).toISOString();

async function detail(tab, width = 960, { kept, command } = {}) {
  const { v, cx } = await scripted([{ k: "p", o: "human", t: "Print it", ts: at(0) }, { k: "u", n: "Bash", id: "toolu_1", in: "print", ts: at(1) },
    { k: "x", id: "toolu_1", ts: at(2), f: false }, { k: "t", t: "Done." }, { k: "d", ms: 9000, ts: at(9) }]);
  Object.assign(v, { debug: false, width, paneW: width });
  v.enterTraj();
  Object.assign(v, { trajPane: true, trajDock: "right", rootH: 720, tlistH: 526, tdetail: true, dtab: tab, ...(kept ? { dkeep: { right: kept } } : {}) });
  for (let k = 0; k < 2; k++) { v.tsel = v.ledgerRows().find((r) => r.tool).key; frame(v, cx); }
  const e = { st: "ok", input: "print", whole: "print", wholeLen: 5, out: "one line", lines: 1, err: false, ...(command ? { input: command, whole: command, wholeLen: command.length } : {}) };
  v.calls.set(v.dwant.key, { ...e, view: callView(e, true) });
  return { v, c: frame(v, cx) };
}

for (const tab of ["result", "input"]) {
  test(`the area that scrolls a call's ${tab === "input" ? "Input" : "Output"} has no space of its own around the text`, async () => {
    const { c } = await detail(tab);
    const area = c.find((x) => x[0] === "id" && String(x[1]).startsWith("th-traj-detail-scroll"))[1];
    const space = (id) => ownOf(c, id).filter((x) => /^(p|px|py|pt|pb|pl|pr|gap)$/.test(x[0])).map((x) => [x[0], x[1]]);
    expect(space(area)).toEqual([]);
    expect(space("th-traj-detail-in")).toEqual([["px", 12], ["py", 8], ["gap", 6]]);
    // As wide as its text, so a long line still scrolls the area sideways.
    expect(ownOf(c, "th-traj-detail-in").map((x) => x[0])).toContain("self_start");
  });
}

test("the $ line fits the detail beside the list, with the space around it and the detail's own line", async () => {
  const w = (c, id) => ownOf(c, id).find((x) => x[0] === "w")?.[1];
  // Beside the list in a wide pane, under it in a narrow one.
  for (const [width, line] of [[960, 1], [420, 0]]) {
    const { v, c } = await detail("result", width);
    const own = ownOf(c, "th-traj-detail").map((x) => x[0]);
    expect([width, own.includes("border_l")]).toEqual([width, line === 1]);
    const box = line ? w(c, "th-traj-detail") : v.pw();
    const dollar = c.map((x) => (x[0] === "id" ? String(x[1]) : "")).find((x) => x.endsWith("-dollar"));
    expect([width, w(c, dollar) + 24 + line]).toEqual([width, box]);
  }
});

test("a cut command in the $ line has only as many characters as the line is wide", async () => {
  const command = "print ".repeat(60).trim();
  // Beside the list at 312 px, the detail's own line costs the last character of a row.
  const { c } = await detail("result", 960, { kept: 312, command });
  expect(ownOf(c, "th-traj-detail").find((x) => x[0] === "w")?.[1]).toBe(312);
  const said = c.map((x) => x[1]).filter((x) => typeof x === "string" && x.startsWith("$ print"));
  expect([...new Set(said)]).toEqual([dollarText(command, 311, 2)]);
  expect(dollarText(command, 311, 2)).not.toBe(dollarText(command, 312, 2));
});
