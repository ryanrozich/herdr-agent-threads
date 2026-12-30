// agent-threads: the lock on pins.json while a pane saves it (pinlock.sh), against a session
// server that saves a client's pins at the same moment (server/pins.js takes the same one). A
// pane never waits long for it and never loses its save to it: with no lock in PIN_LOCK_MS it
// saves without, and Herdr still refuses a write over a file that changed since it was read.
// No timers and no Herdr imports here.
export const PIN_LOCK_MS = 1000;

// Takes the lock for the pane v and gives what lets it go, or null when the pane is to save
// without. script(mode, token) is pinlock.sh with these. task: the cx of the task that waits for the save,
// whose sleep times the wait.
export async function holdPins(v, task, script) {
  const token = `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  const ask = async (mode) => { try { return await script(mode, token); } catch { return null; } };
  const free = () => { ask("drop"); };
  const asked = ask("take");
  // The wait ends with its time, with the pane (forget), and when it cannot be timed.
  const late = new Promise((r) => {
    v.pinWake = () => r("late");
    task.then((cx) => cx.sleep(PIN_LOCK_MS)).catch(() => {}).then(() => r("late"));
  });
  const got = await Promise.race([asked, late]);
  if (got === "late") asked.then((r) => { if (r?.code === 0) free(); });
  return got?.code === 0 ? free : null;
}
