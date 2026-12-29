// bun test: install.sh adds this repo's keys.json to the person's own, in a scratch Herdr
// home. Herdr reads keys from that file only, so the mod's keys work once they are in it.
// herdr-app is a stand-in on PATH (the real check must never run here), and PATH holds only
// what install.sh needs, so each test chooses whether Node.js or jq is there.
import { test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, chmodSync, cpSync, rmSync, symlinkSync, existsSync, lstatSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

setDefaultTimeout(TEST_LIMIT_MS);

const root = join(import.meta.dir, "..");
const OURS = readFileSync(join(root, "keys.json"), "utf8");
const INSPECTOR = JSON.parse(OURS).global["cmd-alt-i"];
const which = (tool) => { const r = spawnSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }); return r.status === 0 ? r.stdout.trim() : null; };
const NEEDS = ["sh", "basename", "dirname", "ls", "head", "mkdir", "rsync", "chmod", "git", "grep", "mktemp", "mv", "cat", "sed", "awk", "cp"];
const HAS = { node: which("node"), jq: which("jq") };

// One scratch install. tools: which of node and jq are on PATH. keys: the person's keys.json
// text (null: none). version: what the stand-in herdr-app says (null: nothing).
const scratch = ({ tools = ["node"], keys = null, version = "0.1.20" } = {}) => {
  const base = mkdtempSync(join(tmpdir(), "threads-keys-"));
  const repo = join(base, "repo");
  const home = join(base, "home");
  const bin = join(base, "bin");
  mkdirSync(join(repo, "mods", "agent-threads", "core"), { recursive: true });
  mkdirSync(home);
  mkdirSync(bin);
  writeFileSync(join(repo, "mods", "agent-threads", "core", "extract.sh"), "#!/bin/sh\n");
  cpSync(join(root, "install.sh"), join(repo, "install.sh"));
  cpSync(join(root, "install-keys.mjs"), join(repo, "install-keys.mjs"));
  writeFileSync(join(repo, "keys.json"), OURS);
  for (const t of [...NEEDS, ...tools]) symlinkSync(which(t), join(bin, t));
  writeFileSync(join(bin, "herdr-app"), `#!/bin/sh\nif [ "$1" = "--version" ]; then ${version ? `echo "herdr-app ${version}"` : ":"}; fi\nexit 0\n`);
  chmodSync(join(bin, "herdr-app"), 0o755);
  const file = join(home, "keys.json");
  if (keys != null) writeFileSync(file, keys);
  const run = (args = "", env = {}) => {
    const r = spawnSync("sh", ["-c", `sh install.sh ${args}`], { cwd: repo, env: { HOME: join(base, "nohome"), HERDR_APP_HOME: home, PATH: bin, ...env }, encoding: "utf8" });
    return { status: r.status, out: r.stdout, err: r.stderr, lines: r.stdout.split("\n").filter((l) => l.startsWith("keys: ")).map((l) => l.slice(6)) };
  };
  return { base, home, file, backup: `${file}.before-agent-threads`, run, text: () => readFileSync(file, "utf8"), done: () => rmSync(base, { recursive: true, force: true }) };
};
const within = (opts, fn) => { const s = scratch(opts); try { return fn(s); } finally { s.done(); } };

// A keys.json laid out by hand: four-space indents, a section on one line, an escape.
const THEIRS = `{
    "global": {
        "ctrl-shift-t": "tab.new",
        "alt-1":   "space.select:1"
    },
    "terminal": { "ctrl-left": "send:\\u001bb" }
}
`;

test.skipIf(!HAS.node)("the keys are added after each section's last key in the file's own layout, and the file as it was is saved beside it", () => {
  within({ keys: THEIRS }, (s) => {
    const r = s.run();
    expect(r.status).toBe(0);
    expect(r.lines.slice(0, 3)).toEqual(["added cmd-shift-t to global", "added cmd-alt-i to global", "added cmd-alt-i to mod:agent-threads"]);
    expect(r.lines).toContain(`the file as it was is saved as ${s.backup}`);
    expect(r.lines).toContain("to leave keys.json alone another time: ./install.sh --no-keys");
    expect(s.text()).toBe(`{
    "global": {
        "ctrl-shift-t": "tab.new",
        "alt-1":   "space.select:1",
        "cmd-shift-t": "mod.open:agent-threads",
        "cmd-alt-i": ${JSON.stringify(INSPECTOR)}
    },
    "terminal": { "ctrl-left": "send:\\u001bb" },
    "mod:agent-threads": {
        "cmd-alt-i": "agent-threads.inspector"
    }
}
`);
    expect(readFileSync(s.backup, "utf8")).toBe(THEIRS);
  });
});

