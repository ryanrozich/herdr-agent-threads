// node relay.js <ms> <command...>: runs the command with every byte in and out that much later, as a link of
// twice that time there and back would. No limit on how much goes through at once.
import { spawn } from "node:child_process";
const [ms, cmd, ...args] = process.argv.slice(2);
const p = spawn(cmd, args, { stdio: ["pipe", "pipe", "inherit"] });
const late = (from, to, end) => {
  from.on("data", (b) => setTimeout(() => to.write(b), Number(ms)));
  from.on("end", () => setTimeout(end, Number(ms)));
};
late(process.stdin, p.stdin, () => p.stdin.end());
late(p.stdout, process.stdout, () => {});
for (const s of [p.stdin, process.stdout]) s.on("error", () => {});
p.on("close", (code) => setTimeout(() => process.exit(code ?? 1), Number(ms) + 50));
