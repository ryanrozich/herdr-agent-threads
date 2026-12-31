// bun test: Threads is read-only toward agents, with one exception (RECIPE.md, How it behaves):
// quoteToTerminal() in main.js pastes a quote into the bound terminal with Herdr's
// terminal.paste (a bracketed paste) and never presses Enter or sends anything. The scan
// allows one more terminal command, in one exact line (TERMINAL_SCROLL): terminal.scroll with
// a count of lines, which moves Herdr's view of the terminal's history to a turn (the t key)
// and sends the program nothing. It
// fails on any other terminal.* command, a second paste call site, a submit inside that
// function, hc asked for anything but `get` (or the one `run` that starts the session server
// as a terminal on another machine, SERVER_RUN), git run for anything but `remote get-url`,
// a quote case in action() (which would make it a mod command), a quote command in
// RECIPE.md, or a write under the Claude home.
import { test, expect, setDefaultTimeout } from "bun:test";
import { TEST_LIMIT_MS } from "./limits.js";
import { readFileSync, readdirSync, mkdtempSync, cpSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

setDefaultTimeout(TEST_LIMIT_MS);

// The only file-changing lines image.sh may have: its temp files, the cache file it writes,
// and the trim of that cache.
const IMAGE_SH_WRITES = [
  /^trap 'rm -f "\$line" "\$tmp"' EXIT INT TERM$/,
  /^LC_ALL=C grep -m 1 -F "\\"uuid\\":\\"\$uuid\\"" "\$file" > "\$line" \|\| \{ echo "no line" >&2; exit 4; \}$/,
  /^LC_ALL=C grep -m 1 -E "\^\\\{\\"timestamp\\":\\"\[\^\\"\]\*\\",\\"ordinal\\":\$\(\(ord - back\)\)," "\$file" > "\$line" \|\| :$/,
  /^sqlite3 -readonly -batch -noheader "\$file" "select data from part where .*" > "\$line" \|\| \{ echo "no line" >&2; exit 4; \}$/,
  /^sqlite3 -readonly -batch -noheader "\$file" "select f\.value from session_message m, json_each\(m\.data,'\\\$\.files'\) f where .*" > "\$line" \|\| \{ echo "no line" >&2; exit 4; \}$/,
  /^LC_ALL=C grep -m 1 -F "\\"uuid\\":\\"\$uuid\\"" "\$file" > "\$line" \|\| \{ echo "no line" >&2; exit 4; \} ;;$/,
  /^LC_ALL=C grep -m 1 -F "\\"id\\":\\"\$uuid\\"" "\$file" > "\$line" \|\| \{ echo "no line" >&2; exit 4; \} ;;$/,
  /^touch "\$dir\/\$name"$/,
  // A Pi paste's temp image, copied into the cache only after its first bytes say image.
  /^if cp "\$p" "\$tmp" && mv "\$tmp" "\$dir\/\$name"; then tmp=\$\(mktemp "\$\{TMPDIR:-\/tmp\}\/agent-threads-img\.XXXXXX"\); else k=\$\(\(k \+ 1\)\); continue; fi$/,
  /^\| base64 --decode > "\$tmp" 2> \/dev\/null \|\| : > "\$tmp"$/,
  /^if \[ -s "\$tmp" \]; then mv "\$tmp" "\$dir\/\$name"; tmp=\$\(mktemp "\$\{TMPDIR:-\/tmp\}\/agent-threads-img\.XXXXXX"\); else i=\$\(\(i \+ 1\)\); continue; fi$/,
  /^echo "\$old" \| while IFS= read -r f; do rm -f "\$f"; done$/,
];

// The only file-changing lines imagecache.sh may have: the same cache on this computer, for the
// images of a session on another machine (its part file, the finished file, and the trim).
const IMAGE_CACHE_WRITES = [
  /^touch "\$dir\/\$uuid-\$i\.\$e"$/,
  /^find "\$root" -type f -name '\.\*\.part' -mmin \+60 -exec rm -f \{\} \+ 2> \/dev\/null \|\| :$/,
  /^: > "\$part"$/,
  /^printf %s "\$b" \| base64 --decode >> "\$part" 2> \/dev\/null \|\| \{ rm -f "\$part"; echo "not base64" >&2; exit 5; \}$/,
  /^\[ "\$size" -le "\$of" \] \|\| \{ rm -f "\$part"; echo "past the end" >&2; exit 5; \}$/,
  /^\[ "\$\(magic "\$part"\)" = "\$\{name##\*\.\}" \] \|\| \{ rm -f "\$part"; echo "not an image" >&2; exit 6; \}$/,
  /^mv -f "\$part" "\$dir\/\$name"$/,
  /^echo "\$old" \| while IFS= read -r f; do rm -f "\$f"; done$/,
];

// The mod's one write on another machine (remote.js BOOT): the reader's scripts, into
// <home>/.cache/agent-threads/core-<hash>/ there and nowhere else. This exact line, in remote.js.
const REMOTE_BOOT = `export const BOOT = 'd=$1 h=$2; shift 2; case $h in "" | *[!0-9a-f]*) exit 2 ;; esac; case $d in /*/.cache/agent-threads/core-"$h" | /.cache/agent-threads/core-"$h") ;; *) exit 2 ;; esac; case $d in *..* | *[[:cntrl:]]*) exit 2 ;; esac; umask 077; mkdir -p "$d/core" "$d/server" || exit 3; while [ $# -ge 2 ]; do case $1 in locate.sh | image.sh | core/*.sh | core/*.jq | core/*.pl | core/*.sql | core/*.js | server/*.js) ;; *) exit 2 ;; esac; case $1 in *..* | core/*/* | server/*/*) exit 2 ;; esac; printf %s "$2" > "$d/$1.$$" && mv -f "$d/$1.$$" "$d/$1" || exit 3; shift 2; done; printf %s "$h" > "$d/.hash.$$" && mv -f "$d/.hash.$$" "$d/.hash"';`;

// The mod's one hc other than get: the session server started as a background terminal on a
// machine, or on this computer with no --on (main.js startServer), Herdr's exec ending whatever a call leaves running. It runs the
// mod's own core/rpc.sh --daemon (node on server/daemon.js) there and nothing else; no agent,
// no typing. This exact line, in main.js.
const RPC_SH_WRITES = [
  `[ -n "$pid" ] && trap 'kill \${w:+"$w"} \${j:+"$j"} 2> /dev/null; { echo "!" >&3; } 2> /dev/null; rm -f "$box/r.$n" "$box/q.$n"; exit 7' HUP INT TERM`,
  `printf '%s\\n' "$1" > "$box/q.$n"`,
  `exec 3<> "$box/r.$n"`,
  `printf '%s\\n' "$n" 1<> "$box/in"`,
  `rm -f "$box/r.$n" "$box/q.$n"`,
];
const SERVER_RUN = '  const r = await hc(["run", ...(on ? ["--on", on] : []), "--bg", "--no-parent", "--rm", "--name", serverName(hash), "--json", "sh", `${dir}/core/rpc.sh`, "--daemon"]).catch(() => null);';
// The one terminal.scroll: this pane's terminal, by a count of lines.
const TERMINAL_SCROLL = '      if (lines !== 0) run("terminal.scroll", { terminal: this.terminal, lines });';
// The one sqlite3 that is no call: core/remote.sh asks which tools a machine has.
const TOOLS_LIST = { file: join("core", "remote.sh"), line: "  for t in jq perl lsof sqlite3 pgrep ps; do" };
// The one paste, inside quoteToTerminal().
const TERMINAL_PASTE = '        if (ok) run("terminal.paste");';

// The one write to Herdr's keys.json: the text keysfile.js planKey gives for the mod's own two
// keys, over the text it was worked out on. This exact line, in settings.js.
const KEYS_WRITE = "  return writeTextFile(keysPath(appHome), text, expected);";
// Its one caller, on a press of Save, Replace or Clear. This exact line, in keycard.js.
const KEYS_SAVE = "        try { await saveKeysText(appHome(), plan.text, text); break; } catch (e) { error = e; }";

// Where each exception is written: a file by its path in the mod, the exact line, and how many
// times that file has it. Nothing here says "any of the pane's files": a line that moves to
// another file is allowed there only once its row names that file, in the same change. A row's
// line in any other file, or more or fewer times in its own, fails.
const QUOTE = { file: "main.js", method: "quoteToTerminal" };
const ACTION = { file: "main.js", method: "action" };
const ALLOWED = [
  { file: QUOTE.file, line: TERMINAL_PASTE, count: 1, what: "the terminal.paste line" },
  { file: "main.js", line: TERMINAL_SCROLL, count: 1, what: "the terminal.scroll line" },
  { file: "main.js", line: SERVER_RUN, count: 1, what: "the hc run line" },
  { file: "remote.js", line: REMOTE_BOOT, count: 1, what: "the BOOT line" },
  { file: "settings.js", line: KEYS_WRITE, count: 1, what: "the keys.json write" },
  { file: "keycard.js", line: KEYS_SAVE, count: 1, what: "the keys.json save" },
];

const root = join(import.meta.dir, "..");
const mod = join(root, "mods/agent-threads");

// [first, last] line index of a method `  name(…) {` … `  }` in a class body, or null.
function methodRange(lines, name) {
  const start = lines.findIndex((l) => new RegExp(`^  ${name}\\(.*\\) \\{$`).test(l));
  if (start < 0) return null;
  const end = lines.findIndex((l, i) => i > start && l === "  }");
  return end < 0 ? null : [start, end];
}

function violations(modDir, installSh, recipe = join(root, "RECIPE.md")) {
  const out = [];
  // A file of the mod as lines, by its path in the mod; none when it is not there.
  const read = new Map();
  const linesOf = (rel) => read.get(rel) ?? read.set(rel, existsSync(join(modDir, rel)) ? readFileSync(join(modDir, rel), "utf8").split("\n") : []).get(rel);
  // The one paste: in its file (QUOTE), inside quoteToTerminal(), exactly once, and nothing
  // there that could submit or type.
  const quoteLines = linesOf(QUOTE.file);
  const qt = methodRange(quoteLines, QUOTE.method);
  if (!qt) out.push(`${QUOTE.file} ${QUOTE.method}() not found`);
  const inQuote = (rel, i) => rel === QUOTE.file && qt && i > qt[0] && i < qt[1];
  // An exception's exact line, in the file its row names.
  const allowed = (rel, raw, line) => raw === line && ALLOWED.some((a) => a.file === rel && a.line === line);
  let pastes = 0;
  if (qt) {
    for (let i = qt[0]; i <= qt[1]; i++) {
      const l = quoteLines[i].replace(/^\s*\/\/.*$/, "");
      if (/\b(send|keys|enter|submit|type)\b/i.test(l) || /\\r|\\x0d|\\u000d|\\n/i.test(l) || /\bhc\(/.test(l)) out.push(`${QUOTE.file}:${i + 1} ${QUOTE.method}() must only paste: ${l.trim()}`);
    }
  }
  // action() is reachable as a mod command ("agent-threads.<name>"): no quote there, except
  // the debug-only debugQuote behind props.debug. Not found is a failure too: the lines below
  // would otherwise be checked in nothing.
  const actionLines = linesOf(ACTION.file);
  const act = methodRange(actionLines, ACTION.method);
  if (!act) out.push(`${ACTION.file} ${ACTION.method}() not found`);
  if (act) for (let i = act[0]; i <= act[1]; i++) {
    const l = actionLines[i];
    if (/case\s+["'`]quote["'`]|===\s*["'`]quote["'`]|["'`]quote["'`]\s*===/.test(l)) out.push(`${ACTION.file}:${i + 1} action() has a quote case`);
    if (/debugQuote/.test(l) && !/this\.debug\s*&&\s*name\s*===\s*"debugQuote"/.test(l)) out.push(`${ACTION.file}:${i + 1} debugQuote without the debug guard`);
  }
  // Each exception's line is in its file as many times as its row says.
  for (const a of ALLOWED) {
    const n = linesOf(a.file).filter((l) => l === a.line).length;
    if (n !== a.count) out.push(`${a.file} has ${a.what} ${n} times; exactly ${a.count} allowed`);
  }
  // RECIPE's command list names no quote command.
  if (existsSync(recipe) && /agent-threads\.(quote|debugQuote)\b/.test(readFileSync(recipe, "utf8").replace(/`agent-threads\.debugQuote`[^\n]*debug/g, ""))) out.push("RECIPE.md names a quote command");
  // Every script in the mod, its core/ folder included. server/ runs under Node, not in Herdr
  // (the session server's own check is test/server-readonly.test.js), all but protocol.js,
  // which main.js imports, so it is checked here too.
  const files = readdirSync(modDir, { recursive: true }).filter((f) => /\.(js|sh|jq)$/.test(f) && (!/^server\//.test(f) || f === "server/protocol.js")).map((f) => join(modDir, f));
  files.push(installSh);
  for (const file of files) {
    const name = file.split("/").pop();
    // Its path in the mod, which is what a row of ALLOWED names: core/main.js is not main.js.
    const rel = relative(modDir, file);
    const lines = readFileSync(file, "utf8").split("\n");
    let inImport = false;
    lines.forEach((raw, i) => {
      const line = raw.replace(/^\s*(\/\/|#).*$/, "");
      const at = `${name}:${i + 1}`;
      for (const m of line.matchAll(/["'`](terminal\.[a-z_]+)["'`]/g)) {
        if (m[1] === "terminal.paste" && inQuote(rel, i)) pastes++;
        else if (m[1] === "terminal.scroll" && allowed(rel, raw, TERMINAL_SCROLL)) continue;
        else out.push(`${at} terminal command ${m[1]}`);
      }
      if (/\b(send_keys|sendKeys|send_text|type_text)\b/.test(line)) out.push(`${at} typing call`);
      for (const m of line.matchAll(/\bhc\(\s*\[\s*["'`]([a-z_-]+)["'`]/g)) if (m[1] !== "get" && !allowed(rel, raw, SERVER_RUN)) out.push(`${at} hc ${m[1]}`);
      if (/exec\(\s*["'`](hc|herdr-app|osascript|tmux)["'`]/.test(line)) out.push(`${at} exec of a controller`);
      for (const m of line.matchAll(/(?<![\w.$])exec\(\s*["'`]([^"'`]+)["'`]/g)) {
        if (m[1] === "git") { if (!/exec\("git", \["-C", cwd, "remote", "get-url", "origin"\]\)/.test(line)) out.push(`${at} git other than remote get-url`); }
        // open only for the README link on an unread agent's page (harness.js UNREAD).
        else if (m[1] === "open") { if (!/exec\("open", \[u\.url\]\)/.test(line)) out.push(`${at} open other than the README link`); }
        else if (m[1] !== "sh") out.push(`${at} exec of ${m[1]}`);
      }
      if (/\bhc\s+(send|type|run|kill|label|write|paste|keys)\b/.test(line)) out.push(`${at} hc write verb in a shell`);
      const remoteBoot = allowed(rel, raw, REMOTE_BOOT);
      if (/\b(writeFile|appendFile|mkdir|rmSync|unlink|fs\/promises)\b/.test(line) && !name.endsWith(".sh") && !remoteBoot) out.push(`${at} file write`);
      // writeTextFile only in settings.js, and only to the settings file, pins.json and, for a key
      // the person sets on the settings card, Herdr's keys.json (KEYS_WRITE, one line).
      if (/\bwriteTextFile\b/.test(line) && !name.endsWith(".sh")) {
        const allowed = rel === "settings.js" && (/^import \{ writeTextFile \} from "herdr";$/.test(line.trim()) || /^return writeTextFile\((settingsPath|pinsPath)\(appHome\), /.test(line.trim()) || line === KEYS_WRITE);

        if (!allowed) out.push(`${at} file write`);
      }
      // Imported under its own name only: a save by another name would pass this check.
      if (/\bsaveKeysText\b/.test(line) && !/^(import \{(?![^}]*\bsaveKeysText\b\S*\s+as\b)[^}]*\} from "\.\/settings\.js";|export function saveKeysText\(appHome, text, expected\) \{)$/.test(line) && !allowed(rel, raw, KEYS_SAVE)) out.push(`${at} keys.json save`);
      // layout.resize sizes the Pinned pane that v splits off; it touches no terminal.
      // pane.rename names the mod's own pane (Herdr 0.1.17); it touches no terminal either.
      if (name.endsWith(".js") && /run\(\s*["'`](?!(pane\.(split|focus|close|rename)|layout\.resize)["'`])[^"'`]+["'`]/.test(line)
        && !(inQuote(rel, i) && /run\("terminal\.paste"\);/.test(line)) && !allowed(rel, raw, TERMINAL_SCROLL)) out.push(`${at} command other than pane.split/focus/close/rename or layout.resize`);
      // Calls the literal checks above cannot read: a command name, hc argument list or
      // exec program held in a variable, or run/hc/exec passed around as a value.
      if (name.endsWith(".js") && /^\s*import\b/.test(line) && !/\bfrom\b/.test(line)) inImport = true;
      const importing = inImport || /^\s*import\b/.test(line);
      if (inImport && /\bfrom\s+["']/.test(line)) inImport = false;
      if (name.endsWith(".js") && !importing) {
        if (/(?<![\w.$])run\(\s*(?!["'`])/.test(line)) out.push(`${at} run with a computed command`);
        if (/(?<![\w.$])hc\(\s*(?!\[\s*["'`])/.test(line)) out.push(`${at} hc with computed arguments`);
        if (/(?<![\w.$])exec\(\s*(?!["'`])/.test(line)) out.push(`${at} exec of a computed program`);
        if (/(?<![\w.$"'`</?])(run|hc|exec)\b(?!\s*\()(?!["'`:])/.test(line.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""'))) out.push(`${at} run/hc/exec used as a value`);
      }
      // image.sh and imagecache.sh write the pasted-image cache: these exact lines and no
      // others. Its root comes from main.js (appHome/data/agent-threads/images), never the
      // Claude home. imagecache.sh runs on this computer only (it is not in REMOTE_FILES).
      const imageCache = (name === "image.sh" && IMAGE_SH_WRITES.some((re) => re.test(line.trim())))
        || (name === "imagecache.sh" && IMAGE_CACHE_WRITES.some((re) => re.test(line.trim())));
      // core/rpc.sh writes one request's two files in the session server's follow box (a 0700
      // folder under ~/.cache/agent-threads/run), and removes them: these exact lines only.
      const followBox = name === "rpc.sh" && RPC_SH_WRITES.includes(line.trim());
      if (name.endsWith(".sh") && !imageCache && !followBox) {
        for (const m of line.matchAll(/(?<![0-9&<])>>?\s*("?[^\s;|&)]+"?)/g)) {
          const target = m[1].replace(/"/g, "");
          // install.sh's keys step writes the person's keys.json ($theirs), and no script in the mod does.
          const keysFile = name === "install.sh" && target === "$theirs";
          if (!["$tmp", "$out", "/dev/null", "&2", "&1"].includes(target) && !keysFile) out.push(`${at} writes ${target}`);
        }
        if (/\.claude/.test(line) && name !== "install.sh") out.push(`${at} names the Claude home`);
        if (/\b(rm|mv|cp|touch|tee|truncate)\b/.test(line) && !/rm -f "\$tmp" "\$out"/.test(line) && name !== "install.sh") out.push(`${at} file change`);
      }
    });
  }
  if (qt && pastes !== 1) out.push(`${QUOTE.file} ${QUOTE.method}() pastes ${pastes} times; exactly one paste is allowed`);
  // OpenCode's database is opened read-only, always, and its SQL only selects. Every folder of
  // the mod is read, since the scripts and the SQL are in core/. Every sqlite3 counts as a call,
  // but for the first line that is TOOLS_LIST: any other list of names could hide a call.
  const under = (end) => readdirSync(modDir, { recursive: true }).filter((n) => n.endsWith(end));
  for (const f of under(".sh")) {
    const lines = readFileSync(join(modDir, f), "utf8").split("\n");
    const tools = f === TOOLS_LIST.file ? lines.indexOf(TOOLS_LIST.line) : -1;
    lines.forEach((raw, i) => {
      if (i === tools) return;
      const line = raw.replace(/^\s*#.*$/, "");
      const calls = line.match(/\bsqlite3\b/g)?.length ?? 0;
      if (calls !== (line.match(/\bsqlite3 -readonly\b/g)?.length ?? 0)) out.push(`${f}:${i + 1} sqlite3 without -readonly`);
    });
  }
  const sqlFiles = under(".sql");
  if (!sqlFiles.length) out.push("no SQL file was read: has it moved?");
  for (const f of sqlFiles) {
    const sql = readFileSync(join(modDir, f), "utf8").replace(/--.*$/gm, "");
    if (/\b(insert|update|delete|drop|alter|create|replace\s+into|attach|pragma|vacuum)\b/i.test(sql)) out.push(`${f} changes the database`);
  }
  return out;
}

test("the shipped mod pastes only in quoteToTerminal(), never types or submits, never writes under ~/.claude", () => {
  expect(violations(mod, join(root, "install.sh"))).toEqual([]);
  // One terminal.* call site in the whole mod.
  const sites = readdirSync(mod).filter((f) => f.endsWith(".js")).flatMap((f) => readFileSync(join(mod, f), "utf8").split("\n")
    .filter((l) => !/^\s*\/\//.test(l) && /["'`]terminal\.[a-z_]+["'`]/.test(l)).map((l) => `${f}: ${l.trim()}`));
  expect(sites.sort()).toEqual([TERMINAL_PASTE, TERMINAL_SCROLL].map((l) => `${ALLOWED.find((a) => a.line === l).file}: ${l.trim()}`).sort());
});

test("the check catches a second paste, a submit in the quote, a quote command and git push", () => {
  const dir = mkdtempSync(join(tmpdir(), "threads-ro-"));
  cpSync(mod, dir, { recursive: true });
  const main = join(dir, "main.js");
  const src = readFileSync(join(mod, "main.js"), "utf8");
  const inject = (text) => { writeFileSync(main, text); return violations(dir, join(root, "install.sh")); };
  // A second call site, outside the function.
  expect(inject(`${src}\nrun("terminal.paste");\n`).some((x) => x.includes("terminal command terminal.paste"))).toBe(true);
  // Enter, a CR or hc inside the function, or a second paste there.
  for (const line of ['      run("pane.focus", { pane, enter: true });', '      cx.write_to_clipboard(text + "\\r");', '      hc(["get", this.terminal]);', '      run("terminal.paste");']) {
    const v = inject(src.replace('    run("pane.focus", { pane });', `    run("pane.focus", { pane });\n${line}`));
    expect(v.length).toBeGreaterThan(0);
  }
  // A quote case in action().
  expect(inject(src.replace('      case "copy": if (this.sel)', '      case "quote": this.quote(cx, "cmd"); return true;\n      case "copy": if (this.sel)'))
    .some((x) => x.includes("action() has a quote case"))).toBe(true);
  expect(inject(src.replace('if (this.debug && name === "debugQuote")', 'if (name === "debugQuote")')).some((x) => x.includes("debug guard"))).toBe(true);
  // A second scroll, a scroll of another terminal, and a scroll in another file.
  expect(inject(`${src}\n${TERMINAL_SCROLL}\n`).some((x) => x.includes("the terminal.scroll line 2 times"))).toBe(true);
  expect(inject(`${src}\nrun("terminal.scroll", { terminal: other, lines });\n`).some((x) => x.includes("terminal command terminal.scroll"))).toBe(true);
  expect(inject(`${src}\nrun("terminal.scroll", { to: "top" });\n`).some((x) => x.includes("terminal command terminal.scroll"))).toBe(true);
  writeFileSync(join(dir, "ui.js"), `${readFileSync(join(mod, "ui.js"), "utf8")}\n${TERMINAL_SCROLL}\n`);
  expect(inject(src).some((x) => x.includes("ui.js") && x.includes("terminal command terminal.scroll"))).toBe(true);
  writeFileSync(join(dir, "ui.js"), readFileSync(join(mod, "ui.js"), "utf8"));
  // terminal.send anywhere, and git for anything but remote get-url.
  expect(inject(`${src}\nrun("terminal.send", { text: "x" });\n`).some((x) => x.includes("terminal.send"))).toBe(true);
  expect(inject(`${src}\nexec("git", ["push"]);\n`).some((x) => x.includes("git other than remote get-url"))).toBe(true);
  expect(inject(`${src}\nexec("open", [file]);\n`).some((x) => x.includes("open other than the README link"))).toBe(true);
  // keys.json saved from anywhere but the one press.
  expect(inject(`${src}\nsaveKeysText(appHome(), "{}", null);\n`).some((x) => x.includes("keys.json save"))).toBe(true);
  for (const names of ["saveKeysText as save", "keysPath, saveKeysText as save", '"saveKeysText" as save']) {
    expect([names, inject(`${src}\nimport { ${names} } from "./settings.js";\nsave(appHome(), "{}", null);\n`).some((x) => x.includes("keys.json save"))]).toEqual([names, true]);
  }
  // Its write line, in a settings.js that is not the mod's own.
  const other = join(dir, "core", "settings.js");
  writeFileSync(other, `${KEYS_WRITE}\n`);
  expect(inject(src)).toContain("settings.js:1 file write");
  rmSync(other);
  expect(inject(src)).toEqual([]);
  // A quote command in RECIPE.md.
  writeFileSync(main, src);
  const recipe = join(dir, "RECIPE.md");
  writeFileSync(recipe, "Commands: `agent-threads.quote` quotes the reply.\n");
  expect(violations(dir, join(root, "install.sh"), recipe)).toContain("RECIPE.md names a quote command");
});

test("the check catches an injected terminal.send", () => {
  const dir = mkdtempSync(join(tmpdir(), "threads-ro-"));
  cpSync(mod, dir, { recursive: true });
  const main = join(dir, "main.js");
  writeFileSync(main, `${readFileSync(main, "utf8")}\nrun("terminal.send", { terminal: "t1", text: "ls\\n" });\n`);
  const v = violations(dir, join(root, "install.sh"));
  expect(v.some((x) => x.includes("terminal command"))).toBe(true);
  writeFileSync(main, `${readFileSync(join(mod, "main.js"), "utf8")}\nhc(["send", "t1", "ls"]);\n`);
  expect(violations(dir, join(root, "install.sh")).some((x) => x.includes("hc send"))).toBe(true);
  for (const [code, what] of [
    ['const verb = "terminal" + ".send"; run(verb, { text: "ls" });', "computed command"],
    ['const args = ["se" + "nd", "t1"]; hc(args);', "computed arguments"],
    ['const p = "o" + "sascript"; exec(p, []);', "computed program"],
    ['const go = run; go("x");', "used as a value"],
    ['[1].forEach(hc);', "used as a value"],
  ]) {
    writeFileSync(main, `${readFileSync(join(mod, "main.js"), "utf8")}\n${code}\n`);
    expect(violations(dir, join(root, "install.sh")).filter((x) => x.includes(what)).length).toBeGreaterThan(0);
  }
  writeFileSync(main, `${readFileSync(join(mod, "main.js"), "utf8")}\nwriteTextFile("/tmp/x", "y", null);\n`);
  expect(violations(dir, join(root, "install.sh")).some((x) => x.startsWith("main.js") && x.includes("file write"))).toBe(true);
  const st = join(dir, "settings.js");
  writeFileSync(st, `${readFileSync(join(mod, "settings.js"), "utf8")}\nexport const x = () => writeTextFile(\`\${home}/.claude/sessions/1.json\`, "", null);\n`);
  expect(violations(dir, join(root, "install.sh")).some((x) => x.startsWith("settings.js") && x.includes("file write"))).toBe(true);
  writeFileSync(st, readFileSync(join(mod, "settings.js"), "utf8"));
  writeFileSync(join(dir, "core/extract.sh"), `${readFileSync(join(mod, "core/extract.sh"), "utf8")}\necho x > "$HOME/.claude/sessions/1.json"\n`);
  expect(violations(dir, join(root, "install.sh")).some((x) => x.includes("writes"))).toBe(true);
});

test("the check catches a writable open and a write in OpenCode's database, in core/ too", () => {
  const dir = mkdtempSync(join(tmpdir(), "threads-ro-"));
  cpSync(mod, dir, { recursive: true });
  const found = () => violations(dir, join(root, "install.sh")).filter((x) => /sqlite3 without|changes the database|no SQL file/.test(x)).map((x) => x.replace(/:\d+/, "")).sort();
  const add = (f, text) => writeFileSync(join(dir, f), `${readFileSync(join(mod, f), "utf8")}\n${text}\n`);
  // One reading of the mod with every fault in it, since each reading takes time. The fourth line
  // calls the program by a name from its list, and the last is the allowed list in another file.
  const lines = ['sqlite3 "$file" "select 1"', 'x=$(sqlite3 -batch "$file" "select 1")', 'sqlite3 -readonly "$file" "select 1" | sqlite3 "$out"', 'for t in sqlite3; do "$t" "$file" "delete from session"; done', TOOLS_LIST.line];
  const scripts = ["core/opencode.sh", "image.sh"];
  for (const f of scripts) add(f, lines.join("\n"));
  add(TOOLS_LIST.file, TOOLS_LIST.line);
  const sqls = readdirSync(mod, { recursive: true }).filter((f) => f.endsWith(".sql"));
  for (const f of sqls) add(f, "update session set title = '';");
  expect(found()).toEqual([...scripts.flatMap((f) => lines.map(() => `${f} sqlite3 without -readonly`)), `${TOOLS_LIST.file} sqlite3 without -readonly`, ...sqls.map((f) => `${f} changes the database`)].sort());
  // The files moved once and the check went on without them.
  for (const f of sqls) rmSync(join(dir, f));
  for (const f of [...scripts, TOOLS_LIST.file]) writeFileSync(join(dir, f), readFileSync(join(mod, f), "utf8"));
  expect(found()).toEqual(["no SQL file was read: has it moved?"]);
});

test("the one write on another machine is remote.js BOOT, into .cache/agent-threads/core-<hash> there, as allowed", () => {
  const dir = mkdtempSync(join(tmpdir(), "threads-ro-"));
  cpSync(mod, dir, { recursive: true });
  const file = join(dir, "remote.js");
  const src = readFileSync(join(mod, "remote.js"), "utf8");
  expect(src.split("\n").filter((l) => l === REMOTE_BOOT).length).toBe(1);
  const inject = (text) => { writeFileSync(file, text); return violations(dir, join(root, "install.sh")).filter((x) => x.startsWith("remote.js")); };
  expect(inject(src)).toEqual([]);
  // BOOT changed to write anywhere under the home, or anywhere at all.
  expect(inject(src.replace('case $d in /*/.cache/agent-threads/core-"$h" | /.cache/agent-threads/core-"$h") ;;', 'case $d in /*) ;;')).some((x) => x.includes("file write"))).toBe(true);
  expect(inject(src.replace('case $d in /*/.cache/agent-threads/core-"$h" | /.cache/agent-threads/core-"$h")', 'case $d in /*/.claude/"$h")')).some((x) => x.includes("file write"))).toBe(true);
  // A second mkdir in remote.js.
  expect(inject(`${src}\nexport const MORE = 'mkdir -p "$HOME/x"';\n`).some((x) => x.includes("file write"))).toBe(true);
  // The same line in another file is not allowed.
  writeFileSync(file, src);
  writeFileSync(join(dir, "main.js"), `${readFileSync(join(mod, "main.js"), "utf8")}\n${REMOTE_BOOT}\n`);
  expect(violations(dir, join(root, "install.sh")).some((x) => x.startsWith("main.js") && x.includes("file write"))).toBe(true);
});

// The scripts go to another machine packed (remote.js UNBOOT). That line only unpacks them into
// arguments and hands over to BOOT, whose line, checks and writes are the ones above: it has no
// redirect and no command that changes a file, and BOOT is the only script given to it.
const REMOTE_UNBOOT = String.raw`export const UNBOOT = 'b=$1 d=$2 h=$3; shift 3; a=$(printf %s "$@" | base64 --decode 2> /dev/null | gzip -dc 2> /dev/null) || exit 4; set -f; IFS=$(printf "\\036"); exec sh -c "$b" sh "$d" "$h" $a';`;
test("the packed copy of the scripts writes through BOOT alone", () => {
  const src = readFileSync(join(mod, "remote.js"), "utf8");
  expect(src.split("\n").filter((l) => l === REMOTE_UNBOOT).length).toBe(1);
  expect(REMOTE_UNBOOT.replaceAll("2> /dev/null", "").replace("=>", "")).not.toMatch(/>|\b(mkdir|mv|cp|rm|touch|tee|truncate|ln|chmod)\b/);
  const code = src.split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
  expect(code.match(/\bUNBOOT\b/g).length).toBe(2);
  expect(code).toContain('return ["-c", UNBOOT, "sh", BOOT, dir, hash, ');
  expect(readFileSync(join(mod, "main.js"), "utf8")).not.toMatch(/\bUNBOOT\b/);
});

test("the one hc other than get is main.js starting the session server as a terminal, in this exact form", () => {
  const dir = mkdtempSync(join(tmpdir(), "threads-ro-"));
  cpSync(mod, dir, { recursive: true });
  const main = join(dir, "main.js");
  const src = readFileSync(join(mod, "main.js"), "utf8");
  expect(src.split("\n").filter((l) => l === SERVER_RUN).length).toBe(1);
  const inject = (text) => { writeFileSync(main, text); return violations(dir, join(root, "install.sh")).filter((x) => x.startsWith("main.js")); };
  expect(inject(src)).toEqual([]);
  // Another program in that terminal, a name of its own, or the run without --rm.
  expect(inject(src.replace(SERVER_RUN, SERVER_RUN.replace('"sh", `${dir}/core/rpc.sh`, "--daemon"', '"claude"'))).some((x) => x.includes("hc run"))).toBe(true);
  expect(inject(src.replace(SERVER_RUN, SERVER_RUN.replace("serverName(hash)", "name"))).some((x) => x.includes("hc run"))).toBe(true);
  expect(inject(src.replace(SERVER_RUN, SERVER_RUN.replace('"--rm", ', ""))).some((x) => x.includes("hc run"))).toBe(true);
  // The same line in another file is not allowed.
  writeFileSync(main, src);
  writeFileSync(join(dir, "remote.js"), `${readFileSync(join(mod, "remote.js"), "utf8")}\n${SERVER_RUN}\n`);
  expect(violations(dir, join(root, "install.sh")).some((x) => x.startsWith("remote.js") && x.includes("hc run"))).toBe(true);
});
