// agent-threads: how a read of the session server waits for its place, as methods of the pane. The
// loop at the end of main.js copies them onto the pane's class.
import { dropCall, dropRead, takeCall, takeRead } from "./budget.js";

// How often a read waiting for the window's turn (budget.js takeRead), or for a place among a
// machine's calls (takeCall), asks again.
export const READ_TURN_MS = 40;

// One read at a time in the window puts what it got into its session (takeRead), so one computer's
// memory and its draws carry one at a time. While the server is asked nothing of that is under way,
// and the turn is let go: held then, one machine that was slow to answer kept every pane of the
// window waiting, those on this computer too. A reply that is here waits for the turn, and at most
// FAR_READS for each machine do.
export class ReadTurnMethods {
  // One call of a read (a page, or a piece of a large turn). null when the read stopped.
  async heldAsk(io, cx, call, on = null) {
    const place = await this.callTurn(on, io, cx);
    if (!place) return null;
    let r;
    try { r = await call(); } finally { dropCall(place); }
    if (!io.live()) return null;
    return (await this.readTurn(io, cx)) ? r : null;
  }
  // Waits for the window's read turn. False when the read stopped.
  async readTurn({ gen, live, beat }, cx) {
    while (this.mem && !takeRead(this.mem, gen)) {
      this.readWaiting = true;
      beat();
      await cx.sleep(READ_TURN_MS);
      if (!live()) return false;
    }
    this.readWaiting = false;
    beat();
    return true;
  }
  // Lets the window's read turn go and waits for a place among the machine's calls, which it gives
  // (dropCall gives it back). null when the read stopped.
  async callTurn(on, { gen, live, beat }, cx) {
    if (this.mem) dropRead(this.mem, gen);
    this.readWaiting = true;
    beat();
    for (;;) {
      const place = takeCall(on, this.mem);
      if (place) return place;
      await cx.sleep(READ_TURN_MS);
      if (!live()) return null;
      beat();
    }
  }
}
