// bun test: what opening a long session on another machine costs over a slow link, in calls, bytes
// and time, on the real session server behind a link that carries so many bytes a second
// (test/slow-link.js).
import { afterEach, expect, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { setup } from "./render-harness.js";
import { machine, newWindow, open, session, slowLink, total, turn, until } from "./slow-link.js";
import { parseSeq } from "../mods/agent-threads/server/protocol.js";

setup();
let ends = [];
afterEach(async () => { for (const f of ends.reverse()) await f(); ends = []; newWindow(); });

const report = (what, L, p) => console.log(`slow-open: ${what}: first turns ${p.first} ms, ${p.v.current()?.turns.length} held, ${L.calls.length} calls, ${total(L.calls, "up")} up, ${total(L.calls, "down")} down\n${L.calls.map((c) => `  ${c.name} +${c.ms} up ${c.up} down ${c.down}${c.late ? " LATE" : ""}`).join("\n")}`);
// A machine with body as its session, its scripts and its server in place, and a slow link to it.
async function warm(body, link) {
  const m = machine(body);
  ends.push(() => m.end());
  const L = await slowLink({ rtt: 1, bw: 1e9 });
  const p = await open();
  await until(() => p.v.current().loaded && !p.v.reading);
  p.close();
  newWindow();
  L.clear();
  L.set(link);
  return { m, L };
}

test("a long session opens over a link of 20 KB/s, where its 50 newest turns take longer than Herdr lets a call run", async () => {
  const { L } = await warm(session(60, 25), { rtt: 300, bw: 20000 });
  const p = await open({ ms: 120000 });
  ends.push(() => p.close());
  report("20 KB/s", L, p);
  expect(p.first).not.toBe(null);
  expect(L.calls.find((c) => c.name === "rpc turns end").down).toBeLessThan(110000);
  expect(L.calls.filter((c) => c.late)).toEqual([]);
}, 90000);

test("a turn larger than a page opens too, alone", async () => {
  const { L } = await warm(session(12, 5) + turn(13, 5, 800000), { rtt: 300, bw: 20000 });
  const p = await open({ ms: 120000 });
  ends.push(() => p.close());
  report("20 KB/s, one large turn", L, p);
  expect(p.first).not.toBe(null);
  expect(L.calls.filter((c) => c.late)).toEqual([]);
}, 120000);

test("the pages before a first page held to bytes come after it, a few at most, each as small", async () => {
  const { L } = await warm(session(60, 25), { rtt: 300, bw: 50000 });
  const p = await open();
  ends.push(() => p.close());
  const n = p.v.current().turns.length;
  report("50 KB/s", L, p);
  expect(n).toBeLessThan(20);
  expect(await until(() => p.v.current().turns.length >= 20)).toBe(true);
  const pages = L.calls.filter((c) => c.name.startsWith("rpc turns end"));
  expect(pages.length).toBeLessThanOrEqual(5);
  for (const c of pages) expect(c.down).toBeLessThan(110000);
  expect(p.v.follow).toBe(true);
}, 60000);

test("a new window reads a session there three calls after it opens: the machine's hello, the session, its newest turns", async () => {
  const { L } = await warm(session(8, 3), { rtt: 300, bw: 1e6 });
  const p = await open();
  ends.push(() => p.close());
  report("a new window", L, p);
  // hc get goes out with the hello, and nothing waits for it alone.
  expect(L.calls.map((c) => c.name).filter((n) => n !== "rpc follow").slice(0, 4)).toEqual(["hc get", "hello", "locate.sh session", "rpc turns end"]);
  expect(L.calls.filter((c) => c.name === "rpc hello")).toEqual([]);
  expect(p.v.current().srv).toBe(true);
}, 60000);

test("a second pane of the window asks for no hello, and a machine whose server has ended starts one from the hello's own answer", async () => {
  const { m, L } = await warm(session(8, 3), { rtt: 300, bw: 1e6 });
  const p = await open();
  p.close();
  L.clear();
  const q = await open();
  q.close();
  expect(L.calls.map((c) => c.name).filter((n) => /hello/.test(n))).toEqual([]);
  await m.end();
  newWindow();
  L.clear();
  const r = await open();
  ends.push(() => r.close());
  report("a new window, no server there", L, r);
  const names = L.calls.map((c) => c.name);
  expect(names.slice(names.indexOf("hello") + 1).find((n) => n !== "hc get")).toBe("hc run");
  expect(r.v.current().srv).toBe(true);
}, 90000);

test("a new window on a machine whose session server hangs starts no second one, and shows the session read without it", async () => {
  const { m, L } = await warm(session(8, 3), { rtt: 300, bw: 1e6 });
  const servers = [...m.terms.values()];
  expect(servers.length).toBe(1);
  servers[0].kill("SIGSTOP");
  ends.push(() => servers[0].kill("SIGCONT"));
  const p = await open({ ms: 120000 });
  ends.push(() => p.close());
  report("a new window, a server that hangs", L, p);
  expect(p.first).not.toBe(null);
  expect(p.v.current().srv).toBeFalsy();
  expect(L.calls.map((c) => c.name)).not.toContain("hc run");
}, 120000);

test("a pane that follows and held 50 turns stays at the newest when its server is replaced: it comes back with few turns, in small pages, and fills again", async () => {
  const { m, L } = await warm(session(60, 25), { rtt: 1, bw: 1e9 });
  const p = await open();
  ends.push(() => p.close());
  const s = p.v.current();
  // A reader at the oldest turn held has the pages before come, until the pane holds 50.
  const up = setInterval(() => { Object.assign(p.v, { follow: false, toBottom: false, topKey: "skip:0:head" }); p.cx.notifyHook(); }, 30);
  const full = await until(() => s.turns.length >= 50, 30000);
  clearInterval(up);
  expect(full).toBe(true);
  Object.assign(p.v, { follow: true, sel: null, toBottom: true });
  p.cx.notifyHook();
  await until(() => !p.v.reading);
  const gen = () => parseSeq(s.cursor?.seq)?.gen;
  const was = gen();
  L.clear();
  await m.end();
  appendFileSync(m.file, turn(61, 5));
  expect(await until(() => gen() && gen() !== was, 40000)).toBe(true);
  expect(s.turns.at(-1).prompt).toStartWith("prompt 61.");
  expect(await until(() => s.turns.length >= 20)).toBe(true);
  expect(p.v.follow).toBe(true);
  const pages = L.calls.filter((c) => c.name.startsWith("rpc turns end"));
  expect(pages.length).toBeGreaterThan(1);
  for (const c of pages) expect(c.down).toBeLessThan(110000);
}, 120000);

test("a long reply comes packed, at under half its bytes, with the same turns; this computer unable to unpack it asks once more, plain, and only plain after", async () => {
  const { L } = await warm(session(60, 25), { rtt: 1, bw: 1e9 });
  const read = async () => {
    newWindow();
    L.clear();
    const p = await open();
    await until(() => p.v.current().turns.length >= 20);
    const got = JSON.stringify(p.v.current().turns.slice(-20).map((t) => [t.prompt, t.text, t.steps]));
    p.close();
    return { got, pages: L.calls.filter((c) => c.name.startsWith("rpc turns end")).map((c) => c.down) };
  };
  const packed = await read();
  L.here = (args) => (String(args[1]).includes("base64 --decode") ? { code: 127, stdout: "", stderr: "gunzip: not found" } : null);
  const plain = await read();
  L.here = null;
  expect(plain.got).toBe(packed.got);
  console.log(`slow-open: pages packed ${packed.pages}, plain ${plain.pages}`);
  // The first page came twice, packed and then plain; none after it was packed.
  expect(plain.pages[0]).toBeLessThan(plain.pages[1] / 2);
  expect(Math.min(...plain.pages.slice(1))).toBeGreaterThan(Math.max(...packed.pages));
}, 90000);

test("a script there from before -z refuses it: the pane asks plain, and reads the session through the server as before", async () => {
  const { L } = await warm(session(8, 3), { rtt: 1, bw: 1e9 });
  L.there = (args) => (args[2] === "-z" ? { code: 2, stdout: "", stderr: "usage" } : null);
  const p = await open();
  ends.push(() => p.close());
  expect(p.v.current().turns.length).toBe(8);
  expect(p.v.current().srv).toBe(true);
  // One refusal for the window.
  expect(L.calls.filter((c) => c.name === "rpc turns end").length).toBe(2);
}, 60000);

test("the scripts go to a new machine packed, at under half their bytes, and as they are to one that cannot unpack them", async () => {
  const first = async (there) => {
    newWindow();
    const m = machine(session(3, 2));
    ends.push(() => m.end());
    const L = await slowLink({ rtt: 1, bw: 1e9 });
    L.there = there;
    const p = await open();
    expect(p.v.current().srv).toBe(true);
    p.close();
    return L.calls.filter((c) => c.name === "scripts").map((c) => c.up);
  };
  const packed = await first(null);
  const plain = await first((args) => (args[0] === "-c" && String(args[1]).includes("base64 --decode") ? { code: 4, stdout: "", stderr: "" } : null));
  console.log(`slow-open: scripts packed ${packed}, plain ${plain}`);
  expect(packed.length).toBe(1);
  expect(plain.length).toBe(2);
  expect(packed[0]).toBeLessThan(plain[1] / 2);
}, 90000);

test("a step of a long running turn comes packed with the follow that waited for it, at under half its bytes", async () => {
  const step = async (there) => {
    const { m, L } = await warm(session(3, 60), { rtt: 1, bw: 1e9 });
    L.there = there;
    const p = await open();
    await until(() => p.v.current().loaded && !p.v.reading && L.calls.some((c) => c.name === "rpc follow"));
    appendFileSync(m.file, turn(4, 60));
    // The step itself: an older page that comes in meanwhile makes the session longer too.
    const most = () => L.calls.filter((c) => c.name === "rpc follow").reduce((n, c) => Math.max(n, c.down), 0);
    expect(await until(() => most() > 2000, 20000)).toBe(true);
    const down = most();
    p.close();
    await m.end();
    return down;
  };
  const packed = await step(null);
  // A script there from before -z.
  const plain = await step((args) => (args[2] === "-z" ? { code: 2, stdout: "", stderr: "usage" } : null));
  console.log(`slow-open: a step packed ${packed}, plain ${plain}`);
  expect(packed).toBeGreaterThan(2000);
  expect(packed).toBeLessThan(plain / 2);
}, 90000);

for (const [what, lost] of [
  ["that could not run", () => { throw new Error("hc: the link dropped"); }],
  ["that ended with an error", () => ({ code: 5, stdout: "", stderr: `${JSON.stringify({ error: { kind: "timeout", message: "no answer in time" } })}\n` })],
]) test(`a first question about the terminal ${what} is asked again, and the pane opens`, async () => {
  const { L } = await warm(session(8, 3), { rtt: 1, bw: 1e9 });
  let n = 0;
  L.get = () => (n++ ? null : lost());
  const p = await open({ ms: 20000 });
  ends.push(() => p.close());
  expect(p.first).not.toBe(null);
  expect(n).toBeGreaterThan(1);
  expect(p.v.current().turns.length).toBe(8);
}, 60000);

test("a pane that cannot ask about its terminal says the machine can't be reached, and opens once it can", async () => {
  const { L } = await warm(session(8, 3), { rtt: 1, bw: 1e9 });
  let up = false;
  L.get = () => { if (up) return null; throw new Error("hc: the link dropped"); };
  const p = await open({ ms: 1000 });
  ends.push(() => p.close());
  expect(await until(() => p.v.res?.unreachable, 20000)).toBe(true);
  expect(p.v.res.why).toContain("the link dropped");
  up = true;
  expect(await until(() => p.v.current()?.turns.length === 8, 30000)).toBe(true);
}, 60000);

test("the reason a machine can't be reached is Herdr's own sentence, however long its error is", async () => {
  const { L } = await warm(session(8, 3), { rtt: 1, bw: 1e9 });
  const message = "far is unreachable: cannot reach its core over the network";
  L.get = () => ({ code: 5, stdout: "", stderr: `${JSON.stringify({ error: { hint: `hc machine ls shows when it comes back${" and more".repeat(20)}`, kind: "unavailable", message } })}\n` });
  const p = await open({ ms: 1000 });
  ends.push(() => p.close());
  expect(await until(() => p.v.res?.unreachable, 20000)).toBe(true);
  expect(p.v.res.why).toBe(message);
}, 60000);
