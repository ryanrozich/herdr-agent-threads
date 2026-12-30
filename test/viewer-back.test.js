// bun test: after a full-window viewer (a tool's output, the images) closes, the pane it was
// opened from takes the keyboard again (issue 896). Herdr 0.1.21 closes the viewer on Esc by itself
// and leaves the keyboard on nothing: the pane shows as focused, and no key reached it until a
// click. The viewer's copy is told that it closes, and leaves word (viewer-back.js).
import { expect, test } from "bun:test";
import { draw, dropTimers, fixture, H, makeCx, overlays, pane, setup, Threads } from "./render-harness.js";

setup();

const WORD = "threads.viewerBack";

// A Chat in pane p2 with the keyboard on nothing in it. took: what took the keyboard.
async function chat() {
  const { v, cx } = await pane(fixture("--extra", "3"));
  delete H.state.shared[WORD];
  const took = [];
  const at = { pane: v.me().pane, focused: true };
  const me = v.me.bind(v);
  v.me = () => ({ ...me(), focused: at.focused });
  let on = false;
  v.h = { focus() { took.push("list"); on = true; }, is_focused: () => on };
  v.input.focus = () => { took.push("search"); on = true; };
  return { v, cx, at, took };
}
// The viewer opened from it, as Herdr makes it from the overlay's spec, then closed by Herdr.
function shut(spec) {
  const x = new Threads();
  H.state.props = { ...spec.props, overlay: "ov1" };
  x.init(H.state.props, makeCx());
  x.close();
}
const look = ({ v, cx }) => { v.poll(cx); cx.flush(400); };
const openOutput = (c) => {
  c.v.callEntry = () => ({ name: "Bash", input: "{}", out: "one\ntwo", lines: 2 });
  expect(c.v.openOutput({ si: 0, id: "c1", key: "0:1", no: 1, name: "Bash" })).toBe(true);
  return overlays.at(-1);
};
const openImage = (c) => {
  const turn = c.v.current().turns.at(-1);
  turn.images = [{ path: "/tmp/one.png" }];
  c.v.imgFile = () => ({ path: "/tmp/one.png" });
  expect(c.v.openGallery(turn, 0)).toBe(true);
  return overlays.at(-1);
};

const openDiagram = (c) => {
  expect(c.v.openDiagram({ key: "d", seg: { text: "graph TD\n  A --> B" }, turn: 1 })).toBe(true);
  return overlays.at(-1);
};

for (const [name, open] of Object.entries({ "a tool's output": openOutput, "an image": openImage, "a diagram": openDiagram })) {
  test(`the pane has the keyboard again after the viewer with ${name} closes`, async () => {
    const c = await chat();
    const spec = open(c);
    look(c);
    expect(c.took).toEqual([]);
    shut(spec);
    look(c);
    expect(c.took).toEqual(["list"]);
  });
}

test("with the search open, its field has the keyboard again", async () => {
  const c = await chat();
  const spec = openOutput(c);
  c.v.filtering = true;
  shut(spec);
  look(c);
  expect(c.took).toEqual(["search"]);
});

test("a field of the pane, another pane and the reader's own click keep the keyboard, and an old word takes nothing", async () => {
  const kept = {
    "a field of the settings": (c) => { c.v.fieldFocused = "quote"; },
    "a reply's editor": (c) => { c.v.editorFocused = true; },
    "another pane": (c) => { c.at.focused = false; },
    "a click in the list": (c) => { c.v.h.is_focused = () => true; },
    "a viewer of another pane": () => { H.state.shared[WORD] = { ...H.state.shared[WORD], pane: "p9" }; },
    "a word from before": () => { H.state.shared[WORD] = { ...H.state.shared[WORD], at: Date.now() - 5000 }; },
  };
  for (const [name, by] of Object.entries(kept)) {
    const c = await chat();
    shut(openOutput(c));
    by(c);
    look(c);
    expect([name, c.took]).toEqual([name, []]);
  }
});

test("a word is taken once: a pane the reader leaves with nothing focused later stays so", async () => {
  const c = await chat();
  shut(openOutput(c));
  look(c);
  c.v.h.is_focused = () => false;
  look(c);
  expect(c.took).toEqual(["list"]);
});

test("a word up to 3 seconds old still counts: the pane may look only at its next watch", async () => {
  const c = await chat();
  shut(openOutput(c));
  H.state.shared[WORD] = { ...H.state.shared[WORD], at: Date.now() - 2500 };
  look(c);
  expect(c.took).toEqual(["list"]);
});

test("the draw that the word asks for is enough, and one that loses its timers is made good by the next", async () => {
  const c = await chat();
  shut(openOutput(c));
  draw(c.v, c.cx);
  dropTimers(c.v, c.cx);
  expect(c.took).toEqual([]);
  draw(c.v, c.cx);
  c.cx.flush(0);
  expect(c.took).toEqual(["list"]);
});

test("a viewer opened right after keeps the keyboard", async () => {
  const c = await chat();
  shut(openOutput(c));
  c.v.poll(c.cx);
  c.cx.flush(0);
  expect(c.took).toEqual(["list"]);
  for (const open of [openOutput, openImage]) {
    c.v.h.is_focused = () => false;
    H.state.shared[WORD] = { pane: c.at.pane, at: Date.now() - 10 };
    c.took.length = 0;
    const x = new Threads();
    H.state.props = { ...open(c).props, overlay: "ov2" };
    const cx = makeCx();
    let own = 0;
    cx.focus_handle = () => ({ focus() { own++; }, is_focused: () => own > 0 });
    x.init(H.state.props, cx);
    cx.flush(0);
    expect(own).toBe(1);
    look(c);
    expect(c.took).toEqual([]);
  }
});

test("the keyboard is asked for again when the viewer takes it along as it goes", async () => {
  const c = await chat();
  shut(openOutput(c));
  let n = 0;
  c.v.h = { focus() { n++; }, is_focused: () => false };
  c.v.poll(c.cx);
  look(c);
  expect(n).toBe(3);
});
