import { draw, guessable } from './draw.js';
import { b64u, encrypt, newVapid, okEndpoint, vapidHeader } from './push.js';

const MAX_MEMBERS = 40, DAY = 864e5;
const AVATARS = ['🎅', '🤶', '🦌', '⛄', '🧝', '🐻', '🦊', '🐧', '🍪', '🎄', '⭐', '🔔', '🧦', '🍊', '🐿️', '🦉'];
class Err extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }
const te = new TextEncoder();
const id = (n = 12) => b64u(crypto.getRandomValues(new Uint8Array(n)));
const code = n => { let s = ''; while (s.length < n) { const b = crypto.getRandomValues(new Uint8Array(1))[0]; if (b < 248) s += 'ABCDEFGHJKLMNPQRSTUVWXYZ2345679'[b % 31]; } return s; };
const sha = async s => b64u(await crypto.subtle.digest('SHA-256', te.encode(s)));
const nameKey = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const cleanCode = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);

/* ---------- validation ---------- */
function str(v, max, label, required) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (required && !s) throw new Err(`Completează: ${label}.`);
  if (s.length > max) throw new Err(`${label}: cel mult ${max} de caractere.`);
  return s;
}
function int(v, label) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 1e6) throw new Err(`${label}: scrie un număr întreg.`);
  return n;
}
const pinOf = v => { if (!/^\d{4,6}$/.test(String(v ?? ''))) throw new Err('PIN-ul trebuie să aibă 4–6 cifre.'); return String(v); };
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Bucharest' }).format(new Date());
function dateOf(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(Date.parse(v)) || new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) !== v) throw new Err('Alege o dată validă.');
  return v;
}
const futureDate = v => { if (dateOf(v) < today()) throw new Err('Data schimbului de cadouri nu poate fi în trecut.'); return v; };
/* Lists close at 00:00 on the 1 December before the exchange. Not for exchanges far from Christmas, nor for a round that began after that day. */
export const lockDay = g => {
  const [y, m] = g.event_date.split('-').map(Number), d = m === 12 ? `${y}-12-01` : m === 1 ? `${y - 1}-12-01` : null;
  return d && g.started < d ? d : null;
};
const isLocked = (g, day = today()) => { const d = lockDay(g); return !!d && day >= d; };
const openLists = g => need(!isLocked(g), 'Listele s-au închis pe 1 decembrie. Nu se mai pot schimba.');
function groupFields(b) {
  return { name: str(b.name, 50, 'Numele grupului', true), budget: int(b.budget, 'Buget'), currency: ['lei', '€'].includes(b.currency) ? b.currency : 'lei', place: str(b.place, 100, 'Locul') };
}
const avatarOf = v => AVATARS.includes(v) ? v : AVATARS[0];

