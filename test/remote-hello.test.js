// bun test: sessions on another machine, part 2. Before a pane looks anything up on machine m1
// it asks m1 hello (core/remote.sh, sent as text): m1's home, and whether jq and the mod's
// scripts are there. The scripts are put in <home>/.cache/agent-threads/core-<hash>/ on m1 once
// (remote.js BOOT), and every lookup after that runs them from there. Without jq, or with m1 out
// of reach, the pane says so and offers Retry, after it looked three times, with why on the card.
import { test, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { setup, fakeMachine, fixture, frame, makeCx, unsliced, Threads, H, modDir } from "./render-harness.js";
import { slug, sessionLines } from "../mods/agent-threads/session.js";
import { REMOTE_FILES, coreHash, coreDir, BOOT, UNBOOT, packArgs, packedBoot, parseHello, serverSaid } from "../mods/agent-threads/remote.js";

setup();

// The click handler of the element with this id: the first on_click after it, before the next id.
function clickOf(calls, id) {
  const at = calls.findIndex((c) => c[0] === "id" && c[1] === id);
  if (at < 0) return null;
  for (let j = at + 1; j < calls.length && calls[j][0] !== "id"; j++) if (calls[j][0] === "on_click") return calls[j].at(-1);
  return null;
}

const ID = "00000000-0000-4000-8000-000000000009";
const CWD = "/w/shop";
const PID = 99999997;
const HASH = coreHash(REMOTE_FILES.map((n) => [n, readFileSync(join(modDir, n), "utf8")]));

function claudeOn(m) {
  const dir = join(m.root, ".claude/projects", slug(CWD));
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(m.root, ".claude/sessions"), { recursive: true });
  const file = join(dir, `${ID}.jsonl`);
  writeFileSync(file, readFileSync(fixture("--only", "1")));
  writeFileSync(join(m.root, ".claude/sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: ID, cwd: CWD }));
  return file;
}
async function paneOn(address, cx = makeCx()) {
  const fg = { name: "claude", argv: ["claude"], pid: PID, cwd: CWD };
  H.state.terminals.push({ address, status: "idle", name: "claude" });
  H.state.panes.push({ pane: `a${H.state.panes.length}`, tab: "A", terminal: address, program: { key: "claude", name: "Claude Code" } });
  H.hcBy[address] = JSON.stringify({ foreground: fg, cwd: CWD });
  H.state.props = { terminal: address, debug: true };
  const v = unsliced(new Threads());
  v.init(H.state.props, cx);
  await settle(() => !v.resolving && v.res?.kind !== "resolving");
  return { v, cx };
}
const onCalls = (on) => H.log.filter((e) => e[0] === "exec-on" && e[1] === on);
const boots = (on) => onCalls(on).filter((e) => e[3] === "-c" && (e[4] === BOOT || (e[4] === UNBOOT && e[6] === BOOT)));
// locate.sh run there: from the scripts' folder, or (before they are there) as text.
const locates = (on) => onCalls(on).filter((e) => String(e[3]).endsWith("/locate.sh") || (e[3] === "-c" && e[5] === "locate.sh"));
// Reads that give null for what is not there, so a check that fails fails at its expect.
const read = (p) => (existsSync(p) ? readFileSync(p, "utf8") : null);
const list = (p) => (existsSync(p) ? readdirSync(p).sort() : null);
const mode = (p) => (existsSync(p) ? statSync(p).mode & 0o777 : null);
const shown = (v, cx) => frame(v, cx).filter((e) => e[0] === "child" && typeof e[1] === "string").map((e) => e[1]);
// A folder holding only sh, for a machine whose PATH has nothing else (no jq).
function onlySh() {
  const bin = join(fakeMachine("tools").root, "bin");
  mkdirSync(bin);
  symlinkSync(execFileSync("sh", ["-c", "command -v sh"], { encoding: "utf8" }).trim(), join(bin, "sh"));
  return bin;
}

test("REMOTE_FILES is every script the mod runs on a machine: locate.sh, image.sh, core's scripts, the session server and the turns, ledger, thinking, steps, export, pins and lookup code it runs", () => {
  const core = readdirSync(join(modDir, "core")).filter((n) => !n.endsWith(".js")).map((n) => `core/${n}`);
  const server = readdirSync(join(modDir, "server")).filter((n) => n.endsWith(".js")).map((n) => `server/${n}`);
  expect(core).toContain("core/rpc.sh");
  expect(server.length).toBe(20);
  expect([...REMOTE_FILES].sort()).toEqual(["image.sh", "locate.sh", ...core, "core/turns.js", "core/held.js", "core/again.js", "core/together.js", "core/ran.js", "core/read.js", "core/burn.js", "core/senders.js", "core/ledger.js", "core/trajectory.js", "core/words.js", "core/ids.js", "core/thinking.js", "core/steps.js", "core/timing.js", "core/atif.js", "core/pinfile.js", "core/locate.js", ...server].sort());
}, 30000);

test("hello on a machine with jq gives its home, its tools and whether the scripts for a hash are there", () => {
  const m = fakeMachine("m1");
  const run = (hash) => { try { return parseHello(execFileSync("sh", [join(modDir, "core/remote.sh"), "hello", hash], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, HOME: m.root } })); } catch { return null; } };
  const before = run(HASH);
  expect(before?.home).toBe(m.root);
  expect(before?.hashOk).toBe(false);
  expect(before?.ok).toBe(true);
  expect(before?.have ?? []).toContain("jq");
  mkdirSync(join(coreDir(m.root, HASH)), { recursive: true });
  writeFileSync(join(coreDir(m.root, HASH), ".hash"), HASH);
  expect(run(HASH)?.hashOk).toBe(true);
  expect(run("0123456789abcdef")?.hashOk).toBe(false);
}, 30000);

