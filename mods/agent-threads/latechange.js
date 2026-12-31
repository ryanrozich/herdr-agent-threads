// agent-threads: a turn far back that changes by itself, by a tool's late result, while the build
// of the rows keeps the ones before the newest turns (main.js keptFrom, jobGoesOn).
//
// A read through the session server puts a new copy in the place of each turn that changed. A row
// kept with the old copy showed a wrong number: no pane holds that copy, so its number counted
// among the turns held alone (main.js no()).

// The first turn of session si of pane p before index safe that changed since version ver, or safe.
// A turn still open is in every version, with nothing in its row changed: its rows (among rows, the
// ones kept) are only given the new copy, unless its reader has it open. A prompt that no reply ever
// ended would have every row after it built again at each step of the newest one.
export function lateChange(p, si, safe, ver, rows) {
  const s = p.sessions[si];
  let open = false;
  let first = safe;
  for (let i = 0; i < first; i++) {
    const t = s.turns[i];
    if (!(t.v > ver)) continue;
    if (t.done || (s.srv && p.open.has(`${si}:${t.n}`))) first = i;
    else if (s.srv) open = true;
  }
  if (open) {
    for (const r of rows ?? []) {
      const t = r.si === si && r.turn ? s.turns[r.turn.n - 1] : null;
      if (t && t !== r.turn && !t.done && t.n <= first) r.turn = t;
    }
  }
  return first;
}