/* ---------- server secrets, created on first use ---------- */
let conf;
async function config(db) {
  if (conf) return conf;
  let rows = (await db.prepare("SELECT k,v FROM config WHERE k IN ('secret','vapid')").all()).results;
  if (rows.length < 2) {
    await db.batch([db.prepare("INSERT OR IGNORE INTO config VALUES('secret',?)").bind(id(32)), db.prepare("INSERT OR IGNORE INTO config VALUES('vapid',?)").bind(JSON.stringify(await newVapid()))]);
    rows = (await db.prepare("SELECT k,v FROM config WHERE k IN ('secret','vapid')").all()).results;
  }
  const o = Object.fromEntries(rows.map(r => [r.k, r.v]));
  return conf = { secret: o.secret, vapid: JSON.parse(o.vapid) };
}
async function mac(db, text) {
  const key = await crypto.subtle.importKey('raw', te.encode((await config(db)).secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64u(await crypto.subtle.sign('HMAC', key, te.encode(text)));
}
const pinHash = (db, memberId, pin) => mac(db, memberId + ':' + pin);
async function checkPin(db, m, pin, wrong) {
  // Count the attempt before checking it, so parallel guesses cannot slip past the lock.
  const now = Date.now();
  const t = await db.prepare('UPDATE members SET fails=CASE WHEN fails>=5 THEN 1 ELSE fails+1 END, locked_until=CASE WHEN fails=4 THEN ?1 ELSE 0 END WHERE id=?2 AND (locked_until<?3) RETURNING fails').bind(now + 15 * 6e4, m.id, now).first();
  if (!t) throw new Err('Prea multe încercări. Mai încearcă peste 15 minute.', 429);
  if (await pinHash(db, m.id, pin) !== m.pin_hash) throw new Err(wrong, 403);
  await db.prepare('UPDATE members SET fails=0,locked_until=0 WHERE id=?').bind(m.id).run();
}
/* A hidden match is only sent along with a short-lived key, handed out for the PIN and tied to one session. */
const unlockMac = async (db, req, me, exp) => mac(db, `unlock:${me.id}:${await sha(req.headers.get('authorization') || '')}:${exp}`);
async function isUnlocked(db, req, me) {
  const [exp, sig] = (req.headers.get('x-unlock') || '').split('.');
  return !!sig && +exp > Date.now() && sig === await unlockMac(db, req, me, exp);
}

/* ---------- small helpers ---------- */
const event = (db, gid, text) => db.prepare('INSERT INTO events(group_id,text,at) VALUES(?,?,?)').bind(gid, text, Date.now());
const notify = (db, mid, title, body, url) => db.prepare('INSERT INTO outbox(member_id,title,body,url) SELECT ?1,?2,?3,?4 WHERE EXISTS(SELECT 1 FROM subs WHERE member_id=?1)').bind(mid, title, body, url);
const notifyAll = (db, gid, title, body, url, except = '') => db.prepare('INSERT INTO outbox(member_id,title,body,url) SELECT id,?2,?3,?4 FROM members m WHERE group_id=?1 AND active=1 AND id<>?5 AND EXISTS(SELECT 1 FROM subs WHERE member_id=m.id)').bind(gid, title, body, url, except);
const link = g => '/?g=' + g.code;
async function session(db, mid) {
  const token = id(32);
  await db.prepare('INSERT INTO sessions VALUES(?,?,?)').bind(await sha(token), mid, Date.now()).run();
  return token;
}
async function limit(db, req, what, max) {
  const k = await sha(`${what}|${today()}|${req.headers.get('cf-connecting-ip') || ''}|${(await config(db)).secret}`);
  const r = await db.prepare('INSERT INTO limits VALUES(?,1) ON CONFLICT(k) DO UPDATE SET n=n+1 RETURNING n').bind(what + '|' + today() + '|' + k).first();
  if (r.n > max) throw new Err('Prea multe încercări azi. Mai încearcă mâine.', 429);
}
async function groupByCode(db, c) {
  const g = await db.prepare('SELECT * FROM groups WHERE code=?').bind(cleanCode(c)).first();
  if (!g) throw new Err('Nu găsesc niciun grup cu acest cod.', 404);
  return g;
}
async function auth(db, req) {
  const t = (req.headers.get('authorization') || '').replace(/^Bearer /, '');
  const row = t && await db.prepare('SELECT m.* FROM sessions s JOIN members m ON m.id=s.member_id WHERE s.token_hash=? AND m.active=1').bind(await sha(t)).first();
  if (!row) throw new Err('Trebuie să intri din nou în grup.', 401);
  const g = await db.prepare('SELECT * FROM groups WHERE id=?').bind(row.group_id).first();
  if (!g) throw new Err('Grupul nu mai există.', 401);
  return { me: row, g };
}
const need = (ok, msg) => { if (!ok) throw new Err(msg, 409); };

/* ---------- everything one member may see ---------- */
async function state(db, me, g, unlocked) {
  const q = (s, ...a) => db.prepare(s).bind(...a);
  const [mem, wishes, mine, toMe, ex, last, guess, ev] = (await db.batch([
    q(`SELECT m.id,m.name,m.avatar,m.photo,m.is_admin,m.active,(SELECT COUNT(*) FROM wishes w WHERE w.member_id=m.id) wc, a.giver_id IS NOT NULL drawn, a.revealed_at IS NOT NULL revealed
       FROM members m LEFT JOIN assignments a ON a.giver_id=m.id WHERE m.group_id=? ORDER BY m.joined_at`, g.id),
    q('SELECT id,title,url,price,note,top,photo FROM wishes WHERE member_id=? ORDER BY top DESC,created_at', me.id),
    q('SELECT * FROM assignments WHERE giver_id=?', me.id),
    q('SELECT thread,receiver_read FROM assignments WHERE receiver_id=?', me.id),
    q('SELECT a,b FROM exclusions WHERE group_id=?', g.id),
    q('SELECT receiver_id FROM last_year WHERE giver_id=? AND group_id=?', me.id, g.id),
    q('SELECT guess_id FROM guesses WHERE member_id=?', me.id),
    q('SELECT text,at FROM events WHERE group_id=? ORDER BY id DESC LIMIT 15', g.id),
  ])).map(r => r.results);
  const a = mine[0], ended = g.status === 'ended', locked = !!(a && a.revealed_at && a.hidden && !unlocked && !ended), open = a && a.revealed_at && !locked, admin = !!me.is_admin;
  const active = mem.filter(m => m.active);
  const out = {
    group: { code: g.code, name: g.name, date: g.event_date, budget: g.budget, currency: g.currency, place: g.place, status: g.status, avoidLast: !!g.avoid_last, round: g.round, lock: lockDay(g), locked: isLocked(g) },
    me: { id: me.id, name: me.name, avatar: me.avatar, photo: me.photo, admin, sizes: me.sizes, dislikes: me.dislikes, lastYear: last[0]?.receiver_id || null, wishes },
    members: active.map(m => ({ id: m.id, name: m.name, avatar: m.avatar, photo: m.photo, list: m.wc, admin: !!m.is_admin, waiting: g.status === 'drawn' && !m.drawn, ...(admin ? { wishes: m.wc > 0, revealed: !!m.revealed } : {}) })),
    exclusions: admin ? ex.map(e => [e.a, e.b]) : undefined,
    today: today(), events: ev, guess: guess[0]?.guess_id || null, match: null, santa: null, chat: { mine: [], santa: [] },
  };
  const more = [
    q('SELECT id,name,avatar,photo,sizes,dislikes FROM members WHERE id=?', open ? a.receiver_id : ''),
    q('SELECT id,title,url,price,note,top,photo FROM wishes WHERE member_id=? ORDER BY top DESC,created_at', open ? a.receiver_id : ''),
    q('SELECT id,from_santa s,text,at FROM (SELECT * FROM messages WHERE thread=? ORDER BY id DESC LIMIT 200) ORDER BY id', a?.revealed_at ? a.thread : ''),
    q('SELECT id,from_santa s,text,at FROM (SELECT * FROM messages WHERE thread=? ORDER BY id DESC LIMIT 200) ORDER BY id', toMe[0]?.thread || ''),
  ];
  if (ended) more.push(q('SELECT giver_id,receiver_id FROM assignments WHERE group_id=?', g.id), q('SELECT member_id,guess_id FROM guesses WHERE group_id=?', g.id));
  const [who, their, c1, c2, all, gs] = (await db.batch(more)).map(r => r.results);
  const unread = a ? c1.filter(m => !m.s && m.id > a.santa_read).length : 0;
  if (locked) out.match = { revealed: true, hidden: true, locked: true, unread };
  else if (a) out.match = open
    ? { revealed: true, hidden: !!a.hidden, person: { ...who[0], wishes: their }, ticks: JSON.parse(a.ticks), gift: { note: a.gift_note, spent: a.gift_spent }, unread }
    : { revealed: false };
  if (toMe[0]) out.santa = { unread: c2.filter(m => m.s && m.id > toMe[0].receiver_read).length };
  const msg = side => m => ({ id: m.id, mine: !!m.s === side, text: m.text, at: m.at });
  out.chat = { mine: locked ? [] : c1.map(msg(true)), santa: c2.map(msg(false)) };
  if (ended) {
    const nm = new Map(mem.map(m => [m.id, { name: m.name, avatar: m.avatar, photo: m.photo }])), santaOf = new Map(all.map(x => [x.receiver_id, x.giver_id])), gm = new Map(gs.map(x => [x.member_id, x.guess_id]));
    out.finale = all.map(x => ({ giver: nm.get(x.giver_id), receiver: nm.get(x.receiver_id), guessed: gm.has(x.receiver_id) ? nm.get(gm.get(x.receiver_id))?.name || null : null, right: gm.get(x.receiver_id) === santaOf.get(x.receiver_id), toMe: x.receiver_id === me.id }));
  }
  return out;
}

/* ---------- running and repairing the draw ---------- */
async function rules(db, g, withoutId = '') {
  const [m, e, l, a] = (await db.batch([
    db.prepare('SELECT id FROM members WHERE group_id=? AND active=1 AND id<>?').bind(g.id, withoutId),
    db.prepare('SELECT a,b FROM exclusions WHERE group_id=?').bind(g.id),
    db.prepare('SELECT giver_id,receiver_id FROM last_year WHERE group_id=?').bind(g.id),
    db.prepare('SELECT * FROM assignments WHERE group_id=?').bind(g.id),
  ])).map(r => r.results);
  const ids = m.map(x => x.id), set = new Set(ids);
  return { ids, exclusions: e.map(x => [x.a, x.b]).filter(([x, y]) => set.has(x) && set.has(y)), last: g.avoid_last ? new Map(l.map(x => [x.giver_id, x.receiver_id])) : new Map(), old: a };
}
// All writes hang on the version changing exactly once, so two simultaneous draws cannot mix.
async function commit(db, g, status, stmts) {
  const v = id();
  const r = await db.batch([db.prepare('UPDATE groups SET version=?,status=? WHERE id=? AND version=?').bind(v, status, g.id, g.version), ...stmts(v)]);
  need(r[0].meta.changes === 1, 'Grupul tocmai s-a schimbat. Încearcă din nou.');
}
const guard = 'EXISTS(SELECT 1 FROM groups WHERE id=? AND version=?)';
const insertPairs = (db, g, v, pairs) => db.prepare(`INSERT INTO assignments(group_id,giver_id,receiver_id,thread) SELECT ?1,json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]') FROM json_each(?3) WHERE EXISTS(SELECT 1 FROM groups WHERE id=?1 AND version=?2)`).bind(g.id, v, JSON.stringify(pairs.map(([a, b]) => [a, b, id(16)])));
const clearRound = (db, g, v) => [
  db.prepare(`DELETE FROM messages WHERE thread IN (SELECT thread FROM assignments WHERE group_id=?) AND ${guard}`).bind(g.id, g.id, v),
  db.prepare(`DELETE FROM guesses WHERE group_id=? AND ${guard}`).bind(g.id, g.id, v),
  db.prepare(`DELETE FROM assignments WHERE group_id=? AND ${guard}`).bind(g.id, g.id, v)];
const IMPOSSIBLE = 'Cu regulile actuale nu există nicio extragere posibilă. Scoate una dintre excluderi.';

async function repair(db, g, removed) { // removed: member row or null (null = include people who are waiting)
  const r = await rules(db, g, removed?.id);
  need(r.ids.length >= 3, 'Ar rămâne mai puțin de 3 persoane. Anulează mai întâi extragerea.');
  const cur = new Map(r.old.filter(x => x.giver_id !== removed?.id).map(x => [x.giver_id, { receiver: x.receiver_id, revealed: !!x.revealed_at, bought: ['bought', 'wrapped'].includes(x.gift_status) }]));
  const res = draw(r.ids, { exclusions: r.exclusions, last: r.last, current: cur });
  need(res, IMPOSSIBLE);
  const pairs = [...res.pairs].filter(([a, b]) => cur.get(a)?.receiver !== b), drop = JSON.stringify([...pairs.map(p => p[0]), ...(removed ? [removed.id] : [])]);
  await commit(db, g, 'drawn', v => [
    db.prepare(`DELETE FROM messages WHERE thread IN (SELECT thread FROM assignments WHERE giver_id IN (SELECT value FROM json_each(?))) AND ${guard}`).bind(drop, g.id, v),
    db.prepare(`DELETE FROM assignments WHERE giver_id IN (SELECT value FROM json_each(?)) AND ${guard}`).bind(drop, g.id, v),
    insertPairs(db, g, v, pairs),
    ...(removed ? deactivate(db, g, removed, v) : [db.prepare(`INSERT INTO events(group_id,text,at) SELECT ?,?,? WHERE ${guard}`).bind(g.id, 'Persoanele noi au intrat în extragere.', Date.now(), g.id, v)]),
    db.prepare(`INSERT INTO outbox(member_id,title,body,url) SELECT value,?,?,? FROM json_each(?) WHERE EXISTS(SELECT 1 FROM subs WHERE member_id=value) AND ${guard}`)
      .bind(g.name, 'Ai o persoană nouă! Deschide cadoul ca să afli cine e.', link(g), JSON.stringify(pairs.map(p => p[0])), g.id, v),
  ]);
}
function deactivate(db, g, m, v) {
  const w = [g.id, v];
  return [
    db.prepare(`UPDATE members SET active=0,is_admin=0,name_key='~'||id,sizes='',dislikes='',photo=NULL WHERE id=? AND ${guard}`).bind(m.id, ...w),
    ...['sessions', 'subs', 'wishes', 'photos', 'guesses', 'outbox'].map(t => db.prepare(`DELETE FROM ${t} WHERE member_id=? AND ${guard}`).bind(m.id, ...w)),
    db.prepare(`DELETE FROM guesses WHERE guess_id=? AND ${guard}`).bind(m.id, ...w),
    db.prepare(`DELETE FROM last_year WHERE (giver_id=? OR receiver_id=?) AND ${guard}`).bind(m.id, m.id, ...w),
    db.prepare(`DELETE FROM exclusions WHERE (a=? OR b=?) AND ${guard}`).bind(m.id, m.id, ...w),
    db.prepare(`INSERT INTO events(group_id,text,at) SELECT ?,?,? WHERE ${guard}`).bind(g.id, `${m.name} nu mai este în grup.`, Date.now(), ...w)];
}
async function removeMember(db, g, m) {
  const drawn = g.status === 'drawn' && await db.prepare('SELECT 1 FROM assignments WHERE giver_id=?').bind(m.id).first();
  if (drawn) await repair(db, g, m);
  else await commit(db, g, g.status, v => deactivate(db, g, m, v));
}

/* ---------- routes that need no session ---------- */
async function newMember(db, g, b, admin) {
  const name = str(b.name, 30, 'Numele tău', true), key = nameKey(name), pin = pinOf(b.pin), mid = id();
  if (!key) throw new Err('Alege un nume cu litere.');
  const hash = await pinHash(db, mid, pin);
  return { mid, name, stmt: db.prepare(`INSERT INTO members(id,group_id,name,name_key,avatar,pin_hash,is_admin,joined_at) SELECT ?1,?2,?3,?4,?5,?6,?7,?8 WHERE (SELECT COUNT(*) FROM members WHERE group_id=?2 AND active=1)<${MAX_MEMBERS}`).bind(mid, g.id, name, key, avatarOf(b.avatar), hash, admin ? 1 : 0, Date.now()) };
}
const open = {
  async 'POST create'(db, b, req) {
    const f = groupFields(b.group || {}), date = futureDate(b.group?.date), g = { id: id(), code: code(8) };
    const m = await newMember(db, g, b.me || {}, true);
    await limit(db, req, 'create', 15);
    await db.batch([
      db.prepare('INSERT INTO groups(id,code,name,event_date,budget,currency,place,version,created_at,started) VALUES(?,?,?,?,?,?,?,?,?,?)').bind(g.id, g.code, f.name, date, f.budget, f.currency, f.place, id(), Date.now(), today()),
      m.stmt, event(db, g.id, `${m.name} a creat grupul.`)]);
    return { token: await session(db, m.mid), id: m.mid, code: g.code, group: f.name };
  },
  async 'GET invite'(db, b, req, arg) {
    const g = await groupByCode(db, arg);
    return { name: g.name, date: g.event_date, status: g.status, code: g.code };
  },
  async 'POST join'(db, b) {
    const g = await groupByCode(db, b.code);
    need(g.status !== 'ended', 'Runda asta s-a încheiat. Roagă organizatorul să înceapă una nouă.');
    const m = await newMember(db, g, b, false);
    let r;
    try { r = await m.stmt.run(); } catch (e) { if (/UNIQUE/i.test(e.message)) throw new Err('Numele e deja folosit în grup. Dacă ești tu, alege „Am deja cont”. Altfel adaugă o inițială.', 409); throw e; }
    need(r.meta.changes === 1, `Grupul e plin (cel mult ${MAX_MEMBERS} de persoane).`);
    await db.batch([event(db, g.id, `${m.name} a intrat în grup.`),
      db.prepare("INSERT INTO outbox(member_id,title,body,url) SELECT id,?,?,? FROM members m WHERE group_id=? AND is_admin=1 AND active=1 AND EXISTS(SELECT 1 FROM subs WHERE member_id=m.id)").bind(g.name, `${m.name} a intrat în grup.${g.status === 'drawn' ? ' Include-l în extragere din pagina Grup.' : ''}`.replace('Include-l', 'Adaugă persoana'), link(g), g.id)]);
    return { token: await session(db, m.mid), id: m.mid, code: g.code, group: g.name };
  },
  async 'POST login'(db, b) {
    const g = await groupByCode(db, b.code), pin = pinOf(b.pin);
    const m = await db.prepare('SELECT * FROM members WHERE group_id=? AND name_key=? AND active=1').bind(g.id, nameKey(str(b.name, 30, 'Numele tău', true))).first();
    if (!m) throw new Err('Numele sau PIN-ul nu se potrivește.', 403);
    await checkPin(db, m, pin, 'Numele sau PIN-ul nu se potrivește.');
    return { token: await session(db, m.id), id: m.id, code: g.code, group: g.name };
  },
  async 'POST reset-pin'(db, b, req) {
    await limit(db, req, 'reset', 30);
    const g = await groupByCode(db, b.code), pin = pinOf(b.pin), key = nameKey(str(b.name, 30, 'Numele tău', true));
    const m = await db.prepare('SELECT * FROM members WHERE group_id=? AND name_key=? AND active=1').bind(g.id, key).first();
    const used = m && await db.prepare('UPDATE members SET pin_hash=?,reset_hash=NULL,fails=0,locked_until=0 WHERE id=? AND reset_hash=? AND reset_until>?').bind(await pinHash(db, m.id, pin), m.id, await sha(m.id + cleanCode(b.reset)), Date.now()).run();
    if (!used || used.meta.changes !== 1) throw new Err('Codul de resetare nu e valabil.', 403);
    await db.batch([db.prepare('DELETE FROM sessions WHERE member_id=?').bind(m.id), db.prepare('DELETE FROM subs WHERE member_id=?').bind(m.id), event(db, g.id, `PIN-ul pentru ${m.name} a fost schimbat cu un cod de resetare.`)]);
    return { token: await session(db, m.id), id: m.id, code: g.code, group: g.name };
  },
  async 'GET push-key'(db) { return { key: (await config(db)).vapid.pub }; },
};

/* ---------- member routes ---------- */
async function wishPing(db, me, g) { // tell the Santa, at most once an hour
  const now = Date.now();
  const a = await db.prepare('UPDATE assignments SET wish_ping=? WHERE receiver_id=? AND revealed_at IS NOT NULL AND wish_ping<? RETURNING giver_id,hidden').bind(now, me.id, now - 36e5).first();
  if (a) await notify(db, a.giver_id, g.name, a.hidden ? 'Persoana ta și-a schimbat lista de dorințe.' : `${me.name} și-a schimbat lista de dorințe.`, link(g)).run();
}
function wishFields(b) {
  let url = str(b.url, 1000, 'Linkul');
  if (url) { if (!/^https?:\/\//i.test(url)) url = 'https://' + url; try { url = new URL(url).href; } catch { throw new Err('Linkul nu pare corect.'); } }
  return [str(b.title, 100, 'Ce îți dorești', true), url, int(b.price, 'Preț'), str(b.note, 500, 'Detalii'), b.top ? 1 : 0];
}
function photoRow(db, me, dataUrl) {
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  if (!m || m[1].length > 4e5) throw new Err('Poza nu a putut fi folosită. Alege alta.');
  const bytes = Uint8Array.from(atob(m[1]), c => c.charCodeAt(0));
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Err('Poza nu a putut fi folosită. Alege alta.');
  const pid = id(18);
  return { pid, stmt: db.prepare('INSERT INTO photos VALUES(?,?,?)').bind(pid, me.id, bytes.buffer) };
}
async function savePhoto(db, me, dataUrl) { const p = photoRow(db, me, dataUrl); await p.stmt.run(); return p.pid; }
const member = {
  async 'GET state'() {},
  async 'POST logout'({ db, req, me, b }) {
    const s = [db.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await sha(req.headers.get('authorization').slice(7)))];
    if (typeof b.endpoint === 'string') s.push(db.prepare('DELETE FROM subs WHERE endpoint=? AND member_id=?').bind(b.endpoint, me.id));
    await db.batch(s); return { ok: true };
  },
  async 'POST reveal'({ db, me, g }) {
    need(g.status !== 'open', 'Extragerea nu a avut loc încă.');
    await db.prepare('UPDATE assignments SET revealed_at=? WHERE giver_id=? AND revealed_at IS NULL').bind(Date.now(), me.id).run();
  },
  async 'PUT profile'({ db, me, g, b }) {
    const name = b.name === undefined ? me.name : str(b.name, 30, 'Numele tău', true), key = nameKey(name);
    if (!key) throw new Err('Alege un nume cu litere.');
    const sizes = b.sizes === undefined ? me.sizes : str(b.sizes, 200, 'Mărimi'), dislikes = b.dislikes === undefined ? me.dislikes : str(b.dislikes, 500, 'Ce nu îți dorești');
    if (sizes !== me.sizes || dislikes !== me.dislikes) openLists(g);
    const s = [db.prepare('UPDATE members SET name=?,name_key=?,avatar=?,sizes=?,dislikes=? WHERE id=?').bind(name, key, avatarOf(b.avatar), sizes, dislikes, me.id)];
    const pic = b.photo ? photoRow(db, me, b.photo) : null;
    if (pic || b.removePhoto) {
      s.push(db.prepare('DELETE FROM photos WHERE id=(SELECT photo FROM members WHERE id=?)').bind(me.id), db.prepare('UPDATE members SET photo=? WHERE id=?').bind(pic?.pid ?? null, me.id));
      if (pic) s.push(pic.stmt);
    }
    if (name !== me.name) s.push(event(db, g.id, `${me.name} se numește acum ${name}.`));
    try { await db.batch(s); } catch (e) { if (/UNIQUE/i.test(e.message)) throw new Err('Numele e deja folosit în grup. Adaugă o inițială.', 409); throw e; }
    if (sizes !== me.sizes || dislikes !== me.dislikes) await wishPing(db, { ...me, name }, g);
  },
  async 'GET list'({ db, g, arg }) {
    // The answer is the same for everyone, the Santa included, so it cannot hint at who has whom.
    const m = await db.prepare('SELECT id,name,avatar,photo,sizes,dislikes FROM members WHERE id=? AND group_id=? AND active=1').bind(String(arg), g.id).first();
    if (!m) throw new Err('Persoana nu mai e în grup.', 404);
    return { person: { ...m, wishes: (await db.prepare('SELECT id,title,url,price,note,top,photo FROM wishes WHERE member_id=? ORDER BY top DESC,created_at').bind(m.id).all()).results } };
  },
  async 'PUT last-year'({ db, me, g, b }) {
    need(g.status === 'open', 'Extragerea a avut deja loc.');
    if (!b.id) return void await db.prepare('DELETE FROM last_year WHERE giver_id=?').bind(me.id).run();
    const r = await db.prepare('INSERT INTO last_year(group_id,giver_id,receiver_id) SELECT ?1,?2,id FROM members WHERE id=?3 AND group_id=?1 AND active=1 AND id<>?2 ON CONFLICT(group_id,giver_id) DO UPDATE SET receiver_id=excluded.receiver_id,from_app=0').bind(g.id, me.id, String(b.id)).run();
    need(r.meta.changes, 'Alege pe cineva din grup.');
  },
  async 'PUT pin'({ db, me, b }) {
    // With a hidden match, a new PIN needs the old one; otherwise anyone holding the phone could set their own.
    if (await db.prepare('SELECT 1 FROM assignments WHERE giver_id=? AND hidden=1').bind(me.id).first()) await checkPin(db, me, pinOf(b.old), 'PIN-ul actual nu e corect.');
    await db.prepare('UPDATE members SET pin_hash=? WHERE id=?').bind(await pinHash(db, me.id, pinOf(b.pin)), me.id).run();
  },
  async 'POST hide'({ db, me, g, b, unlocked }) {
    need(g.status === 'drawn', 'Acum nu e nimic de ascuns.');
    if (b.on) await checkPin(db, me, pinOf(b.pin), 'PIN-ul nu e corect.'); // proves the PIN is known before it becomes the only way back
    else need(unlocked, 'Pune mai întâi PIN-ul.');
    await db.prepare('UPDATE assignments SET hidden=? WHERE giver_id=? AND revealed_at IS NOT NULL').bind(b.on ? 1 : 0, me.id).run();
  },
  async 'POST unlock'({ db, req, me, b }) {
    await checkPin(db, me, pinOf(b.pin), 'PIN-ul nu e corect.');
    const exp = Date.now() + 10 * 6e4;
    return { key: `${exp}.${await unlockMac(db, req, me, exp)}`, exp };
  },
  async 'POST wish'({ db, me, g, b }) {
    openLists(g);
    const f = wishFields(b);
    const n = await db.prepare('SELECT COUNT(*) n FROM wishes WHERE member_id=?').bind(me.id).first('n');
    need(n < 30, 'Poți avea cel mult 30 de dorințe.');
    const photo = b.photo ? await savePhoto(db, me, b.photo) : null;
    await db.prepare('INSERT INTO wishes(id,member_id,title,url,price,note,top,photo,created_at) VALUES(?,?,?,?,?,?,?,?,?)').bind(id(), me.id, ...f, photo, Date.now()).run();
    await wishPing(db, me, g);
  },
  async 'PUT wish'({ db, me, g, b, arg }) {
    openLists(g);
    const f = wishFields(b), old = await db.prepare('SELECT * FROM wishes WHERE id=? AND member_id=?').bind(arg, me.id).first();
    if (!old) throw new Err('Dorința nu mai există.', 404);
    const photo = b.photo ? await savePhoto(db, me, b.photo) : b.removePhoto ? null : old.photo;
    const s = [db.prepare('UPDATE wishes SET title=?,url=?,price=?,note=?,top=?,photo=? WHERE id=?').bind(...f, photo, arg)];
    if (old.photo && old.photo !== photo) s.push(db.prepare('DELETE FROM photos WHERE id=?').bind(old.photo));
    await db.batch(s); await wishPing(db, me, g);
  },
  async 'DELETE wish'({ db, me, g, arg }) {
    openLists(g);
    await db.batch([db.prepare('DELETE FROM photos WHERE id=(SELECT photo FROM wishes WHERE id=? AND member_id=?)').bind(arg, me.id), db.prepare('DELETE FROM wishes WHERE id=? AND member_id=?').bind(arg, me.id)]);
  },
  async 'POST message'({ db, me, g, b, unlocked }) {
    const text = str(b.text, 1000, 'Mesajul', true), santa = b.side === 'mine';
    const a = await db.prepare(santa ? 'SELECT * FROM assignments WHERE giver_id=? AND revealed_at IS NOT NULL' : 'SELECT * FROM assignments WHERE receiver_id=?').bind(me.id).first();
    need(a, 'Conversația nu este disponibilă.');
    need(!santa || !a.hidden || unlocked, 'Pune mai întâi PIN-ul.');
    const now = Date.now();
    const r = await db.prepare('INSERT INTO messages(thread,from_santa,text,at) SELECT ?1,?2,?3,?4 WHERE (SELECT COUNT(*) FROM messages WHERE thread=?1 AND from_santa=?2 AND at>?5)<20').bind(a.thread, santa ? 1 : 0, text, now, now - 6e4).run();
    need(r.meta.changes, 'Prea multe mesaje deodată. Așteaptă un minut.');
    await (santa ? notify(db, a.receiver_id, g.name, 'Moșul tău secret ți-a scris.', link(g) + '#mesaje') : notify(db, a.giver_id, g.name, a.hidden ? 'Persoana ta ți-a răspuns.' : `${me.name} ți-a răspuns.`, link(g) + '#mesaje')).run();
  },
  async 'POST read'({ db, me, b, unlocked }) {
    const mx = '(SELECT COALESCE(MAX(id),0) FROM messages WHERE messages.thread=assignments.thread)';
    await db.prepare(b.side === 'mine' ? `UPDATE assignments SET santa_read=${mx} WHERE giver_id=? AND revealed_at IS NOT NULL AND (hidden=0 OR ${unlocked ? 1 : 0})` : `UPDATE assignments SET receiver_read=${mx} WHERE receiver_id=?`).bind(me.id).run();
  },
  async 'PUT gift'({ db, me, b, unlocked }) {
    await db.prepare('UPDATE assignments SET gift_note=?,gift_spent=? WHERE giver_id=? AND revealed_at IS NOT NULL AND (hidden=0 OR ?)').bind(str(b.note, 500, 'Notițe'), int(b.spent, 'Cât ai cheltuit'), me.id, unlocked ? 1 : 0).run();
  },
  // Ticking off what was bought: only the Santa ever receives it. gift_status follows, for the reminder and for keeping pairs that already have a gift.
  async 'PUT tick'({ db, me, g, b, unlocked }) {
    need(g.status === 'drawn', 'Acum nu se poate bifa.');
    const wid = String(b.id), w = wid === 'alt' ? { title: '' } : await db.prepare('SELECT title FROM wishes WHERE id=? AND member_id=(SELECT receiver_id FROM assignments WHERE giver_id=?)').bind(wid, me.id).first();
    need(/^[\w-]+$/.test(wid) && (w || !b.on), 'Dorința nu mai e pe listă.');
    const path = `$."${wid}"`, mine = `giver_id=? AND revealed_at IS NOT NULL AND (hidden=0 OR ${unlocked ? 1 : 0})`;
    const r = await db.batch([b.on ? db.prepare(`UPDATE assignments SET ticks=json_set(ticks,?,?) WHERE ${mine}`).bind(path, w.title, me.id) : db.prepare(`UPDATE assignments SET ticks=json_remove(ticks,?) WHERE ${mine}`).bind(path, me.id),
      db.prepare("UPDATE assignments SET gift_status=CASE WHEN ticks='{}' THEN 'none' ELSE 'bought' END WHERE giver_id=?").bind(me.id)]);
    need(r[0].meta.changes, 'Pune mai întâi PIN-ul.');
  },
  async 'PUT guess'({ db, me, g, b }) {
    need(g.status === 'drawn', 'Acum nu se poate ghici.');
    const r = await db.prepare('INSERT INTO guesses SELECT ?1,?2,id FROM members WHERE id=?3 AND group_id=?2 AND active=1 AND id<>?1 ON CONFLICT(member_id) DO UPDATE SET guess_id=excluded.guess_id').bind(me.id, g.id, String(b.id)).run();
    need(r.meta.changes, 'Alege pe cineva din grup.');
  },
  async 'POST subscribe'({ db, me, b, url }) {
    const s = b.sub || {}, p = s.keys?.p256dh, a = s.keys?.auth;
    if (!okEndpoint(s.endpoint) || !/^[\w-]{87}=?$/.test(p || '') || !/^[\w-]{22}(==)?$/.test(a || '')) throw new Err('Telefonul nu a trimis un abonament valid.');
    await db.batch([
      db.prepare('INSERT INTO subs VALUES(?,?,?,?,?) ON CONFLICT(endpoint,member_id) DO UPDATE SET p256dh=excluded.p256dh,auth=excluded.auth,at=excluded.at').bind(s.endpoint, me.id, p, a, Date.now()),
      db.prepare('DELETE FROM subs WHERE member_id=?1 AND endpoint NOT IN (SELECT endpoint FROM subs WHERE member_id=?1 ORDER BY at DESC LIMIT 3)').bind(me.id),
      db.prepare("INSERT INTO config VALUES('origin',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").bind(url.origin)]);
    if (b.test) await notify(db, me.id, 'Notificările merg! 🎁', 'De acum te anunțăm când se întâmplă ceva.', '/').run();
  },
  async 'POST unsubscribe'({ db, me, b }) { await db.prepare('DELETE FROM subs WHERE endpoint=? AND member_id=?').bind(String(b.endpoint), me.id).run(); },
  async 'POST leave'({ db, me, g }) {
    if (me.is_admin) need(await db.prepare('SELECT 1 FROM members WHERE group_id=? AND active=1 AND is_admin=1 AND id<>?').bind(g.id, me.id).first(), 'Ești singurul organizator. Numește mai întâi alt organizator sau șterge grupul.');
    await removeMember(db, g, me); return { ok: true };
  },
};

/* ---------- organiser routes ---------- */
const target = async (db, g, mid) => { const m = await db.prepare('SELECT * FROM members WHERE id=? AND group_id=? AND active=1').bind(String(mid), g.id).first(); if (!m) throw new Err('Persoana nu mai e în grup.', 404); return m; };
const admin = {
  async 'PUT group'({ db, g, b }) {
    const f = groupFields(b), date = b.date === g.event_date ? g.event_date : futureDate(b.date);
    const s = [db.prepare('UPDATE groups SET name=?,event_date=?,budget=?,currency=?,place=?,avoid_last=? WHERE id=?').bind(f.name, date, f.budget, f.currency, f.place, b.avoidLast ? 1 : 0, g.id)];
    if (date !== g.event_date || f.place !== g.place) s.push(event(db, g.id, 'Data sau locul s-a schimbat.'), notifyAll(db, g.id, f.name, `Schimb de detalii: ${date.split('-').reverse().join('.')}${f.place ? ', ' + f.place : ''}.`, link(g)));
    await db.batch(s);
  },
  async 'POST exclusion'({ db, g, b }) {
    need(g.status === 'open', 'Extragerea a avut deja loc.');
    const [x, y] = [String(b.a), String(b.b)].sort();
    if (x === y) throw new Err('Alege două persoane diferite.');
    await target(db, g, x); await target(db, g, y);
    await commit(db, g, 'open', v => [b.on ? db.prepare(`INSERT OR IGNORE INTO exclusions SELECT ?,?,? WHERE ${guard}`).bind(g.id, x, y, g.id, v) : db.prepare(`DELETE FROM exclusions WHERE group_id=? AND a=? AND b=? AND ${guard}`).bind(g.id, x, y, g.id, v)]);
  },
  async 'POST check'({ db, g }) {
    const r = await rules(db, g);
    if (r.ids.length < 3) return { ok: false, text: 'E nevoie de cel puțin 3 persoane.' };
    if (!draw(r.ids, { exclusions: r.exclusions })) return { ok: false, text: IMPOSSIBLE };
    return { ok: true, text: guessable(r.ids, r.exclusions) ? 'Merge, dar grupul e mic sau are multe excluderi, așa că unele perechi pot fi deduse.' : 'Totul e în regulă pentru extragere.' };
  },
  async 'POST draw'({ db, g }) {
    need(g.status === 'open', 'Extragerea a avut deja loc.');
    const r = await rules(db, g);
    need(r.ids.length >= 3, 'E nevoie de cel puțin 3 persoane.');
    const res = draw(r.ids, { exclusions: r.exclusions, last: r.last });
    need(res, IMPOSSIBLE);
    await commit(db, g, 'drawn', v => [...clearRound(db, g, v), insertPairs(db, g, v, [...res.pairs]),
      db.prepare(`INSERT INTO events(group_id,text,at) SELECT ?,?,? WHERE ${guard}`).bind(g.id, 'S-a făcut extragerea!' + (res.repeats ? ' Regulile nu au permis evitarea tuturor perechilor de anul trecut.' : ''), Date.now(), g.id, v),
      db.prepare(`INSERT INTO outbox(member_id,title,body,url) SELECT id,?,?,? FROM members m WHERE group_id=? AND active=1 AND EXISTS(SELECT 1 FROM subs WHERE member_id=m.id) AND ${guard}`).bind(g.name, 'S-a făcut extragerea! Deschide cadoul ca să afli pe cine ai.', link(g), g.id, g.id, v)]);
  },
  async 'POST include'({ db, g }) { need(g.status === 'drawn', 'Extragerea nu a avut loc încă.'); await repair(db, g, null); },
  async 'POST cancel'({ db, g }) {
    need(g.status !== 'open', 'Nu există o extragere de resetat.');
    await commit(db, g, 'open', v => [...clearRound(db, g, v),
      db.prepare(`INSERT INTO events(group_id,text,at) SELECT ?,?,? WHERE ${guard}`).bind(g.id, 'Extragerea a fost resetată. Listele au rămas.', Date.now(), g.id, v),
      db.prepare(`INSERT INTO outbox(member_id,title,body,url) SELECT id,?,?,? FROM members m WHERE group_id=? AND active=1 AND EXISTS(SELECT 1 FROM subs WHERE member_id=m.id) AND ${guard}`).bind(g.name, 'Extragerea a fost resetată. Urmează una nouă, iar lista ta a rămas.', link(g), g.id, g.id, v)]);
  },
  async 'POST remove'({ db, me, g, b }) { if (b.id === me.id) throw new Err('Folosește „Ieși din grup”.'); await removeMember(db, g, await target(db, g, b.id)); },
  async 'POST promote'({ db, g, b }) { const m = await target(db, g, b.id); await db.batch([db.prepare('UPDATE members SET is_admin=1 WHERE id=?').bind(m.id), event(db, g.id, `${m.name} este acum organizator.`)]); },
  async 'POST reset'({ db, me, g, b }) {
    const m = await target(db, g, b.id), c = code(8);
    if (m.id === me.id) throw new Err('Îți poți schimba PIN-ul din profil.');
    await db.batch([db.prepare('UPDATE members SET reset_hash=?,reset_until=? WHERE id=?').bind(await sha(m.id + c), Date.now() + DAY, m.id), event(db, g.id, `${me.name} a creat un cod de resetare a PIN-ului pentru ${m.name}.`),
      notify(db, m.id, g.name, `${me.name} a creat un cod de resetare a PIN-ului tău.`, link(g))]);
    return { reset: c };
  },
  async 'POST finale'({ db, g }) {
    need(g.status === 'drawn', 'Nu există o extragere activă.');
    need(today() >= g.event_date, 'Marea dezvăluire se deschide în ziua schimbului de cadouri.');
    await commit(db, g, 'ended', v => [
      db.prepare(`INSERT INTO events(group_id,text,at) SELECT ?,?,? WHERE ${guard}`).bind(g.id, 'Marea dezvăluire! Toți Moșii secreți sunt cunoscuți.', Date.now(), g.id, v),
      db.prepare(`INSERT INTO outbox(member_id,title,body,url) SELECT id,?,?,? FROM members m WHERE group_id=? AND active=1 AND EXISTS(SELECT 1 FROM subs WHERE member_id=m.id) AND ${guard}`).bind(g.name, 'Marea dezvăluire! Vezi cine ți-a fost Moș Secret.', link(g), g.id, g.id, v)]);
  },
  async 'POST new-round'({ db, g, b }) {
    need(g.status === 'ended', 'Încheie mai întâi runda actuală.');
    const date = futureDate(b.date);
    await commit(db, g, 'open', v => [
      db.prepare(`DELETE FROM last_year WHERE group_id=? AND ${guard}`).bind(g.id, g.id, v),
      db.prepare(`INSERT INTO last_year SELECT a.group_id,a.giver_id,a.receiver_id,1 FROM assignments a JOIN members x ON x.id=a.giver_id AND x.active=1 JOIN members y ON y.id=a.receiver_id AND y.active=1 WHERE a.group_id=? AND ${guard}`).bind(g.id, g.id, v),
      ...clearRound(db, g, v),
      db.prepare('UPDATE groups SET event_date=?,started=?,round=round+1 WHERE id=? AND version=?').bind(date, today(), g.id, v),
      db.prepare(`INSERT INTO events(group_id,text,at) SELECT ?,?,? WHERE ${guard}`).bind(g.id, 'A început o rundă nouă. Actualizați-vă listele!', Date.now(), g.id, v)]);
    await notifyAll(db, g.id, g.name, 'A început o rundă nouă de Moș Secret. Actualizează-ți lista!', link(g)).run();
  },
  async 'DELETE group'({ db, g, b }) {
    if (nameKey(String(b.confirm || '')) !== nameKey(g.name)) throw new Err('Numele grupului nu se potrivește.');
    const m = '(SELECT id FROM members WHERE group_id=?)';
    await db.batch([db.prepare('DELETE FROM messages WHERE thread IN (SELECT thread FROM assignments WHERE group_id=?)').bind(g.id),
      ...['sessions', 'subs', 'wishes', 'photos', 'outbox'].map(t => db.prepare(`DELETE FROM ${t} WHERE member_id IN ${m}`).bind(g.id)),
      ...['assignments', 'guesses', 'exclusions', 'last_year', 'events', 'reminders', 'members'].map(t => db.prepare(`DELETE FROM ${t} WHERE group_id=?`).bind(g.id)),
      db.prepare('DELETE FROM groups WHERE id=?').bind(g.id)]);
    return { ok: true };
  },
};

/* ---------- notifications ---------- */
export async function flush(db, max = 8) {
  const jobs = (await db.prepare('DELETE FROM outbox WHERE id IN (SELECT id FROM outbox WHERE after<=? ORDER BY id LIMIT ?) RETURNING *').bind(Date.now(), max).all()).results;
  if (!jobs.length) return;
  const c = await config(db);
  const [subs, org] = (await db.batch([
    db.prepare('SELECT * FROM subs WHERE member_id IN (SELECT value FROM json_each(?))').bind(JSON.stringify([...new Set(jobs.map(j => j.member_id))])),
    db.prepare("SELECT v FROM config WHERE k='origin'")])).map(r => r.results);
  const heads = new Map(), gone = [], retry = [];
  await Promise.all(jobs.flatMap(j => subs.filter(s => s.member_id === j.member_id).map(async s => {
    try {
      const o = new URL(s.endpoint).origin;
      if (!heads.has(o)) heads.set(o, vapidHeader(s.endpoint, c.vapid, org[0]?.v || 'https://example.com'));
      const r = await fetch(s.endpoint, { method: 'POST', redirect: 'manual', headers: { authorization: await heads.get(o), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '86400', urgency: 'normal' },
        body: await encrypt(JSON.stringify({ title: j.title, body: j.body, url: j.url }), s.p256dh, s.auth) });
      if (r.status === 404 || r.status === 410) gone.push(s);
      else if (r.status === 429 || r.status >= 500) retry.push(j);
      else if (!r.ok) console.log('push refused', r.status);
    } catch (e) { console.log('push failed', e.message); retry.push(j); }
  })));
  const again = [...new Set(retry)].filter(j => j.tries < 3);
  const s = [...gone.map(x => db.prepare('DELETE FROM subs WHERE endpoint=?').bind(x.endpoint)), ...again.map(j => db.prepare('INSERT INTO outbox(member_id,title,body,url,tries) VALUES(?,?,?,?,?)').bind(j.member_id, j.title, j.body, j.url, j.tries + 1))];
  if (s.length) await db.batch(s);
}
export async function reminders(db, now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Bucharest', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(now).map(x => [x.type, x.value]));
  if (+p.hour < 10 || +p.hour >= 20) return;
  const day = `${p.year}-${p.month}-${p.day}`, plus = n => new Date(Date.parse(day) + n * DAY).toISOString().slice(0, 10);
  const empty = 'NOT EXISTS(SELECT 1 FROM wishes w WHERE w.member_id=m.id)', closing = [`${p.year}-12-01`, `${+p.year + 1}-01-31`];
  const kinds = [ // kind, status, from, to, who, text
    ...(p.month === '11' && +p.day >= 24 && +p.day < 30 ? ['open', 'drawn'].map(s => ['empty', s, ...closing, empty, 'Lista ta e goală, iar pe 1 decembrie se închide. Scrie ce îți dorești!']) : []),
    ...(p.month === '11' && p.day === '30' ? ['open', 'drawn'].map(s => ['close', s, ...closing, '1=1', 'Ultima zi pentru liste! La miezul nopții se închid și nu se mai pot schimba.']) : []),
    ['draw', 'open', day, plus(14), 'm.is_admin=1', 'Se apropie data și încă nu ați făcut extragerea.'],
    ['wish', 'drawn', plus(2), plus(14), empty, 'Lista ta e goală. Ajută-ți Moșul secret cu o idee!'],
    ['gift', 'drawn', plus(2), plus(7), "EXISTS(SELECT 1 FROM assignments a WHERE a.giver_id=m.id AND a.gift_status IN ('none','idea'))", 'Mai e cel mult o săptămână. Ai cumpărat cadoul?'],
    ['eve', 'drawn', plus(1), plus(1), '1=1', 'Mâine e schimbul de cadouri! 🎁'],
    ['finale', 'drawn', plus(-7), day, 'm.is_admin=1', 'Când ați dat toate cadourile, pornește marea dezvăluire.'],
  ];
  for (const [kind, status, from, to, who, text] of kinds) {
    const g = await db.prepare("SELECT * FROM groups g WHERE status=? AND event_date BETWEEN ? AND ? AND NOT EXISTS(SELECT 1 FROM reminders r WHERE r.group_id=g.id AND r.kind=?||g.event_date) LIMIT 1").bind(status, from, to, kind).first();
    if (!g) continue;
    const quiet = kind === 'wish' && isLocked(g, day); // nobody can fill a list that is closed
    await db.batch([db.prepare('INSERT OR IGNORE INTO reminders VALUES(?,?)').bind(g.id, kind + g.event_date),
      db.prepare(`INSERT INTO outbox(member_id,title,body,url) SELECT m.id,?,?,? FROM members m WHERE m.group_id=? AND m.active=1 AND ${quiet ? '1=0' : who} AND EXISTS(SELECT 1 FROM subs WHERE member_id=m.id)`).bind(g.name, text, link(g), g.id)]);
  }
}

/* ---------- entry points ---------- */
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
async function api(req, env, ctx, url) {
  const db = env.DB, [, , a, b2, c2] = url.pathname.split('/');
  let b = {};
  if (req.method !== 'GET') {
    if (+(req.headers.get('content-length') || 0) > 6e5) throw new Err('Datele sunt prea mari.', 413);
    const t = await req.text();
    if (t.length > 6e5) throw new Err('Datele sunt prea mari.', 413);
    try { b = t ? JSON.parse(t) : {}; } catch { throw new Err('Cerere greșită.'); }
    if (!b || typeof b !== 'object') throw new Err('Cerere greșită.');
  }
  const key = req.method + ' ';
  if (Object.hasOwn(open, key + a)) return json(await open[key + a](db, b, req, b2));
  const isAdmin = a === 'admin', table = isAdmin ? admin : member, name = key + (isAdmin ? b2 : a);
  if (!Object.hasOwn(table, name)) throw new Err('Nu există.', 404);
  const { me, g } = await auth(db, req);
  if (isAdmin && !me.is_admin) throw new Err('Doar organizatorul poate face asta.', 403);
  const unlocked = await isUnlocked(db, req, me);
  const res = await table[name]({ db, me, g, b, req, url, unlocked, arg: isAdmin ? c2 : b2 });
  if (res) return json(res);
  const fresh = req.method === 'GET' ? { me, g } : await auth(db, req);
  return json(await state(db, fresh.me, fresh.g, unlocked));
}
export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    try {
      if (url.pathname.startsWith('/api/')) {
        const r = await api(req, env, ctx, url);
        if (req.method !== 'GET') ctx.waitUntil(flush(env.DB).catch(e => console.log('flush', e.message)));
        return r;
      }
      if (url.pathname.startsWith('/p/')) {
        const row = await env.DB.prepare('SELECT data FROM photos WHERE id=?').bind(url.pathname.slice(3)).first();
        return row ? new Response(new Uint8Array(row.data), { headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex' } }) : new Response('', { status: 404 });
      }
      if (url.pathname === '/manifest.webmanifest') {
        const g = cleanCode(url.searchParams.get('g'));
        return new Response(JSON.stringify({ id: '/', name: 'Moșul Secret', short_name: 'Moșul Secret', lang: 'ro', start_url: g ? '/?g=' + g : '/', scope: '/', display: 'standalone', background_color: '#0e1d42', theme_color: '#0a1533',
          icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png' }, { src: '/icon-mask.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }] }), { headers: { 'content-type': 'application/manifest+json', 'cache-control': 'no-cache' } });
      }
      return env.ASSETS.fetch(req);
    } catch (e) {
      if (e instanceof Err) return json({ error: e.message }, e.status);
      console.error(e.stack || e);
      return json({ error: 'Ceva nu a mers. Încearcă din nou.' }, 500);
    }
  },
  async scheduled(ev, env, ctx) {
    ctx.waitUntil((async () => {
      await reminders(env.DB); await flush(env.DB, 12);
      if (new Date().getUTCHours() === 1 && new Date().getUTCMinutes() === 0) await env.DB.prepare('DELETE FROM limits WHERE k NOT LIKE ?').bind('%|' + today() + '|%').run();
    })().catch(e => console.log('cron', e.message)));
  },
};
