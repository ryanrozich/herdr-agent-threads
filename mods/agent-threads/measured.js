// agent-threads: the size a probe entry reports (main.js probe), taken into the measures and the
// rows, and the build of rows for a width the pane left before it was done, as methods of the pane.
// The loop at the end of main.js copies them onto the pane's class.

export class MeasuredMethods {
  // A probe entry reported its size: keep it, and update only that part's list size.
  probed(key, sig, size, cx) {
    const h = Math.ceil(size.height / this.zoom() - 1e-6);
    if (!(h > 0)) return;
    this.meas ??= new Map();
    // It answered, so its tries (probeDue) start over. A measure goes once the pane has been at
    // WIDTHS_KEPT other widths, and is taken anew when the pane is back: with the tries counted on,
    // a pane back at a width for the fourth time measured nothing there, and kept its estimates.
    this.probeTries?.delete(`${key}|${sig}`);
    // A reply block with text that measured no taller than its gap: Herdr drew nothing, so it
    // is drawn again as plain text (partContent), and measured again.
    const part = key.startsWith("md:") ? this.baseRows?.[this.baseIndex?.get(key)] : null;
    if (part?.kind === "md" && part.key === key && !this.mdBroken?.has(key) && h <= (part.gap ?? 6) + 2 && (part.src ?? part.md ?? "").trim()) {
      (this.mdBroken ??= new Set()).add(key);
      this.meas.delete(key);
      this.measVer = (this.measVer ?? 0) + 1;
      cx.notify();
      return;
    }
    if (this.measOf(key, sig) === h) return;
    // Every closed row's reply block is measured: a cap under the turns a long session has
    // made the probe measure the same parts again and again.
    // PR 81 (kept rows' sizes) and PR 83 (the probe's walk) each start over when measures go.
    if (this.meas.size > 20000) { this.meas.clear(); this.measEpoch = (this.measEpoch ?? 0) + 1; this.probeEpoch = (this.probeEpoch ?? 0) + 1; }
    const rowKey = key.startsWith("cmd:") ? key.slice(4) : key.startsWith("wyou:") ? key.slice(5) : key;
    const i = this.baseIndex?.get(rowKey);
    const r = i != null && this.baseRows[i]?.key === rowKey ? this.baseRows[i] : null;
    // The turn's kept rows (closedCached) have the old size: built again next time. Said before
    // the measure is in (closedSig's count), and the rows have no key until their size is in too.
    // The part is measured from then on and the probe does not ask for it again, so when Herdr
    // stops in between (its stop falls at any call), the next draw builds every row, at its measure.
    const base = sig.split("|", 5).join("|");
    const kept = r?.turn && r.si != null ? this.keptBases?.get(base) : null;
    const tk = kept ? `${r.si}:${r.turn.n}` : null;
    const count = kept?.meas.get(tk) ?? 0;
    if (kept) kept.meas.set(tk, count + 1);
    const rowsKey = this.rowsKey;
    if (r) this.rowsKey = null;
    this.measPut(key, sig, h);
    this.measVer = (this.measVer ?? 0) + 1;
    if (r) {
      this.baseSizes[i] = this.height(r);
      this.sizesVer = (this.sizesVer ?? 0) + 1;
      const now = this.sigBase();
      // A row kept for this layout gets the new size too, so a drag back to this width builds
      // it from what was kept. Measured at another layout (a width the pane has just left),
      // the turn's rows kept for that one are built again next time.
      const e = base === now ? kept?.rows.get(tk) : null;
      const j = e?.sizes ? e.rows.indexOf(r) : -1;
      if (j >= 0) { e.sizes[j] = this.baseSizes[i]; kept.meas.set(tk, count); }
      // Measured for the width of the rows on screen, which the pane has just left, their build for
      // the new one still to end: the row has its height for the new width now. Back at the old one
      // before that build ends, the rows on screen were taken as built, and the row kept it. So
      // they have no key from here on, and are built again.
      if (base === now || !(this.rowJob || this.anchorDue)) this.rowsKey = rowsKey;
    }
    cx.notify();
  }
  // The rows wanted are the ones on screen again (the pane is back at their width) while a build of
  // others was under way: it goes, with the place still to be taken for it (takeAnchor). Left there,
  // it asked for a draw in every frame for good, and a jump waited 2 s for it. What it owed an open
  // turn (buildStep) is asked for again.
  dropBuild() {
    const { owed } = this.rowJob;
    this.rowJob = null;
    this.anchorDue = false;
    if (owed) { this.againOpen = true; this.rowsKey = "again"; }
    this.latestAfterBuild();
  }
}
