// bun test: a pasted image in a session on another machine. The machine's session server gives
// a prompt's images in pages (op image, server/image.js), each reply well under the reply limit;
// the pane hands each page to imagecache.sh, which keeps the finished file in this computer's
// image cache (trimmed to a size), and the tile shows it as a local session's. While it loads
// the tile says so, and when it cannot be loaded it says that. Every image here is made in the
// test: a PNG of generated pixels, never a real one.
import { test, expect, afterEach } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { CAP, capabilities, check, IMAGE_PAGE_MAX, IMAGE_PAGE_MIN, OPS } from "../mods/agent-threads/server/protocol.js";
import { REMOTE_FILES, fetchImages, imageArgs, imageFolder, imageLines, IMG_ARG } from "../mods/agent-threads/remote.js";
import { setup, fakeMachine, fixture, frame, makeCx, unsliced, Threads, H, app } from "./render-harness.js";
import { fakeServers } from "./server-route.js";
import { slug } from "../mods/agent-threads/session.js";

setup();

const root = join(import.meta.dir, "..");
const modDir = join(root, "mods/agent-threads");
const cacheSh = join(modDir, "imagecache.sh");
const serverJs = join(modDir, "server/index.js");
const U = "00000000-0000-4000-8000-000000000041";
const SID = "00000000-0000-4000-8000-000000000031";

