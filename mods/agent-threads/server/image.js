// agent-threads session server: a prompt's pasted images, as bytes a client on another machine
// can keep. The transcript holds each image as base64 inside the prompt's own line (image.sh
// decodes the same blocks for a pane on this computer). readImages finds that line and gives
// the prompt's images in order; imagePage gives one page of one image, so no reply nears the
// reply limit. Read only: the transcript, and for Pi the temp file a paste named.
// Claude Code, Codex and Pi; an OpenCode session's images are not served yet (its tile says so).
import { execFile } from "node:child_process";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { IMAGE_PAGE_MIN, IMAGE_PAGE_MAX } from "./protocol.js";

const { piTyped } = createRequire(import.meta.url)("./nojq.js");

// The most of one image a reply carries, in bytes before base64 (a multiple of 3, so the pages'
// base64 texts join into one). A request's max is within protocol.js IMAGE_PAGE_MIN..MAX.
export const IMAGE_PAGE = 393216;
// An image over this is not served, as image.sh leaves a Pi paste over it.
export const IMAGE_MAX = 52428800;
// The line that holds a prompt's images: at most this much of grep's output is kept.
const LINE_MAX = 512 * 1024 * 1024;
const GREP_MS = 60000;
const TYPES = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
// A Pi paste's temp file, as core/extract-pi.jq and image.sh (PI_CLIP) have it.
const PI_CLIP = /(?<!\S)(\/private)?(\/var\/folders\/[0-9A-Za-z_+-]+\/[0-9A-Za-z_+-]+\/T|\/tmp)\/pi-clipboard-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpeg|jpg|png|gif|webp)/g;

// The media type a file's first bytes say, or null.
export function magic(buf) {
  if (!buf || buf.length < 12) return null;
  const hex = buf.subarray(0, 12).toString("hex");
  if (hex.startsWith("89504e470d0a1a0a")) return "image/png";
  if (hex.startsWith("ffd8ff")) return "image/jpeg";
  if (hex.startsWith("47494638")) return "image/gif";
  if (hex.startsWith("52494646") && hex.slice(16, 24) === "57454250") return "image/webp";
  return null;
}

// The first line of file that matches, or "" when none does or the file is not there (grep
// -m 1, as image.sh finds it). A grep that did not finish (its time ran out, it could not be
// run, the file could not be read) throws: the line may well be there, so the server answers
// internal, which a client tries again, not read_failed. live: as runGroup's (index.js).
function grepLine(file, flag, pattern, env, live) {
  return new Promise((resolve, reject) => {
    const send = (sig) => child.kill(sig);
    const child = execFile("grep", ["-m", "1", flag, "-e", pattern, "--", file], { encoding: "utf8", maxBuffer: LINE_MAX, env: { ...env, LC_ALL: "C" }, timeout: GREP_MS }, (err, stdout) => {
      live?.delete(send);
      if (!err) resolve(String(stdout ?? ""));
      else if (err.code === 1 || !existsSync(file)) resolve("");
      else reject(new Error(`the transcript could not be searched: ${err.killed ? "grep ran out of time" : String(err.code ?? err.message)}`));
    });
    live?.add(send);
  });
}
const parse = (line) => { try { return JSON.parse(line); } catch { return null; } };
const list = (x) => (Array.isArray(x) ? x.filter((b) => b && typeof b === "object") : []);

// One block as an image: { mt, buf }, or { none: true } for a kind that is not drawn or has no
// data. mt is what the bytes say, not what the transcript calls them (a JPEG under image/png is
// served as a JPEG, so the client's cache keeps it); bytes that are none of the four kinds are
// not served.
function block(mt, data) {
  if (!TYPES[mt] || typeof data !== "string" || !data) return { none: true };
  const buf = Buffer.from(data, "base64");
  const kind = magic(buf);
  return kind && buf.length <= IMAGE_MAX ? { mt: kind, buf } : { none: true };
}

// A Pi paste's temp file: its bytes when it is a plain file that starts like an image, gone
// when it is no longer there, else none.
function clip(path) {
  let st;
  try { st = lstatSync(path); } catch { return { gone: true }; }
  if (!st.isFile() || st.size > IMAGE_MAX) return { none: true };
  let buf;
  try { buf = readFileSync(path); } catch { return { none: true }; }
  const mt = magic(buf);
  return mt ? { mt, buf } : { none: true };
}

