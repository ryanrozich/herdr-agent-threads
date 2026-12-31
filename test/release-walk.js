// The window runs that decide a release, as one command: this checkout's mod and the last release's, in turns,
// in a real Herdr on a virtual display (test/herdr-still.sh). Linux only.
//   node test/release-walk.js [--last v1.4.0] [--this <commit>] [--only far,long,update,updatelong,links] [--out <folder>]
// --this: another commit in place of the files of this checkout. Exit 0: every run of this version is as it
// should be. 1: one is not. 2: bad arguments, or no copy of a version. 3: a run proves nothing, so look or run
// it again. 130: stopped. The last release's runs are there to compare with. Each run's marks and pictures stay in the --out folder.
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { copyOf } from "./walk/marks.js";
import { COPIED, LINK, links as linkSession, session, THOUGHT } from "./walk/sessions.js";
import * as verdict from "./walk/verdict.js";

// Sessions are written to while the window runs, so each run has a copy of its own (window()).
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = join(root, "test/walk");
const KEY = "do agent-threads.inspector";
const SAID = { link: LINK, text: COPIED };

// Seven updates, four of them to this version. Lines are written to the session one second after an update,
// while the panes open, and again once they stand.
const SWAPS = ["new1", "old2", "new2", "old1", "new3", "old2", "new1"];
const updates = (m, file, secs) => [`wait ${secs}`, "do agent-threads.trajectory", "do agent-threads.pinned", `wait ${secs - 10}`, "look start",
  ...SWAPS.flatMap((v, i) => [`swap ${v}`, "wait 1", `add ${m}/${file}.${2 * i + 1}`, `wait ${secs - 9}`, `add ${m}/${file}.${2 * i + 2}`, "wait 6", `look ${i + 1}-${v}`])];

// Each run: its session, its window and its steps. m: the folder with the copies and the sessions.
export const RUNS = {
  far: {
    say: "the Inspector's key on a slow link, one answer lost", half: 135, bottom: true, file: "mid", size: "1900x850", secs: 150,
    steps: () => ["wait 25", "focus", "arm", KEY, "wait 25", "look end", "lost"],
    judge: verdict.far,
  },
  long: {
    say: "ten new turns in a session of 3,000, Inspector open", half: 135, bottom: true, file: "long", size: "1900x850", secs: 230,
    steps: (m) => ["wait 25", "focus", KEY, "wait 20", "look opened", ...Array.from({ length: 10 }, (_, i) => [`add ${m}/long.${i + 1}`, "wait 3", `look added-${i + 1}`]).flat(), "wait 6", "look end"],
    judge: verdict.long,
  },
  update: {
    say: "updates from the last release, back and forward, three panes open, a turn running", file: "run", size: "1900x1150", secs: 290, both: true,
    steps: (m) => updates(m, "run", 25),
    judge: (marks, mod) => verdict.update(marks, mod, { grow: true }),
  },
  updatelong: {
    say: "the same in a session of 3,000 turns, new turns coming in", file: "far", size: "1900x1150", secs: 420, both: true,
    steps: (m) => updates(m, "far", 40),
    judge: verdict.update,
  },
  links: {
    say: "a link pressed and text copied", places: true, file: "links", size: "1460x1150", secs: 120,
    // Places on the screen, 40 more each way than in a picture of the window.
    steps: () => ["wait 10", "press 1130 1072 1037 Chat", "mark 974 1291 30 Chat",
      "do agent-threads.trajectory", "wait 6", "key End", "wait 1", "key Return", "wait 4", "look message",
      "press 1290 1041 1006 Message", "mark 1174 1443 27 Message",
      "click 1330 908", "wait 2", "look thinking",
      "press 1290 956 921 Thinking", "mark 1174 1443 27 Thinking"],
    judge: (marks) => verdict.links(marks, { Chat: SAID, Message: SAID, Thinking: THOUGHT }),
  },
};

function args(list) {
  const o = { last: null, this: null, only: Object.keys(RUNS), out: null };
  for (let i = 0; i < list.length; i += 2) {
    const v = list[i + 1];
    if (!v || !["--last", "--this", "--only", "--out"].includes(list[i])) return null;
    o[list[i].slice(2)] = list[i] === "--only" ? v.split(",") : v;
  }
  return o.only.every((n) => RUNS[n]) ? o : null;
}

// The window that is open now: ended with this command, so that nothing of it stays (herdr-still.sh cleans up).
let open = null;
let ended = null;
const end = (sig) => { ended = sig; open?.kill("SIGTERM"); };

