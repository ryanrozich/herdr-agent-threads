// bun test: after a command from Herdr's command palette the Chat takes the keyboard again. When
// the palette was opened over a mod's pane, Herdr 0.1.21 closes it with the keyboard on nothing:
// the pane shows as focused, and in a real window no key did anything until a click.
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { IN_PALETTE } from "../mods/agent-threads/ui.js";
import { pinPane, setup } from "./render-harness.js";

setup();

// The Chat, its pane focused or not, with the keyboard on nothing in it. took: what took it.
async function chat({ focused = true } = {}) {
  const { v, cx } = await pinPane("--extra", "6");
  const took = [];
  const me = v.me.bind(v);
  v.me = () => ({ ...(me() ?? {}), focused });
  let on = false;
  v.h = { focus() { took.push("list"); on = true; }, is_focused: () => on };
  v.input.focus = () => { took.push("search"); };
  return { v, cx, took };
}

test("a command from the palette gives the list the keyboard again", async () => {
  const { v, cx, took } = await chat();
  v.command("outline", cx);
  expect(took).toEqual(["list"]);
  // It has it now: the next command leaves it there.
  v.command("agents", cx);
  expect(took).toEqual(["list"]);
});

test("with the search field open, a command from the palette gives the field the keyboard again", async () => {
  const { v, cx, took } = await chat();
  v.command("filter", cx);
  expect([v.filtering, took.at(-1)]).toEqual([true, "search"]);
  // The palette took the keyboard from the field.
  v.input.handlers.focus({}, cx);
  v.input.handlers.blur({}, cx);
  v.h.is_focused = () => false;
  took.length = 0;
  v.command("agents", cx);
  expect(took).toEqual(["search"]);
});

test("a field of the pane keeps the keyboard, and so does another pane", async () => {
  const typing = {
    "the search field, its words kept": (v, cx) => { v.query = "cart"; v.filtering = false; v.input.handlers.focus({}, cx); },
    "the quote key's field": (v) => { v.fieldFocused = "quote"; },
    "a reply's editor": (v) => { v.editorFocused = true; },
  };
  for (const [name, type] of Object.entries(typing)) {
    const { v, cx, took } = await chat();
    type(v, cx);
    v.command("agents", cx);
    expect([name, took]).toEqual([name, []]);
  }
  const { v, cx, took } = await chat({ focused: false });
  v.command("agents", cx);
  expect(took).toEqual([]);
});

// Herdr gives every copy of the mod the image viewer's commands too, the Chat behind it among them.
test("a command of the image viewer leaves the keyboard with the viewer", async () => {
  const { v, cx, took } = await chat();
  for (const c of ["galleryNext", "galleryPrev", "galleryClose", "galleryReply"]) v.command(c, cx);
  expect(took).toEqual([]);
});

test("the commands that give the keyboard back are the ones the palette lists", () => {
  const { palette } = JSON.parse(readFileSync(join(import.meta.dir, "../mods/agent-threads/mod.json"), "utf8"));
  const listed = palette.map((p) => p.command).filter((c) => c.startsWith("agent-threads.")).map((c) => c.slice("agent-threads.".length));
  expect([...IN_PALETTE].sort()).toEqual(listed.sort());
});
