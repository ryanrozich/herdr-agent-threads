// bun test: what opening a long session on another machine costs over a slow link, in calls, bytes
// and time, on the real session server behind a link that carries so many bytes a second
// (test/slow-link.js).
import { afterEach, expect, test } from "bun:test";
import { setup } from "./render-harness.js";
import { machine, newWindow, open, session, slowLink, total, turn, until } from "./slow-link.js";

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
