// A copy of the mod at one commit, with lines that say what its panes do, for test/release-walk.js. They
// are put into the copy only: main.js keeps none of them. Each place must be there exactly once, in the last
// release as well, or the walk stops with the name of the place.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const TOP = "\nreleaseOlder(";
const INIT = "\n    const p = props() ?? _p ?? {};\n";
const RENDER = "\n  render(cx) { return";
const VIEW = 'this.pinnedPane ? "pinned" : this.trajPane ? "inspector" : "chat"';
// turns: said after a pane's draw when it changes: the number of the newest turn in its rows (n, null while it
// has no session), the calls of that turn, whether it has ended, and whether the draw had "Reading session…" or
// older rows in place of its own (cover), which can be long after the turns are there.
// cut: said by the draw after one that Herdr stopped, with the time since that one began (ms). Of several in a row, since
// the first: the red bar stays until a draw comes to its end. Herdr logs nothing. A pane that is never drawn again
// says nothing either.
const EDITS = (name) => [
  [TOP, `\nconst WALK_ID = Math.random().toString(36).slice(2, 6);\nconst walk = (o) => console.log("WALK " + JSON.stringify({ at: Date.now(), mod: "${name}", id: WALK_ID, ...o }));\nwalk({ mark: "loaded" });${TOP}`],
  [INIT, `${INIT}    walk({ mark: "init", view: p.view === "trajectory" ? "inspector" : p.view ?? "chat" });\n`],
  [RENDER, `\n  render(cx) {
    if (this.walkIn) walk({ mark: "cut", view: ${VIEW}, ms: Date.now() - (this.walkBar ||= this.walkIn) });
    this.walkIn = Date.now();
    const out = this.walkDraw(cx);
    this.walkSay();
    this.walkIn = this.walkBar = 0;
    return out;
  }
  walkSay() {
    if (this.forgotten) return;
    // The rows this draw had: a build that still goes on leaves the ones before it in place. The Pinned column has pins, not turns.
    const c = this.current?.(), rows = this.pinnedPane ? null : this.trajPane ? (this.ledgerShown?.sessions === this.sessions && this.ledgerShown.shown) || [] : this.baseRows ?? [];
    const last = rows?.findLast((r) => (this.trajPane ? this.turnOfRow(r.key) : rowTurnKey(r)));
    const l = !c?.loaded ? null : last ? this.findTurn(this.trajPane ? this.turnOfRow(last.key) : rowTurnKey(last)) : c.turns.at(-1), n = c?.loaded ? (l ? this.no(l) : 0) : null;
    const cover = Boolean(this.trajPane ? !last : this.openActive() || (this.rowJob && (rows || !this.baseRows?.length)) || (rows && !last));
    const sig = [n, l?.tools, l?.done, cover].join(" ");
    if (sig !== this.walkN) { this.walkN = sig; walk({ mark: "turns", view: ${VIEW}, n, calls: l?.tools, done: l?.done, cover }); }
  }
  walkDraw(cx) { return`],
];
// The first lookup on a machine after its home has the file "lose" gives no answer.
const LOSE = 'if mv "$HOME/lose" "$HOME/lost" 2> /dev/null; then date +%s%3N > "$HOME/lostat"; exec sleep 300; fi\n';

export function marked(text, name) {
  for (const [at, to] of EDITS(name)) {
    const n = text.split(at).length - 1;
    if (n !== 1) throw new Error(`marks.js: the place ${JSON.stringify(at.trim())} is ${n} times in main.js of ${name}, not once`);
    text = text.replace(at, () => to);
  }
  return text;
}

// The mod at commit rev of the repository, or with rev null its files as they are now, in folder dir.
export function copyOf(repo, rev, dir, name) {
  mkdirSync(dir, { recursive: true });
  const tar = rev ? spawnSync("git", ["-C", repo, "archive", `${rev}:mods/agent-threads`], { maxBuffer: 1 << 28 })
    : spawnSync("tar", ["-C", join(repo, "mods/agent-threads"), "-cf", "-", "."], { maxBuffer: 1 << 28 });
  if (tar.status !== 0) throw new Error(`marks.js: no copy of ${rev ?? "the checkout"}: ${tar.stderr}`);
  const out = spawnSync("tar", ["-C", dir, "-xf", "-"], { input: tar.stdout });
  if (out.status !== 0) throw new Error(`marks.js: ${out.stderr}`);
  const edit = (f, to) => writeFileSync(join(dir, f), to(readFileSync(join(dir, f), "utf8")));
  edit("main.js", (t) => marked(t, name));
  edit("locate.sh", (t) => t.replace("\n", () => `\n${LOSE}`));
  // Every copy is another version to the mod: other scripts for a machine, another build.
  edit("core/remote.sh", (t) => `${t}# ${name}\n`);
  writeFileSync(join(dir, "build.js"), `export const BUILD = "${name}";\n`);
  return dir;
}
