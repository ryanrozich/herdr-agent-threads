// bun test: which Herdr versions take weights (ui.js weightHerdr, WEIGHT_HERDR_FROM,
// WEIGHT_HERDR_BAD), on the render harness (test/render-harness.js). Every version from the
// first checked one up is trusted, a later release not yet seen too, unless the known-bad list
// names it; an older one stays at px. The pair's and the row's other tests are in
// render.test.js ("the version gate", "on Herdr ... the Pinned pair ...").
import { test, expect, spyOn } from "bun:test";
import { WEIGHT_HERDR_FROM, WEIGHT_HERDR_BAD, herdrVersion, herdrVersionOrder, weightHerdr } from "../mods/agent-threads/ui.js";
import { draw, H, keyEv, log, makeCx, pinPane, settle, setup, state, Threads } from "./render-harness.js";

setup();

test("weights start at Herdr 0.1.16 and no released version is on the known-bad list", () => {
  expect(WEIGHT_HERDR_FROM).toBe("0.1.16");
  expect(WEIGHT_HERDR_BAD).toEqual([]);
});

test("every Herdr version from 0.1.16 up takes weights, one not yet released too, and an older one does not", () => {
  expect(["0.1.16", "0.1.17", "0.1.18", "0.1.19", "0.1.20", "0.1.21", "0.1.100", "0.2.0", "0.10.0", "1.0.0", "2.3.4"].map(weightHerdr)).toEqual(Array(11).fill(true));
  expect(["0.1.15", "0.1.9", "0.1.2", "0.0.99", "0.0.160"].map(weightHerdr)).toEqual(Array(5).fill(false));
});

test("a pre-release counts as before its release: one of 0.1.16 stays at px, one of a later version takes weights", () => {
  expect(["0.1.16-rc.1", "0.1.16-dev", "0.1.15-rc.9"].map(weightHerdr)).toEqual([false, false, false]);
  expect(["0.1.17-dev", "0.1.21-rc.1", "0.2.0-alpha", "0.1.16+build.7", "0.1.17-dev+abc"].map(weightHerdr)).toEqual(Array(5).fill(true));
});

test("what is not three numbers with an optional pre-release stays at px", () => {
  expect(["v0.1.19", "0.1.18.1", "0.1", "1", "", "0.1.x", "0.1.19-", "0.1.19 ", "latest", null, undefined, 19, {}].map(weightHerdr)).toEqual(Array(13).fill(false));
});

test("versions order by number, then pre-release before release, then the pre-release ids", () => {
  const sorted = ["0.1.9", "0.1.10-alpha", "0.1.10-alpha.1", "0.1.10-alpha.beta", "0.1.10-beta", "0.1.10-beta.2", "0.1.10-beta.11", "0.1.10-rc.1", "0.1.10", "0.2.0", "0.10.0", "1.0.0"];
  const mixed = [...sorted].reverse();
  [mixed[2], mixed[7]] = [mixed[7], mixed[2]];
  expect(mixed.sort((a, b) => herdrVersionOrder(herdrVersion(a), herdrVersion(b)))).toEqual(sorted);
  expect(herdrVersionOrder(herdrVersion("0.1.16+a"), herdrVersion("0.1.16+b"))).toBe(0);
  expect(herdrVersion("0.1.16.1")).toBe(null);
});

test("a build with an empty id is not a version, and a build of ids between single dots is", () => {
  const bad = ["0.1.20+", "0.1.20+.", "0.1.20+build.", "0.1.20+.build", "0.1.20+build..7", "0.1.20-rc.1+a..b", "0.1.20+a+b", "0.1.20+a_b"];
  expect(bad.map(herdrVersion)).toEqual(Array(bad.length).fill(null));
  expect(bad.map(weightHerdr)).toEqual(Array(bad.length).fill(false));
  const good = ["0.1.20+build.7", "0.1.20+001", "0.1.20+a-b.-.0", "0.1.20-rc.1+exp.sha.5114f85"];
  expect(good.map((x) => herdrVersion(x)?.slice(0, 3))).toEqual(Array(good.length).fill([0, 1, 20]));
  expect(good.map(weightHerdr)).toEqual(Array(good.length).fill(true));
});

test("a number with a leading zero is not a version, so two versions equal in order are the same version", () => {
  expect(["0.01.16", "00.1.16", "0.1.016", "0.1.22-01", "0.1.22-01.a", "0.1.22-rc.01"].map(herdrVersion)).toEqual(Array(6).fill(null));
  expect(["0.01.17", "0.1.017", "0.1.22-01.a"].map(weightHerdr)).toEqual([false, false, false]);
  expect(herdrVersion("0.1.22-0.1a.0a1.x-1")).toEqual([0, 1, 22, ["0", "1a", "0a1", "x-1"]]);
  expect(herdrVersionOrder(herdrVersion("0.1.22-1.a"), herdrVersion("0.1.22-1.b"))).toBeLessThan(0);
  expect(weightHerdr("0.1.22-0a.1")).toBe(true);
});