test.skipIf(!HAS.node)("a second run changes nothing and says each key is already there, and the first backup stays", () => {
  within({ keys: THEIRS }, (s) => {
    s.run();
    const once = s.text();
    const r = s.run();
    expect(r.lines).toEqual(["cmd-shift-t is already in global", "cmd-alt-i is already in global", "cmd-alt-i is already in mod:agent-threads"]);
    expect(s.text()).toBe(once);
    expect(readFileSync(s.backup, "utf8")).toBe(THEIRS);
  });
});

test.skipIf(!HAS.node)("a chord the person already uses, and an action they bound to their own chord, are left as they are", () => {
  const mine = JSON.stringify({
    // The same chord with its modifiers in another order, for something else.
    global: { "shift-cmd-t": "tab.new", "ctrl-i": { args: { props: { open: "inspector" }, mod: "agent-threads", direction: "right" }, command: "pane.split" } },
    "mod:agent-threads": { "cmd-alt-i": "agent-threads.next" },
  }, null, 2);
  within({ keys: mine }, (s) => {
    const r = s.run();
    expect(r.lines).toEqual([
      'left cmd-shift-t out of global: there it is already "tab.new"',
      "left cmd-alt-i out of global: ctrl-i already does this there",
      'left cmd-alt-i out of mod:agent-threads: there it is already "agent-threads.next"',
    ]);
    expect(s.text()).toBe(mine);
    expect(existsSync(s.backup)).toBe(false);
  });
});

test.skipIf(!HAS.node)("sections on one line, an empty section and an empty file each take the keys and stay valid", () => {
  for (const keys of ['{"global":{"a":"tab.new"},"mod:agent-threads":{}}', "{}", '{\n  "global": {}\n}\n', '{"global": {"a": "tab.new"}}\r\n']) {
    within({ keys }, (s) => {
      const was = JSON.parse(keys);
      s.run();
      const now = JSON.parse(s.text());
      expect(now).toEqual({ ...was, global: { ...was.global, ...JSON.parse(OURS).global }, "mod:agent-threads": JSON.parse(OURS)["mod:agent-threads"] });
      // Every key that was there is still first, in its order.
      expect(Object.keys(now.global).slice(0, Object.keys(was.global ?? {}).length)).toEqual(Object.keys(was.global ?? {}));
    });
  }
});

test("a keys.json that is not there is not made, since Herdr would then never write its own default keys", () => {
  for (const tools of [["node"], ["jq"], []].filter((t) => t.every((x) => HAS[x]))) {
    within({ tools }, (s) => {
      const r = s.run();
      expect(r.status).toBe(0);
      expect(existsSync(s.file)).toBe(false);
      expect(r.lines[0]).toContain("is not there yet");
      expect(r.out).toContain(OURS);
      expect(readdirSync(s.home).sort()).toEqual(["mods"]);
    });
  }
});

test("a keys.json that cannot be read as keys is left byte for byte, and the lines to add are printed", () => {
  for (const tools of [["node"], ["jq"]].filter((t) => t.every((x) => HAS[x]))) {
    for (const keys of ['{\n  // mine\n  "global": {}\n}\n', '{"global": {"a": "tab.new",}}', "[]", '{"global": "x"}', ""]) {
      within({ tools, keys }, (s) => {
        const r = s.run();
        expect([tools[0], keys, r.status]).toEqual([tools[0], keys, 0]);
        expect(s.text()).toBe(keys);
        expect(existsSync(s.backup)).toBe(false);
        expect(r.lines.some((l) => l.startsWith("nothing was changed"))).toBe(true);
        expect(r.out).toContain(OURS);
      });
    }
  }
});

test("--no-keys and THREADS_NO_KEYS leave keys.json alone and say so", () => {
  for (const [args, env] of [["--no-keys", {}], ["", { THREADS_NO_KEYS: "1" }]]) {
    within({ tools: Object.keys(HAS).filter((t) => HAS[t]), keys: THEIRS }, (s) => {
      const r = s.run(args, env);
      expect(r.status).toBe(0);
      expect(r.lines).toEqual([`left ${s.file} alone (--no-keys or THREADS_NO_KEYS)`]);
      expect(s.text()).toBe(THEIRS);
      expect(existsSync(s.backup)).toBe(false);
    });
  }
});

