// bun test: what a connection of one test still does after the harness was reset does not show in
// the next test's wsLog and wsSockets (test/render-harness.js). A write settles WS_WRITE_MS late,
// so the last one of a test settled in the log of the test after it when that one started at once.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { reset, setup, wsLog, wsSockets, WS_WRITE_MS } from "./render-harness.js";

setDefaultTimeout(TEST_LIMIT_MS);
setup();

const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (req, s) => (s.upgrade(req) ? undefined : new Response("", { status: 400 })),
  websocket: { message(ws, m) { ws.send(m); } },
});
afterAll(() => server.stop(true));
const url = `ws://127.0.0.1:${server.port}`;
const connect = async () => (await import("websocket")).WebSocket.connect(url);
const kinds = () => wsLog.map((e) => e.kind);

test("a write of the test before settles for its writer, and is not in the log of the test that runs then", async () => {
  const a = await connect();
  const late = a.write('{"id":1}');
  expect(kinds()).toEqual(["connect", "write"]);
  reset();
  await late;
  expect(wsLog).toEqual([]);
  // The test that runs then has its own, all of it.
  const b = await connect();
  const t = performance.now();
  await b.write('{"id":2}');
  expect(performance.now() - t).toBeGreaterThan(WS_WRITE_MS - 5);
  expect(await b.read()).toBe('{"id":2}');
  expect(kinds()).toEqual(["connect", "write", "settled", "read"]);
  expect(wsLog.map((e) => e.sock)).toEqual([0, 0, 0, 0]);
});

test("a connection that opens only after the reset is none of the test that runs then", async () => {
  const opening = connect().then(() => "open", (e) => e.message);
  // Only until the connect is made: a wait for a clock would let it open. 100 turns are plenty.
  for (let i = 0; i < 100 && !wsLog.length; i++) await Promise.resolve();
  expect(kinds()).toEqual(["connect"]);
  reset();
  expect(await opening).toBe("WebSocket connect failed");
  expect([wsSockets.length, kinds()]).toEqual([0, []]);
});
