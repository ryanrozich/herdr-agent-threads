// bun test: a pane's save of its pins under the lock beside pins.json (pinlock.js holdPins,
// pinlock.sh), on the render harness: it holds the lock while it reads and writes and lets it go
// after, and with a lock it cannot get, or one that never answers, it saves all the same.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { allPins, app, H, pinPane, PINS, pinsIdle, recordFiles, saved, setup } from "./render-harness.js";

setup();

const folder = join(app, "data/agent-threads");
const lock = join(folder, "pins.lock");
// The folder is on the disk, where the script looks; the harness keeps pins.json itself in memory.
async function onDisk(run) {
  mkdirSync(folder, { recursive: true });
  try { return await run(await pinPane("--extra", "6")); } finally { rmSync(lock, { recursive: true, force: true }); }
}
const press = ({ v, cx, keys }, i) => { v.sel = keys()[i]; v.action("pin", cx); };
// The lock is let go without waiting for it.
const quiet = async () => { await pinsIdle(); await new Promise((r) => setTimeout(r, 0)); };

test("a pane holds the lock while it reads and writes pins.json, and lets it go", async () => {
  await onDisk(async (p) => {
    const seen = [];
    let text = null;
    const look = (what) => seen.push(`${what} ${existsSync(lock) ? readdirSync(lock).length : "free"}`);
    Object.defineProperty(recordFiles, PINS, { configurable: true, enumerable: true, get: () => text, set(x) { look("write"); text = x; } });
    press(p, 0);
    await quiet();
    delete recordFiles[PINS];
    expect(seen).toEqual(["write 1"]);
    expect(allPins(JSON.parse(text)).length).toBe(1);
    expect(existsSync(lock)).toBe(false);
  });
});

test("with the lock in another's hands all the time, the pane saves all the same and leaves that lock", async () => {
  await onDisk(async (p) => {
    mkdirSync(lock);
    writeFileSync(join(lock, "server1"), "");
    press(p, 0);
    expect(allPins(await saved()).length).toBe(1);
    expect(readdirSync(lock)).toEqual(["server1"]);
    expect(p.v.pinsError).toBe(null);
  });
});

test("a lock that never answers, fails or throws does not hold a save up, nor the next one", async () => {
  for (const answer of [() => new Promise(() => {}), () => ({ code: 127, stdout: "", stderr: "" }), () => { throw new Error("no sh"); }]) {
    await onDisk(async (p) => {
      const waits = [];
      p.cx.sleepHook = (ms) => { waits.push(ms); return new Promise((r) => setTimeout(r, 0)); };
      H.pinLockHook = answer;
      press(p, 0);
      press(p, 1);
      expect(allPins(await saved()).length).toBe(2);
      // Each of the two saves timed its own wait, a second long.
      expect(waits.filter((ms) => ms >= 1000)).toEqual([1000, 1000]);
      expect(p.v.pinSaving).toBe(0);
    });
  }
});

test("a lock that comes after the pane stopped waiting is let go at once", async () => {
  await onDisk(async (p) => {
    const asked = [];
    let come;
    H.pinLockHook = ([, mode, , token]) => { asked.push([mode, token]); return mode === "take" ? new Promise((r) => { come = () => r({ code: 0, stdout: "", stderr: "" }); }) : { code: 0, stdout: "", stderr: "" }; };
    press(p, 0);
    expect(allPins(await saved()).length).toBe(1);
    expect(asked.map(([mode]) => mode)).toEqual(["take"]);
    come();
    await quiet();
    expect(asked.map(([mode]) => mode)).toEqual(["take", "drop"]);
    expect(asked[1][1]).toBe(asked[0][1]);
  });
});

test("a pane that closes while it waits for the lock saves at once, all it had", async () => {
  await onDisk(async (p) => {
    H.pinLockHook = () => new Promise(() => {});
    p.cx.sleepHook = () => new Promise(() => {});
    press(p, 0);
    await new Promise((r) => setTimeout(r, 20));
    press(p, 1);
    expect(recordFiles[PINS]).toBe(undefined);
    p.v.forget();
    expect(allPins(await saved()).length).toBe(2);
  });
});

test("a wait that cannot be timed does not cost a save, nor the next one", async () => {
  for (const sleep of [() => { throw new Error("no timer"); }, () => Promise.reject(new Error("no timer"))]) {
    await onDisk(async (p) => {
      H.pinLockHook = () => new Promise(() => {});
      p.cx.sleepHook = sleep;
      press(p, 0);
      press(p, 1);
      expect(allPins(await saved()).length).toBe(2);
      expect(p.v.pinSaving).toBe(0);
    });
  }
});

test("a pane that closed saves without asking for the lock", async () => {
  await onDisk(async (p) => {
    const asked = [];
    H.pinLockHook = ([, mode]) => { asked.push(mode); return { code: 0, stdout: "", stderr: "" }; };
    press(p, 0);
    p.v.forget();
    expect(allPins(await saved()).length).toBe(1);
    expect(asked).toEqual([]);
  });
});
