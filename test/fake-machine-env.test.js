// bun test: a fake machine of the tests (render-harness.js fakeMachine) and a server they start
// (server-harness.js daemonEnv, serve) have none of this computer's own folders, so that a test
// never reads a session of the person who runs it, or writes in that person's cache.
import { test, expect } from "bun:test";
import { execFileSync } from "node:child_process";
import { fakeMachine, machineEnv, setup } from "./render-harness.js";
import { daemonEnv, ownEnv } from "./server-harness.js";

setup();

const SET = { XDG_DATA_HOME: "/real/data", XDG_CACHE_HOME: "/real/cache", XDG_CONFIG_HOME: "/real/config", XDG_RUNTIME_DIR: "/real/run" };
const FAKES = {
  "a fake machine": () => { const m = fakeMachine("m1"); return [machineEnv(m), m.root]; },
  "a daemon": () => [daemonEnv("/h"), "/h"],
  "a server on stdio": () => [ownEnv("/h"), "/h"],
};
for (const [name, make] of Object.entries(FAKES)) test(`${name} has a home of its own and no XDG folder of this computer`, () => {
  const was = Object.fromEntries(Object.keys(SET).map((k) => [k, process.env[k]]));
  Object.assign(process.env, SET);
  try {
    const [env, home] = make();
    expect(execFileSync("sh", ["-c", 'echo "$HOME"; env | grep "^XDG_" || :'], { encoding: "utf8", env })).toBe(`${home}\n`);
  } finally {
    for (const [k, v] of Object.entries(was)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});
