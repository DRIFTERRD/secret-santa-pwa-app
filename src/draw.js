// Pure draw logic: no storage, no network, so it can be tested exhaustively.
const NOISE = 100, REVEALED = 1e4, BOUGHT = 1e6, REPEAT = 1e8, CHANGE = 1e10, FORBIDDEN = 1e13;

export function rand(n) { // unbiased integer in [0, n)
  const max = Math.floor(2 ** 32 / n) * n, a = new Uint32Array(1);
  do crypto.getRandomValues(a); while (a[0] >= max);
  return a[0] % n;
}

// Hungarian algorithm; returns col[] with row i matched to col[i] at minimum total cost.
export function assign(cost) {
  const n = cost.length, u = Array(n + 1).fill(0), v = Array(n + 1).fill(0), p = Array(n + 1).fill(0), way = Array(n + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const min = Array(n + 1).fill(Infinity), used = Array(n + 1).fill(false);
    do {
      used[j0] = true;
      let d = Infinity, j1 = 0;
      const i0 = p[j0];
      for (let j = 1; j <= n; j++) if (!used[j]) {
        const c = cost[i0 - 1][j - 1] - u[i0] - v[j];
        if (c < min[j]) { min[j] = c; way[j] = j0; }
        if (min[j] < d) { d = min[j]; j1 = j; }
      }
      for (let j = 0; j <= n; j++) if (used[j]) { u[p[j]] += d; v[j] -= d; } else min[j] -= d;
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
  }
  const col = Array(n);
  for (let j = 1; j <= n; j++) col[p[j] - 1] = j - 1;
  return col;
}

/**
 * ids: active members. exclusions: [[a,b]] (both directions). last: Map giver->receiver (avoided when possible).
 * current: Map giver->{receiver, revealed, bought}: when given, as few of these as possible are changed.
 * Returns {pairs: Map, repeats} or null when the rules cannot be satisfied.
 */
export function draw(ids, { exclusions = [], last = new Map(), current = null } = {}) {
  const n = ids.length;
  if (n < 2) return null;
  const no = new Set(exclusions.flatMap(([a, b]) => [a + '|' + b, b + '|' + a]));
  const bad = (g, r) => g === r || no.has(g + '|' + r);
  const finish = pick => {
    const pairs = new Map(ids.map((g, i) => [g, pick[i]]));
    return { pairs, repeats: ids.filter(g => last.get(g) === pairs.get(g)).length };
  };
  if (!current) { // uniform over every valid draw
    for (let t = 0; t < 300; t++) {
      const s = [...ids];
      let ok = true;
      for (let i = 0; i < n && ok; i++) {
        const j = i + rand(n - i);
        [s[i], s[j]] = [s[j], s[i]];
        ok = !bad(ids[i], s[i]) && last.get(ids[i]) !== s[i];
      }
      if (ok) return finish(s);
    }
  }
  const cost = ids.map(g => ids.map(r => {
    if (bad(g, r)) return FORBIDDEN;
    let c = rand(NOISE);
    if (last.get(g) === r) c += REPEAT;
    const cur = current?.get(g);
    if (cur && cur.receiver !== r) c += CHANGE + (cur.bought ? BOUGHT : 0) + (cur.revealed ? REVEALED : 0);
    return c;
  }));
  const pick = assign(cost).map(j => ids[j]);
  return pick.some((r, i) => bad(ids[i], r)) ? null : finish(pick);
}

// True when the rules leave somebody only one possible recipient, so others could work it out.
export function guessable(ids, exclusions) {
  if (ids.length < 4) return true;
  if (ids.length > 12) return false;
  const no = new Set(exclusions.flatMap(([a, b]) => [a + '|' + b, b + '|' + a]));
  const ok = (g, r) => g !== r && !no.has(g + '|' + r);
  const canMatch = (givers, recv) => {
    const m = new Map();
    const go = (g, seen) => recv.some(r => ok(g, r) && !seen.has(r) && (seen.add(r), !m.has(r) || go(m.get(r), seen)) && (m.set(r, g), true));
    return givers.every(g => go(g, new Set()));
  };
  return ids.some(g => ids.filter(r => ok(g, r) && canMatch(ids.filter(x => x !== g), ids.filter(x => x !== r))).length < 2);
}
