import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createECDH, randomBytes } from 'node:crypto';
import * as ece from 'http_ece';
import app, { reminders, flush, lockDay } from '../src/index.js';
const sq = new DatabaseSync(':memory:'); for (const f of ['0001_init', '0002_hide_match', '0003_profile_photo', '0004_open_lists', '0005_ticks', '0006_round_start']) sq.exec(readFileSync(new URL(`../migrations/${f}.sql`, import.meta.url), 'utf8'));
const run = (s, a) => { const st = sq.prepare(s); if (/^\s*SELECT|RETURNING/i.test(s)) return { results: st.all(...a), meta: {} }; const r = st.run(...a); return { results: [], meta: { changes: Number(r.changes) } }; };
const prep = (s, a = []) => ({ bind: (...b) => prep(s, b), all: async () => run(s, a), run: async () => run(s, a), first: async k => { const r = run(s, a).results[0] ?? null; return k && r ? r[k] : r; } });
const db = { prepare: s => prep(s), batch: async l => Promise.all(l.map(x => x.all())) };
const keys = {};
sq.exec("INSERT INTO groups VALUES('g','CODE','Familia','2026-12-24',100,'lei','','drawn',1,1,'v',0,'2026-12-05')");
for (const m of ['a', 'b', 'c']) {
  sq.prepare("INSERT INTO members(id,group_id,name,name_key,avatar,pin_hash,is_admin,joined_at) VALUES(?,'g',?,?,'x','x',?,0)").run(m, m, m, m === 'a' ? 1 : 0);
  const e = createECDH('prime256v1'); e.generateKeys(); const auth = randomBytes(16).toString('base64url'); keys['https://web.push.apple.com/' + m] = { e, auth };
  sq.prepare('INSERT INTO subs VALUES(?,?,?,?,0)').run('https://web.push.apple.com/' + m, m, e.getPublicKey('base64url'), auth);
}
sq.exec("INSERT INTO assignments(group_id,giver_id,receiver_id,thread,gift_status) VALUES('g','a','b','1','bought'),('g','b','c','2','none'),('g','c','a','3','wrapped')");
sq.exec("INSERT INTO wishes(id,member_id,title,created_at) VALUES('w','a','x',0)");
let sent = [], status = 201;
globalThis.fetch = async (u, o) => { const k = keys[u]; sent.push([u.at(-1), JSON.parse(ece.decrypt(Buffer.from(o.body), { version: 'aes128gcm', privateKey: k.e, authSecret: k.auth }))]); return { status, ok: status < 300 }; };
const at = async t => { sent = []; for (let i = 0; i < 3; i++) await reminders(db, new Date(t)); await flush(db, 50); return sent.map(([m, x]) => m + ':' + x.body.slice(0, 9)).sort(); };
test('reminders reach the right people once, in daytime only', async () => {
  assert.deepEqual(await at('2026-12-12T02:00:00Z'), []);
  assert.deepEqual(await at('2026-12-12T10:00:00Z'), ['b:Lista ta ', 'c:Lista ta ']);
  assert.deepEqual(await at('2026-12-13T10:00:00Z'), []);
  assert.deepEqual(await at('2026-12-18T10:00:00Z'), ['b:Mai e cel']);
  assert.deepEqual(await at('2026-12-23T10:00:00Z'), ['a:Mâine e s', 'b:Mâine e s', 'c:Mâine e s']);
  assert.deepEqual(await at('2026-12-24T10:00:00Z'), ['a:Când ați ']);
});
test('a message set for later waits', async () => {
  sq.exec(`INSERT INTO outbox(member_id,title,body,url,after) VALUES('b','t','b','/',${Date.now() + 6e4})`); sent = []; await flush(db); assert.equal(sent.length, 0);
  sq.exec('UPDATE outbox SET after=1'); await flush(db); assert.equal(sent.length, 1);
});
test('failed sends retry, dead phones are dropped', async () => {
  const add = () => sq.exec("INSERT INTO outbox(member_id,title,body,url) VALUES('a','t','b','/')");
  add(); status = 503; for (let i = 0; i < 6; i++) await flush(db); assert.equal(sq.prepare('SELECT COUNT(*) n FROM outbox').get().n, 0);
  add(); status = 410; await flush(db); assert.equal(sq.prepare("SELECT COUNT(*) n FROM subs WHERE member_id='a'").get().n, 0);
});

test('lists close at midnight on 1 December, Romanian time', async t => {
  const on = (event_date, started) => lockDay({ event_date, started });
  assert.equal(on('2027-12-24', '2026-12-26'), '2027-12-01'); assert.equal(on('2028-01-06', '2027-11-01'), '2027-12-01');
  assert.equal(on('2027-12-24', '2027-12-01'), null); assert.equal(on('2027-06-01', '2026-10-01'), null);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-11-30T21:59:59Z') });
  let token;
  const call = async (method, path, body) => { const r = await app.fetch(new Request('https://x/api/' + path, { method, headers: { authorization: 'Bearer ' + token, 'cf-connecting-ip': '1.1.1.1' }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) }), { DB: db }, { waitUntil() {} }); return [r.status, await r.json()]; };
  let [c, j] = await call('POST', 'create', { group: { name: 'Test', date: '2027-12-24' }, me: { name: 'Ana', pin: '1234', avatar: '🎅' } });
  assert.equal(c, 200, j.error); token = j.token;
  [c, j] = await call('POST', 'wish', { title: 'Carte' }); assert.equal(c, 200, j.error); assert.equal(j.group.lock, '2027-12-01'); assert.equal(j.group.locked, false);
  await call('PUT', 'profile', { name: 'Ana', avatar: '🎅', sizes: 'M' });
  const w = j.me.wishes[0].id; t.mock.timers.setTime(Date.parse('2027-11-30T22:00:00Z'));
  for (const x of [['POST', 'wish', { title: 'Altă carte' }], ['PUT', 'wish/' + w, { title: 'Alta' }], ['DELETE', 'wish/' + w], ['PUT', 'profile', { name: 'Ana', avatar: '🎅', sizes: 'L' }]]) { [c, j] = await call(...x); assert.equal(c, 409); assert.match(j.error, /s-au închis pe 1 decembrie/); }
  [c, j] = await call('PUT', 'profile', { name: 'Anca', avatar: '🎅' }); assert.equal(c, 200, j.error); assert.equal(j.me.name, 'Anca'); assert.equal(j.me.sizes, 'M'); assert.equal(j.me.wishes[0].title, 'Carte'); assert.equal(j.group.locked, true);
});
test('closing reminders come once, before the lists close', async () => {
  sq.exec("DELETE FROM subs; DELETE FROM outbox; UPDATE groups SET event_date='2027-12-24',started='2027-10-01',status='open' WHERE id='g'"); status = 201;
  for (const m of ['a', 'b']) { const k = keys['https://web.push.apple.com/' + m]; sq.prepare('INSERT INTO subs VALUES(?,?,?,?,0)').run('https://web.push.apple.com/' + m, m, k.e.getPublicKey('base64url'), k.auth); }
  assert.deepEqual(await at('2027-11-24T10:00:00Z'), ['b:Lista ta ']); assert.deepEqual(await at('2027-11-26T10:00:00Z'), []);
  assert.deepEqual(await at('2027-11-30T10:00:00Z'), ['a:Ultima zi', 'b:Ultima zi']); assert.deepEqual(await at('2027-11-30T11:00:00Z'), []);
  sq.exec("UPDATE groups SET status='drawn' WHERE id='g'"); assert.deepEqual(await at('2027-12-11T10:00:00Z'), []);
});
