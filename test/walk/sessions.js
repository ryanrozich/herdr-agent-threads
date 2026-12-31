// The made-up sessions of test/release-walk.js, as Claude Code writes them. The same text each time.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const uuid = (n) => `00000000-0000-4000-c000-${String(n).padStart(12, "0")}`;
const WORDS = "the cart total is checked again after each change of a price or a tax rate and the line keeps its cents".split(" ");
// Numbers that look uneven, the same on every run.
function uneven(seed) {
  let x = seed;
  return (n) => { x = (x * 1103515245 + 12345) % 2147483648; return Math.floor((x / 2147483648) * n); };
}

export function writer(seed = 7) {
  const pick = uneven(seed);
  let n = 0, last = null, ms = Date.UTC(2026, 10, 2, 8);
  const text = (words) => Array.from({ length: words }, () => WORDS[pick(WORDS.length)]).join(" ");
  const line = (type, message, more = {}) => {
    const l = { parentUuid: last, isSidechain: false, userType: "external", cwd: "/w/shop", sessionId: uuid(0), version: "2.1.350", gitBranch: "main", type, message, uuid: uuid(++n), timestamp: new Date(ms).toISOString(), ...more };
    last = l.uuid;
    return `${JSON.stringify(l)}\n`;
  };
  const usage = () => ({ input_tokens: 4, output_tokens: 40 + pick(900), cache_read_input_tokens: 20000 + pick(60000), cache_creation_input_tokens: pick(3000) });
  const said = (content, stop, id = n) => line("assistant", { id: `msg_${id}`, model: "claude-opus-5-6", role: "assistant", type: "message", content: [content], stop_reason: stop, usage: usage() }, { requestId: `req_${id}` });
  return {
    // One turn: a question, some calls with their results, an answer (thought: its thinking, in the same response).
    turn(ask = text(8 + pick(30)), answer = text(20 + pick(160)), calls = Math.min(40, Math.floor(-3 * Math.log(1 - pick(1000) / 1000))), result = () => text(20 + pick(700)), thought = null) {
      ms += [5, 40, 300, 2400][pick(4)] * 1000;
      let out = line("user", { role: "user", content: ask }, { origin: { kind: "human" }, promptSource: "typed" });
      for (let i = 0; i < calls; i++) {
        const id = `toolu_${n}`;
        ms += (1 + pick(6)) * 1000;
        out += said({ type: "tool_use", id, name: "Bash", input: { command: `bun test ./test/cart-${i}.test.js`, description: "Run one test file" } }, "tool_use");
        ms += [1, 2, 9, 70][pick(4)] * 1000;
        out += line("user", { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: result() }] });
      }
      ms += (2 + pick(50)) * 1000;
      const id = n;
      if (thought) out += said({ type: "thinking", thinking: thought, signature: "made-up" }, null, id);
      return out + said({ type: "text", text: answer }, "end_turn", id);
    },
  };
}

// The parts of one more turn that is written bit by bit: a question, calls with their results, an answer.
export function growing(dir, name, w, calls) {
  const parts = w.turn(undefined, undefined, calls).trimEnd().split("\n");
  const out = [parts[0], ...Array.from({ length: calls }, (_, i) => parts.slice(1 + 2 * i, 3 + 2 * i).join("\n")), parts.at(-1)];
  for (const [i, p] of out.entries()) writeFileSync(join(dir, `${name}.${i + 1}`), `${p}\n`);
  return out.length;
}

// A session of so many turns in dir as <name>.jsonl, and more turns to add later as <name>.1 and on.
// grow: the ones to add are the parts of one turn with so many calls.
export function session(dir, name, turns, more = 0, grow = 0) {
  const w = writer();
  let out = "";
  for (let i = 0; i < turns; i++) out += w.turn();
  const file = join(dir, `${name}.jsonl`);
  writeFileSync(file, out);
  if (grow) growing(dir, name, w, grow);
  for (let i = 1; i <= more; i++) writeFileSync(join(dir, `${name}.${i}`), w.turn());
  return file;
}

// One turn whose answer is a long link and a line of text to copy, and its thinking another link and line (as wide).
export const LINK = "https://example.com/the-guide-for-the-cart";
export const COPIED = "COPYSTART the total is checked again COPYEND";
export const THOUGHT = { link: `${LINK}-as-thought`, text: "COPYSTART again the total is checked COPYEND" };
export function links(dir) {
  const w = writer();
  const wide = "this whole line is one link to the guide for the cart";
  const file = join(dir, "links.jsonl");
  const both = (link, text) => `[${wide}](${link})\n\n${text}`;
  writeFileSync(file, w.turn("Explain the cart", both(LINK, COPIED), 1, () => "18 pass", both(THOUGHT.link, THOUGHT.text)));
  return file;
}
