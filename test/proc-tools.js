// Stand-ins for the machine's pgrep and lsof, for a test whose own processes the scripts look up
// (locate.sh, opencode.sh). They answer only from the processes the test tells them, in the form
// the real tools print, so no test looks at a process it did not start, and a runner that refuses
// both tools to the suite refuses nothing. A call in a form the scripts do not use ends 64, which
// the script reads as nothing found.
// THREADS_REAL_PROC_TOOLS=1 leaves the machine's own tools in place, for the same tests: CI sets
// it, so what the real pgrep and lsof print is still checked.
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const realProcTools = process.env.THREADS_REAL_PROC_TOOLS === "1";

// One line a fact, tab separated: P <pid> <parent> <name>, C <pid> <folder>, F <pid> <file it
// holds open>, L <pid> <port it listens on>.
const PGREP = `awk -F '\\t' -v how="$1" -v what="$2" '
  $1 == "P" && ((how == "-P" && $3 == what) || (how == "-x" && $4 == what)) { print $2; n++ }
  END { exit how != "-P" && how != "-x" ? 64 : !n }' "$t"`;
const LSOF = `pid='' port='' cwd=0 terse=0
while [ $# -gt 0 ]; do
  case $1 in
    -p) pid=$2; shift ;;
    -d) [ "$2" = cwd ] || exit 64; cwd=1; shift ;;
    -iTCP:*) port=\${1#-iTCP:} ;;
    -t) terse=1 ;;
    -a | -n | -P | -nP | -Fn | -sTCP:LISTEN) ;;
    *) exit 64 ;;
  esac
  shift
done
[ -n "$pid$port" ] || exit 64
awk -F '\\t' -v pid="$pid" -v port="$port" -v cwd="$cwd" -v terse="$terse" '
  port != "" { if (terse && $1 == "L" && $3 == port) { print $2; n++ } next }
  index("," pid ",", "," $2 ",") && ($1 == "C" || ($1 == "F" && !cwd)) { if ($2 != of) print "p" $2; of = $2; n++; print "n" $3 }
  END { exit !n }' "$t"`;

// The PATH to give the scripts, and add(process, { parent, name, cwd, files, port }), which tells
// the stand-ins of a process the test started (a child_process, or a pid).
export function procTools() {
  if (realProcTools) return { path: process.env.PATH, add() {} };
  const bin = mkdtempSync(join(tmpdir(), "threads-proc-tools-"));
  const table = join(bin, "table");
  const rows = [];
  writeFileSync(table, "");
  // In single quotes for sh, also when the temp folder's name has one.
  const quoted = `'${table.replaceAll("'", "'\\''")}'`;
  for (const [name, body] of [["pgrep", PGREP], ["lsof", LSOF]]) {
    writeFileSync(join(bin, name), `#!/bin/sh\nt=${quoted}\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  return {
    path: `${bin}:${process.env.PATH}`,
    add(p, { parent = process.pid, name = "", cwd = null, files = [], port = null } = {}) {
      const pid = typeof p === "number" ? p : p.pid;
      rows.push(["P", pid, parent, name]);
      if (cwd) rows.push(["C", pid, cwd]);
      for (const f of files) rows.push(["F", pid, f]);
      if (port) rows.push(["L", pid, port]);
      writeFileSync(table, rows.map((r) => `${r.join("\t")}\n`).join(""));
    },
  };
}