test("hello names Node among the tools when it runs and is 18 or later, and a machine with Node and no jq is one sessions can be read on", () => {
  const m = fakeMachine("m1");
  const hello = (env) => parseHello(execFileSync("sh", [join(modDir, "core/remote.sh"), "hello", HASH], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, HOME: m.root, ...env } }));
  expect(hello({})?.have ?? []).toContain("node");
  const old = join(fakeMachine("old").root, "node");
  writeFileSync(old, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  expect(hello({ THREADS_NODE: old })?.missing ?? []).toContain("node");
  expect(parseHello(JSON.stringify({ home: "/h", missing: ["jq"], have: ["node"] }))?.ok).toBe(true);
  expect(parseHello(JSON.stringify({ home: "/h", missing: ["jq", "node"], have: [] }))?.ok).toBe(false);
}, 30000);

test("hello with a request gives the session server's own answer on the line after, once the scripts are there", () => {
  const m = fakeMachine("m1");
  const dir = coreDir(m.root, HASH);
  const ask = (...more) => execFileSync("sh", [join(modDir, "core/remote.sh"), "hello", HASH, ...more], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, HOME: m.root } });
  const rpc = (body) => writeFileSync(join(dir, "core/rpc.sh"), body);
  // No scripts there: nothing of the server is asked, and nothing is said.
  expect(serverSaid(ask("{}"))).toEqual([]);
  mkdirSync(join(dir, "core"), { recursive: true });
  writeFileSync(join(dir, ".hash"), HASH);
  rpc(`printf 'said %s\\n' "$1"\n`);
  // Without a request the answer is the one line it always was.
  expect(ask().trim().split("\n").length).toBe(1);
  // The same answer twice is one line; the machine's own line reads as before.
  expect(serverSaid(ask("{}"))).toEqual([{ code: 0, stdout: "said {}" }]);
  expect(parseHello(ask("{}"))?.hashOk).toBe(true);
  // A server new at each call: both answers.
  rpc(`printf 'pid %s\\n' "$$"\n`);
  expect(new Set(serverSaid(ask("{}")).map((x) => x.stdout)).size).toBe(2);
  rpc("exit 7\n");
  expect(serverSaid(ask("{}"))).toEqual([{ code: 7, stdout: "" }]);
}, 30000);

test("a session server that hangs costs hello 5 s, not its answer", () => {
  const m = fakeMachine("m1");
  const dir = coreDir(m.root, HASH);
  mkdirSync(join(dir, "core"), { recursive: true });
  writeFileSync(join(dir, ".hash"), HASH);
  writeFileSync(join(dir, "core/rpc.sh"), "exec sleep 60\n");
  const t0 = Date.now();
  const out = execFileSync("sh", [join(modDir, "core/remote.sh"), "hello", HASH, "{}"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, HOME: m.root } });
  expect(Date.now() - t0).toBeLessThan(20000);
  expect(parseHello(out)?.hashOk).toBe(true);
  expect(serverSaid(out).map((x) => x.code)).toEqual([124]);
}, 60000);

