// bun test: two panes on one session, on the render harness. What each does to its pins is kept
// pin by pin: a pane that only moved a reading place does not undo what the other pinned or
// unpinned meanwhile, before or after it hears of the other's save.
import { expect, test } from "bun:test";
import { allPins, fixture, pane, PINS, pinsIdle, recordFiles, saved, setup, until } from "./render-harness.js";

setup();

// Two panes on one session with the turns at `pinned` pinned; both know the file as it is.
async function two(pinned) {
  delete recordFiles[PINS];
  const file = fixture("--extra", "6");
  const a = await pane(file);
  await until(() => a.v.pinsRead, "the first read of pins.json");
  const keys = a.v.turnKeys(a.v.rows());
  for (const i of pinned) { a.v.sel = keys[i]; a.v.action("pin", a.cx); }
  await saved();
  const b = await pane(file);
  await until(() => b.v.pinsRead && b.v.pinnedList().length === pinned.length, "the other pane's pins");
  return { a, b, keys };
}
const pinIn = ({ v, cx }, key) => { v.sel = key; v.action("pin", cx); };
// The pane reads on in its open pinned turn: the place moves, and is saved a moment later.
function scroll({ v }, key) {
  v.sel = key;
  v.open.add(key);
  v.rows();
  v.placeHold = null;
  v.placeBase = null;
  v.topKey = `md:${key}:0.1`;
  v.trackPlace();
  expect(v.pinDueAt).not.toBe(null);
}
const numbers = (j) => allPins(j).map((p) => p.n).sort((x, y) => x - y);
const nOf = (key) => Number(key.split(":")[1]);

for (const told of [false, true]) {
  const when = told ? "that heard of it" : "that has not heard of it";
  const hear = async ({ v, cx }) => { if (told) { v.readPins(cx); await until(() => v.pinRaw === recordFiles[PINS], "the other pane's save read"); } };

  test(`a pin made in one pane stays when the other, ${when}, saves a place it scrolled to`, async () => {
    const { a, b, keys } = await two([0]);
    scroll(a, keys[0]);
    pinIn(b, keys[1]);
    await saved();
    await hear(a);
    a.v.savePins(a.cx);
    const j = await saved();
    expect(numbers(j)).toEqual([nOf(keys[0]), nOf(keys[1])]);
    expect(allPins(j).find((p) => p.n === nOf(keys[0])).anchor).toEqual(["md", "0.1"]);
    expect(a.v.pinnedList().length).toBe(2);
  });

  test(`a turn unpinned in one pane stays unpinned when the other, ${when}, saves a place it scrolled to`, async () => {
    const { a, b, keys } = await two([0, 1]);
    scroll(a, keys[0]);
    pinIn(b, keys[0]);
    await saved();
    await hear(a);
    a.v.savePins(a.cx);
    expect(numbers(await saved())).toEqual([nOf(keys[1])]);
    expect(a.v.pinnedList().length).toBe(1);
  });
}

// Runs `edit` as the next text goes to the disk; what the file holds once every save has ended.
async function duringWrite(save, edit) {
  let text = recordFiles[PINS];
  let once = true;
  Object.defineProperty(recordFiles, PINS, {
    configurable: true, enumerable: true, get: () => text,
    set(x) { text = x; if (once) { once = false; edit(); } },
  });
  try { save(); await pinsIdle(); } finally { delete recordFiles[PINS]; }
  expect(once).toBe(false);
  return JSON.parse(text);
}

test("a pin made and one removed while the pane's own save is being written both reach the file, with the other pane's", async () => {
  const { a, b, keys } = await two([0, 1]);
  scroll(a, keys[0]);
  pinIn(b, keys[2]);
  await saved();
  const j = await duringWrite(() => a.v.savePins(a.cx), () => { pinIn(a, keys[1]); pinIn(a, keys[3]); });
  expect(numbers(j)).toEqual([0, 2, 3].map((i) => nOf(keys[i])));
  expect(a.v.pinnedList().length).toBe(3);
});

test("a pin removed again while the save that adds it is being written stays removed", async () => {
  const { a, b, keys } = await two([0]);
  pinIn(b, keys[1]);
  await saved();
  const j = await duringWrite(() => pinIn(a, keys[2]), () => pinIn(a, keys[2]));
  expect(numbers(j)).toEqual([0, 1].map((i) => nOf(keys[i])));
  expect(a.v.pinnedList().length).toBe(2);
});

test("a pin made in the pane's other session while a save is on its way is kept", async () => {
  const { a, keys } = await two([0]);
  const { v, cx } = a;
  v.sel = keys[1];
  v.action("pin", cx);
  // Not saved yet by the save above, which took its sessions before this one had a pin.
  v.pinStore.sessions["codex:other"] = { at: Date.now(), pins: [{ id: "elsewhere", n: 1, text: "made up" }] };
  v.pinChanged("codex:other", cx);
  const j = await saved();
  expect(j.sessions["codex:other"]?.pins.map((p) => p.id)).toEqual(["elsewhere"]);
  expect(v.pinStore.sessions["codex:other"].pins.length).toBe(1);
});

