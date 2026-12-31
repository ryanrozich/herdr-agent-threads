// agent-threads: places in the list's rows, as plain arrays in the rows' order.
//
// Not as a Set or the keys of a Map: Herdr's engine takes about 30 us for each number put in one
// (2 us for a text, next to nothing in an array). The 2,650 rows of a long session that waited for
// their shape took 60 to 100 ms as a Set, and Herdr stops a draw at about 50.

// The places of rows, once rows a to z are replaced by others: the ones before stay, the ones
// after move by d, and the ones among the new rows (fresh, counted from a) come in between.
export function placesAfter(places, a, z, d, fresh) {
  const out = [];
  const after = [];
  for (const i of places) if (i < a) out.push(i); else if (i > z) after.push(i + d);
  for (const i of fresh) out.push(a + i);
  for (const i of after) out.push(i);
  return out;
}

// The places in the rows' order. Most come in it, or the newest first (reshapeStale), and are only
// looked at: a sort of 3,000 takes 12 ms.
export function inOrder(places) {
  let up = true;
  let down = true;
  for (let k = 1; k < places.length; k++) if (places[k - 1] < places[k]) down = false; else up = false;
  if (up) return places;
  return down ? places.slice().reverse() : places.slice().sort((x, y) => x - y);
}
