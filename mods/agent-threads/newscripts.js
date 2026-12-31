// What the window knows of the machines (main.js machineOf) lives on over an update of the mod. A machine
// was then read with the scripts and the server of the version before, for up to ten minutes (MACHINE_MS).
// Asking it first would hold its panes after every update: over a link of 270 ms they had their session
// back after 6.8 s in place of 2.5. So its answer is used on while it is asked beside that, and the new
// scripts take over once they are in place there. The old ones stay in their own folder.
import { windowState } from "./budget.js";

const AGAIN_MS = 30000;

// A new evaluation of the mod: each machine is due to be asked. What this
// computer's scripts are is asked again right away: that answer costs no trip over a network.
export function machinesDue() {
  const w = windowState();
  // A window whose copy of the scripts before could not send them packed: these may.
  delete w.noPack;
  for (const [on, was] of w.machines ?? []) {
    if (on && was.m) was.due = 0;
    else w.machines.delete(on);
  }
}

// Asks machine on beside the use of what is known of it (was), once it is due. core: reads the mod's
// scripts, with their hash. ask: asks the machine, once for the window; null when that was lost, and it is
// asked again AGAIN_MS later. An answer that gives no scripts to use leaves the old ones in use.
export async function askBeside(on, was, core, ask) {
  if (!(was.due <= Date.now())) return;
  const hash = (await core())?.hash;
  if (!hash) return;
  const m = was.m.dir?.endsWith(`-${hash}`) ? was.m : await ask();
  const w = windowState();
  if (w.machines?.get(on) !== was || was.due == null) return;
  if (!m) { was.due = Date.now() + AGAIN_MS; return; }
  delete was.due;
  if (!m.ready || m === was.m) return;
  Object.assign(was, { m, at: Date.now() });
  delete w.noPack;
}
