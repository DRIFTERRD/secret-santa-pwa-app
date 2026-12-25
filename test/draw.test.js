import test from 'node:test';
import assert from 'node:assert/strict';
import { draw, guessable } from '../src/draw.js';
const R = n => Math.floor(Math.random() * n);
const ids = n => Array.from({ length: n }, (_, i) => 'm' + i);
function valid(res, list, ex) {
  assert.deepEqual([...res.pairs.keys()].sort(), [...list].sort());
  assert.deepEqual([...res.pairs.values()].sort(), [...list].sort());
  const no = new Set(ex.flatMap(([a, b]) => [a + b, b + a]));
  for (const [g, r] of res.pairs) { assert.notEqual(g, r); assert.ok(!no.has(g + r)); }
}
const randomEx = (l, k) => Array.from({ length: k }, () => [l[R(l.length)], l[R(l.length)]]).filter(([a, b]) => a !== b);
function perms(l) { return l.length ? l.flatMap((x, i) => perms([...l.slice(0, i), ...l.slice(i + 1)]).map(p => [x, ...p])) : [[]]; }
function brute(l, ex, last, cur) {
  const no = new Set(ex.flatMap(([a, b]) => [a + b, b + a])); let best = null;
  for (const p of perms(l)) {
    if (p.some((r, i) => r === l[i] || no.has(l[i] + r))) continue;
    const ch = cur ? p.filter((r, i) => cur.has(l[i]) && cur.get(l[i]).receiver !== r).length : 0;
    const s = ch * 100 + p.filter((r, i) => last.get(l[i]) === r).length;
    if (best === null || s < best) best = s;
  }
  return best;
}
test('5000 random groups are always valid', () => {
  for (let t = 0; t < 5000; t++) {
    const l = ids(3 + R(25)), ex = randomEx(l, R(l.length)), last = new Map(l.map(x => [x, l[R(l.length)]]));
    const r = draw(l, { exclusions: ex, last });
    if (r) valid(r, l, ex);
  }
});
test('agrees with brute force: feasibility, repeats, fewest changes', () => {
  for (let t = 0; t < 1500; t++) {
    const l = ids(3 + R(4)), ex = randomEx(l, R(6)), last = new Map(l.filter(() => R(2)).map(x => [x, l[R(l.length)]]));
    let cur = null;
    if (t % 2) { const old = draw([...l.slice(1), 'gone']); cur = new Map([...old.pairs].filter(([g]) => g !== 'gone').map(([g, r]) => [g, { receiver: r }])); }
    const r = draw(l, { exclusions: ex, last, current: cur }), b = brute(l, ex, last, cur);
    if (b === null) { assert.equal(r, null); continue; }
    valid(r, l, ex);
    const ch = cur ? [...r.pairs].filter(([g, x]) => cur.has(g) && cur.get(g).receiver !== x).length : 0;
    assert.equal(ch * 100 + r.repeats, b);
  }
});
test('every valid draw is equally likely', () => {
  const seen = {}, N = 18000;
  for (let i = 0; i < N; i++) { const k = [...draw(ids(4)).pairs.values()].join(); seen[k] = (seen[k] || 0) + 1; }
  assert.equal(Object.keys(seen).length, 9);
  for (const c of Object.values(seen)) assert.ok(Math.abs(c - 2000) < 250, String(c));
});
test('guessable warnings', () => {
  assert.equal(guessable(ids(3), []), true);
  assert.equal(guessable(ids(5), []), false);
  assert.equal(guessable(ids(4), [['m0', 'm1'], ['m0', 'm2']]), true);
});
test('large group is quick', () => {
  const l = ids(40), cur = new Map([...draw(l).pairs].map(([g, r]) => [g, { receiver: r }])); const s = performance.now();
  const r = draw([...l, 'new'], { current: cur }); valid(r, [...l, 'new'], []);
  assert.equal(l.filter(g => r.pairs.get(g) !== cur.get(g).receiver).length, 1);
  console.log('ms', performance.now() - s);
});