// The images of the prompt whose line is u, in the order the reader numbered them: each
// { mt, buf }, { gone: true } or { none: true }. null when the line is not found or the
// harness has none to serve.
export async function readImages({ file, harness, u, env = process.env, live = null }) {
  if (harness === "claude") {
    if (!/^[0-9a-f-]+$/.test(u)) return null;
    const l = parse(await grepLine(file, "-F", `"uuid":"${u}"`, env, live));
    if (!l) return null;
    return [...list(l.message?.content), ...list(l.attachment?.prompt)].filter((b) => b.type === "image")
      .map((b) => block(b.source?.media_type ?? "", b.source?.data));
  }
  if (harness === "codex") {
    // The image data is on the message line just before the prompt's line, up to three back.
    const ord = Number(/_(\d+)$/.exec(u)?.[1] ?? Number.NaN);
    if (!Number.isInteger(ord)) return null;
    for (let back = 1; back <= 3; back++) {
      const l = parse(await grepLine(file, "-E", `^\\{"timestamp":"[^"]*","ordinal":${ord - back},`, env, live));
      const blocks = list(l?.payload?.content).filter((b) => b.type === "input_image" && String(b.image_url ?? "").startsWith("data:"));
      if (blocks.length) return blocks.map((b) => { const [head, data] = b.image_url.split(";base64,"); return block(head.slice(5), data); });
    }
    return null;
  }
  if (harness === "pi") {
    const l = parse(await grepLine(file, "-F", `"id":"${u}"`, env, live));
    if (!l) return null;
    const c = l.message?.content;
    const text = typeof c === "string" ? c : list(c).filter((b) => b.type === "text").map((b) => b.text ?? "").join("\n");
    // Numbered as the reader does: a skill's own text is not in the prompt, nor are its paths.
    return [...[...piTyped(text).matchAll(PI_CLIP)].map((m) => clip(m[0])),
      ...list(c).filter((b) => b.type === "image").map((b) => block(b.mimeType ?? "", b.data))];
  }
  return null;
}

// A small store of the prompts last asked for, so an image's later pages do not read the
// transcript again: at most bytes of image data (the prompt being asked for always stays, or
// each of its pages would read and decode the line again), each let go once keepMs have passed
// with no request for it. A timer does that (later(ms, fn), which must not keep the process
// alive), so the bytes go whether or not another image request comes.
const unref = (ms, fn) => { const t = setTimeout(fn, ms); t.unref?.(); return t; };
export function imageStore({ bytes = 64 * 1024 * 1024, keepMs = 120000, now = Date.now, later = unref, live = null } = {}) {
  const kept = new Map();
  const sizeOf = (images) => images.reduce((n, im) => n + (im.buf?.length ?? 0), 0);
  let timer = false;
  // Drops what is past keepMs, and looks again when the oldest left is due.
  const sweep = () => {
    timer = false;
    const t = now();
    let oldest = Infinity;
    for (const [k, e] of kept) { if (t - e.at > keepMs) kept.delete(k); else oldest = Math.min(oldest, e.at); }
    if (kept.size) { timer = true; later(Math.max(1, oldest + keepMs - t) + 1, sweep); }
  };
  return {
    get size() { return kept.size; },
    async get(req, env) {
      const key = `${req.harness}\n${req.file}\n${req.u}`;
      const t = now();
      for (const [k, e] of kept) if (t - e.at > keepMs) kept.delete(k);
      let e = kept.get(key);
      if (!e) {
        const images = await readImages({ file: req.file, harness: req.harness, u: req.u, env, live });
        if (!images) return null;
        e = { images, size: sizeOf(images), at: t };
      }
      kept.delete(key);
      kept.set(key, e);
      e.at = t;
      let total = 0;
      for (const x of kept.values()) total += x.size;
      for (const [k, x] of kept) {
        if (total <= bytes || k === key) break;
        kept.delete(k);
        total -= x.size;
      }
      if (!timer) { timer = true; later(keepMs + 1, sweep); }
      return e.images;
    },
  };
}

// What an image request answers: { u, i, count } with, for an image that has bytes,
// { mt, of, at, data } (data: base64 of bytes at..at+n of the image's `of`), else
// { gone: true } (a Pi paste whose temp file is no longer there) or { none: true }.
// null when the prompt's line is not found; i past the last image throws a RangeError.
export async function imagePage(req, store, env = process.env) {
  const images = await store.get(req, env);
  if (!images) return null;
  if (req.i >= images.length) throw new RangeError(`image ${req.i} is past the last, ${images.length - 1}`);
  const im = images[req.i];
  const head = { u: req.u, i: req.i, count: images.length };
  if (!im.buf) return { ...head, ...(im.gone ? { gone: true } : { none: true }) };
  const page = Math.floor(Math.min(IMAGE_PAGE_MAX, Math.max(IMAGE_PAGE_MIN, req.max ?? IMAGE_PAGE)) / 3) * 3;
  const at = Math.min(req.at ?? 0, im.buf.length);
  return { ...head, mt: im.mt, of: im.buf.length, at, data: im.buf.subarray(at, at + page).toString("base64") };
}