function window(run, m, mod, out) {
  const steps = join(out, "steps.txt");
  mkdirSync(out, { recursive: true });
  writeFileSync(steps, `${run.steps(m).join("\n")}\n`);
  const live = join(m, "live.jsonl");
  copyFileSync(join(m, `${run.file}.jsonl`), live);
  const env = { ...process.env, HERDR_STILL_SCENE: join(DIR, "scene.sh"), HERDR_STILL_DEADLINE: String(run.secs), TMPDIR: m, WALK_DIR: DIR, WALK_MOD: join(m, mod), WALK_MODS: m, WALK_STEPS: steps, WALK_HALF: run.half ? String(run.half) : "", WALK_PREFS: run.bottom ? join(m, "bottom.json") : "" };
  return new Promise((done) => {
    open = spawn("sh", [join(root, "test/herdr-still.sh"), live, out, "--size", run.size, "--px", "573"], { env, stdio: ["ignore", "pipe", "pipe"] });
    let said = "", err = "";
    open.stdout.on("data", (b) => { said += b; });
    open.stderr.on("data", (b) => { err += b; });
    open.on("close", (status) => {
      open = null;
      writeFileSync(join(out, "marks.txt"), `${said}\n${err}\nexit ${status}\n`);
      done({ marks: verdict.marksOf(said), status, why: err.trim().split("\n").at(-1) });
    });
  });
}

// What the last release's run says about this one's. A window that broke off, where the last release's came to
// its end, stood still or went down: that is a fault. Steps that press fixed places on the screen and
// fail in both versions in the same way missed their places.
export function compared(is, was, run = {}) {
  if (is.cut && !was.cut && !run.both) return { ...is, ok: false };
  if (run.places && is.ok === false && was.ok === false && is.say === was.say) return { ...is, ok: null, say: `${is.say}, in both versions: look whether the places are right` };
  return is;
}

const word = (v, not) => (v.ok === null ? "?   " : !v.ok ? not : v.seen ? "none" : "ok  ");

export async function main(argv) {
  const o = args(argv);
  if (!o) { console.error("usage: node test/release-walk.js [--last <tag>] [--this <commit>] [--only far,long,update,updatelong,links] [--out <folder>]"); return 2; }
  // The newest one there is, also when this branch began before it.
  const last = o.last ?? spawnSync("git", ["-C", root, "tag", "--list", "v[0-9]*", "--sort=-v:refname"], { encoding: "utf8" }).stdout.split("\n").find((t) => !t.includes("-"));
  if (!last) { console.error("release-walk: no last release; name one with --last"); return 2; }
  const out = resolve(o.out ?? mkdtempSync(join(tmpdir(), "release-walk-")));
  // Herdr's socket path ends at 107 bytes, and past that it hangs without a word: a short folder.
  const m = mkdtempSync("/tmp/w");
  const worst = { code: 0 };
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => end(sig));
  try {
    try {
      for (const n of ["new1", "new2", "new3"]) copyOf(root, o.this, join(m, n), n);
      for (const n of ["old1", "old2"]) copyOf(root, last, join(m, n), n);
    } catch (e) { console.error(`release-walk: ${e.message}`); return 2; }
    writeFileSync(join(m, "bottom.json"), '{"trajectory":{"dock":"bottom","height":320}}');
    session(m, "mid", 300);
    if (o.only.includes("long")) session(m, "long", 3000, 10);
    if (o.only.includes("updatelong")) session(m, "far", 3000, 2 * SWAPS.length);
    session(m, "run", 300, 0, 2 * SWAPS.length - 2);
    linkSession(m);
    const judge = (name, r, mod) => {
      if (r.status !== 0) return { ok: null, cut: true, say: `no run: ${r.why}` };
      return RUNS[name].judge(r.marks, mod);
    };
    for (const name of o.only) {
      if (ended) break;
      const run = RUNS[name];
      console.log(`\n${name}: ${run.say}`);
      // The last release first and this one right after it, so that both meet about the same load.
      const old = await window(run, m, "old1", join(out, `${name}-last`));
      const now = run.both || ended ? old : await window(run, m, "new1", join(out, `${name}-this`));
      if (ended) break;
      const was = judge(name, old, "old"), is = compared(judge(name, now, "new"), was, run);
      console.log(`  ${last.padEnd(14)} ${word(was, "not ")} ${was.say}`);
      console.log(`  ${(o.this ?? "this checkout").slice(0, 14).padEnd(14)} ${word(is, "NOT ")} ${is.say}`);
      if (is.ok === false) worst.code = 1;
      else if (is.ok === null && !worst.code) worst.code = 3;
    }
  } finally { rmSync(m, { recursive: true, force: true }); }
  if (ended) { console.error(`release-walk: stopped (${ended})`); return 130; }
  console.log(`\n${["no fault seen in any run", "NOT ready: see above", "", "a run proves nothing: look at it or run it again"][worst.code]}. Marks and pictures: ${out}`);
  return worst.code;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(await main(process.argv.slice(2)));