test("a pane closed as it saves keeps the pin another pane made", async () => {
  const { a, b, keys } = await two([0]);
  pinIn(b, keys[1]);
  await saved();
  pinIn(a, keys[2]);
  a.v.forget();
  expect(numbers(await saved())).toEqual([0, 1, 2].map((i) => nOf(keys[i])));
});

test("a pin removed while the save that adds it is being written stays removed when the pane closes at once, and the other pane's pin stays", async () => {
  const { a, b, keys } = await two([0]);
  pinIn(b, keys[1]);
  await saved();
  const j = await duringWrite(() => pinIn(a, keys[2]), () => { pinIn(a, keys[2]); a.v.forget(); });
  expect(numbers(j)).toEqual([0, 1].map((i) => nOf(keys[i])));
});

test("a pin made while a save of only a pin's number is being read is kept", async () => {
  const { a, keys } = await two([0]);
  const { v, cx } = a;
  const k = v.sessionKey(v.current());
  const { id } = v.pinStore.sessions[k].pins[0];
  v.pinNums.set(`${k} ${id}`, { k, id, n: nOf(keys[0]) });
  v.savePins(cx);
  pinIn(a, keys[1]);
  expect(numbers(await saved())).toEqual([0, 1].map((i) => nOf(keys[i])));
  expect(v.pinnedList().length).toBe(2);
});

test("a read of the file that gives nothing keeps the place that waits for its save", async () => {
  const { a, keys } = await two([0]);
  const { v, cx } = a;
  scroll(a, keys[0]);
  const text = recordFiles[PINS];
  delete recordFiles[PINS];
  v.readPins(cx);
  await until(() => v.pinRaw === null, "the read that gives nothing");
  expect(v.pinnedList().length).toBe(1);
  recordFiles[PINS] = text;
  v.savePins(cx);
  expect(allPins(await saved())[0].anchor).toEqual(["md", "0.1"]);
});

test("u after another pane pinned the turn again does not pin it twice", async () => {
  const { a, b, keys } = await two([0]);
  const hears = async ({ v, cx }, n) => { v.readPins(cx); await until(() => v.pinnedList().length === n, "the other pane's save read"); };
  pinIn(a, keys[0]);
  await saved();
  await hears(b, 0);
  pinIn(b, keys[0]);
  await saved();
  await hears(a, 1);
  a.v.undoUnpin(a.cx);
  expect(numbers(await saved())).toEqual([nOf(keys[0])]);
  expect(a.v.pinnedList().length).toBe(1);
});

test("a pin two panes brought to a copy of the session, under its old id and its new one, is one pin", async () => {
  const { a } = await two([0]);
  const { v, cx } = a;
  const s = v.current();
  s.leftFile = "/tmp/threads-demo/left.jsonl"; // the session the pane left for this copy
  const rec = v.pinStore.sessions[v.sessionKey(s)];
  const { id } = rec.pins[0];
  rec.pins.push({ ...rec.pins[0], id: `1|${id.split("|").slice(1).join("|")}` });
  v.pinChanged(v.sessionKey(s), cx);
  expect(v.pinnedList().length).toBe(1);
  v.savePins(cx);
  expect(allPins(await saved()).map((p) => p.id)).toEqual([id]);
});

test("a save after the file was deleted writes the session's pins as this pane has them", async () => {
  const { a, keys } = await two([0, 1]);
  scroll(a, keys[0]);
  delete recordFiles[PINS];
  a.v.savePins(a.cx);
  expect(numbers(await saved())).toEqual([0, 1].map((i) => nOf(keys[i])));
});

for (const rejected of [false, true]) {
  test(`a pin made just before the pane closes is kept after it read another pane's save${rejected ? ", when its first write is rejected" : ""}`, async () => {
    const { a, b, keys } = await two([0]);
    pinIn(b, keys[1]);
    await saved();
    a.v.readPins(a.cx);
    await until(() => a.v.pinnedList().length === 2, "the other pane's save read");
    if (rejected) {
      // Another program writes the file between the save's read and its write, once.
      let text = recordFiles[PINS];
      let reads = 0;
      Object.defineProperty(recordFiles, PINS, {
        configurable: true, enumerable: true, set(x) { text = x; },
        get() { if (++reads === 2) { text += "\n"; a.v.forget(); } return text; },
      });
      pinIn(a, keys[2]);
      await pinsIdle();
      expect(reads).toBeGreaterThan(2);
      delete recordFiles[PINS];
      recordFiles[PINS] = text;
    } else {
      pinIn(a, keys[2]);
      a.v.forget();
    }
    expect(numbers(await saved())).toEqual([0, 1, 2].map((i) => nOf(keys[i])));
  });
}
