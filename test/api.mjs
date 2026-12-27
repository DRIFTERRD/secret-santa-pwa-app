// End-to-end checks against a running dev server: node test/api.mjs http://localhost:8787
import assert from 'node:assert/strict';
const B = process.argv[2] || 'http://localhost:8787';
async function call(method, path, body, token, expect = 200, key) {
  const r = await fetch(B + '/api/' + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}), ...(key ? { 'x-unlock': key } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json(); assert.equal(r.status, expect, `${method} ${path}: ${r.status} ${JSON.stringify(j).slice(0, 300)}`); return j;
}
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Bucharest' }).format(new Date());
async function make(n, name = 'Familia') {
  const c = await call('POST', 'create', { group: { name, date: today, budget: 100 }, me: { name: 'Ana', pin: '1234' } });
  const P = [c]; for (let i = 1; i < n; i++) P.push(await call('POST', 'join', { code: c.code, name: 'Om ' + i, pin: '1234' }));
  return P;
}
const st = p => call('GET', 'state', null, p.token);
async function pairs(P) { const m = new Map(); for (const p of P) { const s = await call('POST', 'reveal', {}, p.token); m.set(p.id, s.match.person.id); } return m; }
const perm = (m, P) => { assert.equal(new Set(m.values()).size, P.length); for (const [a, b] of m) { assert.notEqual(a, b); assert.ok(P.some(p => p.id === b)); } };
const T = {
  async 'full round, secrecy, chat, guesses, finale, next year'() {
    const P = await make(6), [a, b, c] = P;
    await call('POST', 'admin/draw', {}, b.token, 403);
    await call('POST', 'admin/exclusion', { a: a.id, b: b.id, on: true }, a.token);
    await call('PUT', 'last-year', { id: c.id }, a.token);
    const seen = JSON.stringify(await st(b)); assert.ok(!seen.includes('"lastYear":"')); assert.equal((await st(b)).exclusions, undefined);
    assert.equal((await call('POST', 'admin/check', {}, a.token)).ok, true);
    let s = await call('POST', 'admin/draw', {}, a.token); assert.deepEqual(s.match, { revealed: false }); assert.equal(s.finale, undefined);
    await call('POST', 'admin/draw', {}, a.token, 409);
    const m = await pairs(P); perm(m, P); assert.ok(![a.id, b.id, c.id].includes(m.get(a.id))); assert.notEqual(m.get(b.id), a.id);
    // whoever has Ana writes to her; she must not learn who it is
    const santa = P.find(p => m.get(p.id) === a.id);
    await call('POST', 'message', { side: 'mine', text: 'Ce mărime porți?' }, santa.token);
    s = await st(a); assert.equal(s.santa.unread, 1); assert.deepEqual(Object.keys(s.santa), ['unread']); assert.deepEqual(Object.keys(s.chat.santa[0]).sort(), ['at', 'id', 'mine', 'text']);
    assert.equal(s.chat.santa[0].mine, false);
    s = await call('POST', 'message', { side: 'santa', text: 'M' }, a.token); assert.equal(s.chat.santa[1].mine, true);
    s = await call('POST', 'read', { side: 'santa' }, a.token); assert.equal(s.santa.unread, 0);
    s = await st(santa); assert.equal(s.match.unread, 1); assert.equal(s.chat.mine.length, 2);
    for (const p of P) if (p !== santa && p !== a) assert.ok(!JSON.stringify(await st(p)).includes('Ce mărime'));
    // wish list is visible to the Santa only
    await call('POST', 'wish', { title: 'Cana secretă', url: 'emag.ro/cana', price: 40, top: true }, a.token);
    for (const p of P) assert.equal(JSON.stringify(await st(p)).includes('Cana secretă'), p === a || p === santa);
    await call('POST', 'wish', { title: 'x', url: 'javascript:alert(1)' }, a.token).then(s => assert.ok(!s.me.wishes.some(w => /^javascript/i.test(w.url))), () => {});
    await call('PUT', 'gift', { note: 'nota mea', spent: 90 }, santa.token);
    for (const p of P) assert.equal(JSON.stringify(await st(p)).includes('nota mea'), p === santa);
    await call('PUT', 'guess', { id: santa.id }, a.token);
    await call('POST', 'admin/finale', {}, b.token, 403);
    s = await call('POST', 'admin/finale', {}, a.token); assert.equal(s.finale.length, 6); assert.ok(s.finale.find(x => x.toMe).right);
    await call('POST', 'join', { code: a.code, name: 'Târziu', pin: '1111' }, null, 409);
    s = await call('POST', 'admin/new-round', { date: today }, a.token); assert.equal(s.group.status, 'open'); assert.equal(s.group.round, 2); assert.equal(s.me.lastYear, m.get(a.id)); assert.equal(s.match, null);
    await call('POST', 'admin/draw', {}, a.token); const m2 = await pairs(P); perm(m2, P); for (const [g, r] of m2) assert.notEqual(m.get(g), r);
  },
  async 'late joiner and drop-out change as little as possible'() {
    const P = await make(5), a = P[0]; await call('POST', 'admin/draw', {}, a.token); const m = await pairs(P);
    const late = await call('POST', 'join', { code: a.code, name: 'Întârziat', pin: '1234' }); assert.equal((await st(late)).match, null); assert.equal((await st(late)).members.at(-1).waiting, true);
    await call('POST', 'admin/include', {}, a.token); const Q = [...P, late], m2 = await pairs(Q); perm(m2, Q); assert.equal(P.filter(p => m.get(p.id) !== m2.get(p.id)).length, 1);
    await call('POST', 'admin/remove', { id: P[2].id }, a.token); await call('GET', 'state', null, P[2].token, 401);
    const L = Q.filter(p => p !== P[2]), m3 = await pairs(L); perm(m3, L); assert.ok(L.filter(p => m2.get(p.id) !== m3.get(p.id)).length <= 2);
    await call('POST', 'leave', {}, a.token, 409); await call('POST', 'admin/promote', { id: P[1].id }, a.token); await call('POST', 'leave', {}, a.token); perm(await pairs(L.slice(1)), L.slice(1));
  },
  async 'hidden match needs the PIN'() {
    const P = await make(4), a = P[0]; await call('POST', 'admin/draw', {}, a.token); const m = await pairs(P), b = P.find(p => p.id === m.get(a.id)), t = a.token;
    await call('POST', 'wish', { title: 'Dorința ascunsă' }, b.token); await call('PUT', 'gift', { note: 'notița mea' }, t); await call('PUT', 'tick', { id: (await st(a)).match.person.wishes[0].id, on: true }, t); await call('POST', 'message', { side: 'mine', text: 'întrebarea mea' }, t); await call('POST', 'message', { side: 'santa', text: 'răspunsul' }, b.token);
    await call('POST', 'hide', { on: true, pin: '9999' }, t, 403); assert.ok((await st(a)).match.person);
    const clean = s => { assert.deepEqual(Object.keys(s.match).sort(), ['hidden', 'locked', 'revealed', 'unread']); assert.deepEqual(s.chat.mine, []); const j = JSON.stringify(s); for (const x of ['Dorința ascunsă', 'notița mea', 'întrebarea', 'răspunsul']) assert.ok(!j.includes(x), x); };
    clean(await call('POST', 'hide', { on: true, pin: '1234' }, t)); clean(await st(a)); assert.equal((await st(a)).match.unread, 1); clean(await call('POST', 'reveal', {}, t));
    await call('POST', 'hide', { on: false }, t, 409); await call('POST', 'message', { side: 'mine', text: 'x' }, t, 409); clean(await call('PUT', 'gift', {}, t)); await call('PUT', 'tick', { id: 'alt', on: true }, t, 409); await call('POST', 'read', { side: 'mine' }, t);
    await call('PUT', 'pin', { pin: '5555' }, t, 400); await call('PUT', 'pin', { pin: '5555', old: '0000' }, t, 403);
    await call('POST', 'unlock', { pin: '0000' }, t, 403); const { key } = await call('POST', 'unlock', { pin: '1234' }, t);
    const s = await call('GET', 'state', null, t, 200, key); assert.equal(s.match.person.id, b.id); assert.deepEqual(Object.values(s.match.ticks), ['Dorința ascunsă']); assert.equal(s.match.gift.note, 'notița mea'); assert.equal(s.match.unread, 1); assert.equal(s.chat.mine.length, 2);
    clean(await call('GET', 'state', null, t, 200, (Date.now() + 9e9) + '.' + key.split('.')[1])); clean(await call('GET', 'state', null, t, 200, 'x'));
    const other = await call('POST', 'login', { code: a.code, name: 'Ana', pin: '1234' }); clean(await call('GET', 'state', null, other.token, 200, key));
    for (let i = 0; i < 5; i++) await call('POST', 'unlock', { pin: '0000' }, t, 403); await call('POST', 'unlock', { pin: '1234' }, t, 429);
    assert.ok((await call('POST', 'hide', { on: false }, t, 200, key)).match.person); assert.ok((await st(a)).match.person);
  },
  async 'changing your name'() {
    const P = await make(4), [a, b] = P; await call('POST', 'admin/draw', {}, a.token); const m = await pairs(P), santa = P.find(p => m.get(p.id) === b.id);
    await call('PUT', 'profile', { name: ' ANA ' }, b.token, 409); await call('PUT', 'profile', { name: '  ' }, b.token, 400); await call('PUT', 'profile', { name: '\u0301' }, b.token, 400); await call('PUT', 'profile', { name: 'x'.repeat(31) }, b.token, 400);
    assert.equal((await st(b)).me.name, 'Om 1');
    let s = await call('PUT', 'profile', { name: 'Ioana', sizes: 'M' }, b.token); assert.equal(s.me.name, 'Ioana'); assert.equal(s.events[0].text, 'Om 1 se numește acum Ioana.');
    assert.equal((await st(santa)).match.person.name, 'Ioana'); assert.equal((await st(santa)).match.person.id, b.id);
    await call('POST', 'login', { code: a.code, name: 'Om 1', pin: '1234' }, null, 403); await call('POST', 'login', { code: a.code, name: 'ioana', pin: '1234' });
    s = await call('PUT', 'profile', { name: 'IOANA', sizes: 'M' }, b.token); assert.equal(s.me.name, 'IOANA');
    s = await call('PUT', 'profile', { sizes: 'L' }, b.token); assert.equal(s.me.name, 'IOANA'); assert.equal(s.events.filter(e => e.text.includes('se numește')).length, 2);
  },
  async 'profile photos'() {
    const P = await make(4), [a, b] = P, pic = n => 'data:image/jpeg;base64,' + Buffer.from([255, 216, 255, 224, n]).toString('base64'), got = async i => (await fetch(B + '/p/' + i)).status;
    let s = await call('PUT', 'profile', { name: 'Om 1', photo: pic(1) }, b.token); const p1 = s.me.photo; assert.equal(await got(p1), 200);
    assert.equal((await st(a)).members.find(m => m.id === b.id).photo, p1);
    await call('PUT', 'profile', { name: 'ana', photo: pic(2) }, b.token, 409); await call('PUT', 'profile', { photo: 'data:image/svg+xml;base64,AAAA' }, b.token, 400); assert.equal((await st(b)).me.photo, p1);
    s = await call('PUT', 'profile', { sizes: 'M' }, b.token); assert.equal(s.me.photo, p1);
    s = await call('PUT', 'profile', { photo: pic(3) }, b.token); const p2 = s.me.photo; assert.notEqual(p2, p1); assert.equal(await got(p1), 404); assert.equal(await got(p2), 200);
    await call('POST', 'admin/draw', {}, a.token); const m = await pairs(P), santa = P.find(p => m.get(p.id) === b.id); assert.equal((await st(santa)).match.person.photo, p2);
    s = await call('POST', 'admin/finale', {}, a.token); assert.equal(s.finale.find(x => x.receiver.name === 'Om 1').receiver.photo, p2);
    s = await call('PUT', 'profile', { removePhoto: true }, b.token); assert.equal(s.me.photo, null); assert.equal(await got(p2), 404);
    s = await call('PUT', 'profile', { photo: pic(4) }, b.token); await call('POST', 'admin/remove', { id: b.id }, a.token); assert.equal(await got(s.me.photo), 404);
  },
  async 'seeing the other lists'() {
    const P = await make(4), [a, b, c] = P, [x] = await make(2, 'Doi');
    await call('POST', 'wish', { title: 'Carte bună' }, b.token); await call('PUT', 'profile', { sizes: 'M' }, b.token);
    assert.equal((await st(a)).members.find(m => m.id === b.id).list, 1);
    await call('POST', 'admin/draw', {}, a.token); await pairs(P); const seen = new Set();
    for (const p of P) seen.add(JSON.stringify(await call('GET', 'list/' + b.id, null, p.token))); assert.equal(seen.size, 1, 'same answer for everyone');
    const l = JSON.parse([...seen][0]).person; assert.equal(l.wishes[0].title, 'Carte bună'); assert.equal(l.sizes, 'M'); assert.ok(!Object.keys(l).some(k => /pin|token|group/.test(k)));
    await call('GET', 'list/' + b.id, null, x.token, 404); await call('GET', 'list/' + b.id, null, null, 401);
    await call('POST', 'admin/remove', { id: b.id }, a.token); await call('GET', 'list/' + b.id, null, c.token, 404);
  },
  async 'ticking off what I bought'() {
    const P = await make(5), a = P[0]; for (const p of P) { await call('POST', 'wish', { title: 'Carte ' + p.id }, p.token); await call('POST', 'wish', { title: 'Cană' }, p.token); }
    await call('PUT', 'tick', { id: 'alt', on: true }, a.token, 409); await call('POST', 'admin/draw', {}, a.token);
    await call('PUT', 'tick', { id: 'alt', on: true }, a.token, 409); const m = await pairs(P), b = P.find(p => p.id === m.get(a.id)), own = (await st(a)).me.wishes[0].id;
    const before = new Map(); for (const p of P) if (p !== a) before.set(p, JSON.stringify([await st(p), await call('GET', 'list/' + b.id, null, p.token)]));
    let s = await st(a); const [w, w2] = s.match.person.wishes; assert.deepEqual(s.match.ticks, {});
    s = await call('PUT', 'tick', { id: w.id, on: true }, a.token); assert.deepEqual(s.match.ticks, { [w.id]: w.title });
    s = await call('PUT', 'tick', { id: 'alt', on: true }, a.token); s = await call('PUT', 'tick', { id: w2.id, on: true }, a.token); assert.equal(Object.keys(s.match.ticks).length, 3);
    for (const [p, was] of before) assert.equal(JSON.stringify([await st(p), await call('GET', 'list/' + b.id, null, p.token)]), was, 'nobody else may notice');
    assert.ok(!JSON.stringify(await call('GET', 'list/' + b.id, null, a.token)).includes('tick'));
    for (const id of [own, 'x', 'x"', '']) await call('PUT', 'tick', { id, on: true }, a.token, 409);
    await call('PUT', 'tick', { id: 'alt', on: false }, a.token); await call('PUT', 'tick', { id: w2.id, on: false }, a.token);
    await call('DELETE', 'wish/' + w.id, null, b.token); s = await st(a); assert.equal(s.match.ticks[w.id], w.title); assert.equal(s.match.person.wishes.length, 1);
    s = await call('PUT', 'tick', { id: w.id, on: false }, a.token); assert.deepEqual(s.match.ticks, {});
    await call('PUT', 'tick', { id: 'alt', on: true }, a.token); await call('POST', 'admin/cancel', {}, a.token); await call('POST', 'admin/draw', {}, a.token); assert.deepEqual((await call('POST', 'reveal', {}, a.token)).match.ticks, {});
    await assert.rejects(call('POST', 'admin/cancel', {}, P[1].token)); const had = (await call('POST', 'admin/finale', {}, a.token)).members.map(m => [m.id, m.list]).sort(); const z = await call('POST', 'admin/cancel', {}, a.token);
    assert.equal(z.group.status, 'open'); assert.equal(z.members.length, 5); assert.equal(z.match, null); assert.ok(had.some(x => x[1] > 0)); assert.deepEqual(z.members.map(m => [m.id, m.list]).sort(), had); await assert.rejects(call('POST', 'admin/cancel', {}, a.token)); assert.equal((await call('POST', 'admin/draw', {}, a.token)).group.status, 'drawn');
  },
  async 'two draws at once give one result'() {
    const P = await make(5); const r = await Promise.all([1, 2, 3].map(() => fetch(B + '/api/admin/draw', { method: 'POST', body: '{}', headers: { authorization: 'Bearer ' + P[0].token } }).then(r => r.status)));
    assert.equal(r.filter(x => x === 200).length, 1, r.join()); perm(await pairs(P), P);
  },
  async 'impossible rules are refused and leave the group unchanged'() {
    const P = await make(4), a = P[0]; for (const p of P.slice(1)) await call('POST', 'admin/exclusion', { a: a.id, b: p.id, on: true }, a.token);
    assert.equal((await call('POST', 'admin/check', {}, a.token)).ok, false); await call('POST', 'admin/draw', {}, a.token, 409); assert.equal((await st(a)).group.status, 'open');
    await call('POST', 'admin/exclusion', { a: a.id, b: P[1].id, on: false }, a.token); await call('POST', 'admin/draw', {}, a.token); const m = await pairs(P); perm(m, P); assert.equal(m.get(a.id), P[1].id);
  },
  async 'login, lock and PIN reset'() {
    const [a, b] = await make(2);
    await call('POST', 'join', { code: a.code, name: ' om  1', pin: '9999' }, null, 409);
    await call('POST', 'login', { code: a.code.toLowerCase(), name: 'OM 1', pin: '1234' });
    for (let i = 0; i < 5; i++) await call('POST', 'login', { code: a.code, name: 'Om 1', pin: '0000' }, null, 403);
    await call('POST', 'login', { code: a.code, name: 'Om 1', pin: '1234' }, null, 429);
    const { reset } = await call('POST', 'admin/reset', { id: b.id }, a.token); await call('POST', 'reset-pin', { code: a.code, name: 'Om 1', reset: 'AAAAAAAA', pin: '4321' }, null, 403);
    const n = await call('POST', 'reset-pin', { code: a.code, name: 'Om 1', reset, pin: '4321' }); await call('GET', 'state', null, b.token, 401); await st(n);
    await call('POST', 'reset-pin', { code: a.code, name: 'Om 1', reset, pin: '4321' }, null, 403); assert.ok((await st(a)).events[0].text.includes('PIN'));
  },
  async 'groups are isolated; delete works; photos; validation'() {
    const [a] = await make(3, 'Unu'), [x, y] = await make(3, 'Doi');
    await call('POST', 'admin/remove', { id: y.id }, a.token, 404); await call('POST', 'admin/exclusion', { a: x.id, b: y.id, on: true }, a.token, 404); await call('PUT', 'last-year', { id: x.id }, a.token, 409);
    const photo = 'data:image/jpeg;base64,' + Buffer.from([255, 216, 255, 224, 1, 2, 3]).toString('base64');
    let s = await call('POST', 'wish', { title: 'Poză', photo }, a.token), w = s.me.wishes[0]; let r = await fetch(B + '/p/' + w.photo); assert.equal(r.status, 200); assert.equal((await r.arrayBuffer()).byteLength, 7);
    await call('PUT', 'wish/' + w.id, { title: 'furt' }, x.token, 404); await call('DELETE', 'wish/' + w.id, {}, x.token); assert.equal((await st(a)).me.wishes.length, 1);
    await call('DELETE', 'wish/' + w.id, {}, a.token); assert.equal((await fetch(B + '/p/' + w.photo)).status, 404);
    await call('POST', 'subscribe', { sub: { endpoint: 'https://evil.com/x', keys: {} } }, a.token, 400);
    await call('POST', 'create', { group: { name: 'x', date: '2026-02-31' }, me: { name: 'a', pin: '1234' } }, null, 400); await call('POST', 'create', { group: { name: 'x', date: '2020-01-01' }, me: { name: 'a', pin: '1234' } }, null, 400);
    await call('GET', 'constructor', null, a.token, 404); await call('POST', 'admin/draw', {}, null, 401);
    await call('DELETE', 'admin/group', { confirm: 'greșit' }, a.token, 400); await call('DELETE', 'admin/group', { confirm: 'unu' }, a.token); await call('GET', 'state', null, a.token, 401); await st(x);
  },
};
const res = await Promise.allSettled(Object.entries(T).map(async ([n, f]) => { try { await f(); console.log('ok  ', n); } catch (e) { console.log('FAIL', n, '\n', e.stack.slice(0, 900)); throw e; } }));
process.exit(res.some(r => r.status === 'rejected') ? 1 : 0);