const withBad = (entries, fn) => {
  WEIGHT_HERDR_BAD.push(...entries);
  try { fn(); } finally { WEIGHT_HERDR_BAD.length = 0; }
};

test("a known-bad version keeps px on itself, its pre-releases and builds, and every later release, since the drag stays in later releases", () => {
  for (const entry of ["0.1.22", ["0.1.22"]]) withBad([entry, "not a version"], () => {
    expect(["0.1.22", "0.1.22+build.3", "0.1.22-rc.1", "0.1.22-dev", "0.1.23", "0.1.23-rc.1", "0.1.100", "0.2.0", "1.0.0"].map(weightHerdr)).toEqual(Array(9).fill(false));
    expect(["0.1.16", "0.1.20", "0.1.21", "0.1.21+build.9", "0.1.21-rc.1"].map(weightHerdr)).toEqual(Array(5).fill(true));
  });
});

test("a known-bad range ends at the first fixed version: that version and later take weights, its pre-releases do not", () => {
  withBad([["0.1.22", "0.1.25"]], () => {
    expect(["0.1.22-rc.1", "0.1.22", "0.1.23", "0.1.24", "0.1.24+b", "0.1.25-rc.1", "0.1.25-dev"].map(weightHerdr)).toEqual(Array(7).fill(false));
    expect(["0.1.21", "0.1.25", "0.1.25+b", "0.1.26-dev", "0.1.26", "0.2.0"].map(weightHerdr)).toEqual(Array(6).fill(true));
  });
});

test("a known-bad range that starts at a pre-release starts there, and one whose end cannot be read has no end", () => {
  withBad([["0.1.22-rc.2", "0.1.23"]], () => {
    expect(["0.1.22-rc.1", "0.1.22-rc.2", "0.1.22-rc.3", "0.1.22", "0.1.23"].map(weightHerdr)).toEqual([true, false, false, false, true]);
  });
  withBad([["0.1.22", "v0.1.23"], ["bad", "0.1.20"]], () => {
    expect(["0.1.21", "0.1.22", "0.1.23", "0.3.0"].map(weightHerdr)).toEqual([true, false, false, false]);
  });
});

test("two known-bad ranges leave the versions between them on weights", () => {
  withBad([["0.1.22", "0.1.23"], ["0.2.0", "0.2.2"]], () => {
    expect(["0.1.21", "0.1.22", "0.1.23", "0.1.30", "0.2.0-rc.1", "0.2.0", "0.2.1", "0.2.2", "0.3.0"].map(weightHerdr)).toEqual([true, false, true, true, false, false, false, true, true]);
  });
});

// Herdr's row as drag_to and sized() lay it out: px panes take their px, weight panes share
// the rest by weight; each layout.resize in the log is applied. Widths are Herdr px (the
// measured width and the 2 px frame). A drag between two weight panes trades weight between
// those two alone, their sum held (drag_to's weight branch, the same from 0.1.16 to
// 0.1.20); beside a px pane only that pane's px is set. This is the only drag the harness
// has, whatever version string is set: a test on it shows what the mod does with a version
// string, not how that Herdr drags.
function herdrRow(total, sizes) {
  const row = { total, order: Object.keys(sizes), size: { ...sizes }, seen: 0 };
  row.widths = () => {
    const room = row.total - row.order.filter((id) => row.size[id].px != null).reduce((s, id) => s + row.size[id].px, 0);
    const sw = row.order.filter((id) => row.size[id].px == null).reduce((s, id) => s + row.size[id].weight, 0);
    return Object.fromEntries(row.order.map((id) => [id, row.size[id].px ?? Math.round((room * row.size[id].weight) / sw)]));
  };
  row.apply = () => {
    for (; row.seen < log.length; row.seen++) {
      const [kind, name, a] = log[row.seen];
      if (kind === "run" && name === "layout.resize" && row.size[a.id]) row.size[a.id] = a.px != null ? { px: a.px } : { weight: a.weight };
    }
  };
  row.drag = (left, dx) => {
    const right = row.order[row.order.indexOf(left) + 1];
    const w = row.widths();
    const [L, R] = [row.size[left], row.size[right]];
    if (L.px != null) row.size[left] = { px: w[left] + dx };
    else if (R.px != null) row.size[right] = { px: w[right] - dx };
    else {
      const s = L.weight + R.weight;
      row.size[left] = { weight: (s * (w[left] + dx)) / (w[left] + w[right]) };
      row.size[right] = { weight: (s * (w[right] - dx)) / (w[left] + w[right]) };
    }
  };
  return row;
}

