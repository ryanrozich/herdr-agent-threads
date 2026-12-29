// agent-threads session server: the process that writes one export for server/export.js. It runs
// the command line's export (core/atif.js main) and prints the trajectory in parts, a line each, so
// the server never parses a whole one. Exit codes: main's own (0, 2, 3 for no transcript), 5 for
// a session with no turns, 70 for a fault, with its message on stderr.
import { main } from "../core/atif.js";

// A field with more bytes of JSON than this goes on a line of its own, and null in its place, so
// the fields that stay leave room for steps in the smallest page a client may ask for.
const FIELD_MAX = 4096;
const NO_TURNS = 5;
const FAULT = 70;

function print(t) {
  const big = [];
  const head = {};
  for (const [k, v] of Object.entries(t)) {
    const json = k === "steps" ? "[]" : JSON.stringify(v);
    const large = Buffer.byteLength(json) > FIELD_MAX;
    if (large) big.push([k, json]);
    head[k] = large ? "null" : json;
  }
  // The text on both sides of the steps: built from the fields before them and after them, so
  // no text inside the session can be taken for the place.
  const keys = Object.keys(head);
  const side = (list) => list.map((k) => `${JSON.stringify(k)}:${head[k]}`).join(",");
  const i = keys.indexOf("steps");
  const pre = side(keys.slice(0, i));
  const post = side(keys.slice(i + 1));
  const out = [JSON.stringify({ before: `{${pre}${pre ? "," : ""}"steps":`, after: `${post ? "," : ""}${post}}`, big: big.map(([k]) => k) })];
  for (const [, json] of big) out.push(json);
  for (const st of t.steps) out.push(JSON.stringify(st));
  process.stdout.write(`${out.join("\n")}\n`);
}

try {
  const code = await main(process.argv.slice(2), print);
  process.exitCode = code === 1 ? NO_TURNS : code;
} catch (err) {
  console.error(String(err?.message ?? err));
  process.exitCode = FAULT;
}