test("on a Herdr before 0.1.13 the key with arguments is left out, since it would make the whole file unreadable there", () => {
  for (const tools of [["node"], ["jq"]].filter((t) => t.every((x) => HAS[x]))) {
    within({ tools, keys: THEIRS, version: "0.1.12" }, (s) => {
      const r = s.run();
      expect(r.lines).toContain("left cmd-alt-i out of global: this Herdr is older than 0.1.13, which cannot read a key with arguments");
      const now = JSON.parse(s.text());
      expect(now.global["cmd-shift-t"]).toBe("mod.open:agent-threads");
      expect(now.global["cmd-alt-i"]).toBe(undefined);
      expect(now["mod:agent-threads"]).toEqual({ "cmd-alt-i": "agent-threads.inspector" });
    });
    // A Herdr that does not say its version: the keys are added, with a line about the need.
    within({ tools, keys: THEIRS, version: null }, (s) => {
      const r = s.run();
      expect(r.lines[0]).toBe("this Herdr did not say its version. A key with arguments needs Herdr 0.1.13 or later.");
      expect(JSON.parse(s.text()).global["cmd-alt-i"]).toEqual(INSPECTOR);
    });
  }
});

test.skipIf(!HAS.jq)("with jq and no Node.js the same keys are added by the same rules, with a backup, and a second run changes nothing", () => {
  within({ tools: ["jq"], keys: THEIRS }, (s) => {
    const r = s.run();
    expect(r.status).toBe(0);
    expect(r.lines.slice(0, 3)).toEqual(["added cmd-shift-t to global", "added cmd-alt-i to global", "added cmd-alt-i to mod:agent-threads"]);
    expect(r.lines).toContain("written with jq, which lays the file out its own way (Node.js keeps your layout)");
    const was = JSON.parse(THEIRS);
    const now = JSON.parse(s.text());
    expect(now).toEqual({ ...was, global: { ...was.global, ...JSON.parse(OURS).global }, "mod:agent-threads": JSON.parse(OURS)["mod:agent-threads"] });
    expect(Object.keys(now.global)).toEqual(["ctrl-shift-t", "alt-1", "cmd-shift-t", "cmd-alt-i"]);
    // The escape is still an escape: the terminal gets the same bytes.
    expect(s.text()).toContain("send:\\u001bb");
    expect(readFileSync(s.backup, "utf8")).toBe(THEIRS);
    const once = s.text();
    expect(s.run().lines).toEqual(["cmd-shift-t is already in global", "cmd-alt-i is already in global", "cmd-alt-i is already in mod:agent-threads"]);
    expect(s.text()).toBe(once);
  });
  const mine = JSON.stringify({ global: { "shift-cmd-t": "tab.new", "ctrl-i": { args: { props: { open: "inspector" }, mod: "agent-threads", direction: "right" }, command: "pane.split" } }, "mod:agent-threads": { "cmd-alt-i": "agent-threads.next" } }, null, 2);
  within({ tools: ["jq"], keys: mine }, (s) => {
    expect(s.run().lines).toEqual([
      'left cmd-shift-t out of global: there it is already "tab.new"',
      "left cmd-alt-i out of global: ctrl-i already does this there",
      'left cmd-alt-i out of mod:agent-threads: there it is already "agent-threads.next"',
    ]);
    expect(s.text()).toBe(mine);
    expect(existsSync(s.backup)).toBe(false);
  });
});

test("with neither Node.js nor jq nothing is changed and the lines to add are printed", () => {
  within({ tools: [], keys: THEIRS }, (s) => {
    const r = s.run();
    expect(r.status).toBe(0);
    expect(r.lines[0]).toBe("nothing was changed: merging needs Node.js or jq.");
    expect(r.out).toContain(OURS);
    expect(s.text()).toBe(THEIRS);
  });
});

test.skipIf(!HAS.node)("a keys.json that is a link stays a link, and the file it names gets the keys", () => {
  within({}, (s) => {
    const real = join(s.base, "dotfiles-keys.json");
    writeFileSync(real, THEIRS);
    symlinkSync(real, s.file);
    s.run();
    expect(lstatSync(s.file).isSymbolicLink()).toBe(true);
    expect(JSON.parse(readFileSync(real, "utf8")).global["cmd-shift-t"]).toBe("mod.open:agent-threads");
  });
});

test("a keys.json that cannot be written is left as it is, and the install still ends well", () => {
  // Not as root, which writes to anything.
  if (process.getuid?.() === 0) return;
  for (const tools of [["node"], ["jq"]].filter((t) => t.every((x) => HAS[x]))) {
    within({ tools, keys: THEIRS }, (s) => {
      chmodSync(s.file, 0o444);
      const r = s.run();
      expect([tools[0], r.status]).toEqual([tools[0], 0]);
      expect(r.lines.some((l) => l.startsWith("nothing was changed"))).toBe(true);
      expect(r.out).toContain(OURS);
      expect(s.text()).toBe(THEIRS);
      expect(existsSync(s.backup)).toBe(false);
      expect(readdirSync(s.home).sort()).toEqual(["keys.json", "mods"]);
    });
  }
});