// A PNG of w x h generated pixels (seeded noise, so it does not compress away).
function crc32(buf) {
  let c = ~0;
  for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
  return ~c >>> 0;
}
function png(w, h, seed = 1) {
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, "latin1");
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, tail]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const raw = Buffer.alloc(h * (1 + w * 3));
  let x = seed >>> 0 || 1;
  for (let i = 0; i < raw.length; i++) { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; raw[i] = i % (1 + w * 3) === 0 ? 0 : x >>> 24; }
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const tmp = (name) => mkdtempSync(join(tmpdir(), `threads-rimg-${name}-`));
const jsonl = (lines) => { const f = join(tmp("t"), `${SID}.jsonl`); writeFileSync(f, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`); return f; };
const claudeLine = (u, images, text = "Look [Image #1]") => ({ type: "user", uuid: u, parentUuid: null, sessionId: SID, timestamp: "2026-11-01T09:00:00.000Z",
  message: { role: "user", content: [{ type: "text", text }, ...images.map((b) => ({ type: "image", source: { type: "base64", media_type: "image/png", data: b.toString("base64") } }))] } });

let servers = [];
let views = [];
let fakes = [];
afterEach(() => {
  for (const v of views) { try { v.close(); } catch { /* closed already */ } }
  views = [];
  for (const f of fakes) f.close();
  fakes = [];
  for (const s of servers) s.close();
  servers = [];
});
async function server() {
  const { createServer } = existsSync(serverJs) ? await import(serverJs) : {};
  const s = createServer({ hash: "t" });
  servers.push(s);
  let id = 0;
  return async (fields) => { const line = await s.handle({ id: ++id, v: 1, ...fields }); return { line, r: JSON.parse(line) }; };
}
// Every page of image i, joined.
async function whole(ask, addr, i, max) {
  const parts = [];
  let at = 0;
  let pages = 0;
  for (;;) {
    const { line, r } = await ask({ op: "image", ...addr, i, at, ...(max ? { max } : {}) });
    expect(Buffer.byteLength(line) + 1).toBeLessThanOrEqual(CAP);
    if (!r.ok?.data) return { bytes: null, r, pages };
    const b = Buffer.from(r.ok.data, "base64");
    parts.push(b);
    at += b.length;
    pages++;
    if (at >= r.ok.of) return { bytes: Buffer.concat(parts), r, pages };
  }
}
const cache = (...args) => spawnSync("sh", [cacheSh, ...args], { encoding: "utf8" });

test("image is an op of the protocol, and server/image.js goes to the machine with the server", () => {
  expect(OPS).toContain("image");
  expect(REMOTE_FILES).toContain("server/image.js");
  // imagecache.sh runs on this computer only.
  expect(REMOTE_FILES).not.toContain("imagecache.sh");
  const req = { id: 1, v: 1, op: "image", file: "/x/a.jsonl", harness: "claude", u: U, i: 0 };
  expect(check(req)).toBe(null);
  expect(check({ ...req, at: 3072, max: IMAGE_PAGE_MIN })).toBe(null);
  for (const bad of [{ u: "" }, { u: "a b" }, { u: "../x" }, { u: 3 }, { i: -1 }, { i: 1.5 }, { i: undefined }, { at: -1 }, { max: IMAGE_PAGE_MIN - 1 }, { max: IMAGE_PAGE_MAX + 1 }]) {
    expect(check({ ...req, ...bad })?.code, JSON.stringify(bad)).toBe("bad_request");
  }
});

test("image in version 2: a field it does not have is refused by name, hello lists its bounds, and a prompt that is not there says not to ask again", async () => {
  const req = { id: 1, v: 2, op: "image", file: "/x/a.jsonl", harness: "claude", u: U, i: 0, at: 0, max: IMAGE_PAGE_MIN, deadline_ms: 1000 };
  expect(check(req)).toBe(null);
  expect(check({ ...req, n: 1 })?.message).toContain('"n"');
  expect(check({ ...req, v: 1, n: 1 })).toBe(null);
  expect(capabilities().image).toEqual({ rev: 1, max_min: IMAGE_PAGE_MIN, max_max: IMAGE_PAGE_MAX });
  const ask = await server();
  expect((await ask({ op: "hello" })).r.ok?.capabilities?.image?.rev).toBe(1);
  const file = jsonl([claudeLine(U, [png(4, 4, 3)])]);
  const addr = { v: 2, op: "image", file, harness: "claude" };
  const got = (await ask({ ...addr, u: U, i: 0 })).r;
  expect(got.v).toBe(2);
  expect(got.ok?.count).toBe(1);
  // Neither error is worth the same request again.
  expect((await ask({ ...addr, u: "00000000-0000-4000-8000-000000000049", i: 0 })).r).toMatchObject({ v: 2, error: { code: "read_failed", retry: "no" } });
  expect((await ask({ ...addr, u: U, i: 5 })).r).toMatchObject({ v: 2, error: { code: "bad_request", retry: "no" } });
}, 30000);

test("the server gives a Claude prompt's images in pages that join into the image's own bytes", async () => {
  const a = png(40, 30, 7);
  const b = png(64, 64, 9);
  expect(b.length).toBeGreaterThan(9000);
  const file = jsonl([claudeLine("00000000-0000-4000-8000-000000000040", [png(4, 4, 3)]), claudeLine(U, [a, b])]);
  const ask = await server();
  const addr = { file, harness: "claude", u: U };
  const one = await whole(ask, addr, 0, IMAGE_PAGE_MIN);
  expect(one.bytes?.equals(a)).toBe(true);
  expect(one.r.ok).toMatchObject({ u: U, i: 0, count: 2, mt: "image/png", of: a.length });
  const two = await whole(ask, addr, 1, IMAGE_PAGE_MIN);
  expect(two.bytes?.equals(b)).toBe(true);
  expect(two.pages).toBe(Math.ceil(b.length / IMAGE_PAGE_MIN));
  // With no max, a small image is one page.
  expect((await whole(ask, addr, 1)).pages).toBe(1);
  // An image past the last, and a line that is not there.
  expect((await ask({ op: "image", ...addr, i: 2 })).r.error?.code).toBe("bad_request");
  expect((await ask({ op: "image", ...addr, u: "00000000-0000-4000-8000-000000000049", i: 0 })).r.error?.code).toBe("read_failed");
  expect((await ask({ op: "image", ...addr, file: join(tmp("none"), "gone.jsonl"), i: 0 })).r.error?.code).toBe("read_failed");
}, 30000);

test("a large image goes in several replies, each under the reply limit", async () => {
  const big = png(700, 600, 11);
  expect(big.length).toBeGreaterThan(1200000);
  const file = jsonl([claudeLine(U, [big])]);
  const ask = await server();
  const got = await whole(ask, { file, harness: "claude", u: U }, 0);
  expect(got.bytes?.equals(big)).toBe(true);
  expect(got.pages).toBeGreaterThan(2);
  // The largest page a request may ask for still fits.
  expect((await whole(ask, { file, harness: "claude", u: U }, 0, IMAGE_PAGE_MAX)).bytes?.equals(big)).toBe(true);
}, 30000);

test("a Codex prompt's image is on the line before it, and a Pi prompt's in its own entry, with a paste whose temp file is gone", async () => {
  const a = png(20, 10, 5);
  const ask = await server();
  const codex = jsonl([
    { timestamp: "2026-11-01T09:00:00.000Z", ordinal: 4, type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "See" }, { type: "input_image", image_url: `data:image/png;base64,${a.toString("base64")}` }] } },
    { timestamp: "2026-11-01T09:00:00.100Z", ordinal: 5, type: "event_msg", payload: { type: "user_message", message: "See" } },
  ]);
  const c = await whole(ask, { file: codex, harness: "codex", u: "turn-0002_5" }, 0);
  expect(c.bytes?.equals(a)).toBe(true);
  expect((await ask({ op: "image", file: codex, harness: "codex", u: "turn-0002_x", i: 0 })).r.error?.code).toBe("read_failed");
  const clip = "/tmp/pi-clipboard-00000000-0000-4000-8000-0000000000ff.png";
  const pi = jsonl([{ type: "message", id: "e1f2", parentId: null, timestamp: "2026-11-01T09:00:00.000Z",
    message: { role: "user", content: [{ type: "text", text: `What is this ${clip}` }, { type: "image", data: a.toString("base64"), mimeType: "image/png" }, { type: "image", data: "AAAA", mimeType: "image/tiff" }] } }]);
  const addr = { file: pi, harness: "pi", u: "e1f2" };
  expect((await ask({ op: "image", ...addr, i: 0 })).r.ok).toEqual({ u: "e1f2", i: 0, count: 3, gone: true });
  expect((await whole(ask, addr, 1)).bytes?.equals(a)).toBe(true);
  expect((await ask({ op: "image", ...addr, i: 2 })).r.ok).toEqual({ u: "e1f2", i: 2, count: 3, none: true });
}, 30000);

test("imagecache.sh keeps an image from its pages, lists it afterwards, and refuses a page that does not follow or bytes that are no image", () => {
  const dir = tmp("cache");
  const a = png(64, 48, 2);
  const cut = 3000;
  const p1 = cache("part", dir, "on-1-s", `${U}-0.png`, "tok1", "0", String(a.length), a.subarray(0, cut).toString("base64"));
  expect([p1.status, p1.stdout.trim()]).toEqual([0, `{"at":${cut}}`]);
  expect(cache("have", dir, "on-1-s", U, "2").stdout).toBe("");
  // A page that does not start where the part ends.
  expect(cache("part", dir, "on-1-s", `${U}-0.png`, "tok1", "6000", String(a.length), "AAAA").status).toBe(5);
  // The rest, as two arguments.
  const rest = a.subarray(cut);
  const p2 = cache("part", dir, "on-1-s", `${U}-0.png`, "tok1", String(cut), String(a.length), rest.subarray(0, 3000).toString("base64"), rest.subarray(3000).toString("base64"));
  expect(p2.status).toBe(0);
  expect(JSON.parse(p2.stdout)).toMatchObject({ i: 0, file: `${U}-0.png` });
  expect(readFileSync(join(dir, "on-1-s", `${U}-0.png`)).equals(a)).toBe(true);
  expect(readdirSync(join(dir, "on-1-s"))).toEqual([`${U}-0.png`]);
  expect(imageLines(cache("have", dir, "on-1-s", U, "2").stdout).map((x) => [x.i, x.file])).toEqual([[0, `${U}-0.png`]]);
  // Bytes that are not the kind the name says are not kept.
  const junk = Buffer.from("not an image at all");
  expect(cache("part", dir, "on-1-s", `${U}-1.png`, "tok2", "0", String(junk.length), junk.toString("base64")).status).toBe(6);
  expect(readdirSync(join(dir, "on-1-s"))).toEqual([`${U}-0.png`]);
  // Names and folders that would leave the cache.
  for (const args of [["../x", `${U}-0.png`], ["on-1-s", "../a-0.png"], ["on-1-s", ".a-0.png"], ["on-1-s", "a-0.sh"], ["on-1-s", "a/b-0.png"]]) {
    expect(cache("part", dir, args[0], args[1], "tok", "0", "4", "AAAA").status, args.join(" ")).toBe(2);
  }
});

test("the cache is trimmed to its size, the image just kept staying", () => {
  const dir = tmp("trim");
  const imgs = [1, 2, 3, 4].map((n) => png(200, 150, n));
  expect(imgs[0].length).toBeGreaterThan(80000);
  const put = (n, kb) => spawnSync("sh", [cacheSh, "part", dir, "on-1-s", `${U}-${n}.png`, "tok", "0", String(imgs[n].length), ...imageArgs(imgs[n].toString("base64"))], { encoding: "utf8", env: { ...process.env, HERDR_THREADS_IMAGE_KB: String(kb) } });
  for (const n of [0, 1, 2]) expect(put(n, 204800).status).toBe(0);
  expect(readdirSync(join(dir, "on-1-s")).length).toBe(3);
  // 4 images of about 90 KB each do not fit in 200 KB.
  expect(put(3, 200).status).toBe(0);
  const left = readdirSync(join(dir, "on-1-s"));
  expect(left).toContain(`${U}-3.png`);
  expect(left.length).toBeLessThan(4);
});

test("fetchImages brings a prompt's images from the server into the cache, and takes the ones already there from it", async () => {
  const a = png(40, 30, 7);
  const b = png(64, 64, 9);
  const file = jsonl([claudeLine(U, [a, b])]);
  const ask = await server();
  const dir = tmp("fetch");
  const folder = imageFolder("m1", SID);
  expect(folder).toMatch(/^on-[0-9a-f]{8}-[0-9A-Za-z_-]+$/);
  expect(imageFolder("m2", SID)).not.toBe(folder);
  const asked = [];
  const run = () => fetchImages({
    u: U, count: 2,
    have: async () => { const r = cache("have", dir, folder, U, "2"); return { code: r.status, stdout: r.stdout }; },
    ask: async (i, at) => { asked.push([i, at]); const { r } = await ask({ op: "image", file, harness: "claude", u: U, i, at, max: IMAGE_PAGE_MIN }); if (r.error) throw new Error(r.error.code); return r.ok; },
    put: async (name, at, of, args) => { const r = cache("part", dir, folder, name, "tok", String(at), String(of), ...args); return { code: r.status, stdout: r.stdout }; },
  });
  const first = await run();
  expect(first.failed).toBe(false);
  expect(first.files).toEqual([{ i: 0, file: `${U}-0.png`, w: 40, h: 30 }, { i: 1, file: `${U}-1.png`, w: 64, h: 64 }]);
  expect(readFileSync(join(dir, folder, `${U}-1.png`)).equals(b)).toBe(true);
  expect(asked.filter(([i]) => i === 1).length).toBe(Math.ceil(b.length / IMAGE_PAGE_MIN));
  // A second time nothing is asked of the server.
  asked.length = 0;
  expect((await run()).files.map((f) => f.file)).toEqual([`${U}-0.png`, `${U}-1.png`]);
  expect(asked).toEqual([]);
}, 30000);

test("fetchImages says so when an image could not be loaded, and keeps the ones that were", async () => {
  const a = png(12, 12, 4);
  const dir = tmp("fail");
  const r = await fetchImages({
    u: U, count: 3,
    have: async () => ({ code: 0, stdout: "" }),
    ask: async (i, at) => {
      if (i === 0) throw Object.assign(new Error("the server said internal"), { code: "internal" });
      if (i === 2) return { u: U, i, count: 3, gone: true };
      return { u: U, i, count: 3, mt: "image/png", of: a.length, at, data: a.toString("base64") };
    },
    put: async (name, at, of, args) => { const p = cache("part", dir, "on-1-s", name, "tok", String(at), String(of), ...args); return { code: p.status, stdout: p.stdout }; },
  });
  expect(r.failed).toBe(true);
  expect(r.files.map((f) => [f.i, f.file ?? null, f.gone ?? false])).toEqual([[1, `${U}-1.png`, false], [2, null, true]]);
  // A page whose offset is not the one asked for, and a write that fails.
  const off = await fetchImages({ u: U, count: 1, have: async () => ({ code: 0, stdout: "" }), ask: async () => ({ mt: "image/png", of: 9, at: 3, data: "AAAA" }), put: async () => ({ code: 0, stdout: "" }) });
  expect(off).toMatchObject({ files: [], failed: true, fail: [0], final: [] });
  const full = await fetchImages({ u: U, count: 1, have: async () => ({ code: 0, stdout: "" }), ask: async (_i, at) => ({ mt: "image/png", of: 9, at, data: "AAAA" }), put: async () => ({ code: 5, stdout: "" }) });
  expect(full).toMatchObject({ files: [], failed: true, fail: [0], final: [] });
  // A page's base64 goes as arguments under the size one argument may have.
  const args = imageArgs("A".repeat(IMG_ARG * 2 + 8));
  expect(args.map((x) => x.length)).toEqual([IMG_ARG, IMG_ARG, 8]);
  expect(IMG_ARG % 4).toBe(0);
});

// ---- what the reviewers found ----
// Bytes that start like a JPEG, whatever a transcript calls them.
const jpeg = (n, seed = 7) => { const b = Buffer.alloc(n, seed); b.set([0xff, 0xd8, 0xff, 0xe0], 0); return b; };
const typedLine = (u, mt, buf) => ({ type: "user", uuid: u, parentUuid: null, sessionId: SID, timestamp: "2026-11-01T09:00:00.000Z",
  message: { role: "user", content: [{ type: "text", text: "Look [Image #1]" }, { type: "image", source: { type: "base64", media_type: mt, data: buf.toString("base64") } }] } });

test("an image the transcript calls a PNG but is a JPEG is served as what its bytes say, and loads into the cache", async () => {
  const img = jpeg(5000);
  const file = jsonl([typedLine(U, "image/png", img), typedLine("00000000-0000-4000-8000-000000000042", "image/png", Buffer.from("no image, though it is long enough to look at"))]);
  const ask = await server();
  const addr = { file, harness: "claude", u: U };
  const got = await whole(ask, addr, 0);
  expect(got.r.ok.mt).toBe("image/jpeg");
  expect(got.bytes.equals(img)).toBe(true);
  // Bytes that are none of the four kinds have nothing to give: the tile stays the plain icon.
  expect((await ask({ op: "image", file, harness: "claude", u: "00000000-0000-4000-8000-000000000042", i: 0 })).r.ok).toMatchObject({ none: true });
  const dir = tmp("label");
  const r = await fetchImages({
    u: U, count: 1,
    have: async () => { const h = cache("have", dir, "on-1-s", U, "1"); return { code: h.status, stdout: h.stdout }; },
    ask: async (i, at) => (await ask({ op: "image", ...addr, i, at })).r.ok,
    put: async (name, at, of, args) => { const p = cache("part", dir, "on-1-s", name, "tok", String(at), String(of), ...args); return { code: p.status, stdout: p.stdout }; },
  });
  expect(r).toMatchObject({ failed: false, fail: [], final: [] });
  expect(r.files.map((f) => f.file)).toEqual([`${U}-0.jpg`]);
  expect(readFileSync(join(dir, "on-1-s", `${U}-0.jpg`)).equals(img)).toBe(true);
}, 30000);

test("the server lets go of a prompt's image bytes two minutes after the last request, with no other request needed", async () => {
  const { imageStore, imagePage } = await import(join(modDir, "server/image.js"));
  const file = jsonl([claudeLine(U, [png(40, 30, 3)])]);
  let t = 1000;
  const due = [];
  const store = imageStore({ now: () => t, later: (ms, fn) => { due.push({ ms, fn }); return due.length; } });
  expect((await imagePage({ file, harness: "claude", u: U, i: 0 }, store)).of).toBeGreaterThan(0);
  expect(store.size).toBe(1);
  expect(due.length).toBe(1);
  expect(due[0].ms).toBeGreaterThanOrEqual(120000);
  // Asked for again a minute on: the look that was due finds it in use and comes back later.
  t += 60000;
  await imagePage({ file, harness: "claude", u: U, i: 0 }, store);
  t += 61000;
  due.shift().fn();
  expect(store.size).toBe(1);
  expect(due.length).toBe(1);
  t += 60000;
  due.shift().fn();
  expect(store.size).toBe(0);
  expect(due.length).toBe(0);
  // The real timer does not keep the server's process alive.
  const real = imageStore({ keepMs: 30 });
  await imagePage({ file, harness: "claude", u: U, i: 0 }, real);
  expect(await waitFor(() => real.size === 0, 80)).toBe(true);
}, 30000);

test("a transcript that could not be searched is an error to try again, not a prompt that is not there", async () => {
  const a = png(10, 10, 5);
  const file = jsonl([claudeLine(U, [a])]);
  const { createServer } = await import(serverJs);
  // A grep that fails (exit 2) on a file that is there: the line may well be in it.
  const bin = tmp("bin");
  writeFileSync(join(bin, "grep"), "#!/bin/sh\nexit 2\n", { mode: 0o755 });
  const broken = createServer({ hash: "t", env: { ...process.env, PATH: bin } });
  servers.push(broken);
  const r = JSON.parse(await broken.handle({ id: 1, v: 1, op: "image", file, harness: "claude", u: U, i: 0 }));
  expect(r.error?.code).toBe("internal");
  // No such line, and no such file: read_failed, which the pane takes as final.
  const ask = await server();
  expect((await ask({ op: "image", file, harness: "claude", u: "00000000-0000-4000-8000-00000000004f", i: 0 })).r.error?.code).toBe("read_failed");
  expect((await ask({ op: "image", file: join(tmp("none"), `${SID}.jsonl`), harness: "claude", u: U, i: 0 })).r.error?.code).toBe("read_failed");
  expect((await ask({ op: "image", file, harness: "claude", u: U, i: 0 })).r.ok?.of).toBe(a.length);
}, 30000);

test("the cache's folder and files on this computer are the reader's own", () => {
  const a = png(9, 9, 6);
  const dir = tmp("mode");
  const p = spawnSync("sh", ["-c", 'umask 022; exec sh "$@"', "sh", cacheSh, "part", dir, "on-1-s", `${U}-0.png`, "tok", "0", String(a.length), a.toString("base64")], { encoding: "utf8" });
  expect(p.status).toBe(0);
  expect(statSync(join(dir, "on-1-s")).mode & 0o777).toBe(0o700);
  expect(statSync(join(dir, "on-1-s", `${U}-0.png`)).mode & 0o777).toBe(0o600);
});

test("fetchImages tells an image that may load later from one that never will, and stops asking a machine that does not answer", async () => {
  const a = png(12, 12, 4);
  const dir = tmp("kinds");
  const put = async (name, at, of, args) => { const p = cache("part", dir, "on-1-s", name, "tok", String(at), String(of), ...args); return { code: p.status, stdout: p.stdout }; };
  const have = async () => ({ code: 0, stdout: "" });
  const page = (i, at) => ({ u: U, i, count: 4, mt: "image/png", of: a.length, at, data: a.toString("base64") });
  const coded = (code) => Object.assign(new Error(`the server said ${code}`), { code });
  // The server answered with an error of its own for one image: only that one is tried again.
  const one = await fetchImages({ u: U, count: 3, have, put, ask: async (i, at) => { if (i === 1) throw coded("internal"); return page(i, at); } });
  expect(one).toMatchObject({ failed: true, fail: [1], final: [], lost: false });
  expect(one.files.map((f) => f.i)).toEqual([0, 2]);
  // The prompt's line is not there, or an image is past the last: none of the rest is asked for, or ever will be.
  for (const code of ["read_failed", "bad_request"]) {
    let asks = 0;
    const r = await fetchImages({ u: `${U.slice(0, -1)}${code.length % 10}`, count: 4, have, put, ask: async (i, at) => { asks++; if (i >= 1) throw coded(code); return page(i, at); } });
    expect(r, code).toMatchObject({ failed: true, fail: [], final: [1, 2, 3], lost: false });
    expect(asks, code).toBe(2);
  }
  // The machine does not answer: one request, not one per image.
  let asks = 0;
  const lost = await fetchImages({ u: U, count: 12, have, put, ask: async () => { asks++; throw new Error("did not answer"); } });
  expect(asks).toBe(1);
  expect(lost).toMatchObject({ files: [], failed: true, final: [], lost: true });
  expect(lost.fail.length).toBe(12);
  // Bytes the cache will not keep as an image (its exit 6) are not downloaded again.
  const junk = Buffer.from("not an image at all");
  const no = await fetchImages({ u: "00000000-0000-4000-8000-000000000049", count: 1, have, put, ask: async (_i, at) => ({ mt: "image/png", of: junk.length, at, data: junk.toString("base64") }) });
  expect(no).toMatchObject({ files: [], failed: true, fail: [], final: [0] });
});

test("a load tried again writes over its own part file, and parts left an hour ago are removed wherever they are", () => {
  const dir = tmp("parts");
  const a = png(200, 150, 5);
  const half = a.subarray(0, 30000).toString("base64");
  for (let n = 0; n < 3; n++) expect(cache("part", dir, "on-1-s", `${U}-0.png`, "pane1", "0", String(a.length), half).stdout.trim()).toBe('{"at":30000}');
  expect(readdirSync(join(dir, "on-1-s"))).toEqual([`.${U}-0.png.pane1.part`]);
  // Another session's folder holds a part nobody wrote to for two hours.
  mkdirSync(join(dir, "on-2-s"));
  const stale = join(dir, "on-2-s", `.${U}-0.png.gone.part`);
  writeFileSync(stale, "x");
  const then = new Date(Date.now() - 2 * 3600 * 1000);
  utimesSync(stale, then, then);
  expect(cache("part", dir, "on-1-s", `${U}-1.png`, "pane1", "0", String(a.length), half).status).toBe(0);
  expect(existsSync(stale)).toBe(false);
  expect(readdirSync(join(dir, "on-1-s")).sort()).toEqual([`.${U}-0.png.pane1.part`, `.${U}-1.png.pane1.part`]);
});

test("the trim leaves a load that is still under way alone, in imagecache.sh and in image.sh", () => {
  const dir = tmp("trim-part");
  const a = png(200, 150, 6);
  const b = png(200, 150, 8);
  const cut = 30000;
  expect(cache("part", dir, "on-1-s", `${U}-0.png`, "toka", "0", String(a.length), a.subarray(0, cut).toString("base64")).stdout.trim()).toBe(`{"at":${cut}}`);
  // Another image is finished while the cache is over its size.
  const small = { encoding: "utf8", env: { ...process.env, HERDR_THREADS_IMAGE_KB: "40" } };
  expect(spawnSync("sh", [cacheSh, "part", dir, "on-2-s", `${U}-0.png`, "tokb", "0", String(b.length), ...imageArgs(b.toString("base64"))], small).status).toBe(0);
  expect(existsSync(join(dir, "on-1-s", `.${U}-0.png.toka.part`))).toBe(true);
  // A local prompt's images are decoded into the same cache, over its size too.
  const file = jsonl([claudeLine(U, [png(200, 150, 9)])]);
  const local = spawnSync("sh", [join(modDir, "image.sh"), file, U, dir, "local-s", "claude"], small);
  expect(local.status).toBe(0);
  expect(existsSync(join(dir, "on-1-s", `.${U}-0.png.toka.part`))).toBe(true);
  const p3 = cache("part", dir, "on-1-s", `${U}-0.png`, "toka", String(cut), String(a.length), ...imageArgs(a.subarray(cut).toString("base64")));
  expect(p3.status).toBe(0);
  expect(readFileSync(join(dir, "on-1-s", `${U}-0.png`)).equals(a)).toBe(true);
});

// ---- the pane ----
const CWD = "/w/shop";
const PID = 99999991;
function claudeOn(m, src) {
  const dir = join(m.root, ".claude/projects", slug(CWD));
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  const file = join(dir, `${SID}.jsonl`);
  copyFileSync(src, file);
  writeFileSync(join(m.root, ".claude/sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: SID, cwd: CWD }));
  return file;
}
async function waitFor(f, n = 600) {
  for (let i = 0; i < n; i++) { if (f()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return false;
}
const quiet = (v) => waitFor(() => !v.resolving && v.res?.kind !== "resolving" && v.prefsLoaded && (!v.current() || (v.current().loaded && !v.reading)), 1200);
async function paneOn(address) {
  H.state = {
    terminals: [{ address, status: "idle", name: "claude" }],
    panes: [{ pane: "a0", tab: "A", terminal: address, program: { key: "claude", name: "Claude Code" } }, { pane: "p0", tab: "A", terminal: null, mod: "agent-threads" }],
    props: { terminal: address, debug: true }, shared: {},
  };
  H.hcBy = { [address]: JSON.stringify({ foreground: { name: "claude", argv: ["claude"], pid: PID, cwd: CWD }, cwd: CWD }) };
  const v = unsliced(new Threads());
  views.push(v);
  v.waitMs = 1000;
  const cx = makeCx();
  v.init(H.state.props, cx);
  await quiet(v);
  v.debug = false;
  v.width = 380;
  return { v, cx };
}
const words = (v, cx) => frame(v, cx).filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
function serve(on) {
  const fake = fakeServers();
  fakes.push(fake);
  H.rpcHook = fake.hook(on);
  return fake;
}

test("an image in a session on m1 loads through m1's session server into this computer's cache, and its tile shows it", async () => {
  const m = fakeMachine("m1");
  const file = claudeOn(m, fixture("--extra", "2", "--images"));
  const fake = serve("m1");
  const { v, cx } = await paneOn("m1/t4");
  expect(v.current()?.srv).toBe(true);
  const turns = (v.current()?.turns ?? []).filter((t) => t.images.length);
  expect(turns.length).toBeGreaterThan(0);
  // The first draw asks for them: the tile says it is loading.
  expect(words(v, cx)).toContain("Loading from m1");
  expect(turns.some((t) => v.imgState(t) === "wait")).toBe(true);
  expect(await waitFor(() => { frame(v, cx); cx.flush(); return turns.every((t) => v.imgState(t) === "ok"); })).toBe(true);
  const said = words(v, cx);
  expect(said).not.toContain("Loading from m1");
  expect(said).not.toContain("Image on m1, not shown yet");
  // Every image is a file in the cache, in the machine's own folder, with the bytes the transcript has.
  const folder = imageFolder("m1", SID);
  for (const t of turns) {
    const line = readFileSync(file, "utf8").split("\n").find((l) => l.includes(`"uuid":"${t.imgLine}"`));
    const blocks = JSON.parse(line).message.content.filter((b) => b.type === "image");
    t.images.forEach((_, i) => {
      const f = v.imgFile(t, i);
      expect(f?.path).toBe(`data/agent-threads/images/${folder}/${t.imgLine}-${i}.png`);
      expect(readFileSync(join(app, f.path)).equals(Buffer.from(blocks[i].source.data, "base64"))).toBe(true);
      expect(f.w).toBeGreaterThan(0);
    });
  }
  expect(fake.reqs.some((r) => r.op === "image")).toBe(true);
  // Nothing was written on m1, and image.sh was not run there.
  expect(H.log.filter((e) => e[0] === "exec-on" && /image(cache)?\.sh$/.test(String(e[3])))).toEqual([]);
  expect(statSync(join(app, "data/agent-threads/images", folder)).isDirectory()).toBe(true);
}, 60000);

test("an image that cannot be loaded from m3 says so in plain words, and is asked for again later", async () => {
  // Another machine than the test before: that one's images are in the cache by now.
  const m = fakeMachine("m3");
  claudeOn(m, fixture("--extra", "2", "--images"));
  const fake = serve("m3");
  const inner = H.rpcHook;
  let refuse = true;
  H.rpcHook = async (at, req) => (at === "m3" && req?.op === "image" && refuse ? { id: req.id, v: 1, error: { code: "internal", message: "something went wrong" } } : inner(at, req));
  const { v, cx } = await paneOn("m3/t4");
  const turns = (v.current()?.turns ?? []).filter((t) => t.images.length);
  expect(await waitFor(() => { frame(v, cx); cx.flush(); return turns.every((t) => v.imgState(t) === "fail"); })).toBe(true);
  expect(words(v, cx)).toContain("Image on m3 could not be loaded");
  expect(turns.every((t) => t.images.every((_, i) => v.imgFile(t, i) === null))).toBe(true);
  // Once its wait is over the next draw asks again, and now it loads.
  refuse = false;
  for (const e of v.imgs.values()) e.at = Date.now() - 60000;
  expect(await waitFor(() => { frame(v, cx); cx.flush(); return turns.every((t) => v.imgState(t) === "ok"); })).toBe(true);
  expect(fake.reqs.some((r) => r.op === "image")).toBe(true);
}, 60000);

test("with no session server on m1 the tile still says where the image is", async () => {
  const m = fakeMachine("m1");
  claudeOn(m, fixture("--extra", "2", "--images"));
  const { v, cx } = await paneOn("m1/t4");
  expect(words(v, cx)).toContain("Image on m1, not shown yet");
  expect(v.imgDue ?? []).toEqual([]);
}, 60000);

// The fake machine's server with a say over each image request: what(req) gives a reply line's
// error code, "lost" for a call that gives no reply, or null to let the server answer.
function serveWith(on, what) {
  const fake = serve(on);
  const inner = H.rpcHook;
  const asked = [];
  H.rpcHook = async (at, req) => {
    if (at !== on || req?.op !== "image") return inner(at, req);
    asked.push(req);
    const w = what(req);
    if (w === "lost") return { code: 1, stdout: "", stderr: "the link dropped\n" };
    return w ? { id: req.id, v: 1, error: { code: w, message: "refused by the test" } } : inner(at, req);
  };
  return { fake, asked };
}
const imageTurns = (v) => (v.current()?.turns ?? []).filter((t) => t.images.length);
const settle = (v, cx, f) => waitFor(() => { frame(v, cx); cx.flush(); return f(); });
const idle = (v) => !v.imgBusy && !v.imgBusyOn && !(v.imgDue?.length) && !(v.imgDueOn?.length);

test("a prompt with one image loaded and one not shows the first, says so on the other's tile, and asks for that one again by itself", async () => {
  const m = fakeMachine("m4");
  claudeOn(m, fixture("--extra", "2", "--images"));
  let refuse = true;
  const { asked } = serveWith("m4", (req) => (refuse && req.i === 1 ? "internal" : null));
  const { v, cx } = await paneOn("m4/t4");
  const turns = imageTurns(v);
  const two = turns.find((t) => t.images.length === 2);
  expect(two).toBeTruthy();
  expect(await settle(v, cx, () => turns.every((t) => v.imgState(t) === "ok") && idle(v))).toBe(true);
  expect(v.imgFile(two, 0)).not.toBe(null);
  expect(v.imgFile(two, 1)).toBe(null);
  expect(v.imgNote(two, 1)).toBe("Image on m4 could not be loaded");
  expect(v.imgNote(two, 0)).toBe(null);
  expect(words(v, cx)).toContain("Image on m4 could not be loaded");
  // The viewer has the one that loaded; the pane set a timer for the other, half a minute on.
  const timer = cx.timers.find((x) => x.ms >= 30000 && x.ms < 31000);
  expect(timer).toBeTruthy();
  // Before that time a draw asks nothing.
  const before = asked.length;
  frame(v, cx); cx.flush();
  expect(asked.length).toBe(before);
  // The time comes with nothing else drawing the pane: the timer's own draw asks, for image 1 only.
  refuse = false;
  for (const e of v.imgs.values()) if (e.at) e.at = Date.now() - 31000;
  let notified = 0;
  // It asks for the draw with the pane's own cx (ownpane.js), whichever one the timer came with.
  const paneCx = v.ownCx;
  v.ownCx = { ...cx, notify: () => { notified++; } };
  timer.fn(cx);
  v.ownCx = paneCx;
  expect(notified).toBe(1);
  expect(await settle(v, cx, () => v.imgFile(two, 1) !== null && idle(v))).toBe(true);
  expect(v.imgFile(two, 0)).not.toBe(null);
  expect(v.imgNote(two, 1)).toBe(null);
  expect(asked.slice(before).every((r) => r.u === two.imgLine && r.i === 1)).toBe(true);
  expect(words(v, cx)).not.toContain("Image on m4 could not be loaded");
}, 60000);

test("a prompt whose images the server cannot find shows the plain tile, as on this computer, and is not asked for again", async () => {
  const m = fakeMachine("m5");
  claudeOn(m, fixture("--extra", "2", "--images"));
  const { asked } = serveWith("m5", () => "read_failed");
  const { v, cx } = await paneOn("m5/t4");
  const turns = imageTurns(v);
  expect(await settle(v, cx, () => turns.every((t) => v.imgState(t) === "err") && idle(v))).toBe(true);
  const said = words(v, cx);
  expect(said.filter((w) => /m5/.test(w) && /[Ii]mage|Loading/.test(w))).toEqual([]);
  // One request for each prompt, however many images it has, and none later.
  expect(asked.length).toBe(turns.length);
  expect(cx.timers.filter((x) => x.ms >= 30000)).toEqual([]);
  for (const e of v.imgs.values()) e.at = Date.now() - 3600000;
  for (let n = 0; n < 5; n++) { frame(v, cx); cx.flush(); await new Promise((r) => setTimeout(r, 20)); }
  expect(asked.length).toBe(turns.length);
}, 60000);

test("a machine that stops answering is asked for one image, not for every image of every prompt", async () => {
  const m = fakeMachine("m6");
  claudeOn(m, fixture("--extra", "2", "--images"));
  const { asked } = serveWith("m6", () => "lost");
  const { v, cx } = await paneOn("m6/t4");
  const turns = imageTurns(v);
  expect(turns.reduce((n, t) => n + t.images.length, 0)).toBeGreaterThan(2);
  expect(await settle(v, cx, () => turns.every((t) => v.imgState(t) === "remote") && idle(v))).toBe(true);
  // Twice: a request that gets no answer is made once more before the server is given up.
  expect(asked.length).toBe(2);
  expect(words(v, cx)).toContain("Image on m6, not shown yet");
  // The follow loop sees the server answer again: the pane draws once, by itself, so the tiles
  // are asked for again. Seeing it up a second time draws nothing, nor does another machine's.
  const ver = v.imgVer;
  v.srvSeen(cx, "m6", false);
  expect(v.imgVer).toBe(ver);
  v.srvSeen(cx, "m6", true);
  expect(v.imgVer).toBe(ver + 1);
  v.srvSeen(cx, "m6", true);
  v.srvSeen(cx, "m7", false);
  v.srvSeen(cx, "m7", true);
  expect(v.imgVer).toBe(ver + 1);
  // A prompt with one image here and one still to try draws too, and one out of tries does not.
  const part = (tries) => { v.imgs.clear(); v.imgs.set("p", { st: "ok", on: "m6", files: [{ i: 0, path: "x", w: 1, h: 1 }], miss: [1], at: Date.now(), tries }); };
  part(0);
  v.srvSeen(cx, "m6", false);
  v.srvSeen(cx, "m6", true);
  expect(v.imgVer).toBe(ver + 2);
  part(5);
  v.srvSeen(cx, "m6", false);
  v.srvSeen(cx, "m6", true);
  expect(v.imgVer).toBe(ver + 2);
}, 60000);

test("an image that keeps failing is asked for a few times, each wait longer than the last, and then left", async () => {
  const m = fakeMachine("m7");
  claudeOn(m, fixture("--extra", "2", "--images"));
  const { asked } = serveWith("m7", () => "internal");
  const { v, cx } = await paneOn("m7/t4");
  const turns = imageTurns(v);
  const all = turns.reduce((n, t) => n + t.images.length, 0);
  const waits = [];
  for (let round = 1; round <= 5; round++) {
    expect(await settle(v, cx, () => turns.every((t) => v.imgState(t) === "fail" && v.imgs.get(t.imgLine).tries === round) && idle(v)), `round ${round}`).toBe(true);
    expect(asked.length).toBe(all * round);
    waits.push(Math.max(0, ...cx.timers.filter((x) => x.ms >= 30000).map((x) => x.ms)));
    cx.timers = cx.timers.filter((x) => x.ms < 30000);
    // Half a minute on is too soon from the second failure.
    for (const e of v.imgs.values()) e.at = Date.now() - 31000;
    if (round > 1) { frame(v, cx); cx.flush(); expect(asked.length).toBe(all * round); }
    for (const e of v.imgs.values()) e.at = Date.now() - 3600000;
  }
  expect(waits.slice(0, 4).map((ms) => Math.round(ms / 1000))).toEqual([30, 60, 120, 240]);
  expect(waits[4]).toBe(0);
  for (let n = 0; n < 5; n++) { frame(v, cx); cx.flush(); await new Promise((r) => setTimeout(r, 20)); }
  expect(asked.length).toBe(all * 5);
  expect(words(v, cx)).toContain("Image on m7 could not be loaded");
}, 60000);

test("images of a session on this computer do not wait behind a load from another machine", () => {
  const v = new Threads();
  const cx = makeCx();
  v.imgs = new Map();
  v.imgDueOn = [{ u: "far", file: "/x/far.jsonl", sid: "s", on: "m8", n: 1 }];
  v.flushImages(cx);
  expect(v.imgBusyOn).toBe(true);
  // The far load is under way (its timer has not run yet): a local prompt is still taken up.
  v.imgDue = [{ u: "near", file: "/x/near.jsonl", sid: "s" }];
  v.flushImages(cx);
  expect(v.imgBusy).toBe(true);
  expect(cx.timers.length).toBe(2);
});