test("a session server that hangs is told apart from one that is not running, whose exit 7 core/rpc.sh also gives when it is ended", () => {
  const m = fakeMachine("m1");
  const dir = coreDir(m.root, HASH);
  mkdirSync(join(dir, "core"), { recursive: true });
  writeFileSync(join(dir, ".hash"), HASH);
  const codes = (body) => {
    writeFileSync(join(dir, "core/rpc.sh"), body);
    return serverSaid(execFileSync("sh", [join(modDir, "core/remote.sh"), "hello", HASH, "{}"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, HOME: m.root } })).map((x) => x.code);
  };
  // As the real script waits for its reply: a job, and a trap that ends it.
  const hang = "trap 'kill $j 2> /dev/null; exit 7' HUP INT TERM\nsleep 60 &\nj=$!\nwait $j\n";
  expect(codes(hang)).toEqual([124]);
  expect(codes("exit 7\n")).toEqual([7]);
  // One that hangs at the second ask only: the first reply stands.
  expect(codes(`if [ -f "$0.asked" ]; then ${hang.trim().replaceAll("\n", "; ").replace("&;", "&")}; fi\n: > "$0.asked"\necho '{}'\n`)).toEqual([0, 124]);
}, 60000);

test("locate.sh session gives a process's record, its transcript and that one's copy in one call", () => {
  const m = fakeMachine("m1");
  const file = claudeOn(m);
  const claude = join(m.root, ".claude");
  const run = (...args) => { try { return execFileSync("sh", [join(modDir, "locate.sh"), "session", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); } catch (e) { return e.status; } };
  const record = JSON.stringify({ pid: PID, sessionId: ID, cwd: CWD });
  expect(sessionLines(run(claude, String(PID)))).toEqual({ text: `${record}\n`, id: ID, file, copy: null });
  // No record: nothing. A pid that is not a number is refused.
  expect(run(claude, "123")).toBe(1);
  expect(run(claude, "../x")).toBe(2);
  // A record the script reads another id from than JSON does: its lookups do not stand.
  const other = ID.replace(/9$/, "8");
  writeFileSync(join(claude, "sessions", `${PID}.json`), JSON.stringify({ sessionId: ID, was: { sessionId: other } }));
  expect(sessionLines(run(claude, String(PID)))?.id).toBe(null);
}, 30000);

test("hello refuses a hash that is not hex, and a home JSON would need escaped", () => {
  const m = fakeMachine("m1");
  const code = (args, home) => { try { execFileSync("sh", [join(modDir, "core/remote.sh"), ...args], { stdio: "ignore", env: { ...process.env, HOME: home } }); return 0; } catch (e) { return e.status; } };
  expect(code(["hello", "../x"], m.root)).toBe(2);
  expect(code(["hello", ""], m.root)).toBe(2);
  expect(code(["hello", HASH], `${m.root}/a"b`)).toBe(4);
  expect(code(["hello", HASH], "relative")).toBe(4);
  expect(code(["write"], m.root)).toBe(2);
}, 30000);

test("a machine with neither jq nor Node: the pane names the machine and both, offers Retry, and looks nothing up there", async () => {
  fakeMachine("bare", { path: onlySh() });
  const { v, cx } = await paneOn("bare/t4");
  expect(v.res.kind).toBe("remote");
  expect(v.res.missing ?? []).toContain("jq");
  const text = shown(v, cx);
  expect(v.res.missing ?? []).toContain("node");
  expect(text).toContain("bare needs Node.js or jq to read sessions");
  expect(text).toContain("Install either one there, then Retry.");
  expect(clickOf(frame(v, cx), "th-retry")).not.toBe(null);
  expect(boots("bare")).toEqual([]);
  expect(locates("bare")).toEqual([]);
}, 30000);

test("Retry asks the machine again: jq installed meanwhile, the session is found", async () => {
  const m = fakeMachine("m1", { path: onlySh() });
  const file = claudeOn(m);
  const { v, cx } = await paneOn("m1/t4");
  expect(v.res.missing ?? []).toContain("jq");
  m.path = null; // jq is there now
  const retry = clickOf(frame(v, cx), "th-retry");
  expect(retry).not.toBe(null);
  retry?.({}, cx);
  await settle(() => !v.resolving && v.res?.kind === "found");
  expect(v.res.file).toBe(file);
  expect(onCalls("m1").filter((e) => e[6] === "hello").length).toBe(2);
}, 30000);

test("a machine that cannot be reached: the pane says so and offers Retry", async () => {
  const { v, cx } = await paneOn("m9/t4");
  expect(v.res).toEqual({ kind: "remote", on: "m9", unreachable: true, why: "hc exec: machine m9 is not connected", tries: 3 });
  const text = shown(v, cx);
  expect(text).toContain("m9 can't be reached");
  expect(clickOf(frame(v, cx), "th-retry")).not.toBe(null);
}, 30000);

test("the first look on a machine puts every script in core-<hash> there, byte for byte, in a folder only its owner reads", async () => {
  const m = fakeMachine("m1");
  const file = claudeOn(m);
  const { v } = await paneOn("m1/t4");
  const dir = coreDir(m.root, HASH);
  expect(REMOTE_FILES.length).toBeGreaterThan(10);
  for (const n of REMOTE_FILES) expect(read(join(dir, n)), n).toBe(readFileSync(join(modDir, n), "utf8"));
  expect(read(join(dir, ".hash"))).toBe(HASH);
  expect(mode(dir)).toBe(0o700);
  // Nothing else: the scripts, the hash, core/ and server/.
  expect(list(dir)).toEqual([".hash", "core", "image.sh", "locate.sh", "server"]);
  expect(list(join(m.root, ".cache/agent-threads"))).toEqual([`core-${HASH}`]);
  // The lookups run the scripts from there.
  expect(locates("m1").length).toBeGreaterThan(0);
  for (const e of locates("m1")) expect(e[3]).toBe(join(dir, "locate.sh"));
  expect(v.res.file).toBe(file);
}, 30000);

test("a second pane on the same machine puts nothing there again, and asks hello once", async () => {
  const m = fakeMachine("m1");
  claudeOn(m);
  await paneOn("m1/t4");
  await paneOn("m1/t5");
  expect(boots("m1").length).toBe(1);
  expect(onCalls("m1").filter((e) => e[6] === "hello").length).toBe(1);
}, 30000);

test("scripts already in place are not put there again", async () => {
  const m = fakeMachine("m1");
  claudeOn(m);
  await paneOn("m1/t4");
  delete globalThis.__agentThreadsWindow; // a new window
  H.log = [];
  const { v } = await paneOn("m1/t5");
  expect(boots("m1")).toEqual([]);
  expect(v.res.on).toBe("m1");
}, 30000);

test("scripts of another version stay as they were; this version's go in a folder of their own", async () => {
  const m = fakeMachine("m1");
  claudeOn(m);
  const old = join(m.root, ".cache/agent-threads/core-0123456789abcdef");
  mkdirSync(join(old, "core"), { recursive: true });
  writeFileSync(join(old, "locate.sh"), "old\n");
  writeFileSync(join(old, ".hash"), "0123456789abcdef");
  await paneOn("m1/t4");
  expect(list(join(m.root, ".cache/agent-threads"))).toEqual([`core-${HASH}`, "core-0123456789abcdef"].sort());
  expect(read(join(old, "locate.sh"))).toBe("old\n");
  expect(list(old)).toEqual([".hash", "core", "locate.sh"]);
  // A changed script is another hash.
  expect(coreHash(REMOTE_FILES.map((n) => [n, n === "locate.sh" ? "changed\n" : readFileSync(join(modDir, n), "utf8")]))).not.toBe(HASH);
}, 30000);

// Waits for f, up to 8 s; whether it came. A state that never comes fails at the expect after it.
async function settle(f) {
  for (let i = 0; i < 320; i++) { if (f()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return false;
}

test("one script gone from the machine while .hash stays is put back at the next look", async () => {
  const m = fakeMachine("m1");
  claudeOn(m);
  const { v, cx } = await paneOn("m1/t4");
  const dir = coreDir(m.root, HASH);
  const want = readFileSync(join(modDir, "locate.sh"), "utf8");
  renameSync(join(dir, "locate.sh"), join(dir, "locate.sh.gone"));
  expect(existsSync(join(dir, ".hash"))).toBe(true);
  // The lookup that finds locate.sh gone, then the one after it.
  v.resolve(cx);
  await settle(() => !v.resolving);
  v.resolve(cx);
  await settle(() => !v.resolving && existsSync(join(dir, "locate.sh")));
  expect(existsSync(join(dir, "locate.sh")) ? readFileSync(join(dir, "locate.sh"), "utf8") === want : false).toBe(true);
  expect(boots("m1").length).toBe(2);
}, 30000);

test("a machine lost after its hello: the next lookup says it can't be reached over the session it keeps, and offers Retry", async () => {
  const m = fakeMachine("m1");
  claudeOn(m);
  const { v, cx } = await paneOn("m1/t4");
  expect(v.res?.found?.on ?? v.res?.on).toBe("m1");
  await settle(() => v.current()?.loaded === true && !v.reading);
  // The machine is gone; what the window knows of it (hello's answer) is still fresh.
  delete H.machines.m1;
  v.resolve(cx);
  await settle(() => !v.resolving && v.res?.kind !== "resolving");
  // The pane has its session on screen: it stays, under a banner that says so with Retry
  // (test/server-remote-lost.test.js has the banner's words). The card is for a pane with
  // nothing to show.
  expect(v.res?.kind).toBe("found");
  expect(v.lost).toMatchObject({ on: "m1", why: "hc exec: machine m1 is not connected", tries: 3 });
  expect(v.bannerTitles()).toEqual(["m1 can't be reached"]);
  expect(clickOf(frame(v, cx), "th-retry")).not.toBe(null);
}, 30000);

test("scripts gone from the machine (exit 127) are put back at the next look", async () => {
  const m = fakeMachine("m1");
  claudeOn(m);
  const { v, cx } = await paneOn("m1/t4");
  // Moved away, as a cleanup there would: the next call fails (the lookup's, or the follow's
  // wait) and the machine is asked again, which puts them back.
  const dir = coreDir(m.root, HASH);
  expect(existsSync(dir)).toBe(true);
  renameSync(dir, `${dir}.gone`);
  v.resolve(cx);
  await settle(() => !v.resolving);
  v.resolve(cx);
  await settle(() => !v.resolving && existsSync(join(dir, ".hash")));
  expect(boots("m1").length).toBe(2);
  expect(v.res.on).toBe("m1");
}, 30000);

// The scripts go to a machine as they are, or packed (UNBOOT), which hands over to the same BOOT:
// every refusal holds in both.
const plainPairs = (pairs) => ["-c", BOOT, "sh", ...pairs];
function packedPairs([dir, hash, ...pairs]) {
  const texts = [];
  for (let i = 0; i < pairs.length; i += 2) texts.push([pairs[i], pairs[i + 1]]);
  return packedBoot(dir, hash, execFileSync("sh", packArgs(texts), { encoding: "utf8" }));
}
for (const [how, argsOf] of [["as they are", plainPairs], ["packed", packedPairs]]) test(`BOOT writes nowhere but <home>/.cache/agent-threads/core-<hash>, and only the scripts' names (${how})`, () => {
  const m = fakeMachine("m1");
  const boot = (dir, hash, ...pairs) => { try { execFileSync("sh", argsOf([dir, hash, ...pairs]), { stdio: "ignore", env: { ...process.env, HOME: m.root } }); return 0; } catch (e) { return e.status; } };
  const h = "0123456789abcdef";
  expect(boot(join(m.root, "x"), h, "locate.sh", "a")).toBe(2);
  expect(boot(join(m.root, ".cache/agent-threads/core-fedcba9876543210"), h, "locate.sh", "a")).toBe(2);
  expect(boot(join(m.root, ".cache/agent-threads/core-../../x/core-", h), h, "locate.sh", "a")).toBe(2);
  expect(boot(join(m.root, ".cache/agent-threads", `core-${h}`), "../x", "locate.sh", "a")).toBe(2);
  expect(boot(join(m.root, ".cache/agent-threads", `core-${h}`), h, "../../x.sh", "a")).toBe(2);
  expect(boot(join(m.root, ".cache/agent-threads", `core-${h}`), h, "core/a/b.sh", "a")).toBe(2);
  expect(boot(join(m.root, ".cache/agent-threads", `core-${h}`), h, "notes.txt", "a")).toBe(2);
  expect(boot(join(m.root, ".cache/agent-threads", `core-${h}`), h, "server/a/b.js", "a")).toBe(2);
  expect(boot(join(m.root, ".cache/agent-threads", `core-${h}`), h, "server/x.sh", "a")).toBe(2);
  expect(boot(join(m.root, ".cache/agent-threads", `core-${h}`), h, "main.js", "a")).toBe(2);
  expect(existsSync(join(m.root, "x"))).toBe(false);
  // The names it takes, with texts kept exactly, a newline at the end and a % included.
  expect(boot(join(m.root, ".cache/agent-threads", `core-${h}`), h, "locate.sh", "a %s\n\n", "core/x.jq", "-n", "core/t.js", "export {};\n", "server/s.js", "// s\n", "core/g.sh", "*", "core/e.sh", "", "core/u.pl", "\u0081 \u00b7 \u2014\t\\036 'q\" ")).toBe(0);
  const dir = join(m.root, ".cache/agent-threads", `core-${h}`);
  expect(read(join(dir, "locate.sh"))).toBe("a %s\n\n");
  expect(read(join(dir, "core/x.jq"))).toBe("-n");
  expect(read(join(dir, "core/t.js"))).toBe("export {};\n");
  expect(read(join(dir, "server/s.js"))).toBe("// s\n");
  expect(read(join(dir, "core/g.sh"))).toBe("*");
  expect(read(join(dir, "core/e.sh"))).toBe("");
  expect(read(join(dir, "core/u.pl"))).toBe("\u0081 \u00b7 \u2014\t\\036 'q\" ");
  expect(read(join(dir, ".hash"))).toBe(h);
  expect(list(dir)).toEqual([".hash", "core", "locate.sh", "server"]);
}, 30000);

test("packed scripts are the same bytes there, and a machine that cannot unpack them writes nothing and says 4", () => {
  const m = fakeMachine("m1");
  const texts = REMOTE_FILES.map((n) => [n, readFileSync(join(modDir, n), "utf8")]);
  const out = execFileSync("sh", packArgs(texts), { encoding: "utf8", maxBuffer: 1 << 26 });
  const dir = coreDir(m.root, HASH);
  const args = packedBoot(dir, HASH, out);
  const size = (l) => l.reduce((n, a) => n + Buffer.byteLength(a), 0);
  expect(size(args)).toBeLessThan(size(texts.flat()) / 2);
  const run = (a, env = {}) => { try { execFileSync("sh", a, { stdio: "ignore", env: { ...process.env, HOME: m.root, ...env } }); return 0; } catch (e) { return e.status; } };
  expect(run(args, { PATH: onlySh() })).toBe(4);
  // The stream cut short: nothing is written either, not even the texts before the cut.
  expect(run(args.map((a, i) => (i === args.length - 1 ? a.slice(0, a.length >> 1) : a)))).toBe(4);
  expect(existsSync(dir)).toBe(false);
  expect(run(args)).toBe(0);
  for (const [n, t] of texts) expect(read(join(dir, n)), n).toBe(t);
  expect(read(join(dir, ".hash"))).toBe(HASH);
  // An answer of the packing that is not base64 packs nothing.
  expect(packedBoot(dir, HASH, "")).toBe(null);
  expect(packedBoot(dir, HASH, "gzip: no")).toBe(null);
  // The character that ends each name and text in the stream is in none of them, and no part is
  // over what Linux takes in one argument.
  expect(texts.flat().filter((t) => t.includes("\x1e"))).toEqual([]);
  for (const a of args) expect(a.length).toBeLessThan(128 * 1024);
}, 30000);

test("unpacking the scripts runs gzip and base64 once there, not once for each script", () => {
  const m = fakeMachine("m1");
  const texts = REMOTE_FILES.map((n) => [n, readFileSync(join(modDir, n), "utf8")]);
  const args = packedBoot(coreDir(m.root, HASH), HASH, execFileSync("sh", packArgs(texts), { encoding: "utf8", maxBuffer: 1 << 26 }));
  const bin = join(m.root, "bin");
  const log = join(m.root, "ran");
  mkdirSync(bin);
  for (const n of ["gzip", "gunzip", "base64"]) writeFileSync(join(bin, n), `#!/bin/sh\necho ${n} >> "${log}"\nexec "${Bun.which(n)}" "$@"\n`, { mode: 0o755 });
  execFileSync("sh", args, { stdio: "ignore", env: { ...process.env, HOME: m.root, PATH: `${bin}:${process.env.PATH}` } });
  expect(read(join(coreDir(m.root, HASH), ".hash"))).toBe(HASH);
  expect(read(log).trim().split("\n").sort()).toEqual(["base64", "gzip"]);
}, 30000);

test("every file BOOT sends fits one argument (Linux takes 128 KiB), and all of them 1 MiB", () => {
  let total = 0;
  for (const n of REMOTE_FILES) {
    const bytes = Buffer.byteLength(readFileSync(join(modDir, n), "utf8"));
    expect(bytes, n).toBeLessThan(120000);
    total += bytes;
  }
  expect(total).toBeLessThan(1048576);
  expect(REMOTE_FILES).toContain("server/rpc.js");
});

// ---- one command that fails is not the machine gone ----
// Herdr's exec on another machine throws for one command (it took longer than its 30 s, the
// link dropped that call) while the machine is up. The pane used to say "can't be reached" at
// the first such throw, and stayed on the card until Retry. H.machines without m1 is the
// harness's failed command ("hc exec: machine m1 is not connected"); a test puts it back in the
// pane's wait between tries (cx.sleep), as a machine that answers the next command.
// The sleeps of up to 50 ms in which a pane waits for an answer (ownpane.js ownTurn) are no wait between tries.
const waitsOf = (cx, during = () => {}) => { const ms = []; cx.sleepHook = (n) => { if (n > 50) { ms.push(n); during(ms.length); } return new Promise((r) => setTimeout(r, 0)); }; return ms; };
const hellos = (on) => onCalls(on).filter((e) => e[3] === "-c" && e[5] === "remote.sh");
// A test that ends with its session found lets the read finish and closes the pane, so no read
// of its own is still writing to the window when the next test starts.
const done = async (v) => { await settle(() => v.current()?.loaded === true); v.close(); };

test("a pane opened while one command on the machine fails looks again by itself and shows the session, with no card", async () => {
  const m = fakeMachine("m1");
  claudeOn(m);
  const kept = H.machines.m1;
  delete H.machines.m1;
  const cx = makeCx();
  const waits = waitsOf(cx, () => { H.machines.m1 = kept; });
  const { v } = await paneOn("m1/t4", cx);
  expect(v.res?.kind).toBe("found");
  expect(v.res?.on).toBe("m1");
  // One wait, of half a second, between the look that failed and the one that answered.
  expect(waits.filter((n) => n === 500)).toEqual([500]);
  expect(hellos("m1").length).toBe(2);
  expect(shown(v, cx).join(" ")).not.toContain("can't be reached");
  await done(v);
}, 30000);

test("a look that fails once on a pane already showing its session keeps the session, and the card is never drawn", async () => {
  const m = fakeMachine("m1");
  claudeOn(m);
  const { v, cx } = await paneOn("m1/t4");
  expect(v.res?.kind).toBe("found");
  const kept = H.machines.m1;
  delete H.machines.m1;
  const seen = [];
  const waits = waitsOf(cx, () => { seen.push(v.res?.kind); H.machines.m1 = kept; });
  v.resolve(cx);
  await settle(() => !v.resolving);
  expect(waits.includes(500)).toBe(true);
  // While it waited to look again the pane still had its session, and it has it after.
  expect(seen[0]).toBe("found");
  expect(v.res?.kind).toBe("found");
  expect(v.res?.unreachable).toBeUndefined();
  await done(v);
}, 30000);

test("a machine that stays out of reach gets three looks, half a second and a second apart, then the card with Herdr's own reason and the count", async () => {
  const m = fakeMachine("m1");
  claudeOn(m);
  delete H.machines.m1;
  const cx = makeCx();
  const waits = waitsOf(cx);
  const { v } = await paneOn("m1/t4", cx);
  expect(v.res).toEqual({ kind: "remote", on: "m1", unreachable: true, why: "hc exec: machine m1 is not connected", tries: 3 });
  expect(waits.filter((n) => n === 500 || n === 1000)).toEqual([500, 1000]);
  expect(hellos("m1").length).toBe(3);
  const text = shown(v, cx);
  expect(text).toContain("m1 can't be reached");
  expect(text).toContain("Machine m1 is not connected. Tried 3 times.");
  // Nothing is kept of the failure: with the machine back, Retry's first look finds the session.
  H.machines.m1 = m;
  const n = hellos("m1").length;
  clickOf(frame(v, cx), "th-retry")({}, cx);
  await settle(() => !v.resolving && v.res?.kind !== "resolving");
  expect(v.res?.kind).toBe("found");
  expect(hellos("m1").length).toBe(n + 1);
  await done(v);
}, 30000);

test("a command Herdr stopped at its time is said so on the card, and a first command that ends with an error gives its exit and message", async () => {
  const m = fakeMachine("m1");
  claudeOn(m);
  const real = H.machines.m1;
  // A machine whose every command throws the way Herdr's exec does for one it stopped.
  H.machines.m1 = new Proxy(real, { get() { throw new Error("sh took longer than 30 s on m1 and was stopped"); } });
  const cx = makeCx();
  waitsOf(cx);
  const { v } = await paneOn("m1/t4", cx);
  expect(v.res?.why).toBe("sh took longer than 30 s on m1 and was stopped");
  expect(shown(v, cx)).toContain("Sh took longer than 30 s on m1 and was stopped. Tried 3 times.");
  H.machines.m1 = real;
  // A machine whose first command runs and ends with an error (hello refuses a home with a
  // quote in it, exit 4): the exit and the command's own message.
  const odd = fakeMachine("m2");
  odd.root = join(odd.root, 'a"b');
  mkdirSync(odd.root);
  const cx2 = makeCx();
  waitsOf(cx2);
  const two = await paneOn("m2/t4", cx2);
  expect(two.v.res).toEqual({ kind: "remote", on: "m2", unreachable: true, why: "its first command ended with exit 4: home has a character JSON needs escaped", tries: 3 });
  expect(shown(two.v, cx2)).toContain("Its first command ended with exit 4: home has a character JSON needs escaped. Tried 3 times.");
}, 30000);

test("a pane on the card looks again by itself within seconds, once each time, then every half minute, and comes back when the machine answers", async () => {
  const m = fakeMachine("m1");
  claudeOn(m);
  delete H.machines.m1;
  const cx = makeCx();
  const waits = waitsOf(cx);
  const { v } = await paneOn("m1/t4", cx);
  expect(v.res?.unreachable).toBe(true);
  const every = cx.everies.find((t) => t.ms === 5000);
  expect(every).toBeTruthy();
  // Right after the last look: none.
  const n = hellos("m1").length;
  every.fn(cx);
  await settle(() => !v.resolving);
  expect(hellos("m1").length).toBe(n);
  // Five seconds on, still out of reach: one look, no wait for a second, and the count goes up.
  v.lostAt = Date.now() - 5000;
  waits.length = 0;
  every.fn(cx);
  await settle(() => !v.resolving && hellos("m1").length > n);
  expect(hellos("m1").length).toBe(n + 1);
  expect(waits.filter((x) => x === 500)).toEqual([]);
  expect(v.res?.tries).toBe(4);
  // Out of reach for over two minutes: not after five seconds any more, but after thirty.
  v.lostSince = Date.now() - 121000;
  v.lostAt = Date.now() - 5000;
  every.fn(cx);
  await settle(() => !v.resolving);
  expect(hellos("m1").length).toBe(n + 1);
  // The machine answers: the next of those looks shows the session.
  H.machines.m1 = m;
  v.lostAt = Date.now() - 31000;
  every.fn(cx);
  await settle(() => !v.resolving && v.res?.kind === "found");
  expect(v.res?.kind).toBe("found");
  await done(v);
}, 30000);

test("commands that each take Herdr's 30 s get one more look, not two: the 40 s span counts from before the first", async () => {
  const m = fakeMachine("m1");
  claudeOn(m);
  delete H.machines.m1;
  const cx = makeCx();
  waitsOf(cx);
  // The clock moves 30 s with each hello made, as when Herdr stops each at its time.
  const real = Date.now;
  Date.now = () => real() + 30000 * hellos("m1").length;
  let v;
  try { ({ v } = await paneOn("m1/t4", cx)); } finally { Date.now = real; }
  expect(hellos("m1").length).toBe(2);
  expect(v.res).toMatchObject({ kind: "remote", on: "m1", unreachable: true, tries: 2 });
  v.close();
}, 30000);