// The terminal (p1, weight 0.5), the Chat (v, p2, px 722) and its Pinned column (w, p3, opened
// with v) in an 1,806 px row, on a clock the test moves. step(ms): Herdr applies the asks, each
// pane hears its width (as on_size_change) and draws.
async function pairOn(version) {
  H.herdrVersion = version;
  const { v, cx } = await pinPane("--extra", "6");
  v.debug = false;
  state.shared["threads.byTerminal"] = { t4: { pane: "p2" } };
  let now = 1_000_000;
  const real = Date.now;
  Date.now = () => now;
  const row = herdrRow(1806, { p1: { weight: 0.5 }, p2: { px: 722 } });
  const hear = (x, c, id) => {
    const wd = row.widths()[id] - 2;
    if (Math.abs(wd - (x.paneW ?? -9)) > 1) { x.paneW = wd; x.sizeAt = now; x.fitColumn(); x.shareWidth(); }
    draw(x, c);
    c.flush(0);
  };
  const t = { v, cx, row, w: null, cxw: null, restore: () => { Date.now = real; H.herdrVersion = "0.1.17"; } };
  t.run = (ms) => {
    for (let s = 0; s < ms; s += 100) {
      now += 100;
      row.apply();
      hear(v, cx, "p2");
      if (t.w) hear(t.w, t.cxw, "p3");
      row.apply();
    }
  };
  hear(v, cx, "p2");
  H.log = [];
  row.seen = 0;
  v.key(keyEv("v"), cx);
  row.apply();
  row.order.push("p3");
  row.size.p3 = { weight: 0.5 };
  state.panes.push({ pane: "p3", tab: "A", terminal: null, mod: "agent-threads" });
  v.settleSplit(cx);
  row.apply();
  const props = state.props;
  state.props = { ...props, view: "pinned" };
  t.w = new Threads();
  t.cxw = makeCx();
  t.w.init(state.props, t.cxw);
  await settle(t.w);
  t.w.debug = false;
  state.props = props;
  return t;
}

// 0.1.18 and 0.1.20 are versions whose drag was read in Herdr's source. "0.1.21" and "0.2.0"
// are version strings no checked Herdr has: those two cases show only that the gate lets a
// newer string through to the same path, under the harness's 0.1.16 to 0.1.20 drag.
for (const [version, what] of [["0.1.18", "on Herdr 0.1.18"], ["0.1.20", "on Herdr 0.1.20"], ["0.1.21", "given the version string 0.1.21 and the 0.1.20 drag"], ["0.2.0", "given the version string 0.2.0 and the 0.1.20 drag"]]) test(`${what} the Chat and its Pinned column go on weights, with no px line in the debug log, and their divider moves only the two of them`, async () => {
  const said = spyOn(console, "log");
  const t = await pairOn(version);
  try {
    t.run(4000);
    expect([t.v.weightsOk, t.w.weightsOk]).toEqual([true, true]);
    expect([t.row.size.p2.weight > 0, t.row.size.p3.weight > 0, state.shared["threads.pinPair"]?.t4?.k > 0]).toEqual([true, true, true]);
    expect(said.mock.calls.some((c) => String(c[0]).includes("stay at px"))).toBe(false);
    const was = t.row.widths();
    t.row.drag("p2", -60);
    t.run(2000);
    const now = t.row.widths();
    expect([now.p1 - was.p1, now.p2 - was.p2, now.p3 - was.p3]).toEqual([0, -60, 60]);
    expect([t.row.size.p2.weight > 0, t.row.size.p3.weight > 0, state.shared["threads.pinPair"]?.t4?.k > 0]).toEqual([true, true, true]);
  } finally { t.restore(); said.mockRestore(); }
});

test("on a known-bad Herdr version the Chat and its Pinned column stay at px and the debug log says so", async () => {
  const said = spyOn(console, "log");
  WEIGHT_HERDR_BAD.push("0.1.99");
  const t = await pairOn("0.1.99");
  try {
    t.run(4000);
    expect([t.v.weightsOk, t.w.weightsOk]).toEqual([false, false]);
    expect([t.row.size.p2.px > 0, t.row.size.p2.weight == null, state.shared["threads.pinPair"]?.t4?.k ?? null]).toEqual([true, true, null]);
    expect(said.mock.calls.some((c) => String(c[0]).includes('Herdr "0.1.99"') && String(c[0]).includes("stay at px"))).toBe(true);
  } finally { t.restore(); WEIGHT_HERDR_BAD.length = 0; said.mockRestore(); }
});
