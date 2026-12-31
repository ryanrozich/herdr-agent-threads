// What the window knows of the machines (main.js machineOf) lives on over an update of the mod. A machine
// was then read with the scripts and the server of the version before, for up to ten minutes (MACHINE_MS).
// Asking it first would hold its panes after every update: over a link of 270 ms they had their session
// back after 6.8 s in place of 2.5. So its answer is used on while it is asked beside that, and the new
// scripts take over once they are in place there. The old ones stay in their own folder.
import { windowState } from "./budget.js";

const AGAIN_MS = 30000;
// This evaluation of the mod: only the newest one's question counts (by), so a late answer to the one
// before it never puts older scripts in use.
const LOAD = {};

// A new evaluation of the mod: each machine is due to be asked. What this computer's scripts are is
// asked again right away: that answer costs no trip over a network.
export function machinesDue() {
  const { machines } = windowState();
  for (const [on, was] of machines ?? []) {
    if (on && was.m) Object.assign(was, { due: 0, by: LOAD, wait: AGAIN_MS });
    else machines.delete(on);
  }
}

// Asks machine on beside the use of what is known of it (was), once it is due. core: reads the mod's
// scripts, with their hash. ask: asks the machine, once for the window; null when that was lost. A lost
// question is asked again AGAIN_MS later, then after twice as long each time. So is one whose answer has
// no server that runs while the old one does. An answer with no scripts to use leaves the old ones in use.
export async function askBeside(on, was, core, ask) {
  const { due } = was;
  if (was.by !== LOAD || !(due <= Date.now())) return;
  const hash = (await core())?.hash;
  if (!hash) return;
  const m = was.m.dir?.endsWith(`-${hash}`) ? was.m : await ask();
  const w = windowState();
  if (w.machines?.get(on) !== was || was.by !== LOAD || was.due == null) return;
  if (!m || (m.ready && was.m.server && !m.server)) {
    // Panes that shared the question count it once.
    if (was.due === due) { was.due = Date.now() + was.wait; was.wait *= 2; }
    return;
  }
  delete was.due;
  if (!m.ready || m === was.m) return;
  Object.assign(was, { m, at: Date.now() });
  // Its long replies may come packed now, where the script before could not send them so (main.js rpcOn).
  delete w.noPack;
}
