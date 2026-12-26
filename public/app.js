const $ = (s, r = document) => r.querySelector(s), app = $('#app'), dlg = $('#dlg');
/* ---------- safe templating: every value is escaped unless it is itself markup ---------- */
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
const esc = v => v instanceof Raw ? v.s : Array.isArray(v) ? v.map(esc).join('') : v === null || v === undefined || v === false ? '' : String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const h = (s, ...v) => new Raw(s.reduce((o, x, i) => o + x + (i < v.length ? esc(v[i]) : ''), ''));

/* ---------- saved groups ---------- */
const store = { get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }, del(k) { localStorage.removeItem(k); } };
let groups = store.get('mosul', []), cur = store.get('mosul:cur', null), S = null, tab = 'acasa', chatSide = null, listSide = 'mine', offline = false, seen = '', invite = null, startMode = null;
const AVATARS = ['🎅', '🤶', '🦌', '⛄', '🧝', '🐻', '🦊', '🐧', '🍪', '🎄', '⭐', '🔔', '🧦', '🍊', '🐿️', '🦉'];
/* A hidden match lives only in memory, and only while the key from the PIN is valid. */
let unlock = null;
const unlockedNow = () => !!unlock && unlock.id === cur && unlock.exp > Date.now();
const lockedCopy = s => s?.match?.hidden && !s.match.locked && s.group.status === 'drawn' ? { ...s, match: { revealed: true, hidden: true, locked: true, unread: s.match.unread }, chat: { ...s.chat, mine: [] } } : s;
function relock() {
  unlock = null; const s = lockedCopy(S); if (s === S) return;
  if (dlg.open && $('[data-f=gift],img.big,.check', dlg)) dlg.close();
  if (chatSide === 'mine') chatSide = null;
  S = s; seen = ''; render();
}
const mineNow = () => groups.find(g => g.id === cur);
const save = () => { store.set('mosul', groups); store.set('mosul:cur', cur); };
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
/* An installed iPhone app can get a page shorter than its screen, which left an empty strip under the bottom bar. */
const fit = () => document.documentElement.style.setProperty('--gap', (standalone && iOS && innerHeight > innerWidth && !document.activeElement?.matches('input,textarea,select') ? Math.max(0, Math.min(80, screen.height - innerHeight)) : 0) + 'px');
const iOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/* ---------- words and dates ---------- */
const many = (n, one, plural) => n === 1 ? `1 ${one}` : `${n} ${n !== 0 && (n % 100 === 0 || n % 100 > 19) ? 'de ' : ''}${plural}`;
const dateText = d => new Intl.DateTimeFormat('ro', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(d + 'T00:00:00Z'));
const todayStr = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Bucharest' }).format(new Date());
const daysLeft = d => Math.round((Date.parse(d) - Date.parse(todayStr())) / 864e5);
const when = t => new Intl.DateTimeFormat('ro', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(t));
const money = (n, c = S.group.currency) => n === null || n === undefined ? '' : `${n}\u00a0${c}`;
let toastT; const toast = t => { const e = $('#toast'); e.textContent = t; e.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => e.classList.remove('on'), 4200); };

/* ---------- server ---------- */
async function raw(method, path, body, token) {
  let r;
  try { r = await fetch('/api/' + path, { method, cache: 'no-store', keepalive: path === 'tick', signal: AbortSignal.timeout(20000), headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: 'Bearer ' + token } : {}), ...(token && unlockedNow() && token === mineNow()?.token ? { 'x-unlock': unlock.key } : {}) }, body: body ? JSON.stringify(body) : undefined }); }
  catch { throw Object.assign(new Error('Nu ai internet acum. Încearcă din nou când revine.'), { net: true }); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || 'Ceva nu a mers. Încearcă din nou.'), { status: r.status });
  return j;
}
let writes = 0;
/* Ticks show at once and are sent even if the app is closed right after; until the server confirms, they are laid over whatever state arrives. */
const ticking = new Map();
function withTicks(s, id) { const t = s?.match?.ticks; if (t) for (const [k, j] of ticking) if (j.g === id) { if (j.on) t[k] = j.title; else delete t[k]; } return s; }
function drawTicks(v, inDlg) {
  if (!S.match.ticks) S.match.ticks = {};
  withTicks(S, cur); seen = ''; render();
  if (inDlg && dlg.open) $('.check', dlg)?.replaceWith(document.createRange().createContextualFragment(checklist()));
  [...(inDlg ? dlg : app).querySelectorAll('.tick')].find(x => x.dataset.v === v)?.focus({ preventScroll: true });
}
function accept(st, id) {
  if (id !== cur) return;
  if (!unlockedNow()) st = lockedCopy(st);
  withTicks(st, id);
  const s = JSON.stringify(st); offline = false; S = st; store.set('mosul:s:' + id, lockedCopy(st));
  const g = mineNow(); if (g && g.name !== st.group.name) { g.name = st.group.name; save(); }
  if (s !== seen || $('.off')) { seen = s; render(); }
}
async function call(method, path, body = {}) {
  const g = mineNow(); writes++;
  const j = await raw(method, path, body, g.token).catch(e => { if (e.status === 401) forget(g.id, true); throw e; });
  writes++; // a refresh that started meanwhile may carry the state from before
  if (j.group?.code && j.me) accept(j, g.id);
  return j;
}
async function refresh() {
  const g = mineNow(); if (!g) return;
  const w = writes;
  try { const j = await raw('GET', 'state', null, g.token); if (w === writes) accept(j, g.id); }
  catch (e) { if (e.status === 401) forget(g.id, true); else if (!offline) { offline = true; if (S) render(); else app.innerHTML = h`<main class="start"><div class="card"><h2>Nu mă pot conecta</h2><p>${e.message}</p><button class="btn main" data-a="retry">Încearcă din nou</button></div></main>`; } }
}
function forget(id, say) {
  groups = groups.filter(g => g.id !== id); store.del('mosul:s:' + id);
  if (cur === id) { cur = groups[0]?.id || null; S = cur ? store.get('mosul:s:' + cur, null) : null; seen = ''; }
  save(); if (dlg.open) dlg.close(); if (say) toast('Ai ieșit din grup pe acest telefon.');
  if (cur) { S ? render() : 0; refresh(); } else renderStart();
}
function enter(j) {
  groups = groups.filter(g => g.id !== j.id); groups.push({ id: j.id, token: j.token, code: j.code, name: j.group });
  cur = j.id; S = null; seen = ''; tab = 'acasa'; startMode = null; invite = null; save(); setUrl(j.code); if (dlg.open) dlg.close();
  app.innerHTML = '<p class="loading">Se încarcă…</p>'; scrollTo(0, 0); refresh();
}
function setUrl(c) { // the Home Screen icon reopens this group's sign-in, because iPhones do not share the browser's session with it
  history.replaceState(null, '', c ? '/?g=' + c : '/'); $('link[rel=manifest]').href = '/manifest.webmanifest' + (c ? '?g=' + c : '');
}
function switchTo(id) { unlock = null; cur = id; S = store.get('mosul:s:' + id, null); seen = ''; tab = 'acasa'; chatSide = null; listSide = 'mine'; save(); setUrl(mineNow().code); S ? render() : app.innerHTML = '<p class="loading">Se încarcă…</p>'; refresh(); }

/* ---------- shared pieces ---------- */
const ICONS = {
  acasa: '<path class="fill" d="M5.5 9.8V19a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1V9.8L12 4.2z"/><path d="M3 11.6 12 4l9 7.6"/><path d="M16.5 5v2.6"/><path class="cut" d="M9.8 20v-4.6a2.2 2.2 0 0 1 4.4 0V20"/>',
  lista: '<path class="fill" d="M5 12.2V19a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-6.8z"/><rect class="fill" x="3.4" y="8.2" width="17.2" height="4" rx="1.1"/><path class="cut" d="M12 8.4V20"/><path d="M12 8C10.6 3.6 5.6 3.3 6.3 6.3 6.7 7.8 9 8 12 8Zm0 0c1.4-4.4 6.4-4.7 5.7-1.7C17.3 7.8 15 8 12 8Z"/>',
  mesaje: '<path class="fill" d="M20.6 11.6c0 4.2-3.8 7.4-8.6 7.4-1.2 0-2.3-.2-3.3-.5L4.2 20l1.3-3.7a6.9 6.9 0 0 1-2.1-4.7C3.4 7.4 7.2 4.2 12 4.2s8.6 3.2 8.6 7.4Z"/><path class="cut" d="M8.4 11.7h.01M12 11.7h.01M15.6 11.7h.01" stroke-width="2.4"/>',
  grup: '<circle class="fill" cx="9" cy="8.3" r="3.4"/><path class="fill" d="M2.8 19.6c0-3.3 2.7-5.4 6.2-5.4s6.2 2.1 6.2 5.4z"/><path d="M15.6 5.1a3.4 3.4 0 0 1 0 6.4M17.8 14.5c2.1.7 3.4 2.5 3.4 5.1"/>',
  mos: '<path class="fill" d="M5.5 14C6 7.5 9.5 4 14 4c2.5 0 4.5 2 5 5"/><circle cx="19" cy="11" r="1.7"/><rect x="4" y="14" width="14" height="4.5" rx="2.2"/>',
  data: '<rect x="4" y="5.5" width="16" height="14.5" rx="2.2"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/>',
  clopot: '<path d="M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5l1.5 1.5H5zM10 20.5h4"/>',
  setari: '<path d="M4 7.5h9M18.5 7.5H20M4 16.5h1.5M11 16.5h9"/><circle cx="15.7" cy="7.5" r="2.6"/><circle cx="8.2" cy="16.5" r="2.6"/>',
  telefon: '<rect x="7" y="3" width="10" height="18" rx="2.2"/><path d="M11 18h2"/>',
  lacat: '<rect class="fill" x="5" y="10.5" width="14" height="9.7" rx="2.2"/><path d="M8.2 10.5V7.8a3.8 3.8 0 0 1 7.6 0v2.7"/><path class="cut" d="M12 14.3v2.2"/>',
};
const icon = k => new Raw(`<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${ICONS[k]}</svg>`);
const face = p => p.photo ? h`<img class="pf" src="/p/${p.photo}" alt="">` : p.avatar;
const avatars = sel => h`<fieldset class="avs"><legend>Alege o figură</legend>${AVATARS.map((a, i) => h`<label><input type="radio" name="avatar" value="${a}" aria-label="Figura ${i + 1}: ${a}" ${a === sel ? 'checked' : ''}>${a}</label>`)}</fieldset>`;
const pinField = (l = 'PIN (4–6 cifre)', hint = 'Îl folosești ca să intri de pe alt telefon.') => h`<label>${l}<input name="pin" inputmode="numeric" pattern="[0-9]{4,6}" minlength="4" maxlength="6" required autocomplete="off"><small>${hint}</small></label>`;
const nameField = h`<label>Numele tău<input name="name" maxlength="30" required autocomplete="given-name"></label>`;
const err = h`<p class="err" role="alert"></p>`;
function show(html) { dlg.innerHTML = html; if (!dlg.open) dlg.showModal(); dlg.scrollTop = 0; }
const close = h`<button class="btn wide" type="button" data-a="close">Închide</button>`;
function ask(title, text, act, btn, danger) { show(h`<div><h2>${title}</h2><p>${text}</p><p class="err" role="alert"></p><button class="btn main wide" data-a="${act}">${btn}</button><button class="btn wide" data-a="close">Renunță</button></div>`); }

/* ---------- before joining ---------- */
function renderStart() {
  const mode = startMode || (invite ? (standalone ? 'login' : 'join') : 'home');
  const back = h`<button class="btn wide" type="button" data-a="start" data-v="home">Înapoi</button>`;
  const codeField = invite ? h`<input type="hidden" name="code" value="${invite.code}">` : h`<label>Codul grupului<input name="code" required maxlength="12" autocapitalize="characters" autocomplete="off"><small>8 caractere, îl ai de la organizator.</small></label>`;
  const head = invite ? h`<section class="card hero"><p class="mute">Ești invitat la</p><h1>${invite.name}</h1><p>${dateText(invite.date)}</p></section>` : h`<section class="card hero"><h1>Moșul Secret</h1><p class="mute">Extrageți nume, faceți liste și păstrați secretul.</p></section>`;
  const body = {
    home: h`<section class="card"><button class="btn main wide" data-a="start" data-v="create">Creează un grup</button><button class="btn wide" data-a="start" data-v="join">Am un cod de invitație</button><button class="btn wide" data-a="start" data-v="login">Am deja cont într-un grup</button>${groups.length ? h`<button class="btn wide" data-a="backgroup">Înapoi la ${mineNow()?.name || 'grup'}</button>` : ''}</section>`,
    create: h`<form class="card" data-f="create"><h2>Grup nou</h2><label>Numele grupului<input name="gname" maxlength="50" required placeholder="Crăciun în familie"></label><label>Data schimbului de cadouri<input type="date" name="date" min="${todayStr()}" required></label><div class="two"><label>Buget<input name="budget" inputmode="numeric" pattern="[0-9]*" placeholder="100"></label><label>Monedă<select name="currency"><option>lei</option><option>€</option></select></label></div><label>Unde vă vedeți<input name="place" maxlength="100"><small>Opțional</small></label><h2>Despre tine</h2>${nameField}${pinField()}${avatars('🎅')}${err}<button class="btn main">Creează grupul</button>${back}</form>`,
    join: h`<form class="card" data-f="join"><h2>Intră în grup</h2>${codeField}${nameField}${pinField('Alege un PIN (4–6 cifre)')}${avatars(AVATARS[Math.floor(Math.random() * AVATARS.length)])}${err}<button class="btn main">Intră</button><button class="btn" type="button" data-a="start" data-v="login">Am deja cont</button>${back}</form>`,
    login: h`<form class="card" data-f="login"><h2>Bine ai revenit</h2>${standalone && invite ? h`<p class="mute">Pe iPhone, aplicația de pe ecran cere o singură dată numele și PIN-ul alese în browser.</p>` : ''}${codeField}${nameField}${pinField('PIN', '')}${err}<button class="btn main">Intră</button>${invite ? h`<button class="btn" type="button" data-a="start" data-v="join">Sunt nou în grup</button>` : ''}<button class="btn small" type="button" data-a="start" data-v="reset">Am uitat PIN-ul</button>${back}</form>`,
    reset: h`<form class="card" data-f="reset-pin"><h2>PIN nou</h2><p class="mute">Cere organizatorului un cod de resetare. Îl creează din pagina Grup, apăsând pe numele tău.</p>${codeField}${nameField}<label>Codul de resetare<input name="reset" required maxlength="12" autocapitalize="characters" autocomplete="off"></label>${pinField('PIN-ul nou', '')}${err}<button class="btn main">Schimbă PIN-ul</button>${back}</form>`,
  }[mode];
  app.innerHTML = h`<main class="start">${head}${body}</main>`;
}

/* ---------- pages ---------- */
const LIMIT = 'Timp limită de publicat dorințe: până pe 1 decembrie';
const row = (ic, t, sub, a, v, n) => h`<li><button class="go" data-a="${a}" data-v="${v}"><span class="f" aria-hidden="true">${ic}</span><span class="grow"><b>${t}</b>${sub ? h`<span class="mute">${sub}</span>` : ''}</span>${n ? h`<em aria-label="${n} necitite">${n}</em>` : ''}</button></li>`;
const rows = (...r) => { r = r.flat().filter(Boolean); return r.length ? h`<section class="card tight"><ul class="list">${r}</ul></section>` : ''; };
const plan = () => { const g = S.group; return `${dateText(g.date)}${g.place ? ' · ' + g.place : ''}${g.budget !== null ? ' · buget ' + money(g.budget) : ''}`; };
const left = () => { const n = daysLeft(S.group.date); return n > 0 ? 'Mai ' + (n === 1 ? 'e ' : 'sunt ') + many(n, 'zi', 'zile') : n === 0 ? 'Astăzi e ziua!' : 'Schimbul a avut loc'; };
const countdown = () => h`<section class="card count"><div><b>${left()}</b><p class="mute">${plan()}</p></div></section>`;
const extras = w => h`${w.note ? h`<p class="mute">${w.note}</p>` : ''}${/^https?:/.test(w.url) ? h`<a href="${w.url}" target="_blank" rel="noopener noreferrer">Vezi în magazin</a>` : ''}`;
const thumb = w => w.photo ? h`<button class="ph" data-a="photo" data-v="${w.photo}" aria-label="Mărește poza: ${w.title}"><img src="/p/${w.photo}" alt="" loading="lazy"></button>` : '';
const meta = w => w.top || w.price !== null ? h`<span class="mute">${w.top ? h`<i class="pill">Cel mai dorit</i> ` : ''}${money(w.price)}</span>` : '';
const about = p => p.sizes || p.dislikes ? h`<div class="about">${p.sizes ? h`<p><b>Mărimi:</b> ${p.sizes}</p>` : ''}${p.dislikes ? h`<p><b>Nu își dorește:</b> ${p.dislikes}</p>` : ''}</div>` : '';
/* A list other people wrote, without boxes. */
const plain = l => h`<ul class="paper">${l.map(w => h`<li><div class="grow"><b>${w.title}</b>${meta(w)}${extras(w)}</div>${thumb(w)}</li>`)}</ul>`;
/* My person's list. The ticks reach this phone only; nobody else is ever sent them. */
function checklist() {
  const p = S.match.person, t = S.match.ticks || {}, gone = Object.keys(t).filter(k => k !== 'alt' && !p.wishes.some(w => w.id === k));
  const line = (id, title, more, w) => h`<li class="${id in t ? 'got' : ''}"><div class="grow"><button class="tick" role="checkbox" aria-checked="${String(id in t)}" data-a="tick" data-v="${id}"><i class="bx" aria-hidden="true"></i><span><b>${title}</b>${more}</span></button>${w ? h`<div class="more">${extras(w)}</div>` : ''}</div>${w ? thumb(w) : ''}</li>`;
  return h`<div class="check">${p.wishes.length ? '' : h`<p class="mute">${p.name} nu a scris încă nimic pe listă. Întreabă în secret ce i-ar plăcea.</p>`}<ul class="paper">${p.wishes.map(w => line(w.id, w.title, meta(w), w))}${gone.map(k => line(k, t[k], h`<span class="mute">Nu mai e pe listă</span>`))}${line('alt', 'Am luat altceva', h`<span class="mute">Ceva ce nu e pe listă</span>`)}</ul></div>`;
}
function home() {
  const g = S.group, m = S.match, out = [], un = m?.unread || 0, us = S.santa?.unread || 0, live = g.status === 'drawn';
  if (live && un) out.push(h`<button class="news" data-a="chat" data-v="mine"><span class="grow"><b>${m.locked ? 'Persoana ta' : m.person?.name || 'Persoana ta'} ți-a răspuns</b><span>Apasă ca să citești</span></span></button>`);
  if (live && us) out.push(h`<button class="news" data-a="chat" data-v="santa"><span class="grow"><b>Moșul tău Secret ți-a scris</b><span>Apasă ca să citești</span></span></button>`);
  if (g.status === 'ended') out.push(finale());
  else if (g.status === 'open') {
    const n = S.members.length;
    out.push(h`<section class="card hero"><h1>${S.me.admin ? (n < 3 ? 'Cheamă-ți oamenii' : 'Sunteți gata?') : 'Urmează extragerea'}</h1><p class="mute">${many(n, 'persoană', 'persoane')} în grup.${n < 3 ? ' E nevoie de cel puțin 3.' : ''} ${S.me.admin ? '' : 'Organizatorul o pornește când a venit toată lumea.'}</p>${S.me.admin && n >= 3 ? h`<button class="btn main" data-a="predraw">Fă extragerea</button>` : ''}<button class="btn" data-a="share">Trimite invitația</button></section>`);
    if (g.avoidLast && !(S.me.lastYear && g.round > 1)) {
      out.push(h`<section class="card"><h2>Pe cine ai avut anul trecut?</h2><p class="mute">Încercăm să nu primești aceeași persoană. Răspunsul îl vezi doar tu.</p><label>Persoana de anul trecut<select data-c="lastyear"><option value="">Nu am participat / nu e în grup</option>${S.members.filter(x => x.id !== S.me.id).map(x => h`<option value="${x.id}" ${x.id === S.me.lastYear ? 'selected' : ''}>${x.name}</option>`)}</select></label></section>`);
    }
  } else if (!m) out.push(h`<section class="card hero"><h1>Ai venit după extragere</h1><p class="mute">${S.me.admin ? 'Include persoanele noi din pagina Grup.' : 'Organizatorul te poate include fără să refacă toată extragerea.'}</p></section>`);
  else if (!m.revealed) out.push(h`<section class="card hero"><h1>Cadoul tău te așteaptă</h1><p class="mute">Ai grijă să nu se uite nimeni pe ecran.</p><button class="gift" data-a="reveal" aria-label="Deschide cadoul"><i class="bow"></i><i class="lid"></i><i class="box"></i></button><p>Atinge cadoul ca să afli pe cine ai.</p></section>`);
  if (live && m?.locked) out.push(lockCard()); else if (live && m?.revealed) out.push(person());
  if (!(live && m?.revealed)) out.push(countdown());
  if (live && S.me.admin && m && daysLeft(g.date) <= 0) out.push(h`<section class="card"><h2>Marea dezvăluire</h2><p class="mute">Pornește-o după ce s-au dat toate cadourile. Toată lumea va vedea toate perechile.</p><button class="btn main" data-a="prefinale">Dezvăluie Moșii</button></section>`);
  const n = S.me.wishes.length;
  out.push(rows(g.status !== 'ended' && row(icon('lista'), 'Lista mea', n ? `Ai scris ${many(n, 'dorință', 'dorințe')}` : 'E goală. Scrie ce îți dorești', 'lists', 'mine'),
    live && m && row(icon('mos'), 'Cine e Moșul meu?', S.guess ? `Crezi că e ${S.members.find(x => x.id === S.guess)?.name || 'cineva'}` : 'Încearcă să ghicești', 'guess'), setup()));
  return out;
}
const lockCard = () => h`<section class="tag"><p class="mute">Tu faci cadou pentru</p><div class="face" aria-hidden="true">${icon('lacat')}</div><h1 class="who">Ascuns</h1><p>Pune PIN-ul ca să vezi persoana și lista ei.</p><button class="btn main" data-a="preunlock">Arată persoana</button><p class="when"><b>${left()}</b> · ${plan()}</p></section>`;
function person() {
  const p = S.match.person, g = S.match.gift;
  return [h`<section class="tag side"><div class="face" aria-hidden="true">${face(p)}</div><div class="grow"><p class="mute">Tu faci cadou pentru</p><h1 class="who">${p.name}</h1><button class="link" data-a="hide">${icon('lacat')} Ascunde</button>${S.match.hidden ? h`<button class="link" data-a="unhide">Nu mai cere PIN-ul</button>` : ''}</div><p class="when"><b>${left()}</b> · ${plan()}</p></section>`,
    h`<section class="card list1"><h2>Ce își dorește ${p.name}</h2><p class="mute">Bifează ce ai cumpărat. Doar tu vezi bifele.</p>${checklist()}${about(p)}<button class="btn main" data-a="chat" data-v="mine">${icon('mesaje')} Întreabă ceva în secret</button><button class="link" data-a="giftnote">${g.note || g.spent !== null ? h`Notițele mele: ${[g.note, g.spent !== null && money(g.spent)].filter(Boolean).join(' · ')}${g.spent !== null && S.group.budget !== null && g.spent > S.group.budget ? h` <i class="pill">peste buget</i>` : ''}` : 'Scrie o notiță doar pentru tine'}</button></section>`];
}
function finale() {
  const f = S.finale, me = f.find(x => x.toMe), right = f.filter(x => x.right);
  return [me ? h`<section class="tag"><p class="mute">Moșul tău Secret a fost</p><div class="face" aria-hidden="true">${face(me.giver)}</div><h1 class="who">${me.giver.name}</h1><p>${me.right ? 'Ai ghicit!' : me.guessed ? `Tu bănuiai: ${me.guessed}.` : ''}</p></section>` : '',
    h`<section class="card"><h2>Toate perechile</h2><p class="mute">${right.length ? `Au ghicit: ${right.map(x => x.receiver.name).join(', ')}.` : 'Nimeni nu și-a ghicit Moșul.'}</p><ul class="list">${f.map(x => h`<li><span class="f" aria-hidden="true">${face(x.giver)}</span><span class="grow"><b>${x.giver.name}</b> pentru <b>${x.receiver.name}</b></span></li>`)}</ul></section>`,
    S.me.admin ? h`<section class="card"><h2>La anul, din nou?</h2><p class="mute">Grupul și listele rămân. Perechile de acum vor fi evitate.</p><button class="btn main" data-a="newround">Începe o rundă nouă</button></section>` : ''];
}
function setup() {
  const canPush = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  return [canPush && Notification.permission !== 'denied' && !store.get('mosul:push:' + cur) && row(icon('clopot'), 'Pornește notificările', 'Afli imediat când ți se scrie', 'push'),
    !standalone && row(icon('telefon'), 'Pune aplicația pe ecran', 'Ca s-o deschizi dintr-o apăsare', 'install')];
}
function lists() {
  const l = S.me.wishes, seg = h`<div class="seg two">${[['mine', 'Lista mea'], ['all', 'Ale celorlalți']].map(([k, t]) => h`<button data-a="lists" data-v="${k}" aria-pressed="${String(listSide === k)}">${t}</button>`)}</div>`;
  if (listSide === 'all') return [seg, S.members.length > 1 ? rows(S.members.filter(m => m.id !== S.me.id).map(m => row(face(m), m.name, m.list ? many(m.list, 'dorință', 'dorințe') : 'Nicio dorință încă', 'seelist', m.id))) : h`<p class="mute">Încă nu a mai intrat nimeni în grup.</p>`];
  return [seg, h`<section class="card list1"><h2>Lista mea</h2><p class="limit">${LIMIT}</p>${l.length ? h`<ul class="paper">${l.map(w => h`<li><button class="own" data-a="editwish" data-v="${w.id}" aria-label="Modifică: ${w.title}"><span class="grow"><b>${w.title}</b>${meta(w)}</span><span class="ed">Modifică</span></button>${thumb(w)}</li>`)}</ul>` : h`<p>Încă nu ai scris nimic.</p>`}<button class="btn main" data-a="addwish">Adaugă o dorință</button><p class="mute">O vede tot grupul.</p></section>`,
    h`<section class="card"><h2>Bine de știut</h2><p><b>Mărimi:</b> ${S.me.sizes || 'nu ai scris'}</p><p><b>Te rog, fără:</b> ${S.me.dislikes || 'nu ai scris'}</p><button class="btn" data-a="profile">Modifică</button></section>`];
}
const talks = () => ({ mine: !!S.match?.revealed, santa: !!S.santa });
const inTalk = () => tab === 'mesaje' && S.group.status !== 'open' && !!chatSide && talks()[chatSide] && !(chatSide === 'mine' && S.match.locked);
function chat() {
  const can = talks(), last = k => { const m = S.chat[k].at(-1); return m ? (m.mine ? 'Tu: ' : '') + m.text : 'Niciun mesaj încă'; };
  if (S.group.status === 'open' || (!can.mine && !can.santa)) return h`<section class="card"><h2>Mesaje secrete</h2><p class="mute">După extragere poți vorbi aici cu persoana ta, fără să afle cine ești, și cu Moșul tău Secret.</p></section>`;
  return [h`<h1>Mesaje</h1>`, rows(
    can.mine && (S.match.locked ? row(icon('lacat'), 'Persoana mea', 'Ascunsă. Pune PIN-ul ca s-o vezi', 'preunlock', '', S.match.unread) : row(face(S.match.person), S.match.person.name, last('mine'), 'chat', 'mine', S.match.unread)),
    can.santa && row(icon('mos'), 'Moșul meu Secret', last('santa'), 'chat', 'santa', S.santa.unread)),
    h`<p class="mute">Persoana ta nu știe că îi scrii tu. Nici tu nu știi cine e Moșul tău.</p>`];
}
function talk() {
  const mine = chatSide === 'mine', list = S.chat[chatSide];
  return h`<header><div class="in"><button class="back" data-a="tab" data-v="mesaje" aria-label="Înapoi la mesaje"></button><span class="av" aria-hidden="true">${mine ? face(S.match.person) : icon('mos')}</span><div class="grow"><b>${mine ? S.match.person.name : 'Moșul meu Secret'}</b><span>${mine ? 'Te vede ca „Moșul tău Secret”' : 'Știe că îi scrii tu, dar tu nu știi cine e'}</span></div></div></header><main class="chat">${list.length ? list.map(m => h`<div class="m ${m.mine ? 'me' : ''}">${m.text}<time>${when(m.at)}</time></div>`) : h`<p class="mute">Niciun mesaj încă. Scrie primul.</p>`}</main><form class="send" data-f="message"><input name="text" maxlength="1000" required autocomplete="off" aria-label="Mesaj" placeholder="Scrie un mesaj"><button class="btn main">Trimite</button></form>`;
}
function groupPage() {
  const g = S.group, ad = S.me.admin, nm = id => S.members.find(m => m.id === id)?.name, wait = S.members.filter(m => m.waiting), ex = (S.exclusions || []).filter(([a, b]) => nm(a) && nm(b));
  return [
    wait.length && ad ? h`<section class="card warn"><h2>${wait.map(m => m.name).join(', ')} așteaptă să intre în extragere</h2><p class="mute">Schimbăm cât mai puține perechi. Cine primește altă persoană e anunțat.</p><button class="btn" data-a="include">Include în extragere</button></section>` : '',
    h`<div class="row"><h2 class="grow">${many(S.members.length, 'persoană', 'persoane')}</h2>${g.status !== 'ended' ? h`<button class="btn small" data-a="share">Invită</button>` : ''}</div>`,
    rows(S.members.map(m => row(face(m), m.name + (m.id === S.me.id ? ' (tu)' : ''), [m.admin && 'organizator', m.waiting && 'așteaptă extragerea', m.list ? many(m.list, 'dorință', 'dorințe') : 'nicio dorință încă', ad && g.status === 'drawn' && !m.waiting && !m.revealed && 'nu a deschis cadoul'].filter(Boolean).join(' · '), m.id === S.me.id ? 'lists' : 'seelist', m.id === S.me.id ? 'mine' : m.id))),
    ad ? h`<p class="mute">Nici tu, ca organizator, nu vezi în aplicație cine pe cine are.</p>` : '',
    ad && g.status === 'open' ? h`<section class="card"><h2>Cine nu se poate extrage</h2><p class="mute">De exemplu, cuplurile. Regula merge în ambele sensuri.</p>${ex.length ? h`<ul class="list">${ex.map(([a, b]) => h`<li><span class="grow">${nm(a)} și ${nm(b)}</span><button class="btn small" data-a="unex" data-v="${a}|${b}" aria-label="Scoate regula ${nm(a)} și ${nm(b)}">Scoate</button></li>`)}</ul>` : ''}${S.members.length > 2 ? h`<button class="btn" data-a="addex">Adaugă o regulă</button>` : ''}</section>` : '',
    h`<h2>Despre grup</h2>`,
    rows(row(icon('data'), 'Data, locul și bugetul', plan(), 'details'), row(icon('clopot'), 'Activitate', S.events[0]?.text, 'activity'), row(icon('setari'), 'Setări', 'Notificări, PIN, ieși din grup', 'settings'))];
}
function render() {
  if (!S || !cur) return;
  const old = $('.send input'), keep = old && { v: old.value, f: document.activeElement === old, s: chatSide }, y = scrollY;
  const n = (S.match?.unread || 0) + (S.santa?.unread || 0), tabs = [['acasa', 'Acasă'], ['lista', 'Liste'], ['mesaje', 'Mesaje'], ['grup', 'Grup']];
  document.body.classList.toggle('conv', inTalk());
  if (inTalk()) app.innerHTML = h`${offline ? h`<div class="off" role="status">Fără internet. Vezi ultima versiune salvată.</div>` : ''}${talk()}`;
  else {
  const page = { acasa: home, lista: lists, mesaje: chat, grup: groupPage }[tab]();
  app.innerHTML = h`${offline ? h`<div class="off" role="status">Fără internet. Vezi ultima versiune salvată.</div>` : ''}<header><div class="in"><button class="sw" data-a="switch" aria-label="Schimbă grupul, acum: ${S.group.name}"><b>${S.group.name} ▾</b></button><button class="av" data-a="profile" aria-label="Profilul meu">${face(S.me)}</button></div></header><main>${page}</main><nav aria-label="Pagini"><div class="in">${tabs.map(([k, t]) => h`<button data-a="tab" data-v="${k}" ${tab === k ? new Raw('aria-current="page"') : ''}><span aria-hidden="true">${icon(k)}</span>${t}${k === 'mesaje' && n ? h`<em aria-label="${n} necitite">${n}</em>` : ''}</button>`)}</div></nav>`;
  }
  const box = $('.chat'); if (box) { box.scrollTop = box.scrollHeight; const i = $('.send input'); if (keep && keep.s === chatSide) { i.value = keep.v; if (keep.f) i.focus({ preventScroll: true }); } markRead(); }
  scrollTo(0, y);
}
let reading = false;
async function markRead() {
  const u = chatSide === 'mine' ? S.match?.unread : S.santa?.unread;
  if (!u || reading || offline || document.hidden || (chatSide === 'mine' && S.match.locked)) return;
  reading = true; try { await call('POST', 'read', { side: chatSide }); } catch {} reading = false;
}

/* ---------- dialogs ---------- */
function wishForm(w) {
  show(h`<form data-f="wish" data-id="${w?.id || ''}"><h2>${w ? 'Modifică dorința' : 'O dorință nouă'}</h2><label>Ce îți dorești<input name="title" maxlength="100" required value="${w?.title}"></label><label>Link<input name="url" inputmode="url" maxlength="1000" autocapitalize="none" value="${w?.url}"><small>Opțional</small></label><label>Preț aproximativ (${S.group.currency})<input name="price" inputmode="numeric" pattern="[0-9]*" value="${w?.price}"><small>Opțional</small></label><label>Detalii<textarea name="note" maxlength="500" placeholder="Culoare, mărime, model">${w?.note}</textarea></label><label>Poză<input type="file" name="photo" accept="image/*"></label>${w?.photo ? h`<label class="chk"><input type="checkbox" name="removePhoto">Scoate poza actuală</label>` : ''}<label class="chk"><input type="checkbox" name="top" ${w?.top ? 'checked' : ''}>Asta îmi doresc cel mai mult</label>${err}<button class="btn main">Salvează</button>${w ? h`<button class="btn danger" type="button" data-a="delwish" data-v="${w.id}">Șterge dorința</button>` : ''}<button class="btn" type="button" data-a="close">Renunță</button></form>`);
}
async function shrink(file, square) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode();
    if (square) { // centre crop, slightly above the middle, where faces usually are
      const s = Math.min(img.naturalWidth, img.naturalHeight), c = document.createElement('canvas'), x = c.getContext('2d'); c.width = c.height = 400;
      x.fillStyle = '#fff'; x.fillRect(0, 0, 400, 400); x.drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) * .35, s, s, 0, 0, 400, 400);
      return c.toDataURL('image/jpeg', .82);
    }
    let size = 900, q = .8, out;
    for (let i = 0; i < 6; i++) {
      const k = Math.min(1, size / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas'); c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
      out = c.toDataURL('image/jpeg', q); if (out.length < 25e4) return out; size *= .8; q -= .07;
    }
    return out;
  } catch { throw new Error('Nu am putut citi poza. Încearcă un JPG sau PNG.'); } finally { URL.revokeObjectURL(url); }
}
let installEvt = null;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; if (S) render(); });
async function enablePush() {
  if (await Notification.requestPermission() !== 'granted') throw new Error('Notificările sunt oprite. Le poți permite din setările telefonului.');
  const reg = await navigator.serviceWorker.ready, { key } = await raw('GET', 'push-key');
  const k = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  let sub = await reg.pushManager.getSubscription();
  try { sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: k }); } catch { throw new Error('Telefonul nu a putut porni notificările. Încearcă din nou.'); }
  let ok = 0;
  for (const g of groups) try { await raw('POST', 'subscribe', { sub: sub.toJSON(), test: g.id === cur }, g.token); store.set('mosul:push:' + g.id, 1); ok++; } catch {}
  if (!ok) throw new Error('Nu am putut porni notificările. Încearcă din nou.');
  toast('Notificările sunt pornite.'); render();
}
async function pushFor(g) { // a group added later uses the permission already given
  try { if (!('Notification' in window) || Notification.permission !== 'granted') return; const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription(); if (sub) { await raw('POST', 'subscribe', { sub: sub.toJSON() }, g.token); store.set('mosul:push:' + g.id, 1); } } catch {}
}
const share = async () => {
  const url = location.origin + '/?g=' + S.group.code, text = `Hai la Moșul Secret „${S.group.name}”! Cod: ${S.group.code}`;
  if (navigator.share) try { return void await navigator.share({ title: 'Moșul Secret', text, url }); } catch (e) { if (e.name === 'AbortError') return; }
  show(h`<div><h2>Invită în grup</h2><p>Trimite linkul sau codul:</p><p class="code">${S.group.code}</p><label>Link<input readonly value="${url}"></label><button class="btn main" data-a="copy" data-v="${url}">Copiază linkul</button>${close}</div>`);
};
const done = t => { if (dlg.open) dlg.close(); if (t) toast(t); };

const act = {
  close: () => dlg.close(), retry: () => { offline = false; refresh(); }, share,
  start(v) { startMode = v; if (v === 'home') { invite = null; setUrl(''); } renderStart(); scrollTo(0, 0); },
  backgroup() { startMode = null; invite = null; switchTo(cur); },
  tab(v) { tab = v; chatSide = null; render(); scrollTo(0, 0); refresh(); }, lists(v) { tab = 'lista'; listSide = v; render(); scrollTo(0, 0); }, chat(v) { if (v === 'mine' && S.match?.locked) return act.preunlock(); tab = 'mesaje'; chatSide = v; render(); scrollTo(0, 0); },
  copy: async v => { try { await navigator.clipboard.writeText(v); toast('Link copiat.'); } catch { toast('Ține apăsat pe link ca să-l copiezi.'); } },
  photo: v => show(h`<div><img class="big" src="/p/${v}" alt="Poza dorinței">${close}</div>`),
  switch: () => show(h`<div><h2>Grupurile mele</h2>${groups.map(g => h`<button class="btn wide ${g.id === cur ? 'main' : ''}" data-a="go" data-v="${g.id}">${g.name}</button>`)}<button class="btn wide" data-a="another">Alt grup</button>${close}</div>`),
  go(v) { dlg.close(); if (v !== cur) switchTo(v); }, another() { dlg.close(); startMode = 'home'; invite = null; S = null; renderStart(); },
  async reveal(v, el) { el.disabled = true; el.classList.add('open'); try { await Promise.all([new Promise(r => setTimeout(r, 650)), raw('POST', 'reveal', {}, mineNow().token)]).then(([, j]) => { writes++; accept(j, cur); }); $('.tag')?.classList.add('pop'); scrollTo(0, 0); } catch (e) { el.disabled = false; el.classList.remove('open'); throw e; } },
  hide() { if (S.match.hidden) { relock(); scrollTo(0, 0); return; } show(h`<form data-f="hide"><h2>Ascunzi persoana?</h2><p>Numele, lista, bifele, notițele și conversația cu ea se văd doar cu PIN-ul tău. Se ascund din nou când ieși din aplicație sau după 10 minute.</p>${pinField('PIN-ul tău', '')}${err}<button class="btn main">Ascunde</button><button class="btn" type="button" data-a="close">Renunță</button></form>`); },
  preunlock: () => show(h`<form data-f="unlock"><h2>Pune PIN-ul</h2><p class="mute">Ai grijă să nu se uite nimeni pe ecran.</p>${pinField('PIN-ul tău', '')}${err}<button class="btn main">Arată persoana</button><button class="btn" type="button" data-a="close">Renunță</button></form>`),
  async unhide() { await call('POST', 'hide', { on: false }); unlock = null; toast('Persoana se vede din nou fără PIN.'); },
  async tick(v, el) {
    const g = mineNow(), on = el.getAttribute('aria-checked') !== 'true', before = ticking.get(v), job = { g: g.id, on, title: S.match.person.wishes.find(w => w.id === v)?.title ?? S.match.ticks?.[v] ?? '' };
    ticking.set(v, job); writes++; drawTicks(v, dlg.contains(el));
    const last = () => ticking.get(v) === job;
    // Same line tapped again: wait for the earlier answer and send only the latest choice.
    job.sent = (async () => { await before?.sent.catch(() => {}); if (last()) await raw('PUT', 'tick', { id: v, on }, g.token); })();
    try { await job.sent; }
    catch (e) { if (last()) { job.on = !on; if (cur === g.id && S?.match?.ticks) drawTicks(v, dlg.open); } if (e.status === 401) forget(g.id, true); throw e; }
    finally { writes++; if (last()) ticking.delete(v); if (!ticking.size && cur === g.id) refresh(); }
  },
  guess: () => show(h`<div><h2>Cine e Moșul meu?</h2><p class="mute">Cine crezi că îți face cadou? Poți schimba răspunsul până la marea dezvăluire.</p><label>Cred că e<select data-c="guess"><option value="" ${S.guess ? 'disabled' : ''}>Alege pe cineva</option>${S.members.filter(x => x.id !== S.me.id).map(x => h`<option value="${x.id}" ${x.id === S.guess ? 'selected' : ''}>${x.name}</option>`)}</select></label>${close}</div>`),
  details: () => S.me.admin ? act.editgroup() : show(h`<div><h2>${S.group.name}</h2><p>${plan()}</p><p class="mute">Organizatorul le poate modifica.</p>${close}</div>`),
  activity: () => show(h`<div><h2>Activitate</h2><ul class="list">${S.events.map(e => h`<li><span class="grow">${e.text}<br><span class="mute">${when(e.at)}</span></span></li>`)}</ul>${close}</div>`),
  settings: () => { const s = setup().filter(Boolean); show(h`<div><h2>Setări</h2>${s.length ? h`<ul class="list">${s}</ul>` : ''}<button class="btn wide" data-a="profile">Numele, poza și PIN-ul meu</button><button class="btn wide" data-a="logout">Deconectează acest telefon</button><p class="err" role="alert"></p>${S.me.admin && S.group.status === 'drawn' ? h`<button class="btn danger wide" data-a="precancel">Anulează extragerea</button>` : ''}<button class="btn danger wide" data-a="preleave">Ieși din grup</button>${S.me.admin ? h`<button class="btn danger wide" data-a="predelete">Șterge grupul</button>` : ''}${close}</div>`); },
  giftnote: () => show(h`<form data-f="gift"><h2>Notițele mele</h2><p class="mute">Doar tu le vezi.</p><label>Notițe<textarea name="note" maxlength="500">${S.match.gift.note}</textarea></label><label>Cât ai cheltuit (${S.group.currency})<input name="spent" inputmode="numeric" pattern="[0-9]*" value="${S.match.gift.spent}"></label>${err}<button class="btn main">Salvează</button><button class="btn" type="button" data-a="close">Renunță</button></form>`),
  addwish: () => wishForm(), editwish: v => wishForm(S.me.wishes.find(w => w.id === v)), async delwish(v) { await call('DELETE', 'wish/' + v); done('Dorința a fost ștearsă.'); },
  async seelist(v) {
    const { person: p } = await raw('GET', 'list/' + v, null, mineNow().token);
    show(h`<div><div class="pic"><span id="pv">${face(p)}</span><h2 class="grow">Lista: ${p.name}</h2></div>${S.group.status === 'drawn' && S.match?.person?.id === v ? h`<p class="mute">Bifează ce ai cumpărat. Doar tu vezi bifele.</p>${checklist()}` : p.wishes.length ? plain(p.wishes) : h`<p class="mute">Nicio dorință încă.</p>`}${about(p)}${S.me.admin ? h`<button class="btn wide" data-a="member" data-v="${v}">Opțiuni pentru ${p.name}</button>` : ''}${close}</div>`);
  },
  profile: () => show(h`<div><form data-f="profile"><h2>Profilul meu</h2><div class="pic"><span id="pv">${face(S.me)}</span><label class="grow">Poza de profil<input type="file" name="photo" accept="image/*" data-c="pic"><small>O vede tot grupul, în locul figurii.</small></label></div>${S.me.photo ? h`<label class="chk"><input type="checkbox" name="removePhoto">Scoate poza actuală</label>` : ''}<label>Numele tău<input name="name" maxlength="30" required autocomplete="given-name" value="${S.me.name}"><small>Cu numele acesta intri și de pe alt telefon. Grupul vede în Activitate că l-ai schimbat.</small></label>${avatars(S.me.avatar)}<label>Mărimi<input name="sizes" maxlength="200" value="${S.me.sizes}" placeholder="Tricou M, pantofi 41"></label><label>Te rog, fără<textarea name="dislikes" maxlength="500" placeholder="Alergii, lucruri pe care le ai deja">${S.me.dislikes}</textarea></label>${err}<button class="btn main">Salvează</button></form><form data-f="pin">${S.match?.hidden ? h`<label>PIN-ul actual<input name="old" inputmode="numeric" pattern="[0-9]{4,6}" maxlength="6" required autocomplete="off"></label>` : ''}${pinField('Schimbă PIN-ul', '')}${err}<button class="btn">Schimbă PIN-ul</button></form>${close}</div>`),
  async predraw() { const c = await call('POST', 'admin/check'); if (!c.ok) return ask0('Nu se poate încă', c.text); const no = S.members.filter(m => !m.wishes).length; ask('Facem extragerea?', `${c.text} Participă ${many(S.members.length, 'persoană', 'persoane')}.${no ? ` ${many(no, 'persoană nu are', 'persoane nu au')} încă listă, dar o pot completa și după.` : ''}`, 'draw', 'Fă extragerea'); },
  async draw() { await call('POST', 'admin/draw'); tab = 'acasa'; done('Gata! Fiecare își poate deschide cadoul.'); render(); scrollTo(0, 0); },
  async include() { await call('POST', 'admin/include'); toast('Persoanele noi au intrat în extragere.'); },
  precancel: () => ask('Anulezi extragerea?', 'Se șterg toate perechile, mesajele anonime, bănuielile și notițele despre cadouri. Listele de dorințe rămân.', 'cancel', 'Anulează extragerea'), async cancel() { await call('POST', 'admin/cancel'); done('Extragerea a fost anulată.'); },
  prefinale: () => ask('Dezvăluim toți Moșii?', 'Toată lumea va vedea cine pe cine a avut. Nu se poate anula.', 'finale', 'Dezvăluie'), async finale() { await call('POST', 'admin/finale'); done(); scrollTo(0, 0); },
  newround: () => show(h`<form data-f="newround"><h2>Rundă nouă</h2><p class="mute">Mesajele și perechile acestei runde se șterg de pe ecran. Păstrăm perechile doar ca să le evităm.</p><label>Data schimbului de cadouri<input type="date" name="date" min="${todayStr()}" required></label>${err}<button class="btn main">Începe</button><button class="btn" type="button" data-a="close">Renunță</button></form>`),
  addex: () => { const o = S.members.map(m => h`<option value="${m.id}">${m.name}</option>`); show(h`<form data-f="exclusion"><h2>Nu se pot extrage între ei</h2><label>Persoana<select name="a" required><option value="">Alege</option>${o}</select></label><label>și<select name="b" required><option value="">Alege</option>${o}</select></label>${err}<button class="btn main">Adaugă</button><button class="btn" type="button" data-a="close">Renunță</button></form>`); },
  unex: v => { const [a, b] = v.split('|'); return call('POST', 'admin/exclusion', { a, b, on: false }); },
  editgroup: () => { const g = S.group; show(h`<form data-f="group"><h2>Detaliile grupului</h2><label>Nume<input name="name" maxlength="50" required value="${g.name}"></label><label>Data<input type="date" name="date" required value="${g.date}"></label><div class="two"><label>Buget<input name="budget" inputmode="numeric" pattern="[0-9]*" value="${g.budget}"></label><label>Monedă<select name="currency">${['lei', '€'].map(c => h`<option ${c === g.currency ? 'selected' : ''}>${c}</option>`)}</select></label></div><label>Locul<input name="place" maxlength="100" value="${g.place}"></label><label class="chk"><input type="checkbox" name="avoidLast" ${g.avoidLast ? 'checked' : ''}>Evită perechile de anul trecut</label>${err}<button class="btn main">Salvează</button><button class="btn" type="button" data-a="close">Renunță</button></form>`); },
  member: v => { const m = S.members.find(x => x.id === v); show(h`<div><h2>${m.name}</h2><p class="err" role="alert"></p><button class="btn wide" data-a="resetpin" data-v="${v}">A uitat PIN-ul</button>${m.admin ? '' : h`<button class="btn wide" data-a="promote" data-v="${v}">Fă organizator</button>`}<button class="btn danger wide" data-a="preremove" data-v="${v}">Scoate din grup</button>${close}</div>`); },
  async resetpin(v) { const m = S.members.find(x => x.id === v), j = await call('POST', 'admin/reset', { id: v }); show(h`<div><h2>Cod pentru ${m.name}</h2><p class="code">${j.reset}</p><p>Trimite-i codul în privat. E valabil 24 de ore. Cine îl folosește intră în contul ${m.name}, de aceea tot grupul vede în Activitate că a fost creat.</p>${close}</div>`); refresh(); },
  async promote(v) { await call('POST', 'admin/promote', { id: v }); done('Este acum organizator.'); },
  preremove: v => { const m = S.members.find(x => x.id === v); show(h`<div><h2>Scoți pe ${m.name} din grup?</h2><p>Lista și mesajele se șterg.${S.group.status === 'drawn' && !m.waiting ? ' Schimbăm cât mai puține perechi și anunțăm persoanele afectate.' : ''}</p><p class="err" role="alert"></p><button class="btn main wide" data-a="remove" data-v="${v}">Scoate</button><button class="btn wide" data-a="close">Renunță</button></div>`); },
  async remove(v) { await call('POST', 'admin/remove', { id: v }); done('Persoana a fost scoasă.'); },
  preleave: () => ask('Ieși din grup?', 'Lista ta se șterge, iar altcineva va face cadoul în locul tău.', 'leave', 'Ieși din grup'), async leave() { const id = cur; await call('POST', 'leave'); forget(id); toast('Ai ieșit din grup.'); },
  predelete: () => show(h`<form data-f="delete"><h2>Ștergi grupul?</h2><p>Se șterge tot, pentru toată lumea, definitiv. Scrie numele grupului: <b>${S.group.name}</b></p><label>Numele grupului<input name="confirm" required autocomplete="off"></label>${err}<button class="btn main">Șterge definitiv</button><button class="btn" type="button" data-a="close">Renunță</button></form>`),
  async logout() { const id = cur; let endpoint; try { endpoint = (await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription())?.endpoint; } catch {} await call('POST', 'logout', { endpoint }); store.del('mosul:push:' + id); forget(id, true); },
  push: async () => { await enablePush(); if (dlg.open) dlg.close(); }, async install() { if (installEvt) { await installEvt.prompt(); installEvt = null; return render(); } show(h`<div><h2>Pune aplicația pe ecran</h2>${iOS ? h`<ol><li>Apasă butonul de partajare din Safari.</li><li>Alege „Adaugă pe ecranul principal”.</li><li>Deschide aplicația și intră cu numele și PIN-ul tău.</li></ol><p class="mute">Pe iPhone, notificările merg doar din aplicația de pe ecran.</p>` : h`<p>Din meniul browserului, alege „Instalează aplicația” sau „Adaugă pe ecranul principal”.</p>`}${close}</div>`); },
};
const ask0 = (t, x) => show(h`<div><h2>${t}</h2><p>${x}</p>${close}</div>`);

const forms = {
  async create(f) { enter2(await raw('POST', 'create', { group: { name: f.gname, date: f.date, budget: f.budget, currency: f.currency, place: f.place }, me: { name: f.name, pin: f.pin, avatar: f.avatar } })); },
  async join(f) { enter2(await raw('POST', 'join', f)); }, async login(f) { enter2(await raw('POST', 'login', f)); }, async 'reset-pin'(f) { enter2(await raw('POST', 'reset-pin', f)); },
  async hide(f) { unlock = null; await call('POST', 'hide', { on: true, pin: f.pin }); done('Persoana e ascunsă.'); scrollTo(0, 0); },
  async unlock(f) { const id = cur, j = await raw('POST', 'unlock', { pin: f.pin }, mineNow().token); if (cur !== id) return; unlock = { id, key: j.key, exp: j.exp }; writes++; accept(await raw('GET', 'state', null, mineNow().token), id); done(); },
  async wish(f, el) { const file = el.photo.files[0], body = { title: f.title, url: f.url, price: f.price, note: f.note, top: !!f.top, removePhoto: !!f.removePhoto, photo: file ? await shrink(file) : undefined }; await call(el.dataset.id ? 'PUT' : 'POST', 'wish' + (el.dataset.id ? '/' + el.dataset.id : ''), body); done('Salvat.'); },
  async profile(f, el) { const old = S.me.name, file = el.photo.files[0]; await call('PUT', 'profile', { ...f, removePhoto: !!f.removePhoto, photo: file ? await shrink(file, true) : undefined }); done(S.me.name === old ? 'Salvat.' : `Acum te numești ${S.me.name}.`); }, async pin(f) { await call('PUT', 'pin', f); done('PIN-ul a fost schimbat.'); },
  async gift(f) { await call('PUT', 'gift', { note: f.note, spent: f.spent }); done('Salvat.'); },
  async exclusion(f) { await call('POST', 'admin/exclusion', { ...f, on: true }); done('Regulă adăugată.'); },
  async group(f) { await call('PUT', 'admin/group', { ...f, avoidLast: !!f.avoidLast }); done('Salvat.'); },
  async newround(f) { await call('POST', 'admin/new-round', f); done('A început o rundă nouă.'); scrollTo(0, 0); },
  async delete(f) { const id = cur; await call('DELETE', 'admin/group', f); forget(id); toast('Grupul a fost șters.'); },
  async message(f, el) { const side = chatSide; await call('POST', 'message', { side, text: f.text }); const i = $('.send input'); if (i && chatSide === side) { i.value = ''; i.focus({ preventScroll: true }); } },
};
const enter2 = j => { enter(j); pushFor(mineNow()); };
async function guard(el, fn) {
  if (el.dataset.busy) return; el.dataset.busy = 1; const b = el.matches('form') ? $('button:not([type=button])', el) : null; if (b) b.disabled = true;
  const e = el.closest('form') && $('.err', el.closest('form')) || (dlg.contains(el) && $('.err', dlg)) || null; if (e) e.textContent = '';
  try { await fn(); } catch (x) { if (!x.message) throw x; e && e.isConnected && (dlg.open || !S) ? e.textContent = x.message : toast(x.message); if (!x.status && !x.net) console.warn(x); }
  finally { delete el.dataset.busy; if (b) b.disabled = false; }
}
document.addEventListener('click', e => { const b = e.target.closest('[data-a]'); if (b) guard(b, () => act[b.dataset.a](b.dataset.v, b)); else if (e.target === dlg) { const r = dlg.getBoundingClientRect(); if (!$('form', dlg) && (e.clientY < r.top || e.clientY > r.bottom || e.clientX < r.left || e.clientX > r.right)) dlg.close(); } });
document.addEventListener('submit', e => { const f = e.target.closest('[data-f]'); e.preventDefault(); if (f) guard(f, () => forms[f.dataset.f](Object.fromEntries([...new FormData(f)].filter(([, v]) => typeof v === 'string')), f)); });
document.addEventListener('change', e => { const c = e.target.dataset.c;
  if (c === 'pic' && e.target.files[0]) { const f = e.target.closest('form'); shrink(e.target.files[0], true).then(u => { const i = new Image(); i.className = 'pf'; i.alt = 'Poza aleasă'; i.src = u; $('#pv', f).replaceChildren(i); $('.err', f).textContent = ''; }, x => { e.target.value = ''; $('.err', f).textContent = x.message; }); }
  if (c === 'lastyear') guard(e.target, async () => { await call('PUT', 'last-year', { id: e.target.value }); toast('Salvat. Doar tu vezi răspunsul.'); }); if (c === 'guess' && e.target.value) guard(e.target, async () => { await call('PUT', 'guess', { id: e.target.value }); done('Bănuiala ta e salvată.'); }); });

/* ---------- start ---------- */
async function openUrl(u) {
  const url = new URL(u), c = (url.searchParams.get('g') || '').toUpperCase().replace(/[^A-Z0-9]/g, ''), known = groups.find(g => g.code === c);
  if (known) { if (known.id !== cur || !S) switchTo(known.id); if (url.hash === '#mesaje') { tab = 'mesaje'; chatSide = null; if (S) render(); } return refresh(); }
  if (c) { try { invite = await raw('GET', 'invite/' + c); S = null; startMode = null; setUrl(c); return renderStart(); } catch (e) { toast(e.message); } }
  if (mineNow()) switchTo(cur); else { cur = null; if (groups[0]) switchTo(groups[0].id); else renderStart(); }
}
fit(); addEventListener('resize', fit); addEventListener('pageshow', fit); addEventListener('focusout', () => setTimeout(fit, 400));
$('#snow').innerHTML = '<i></i>'.repeat(9);
if ('serviceWorker' in navigator) { navigator.serviceWorker.register('/sw.js').catch(() => {}); navigator.serviceWorker.addEventListener('message', e => { if (e.data?.url) openUrl(e.data.url); }); }
navigator.storage?.persist?.().catch?.(() => {});
document.addEventListener('visibilitychange', () => { if (document.hidden) relock(); else if (S) refresh(); });
addEventListener('pagehide', relock);
addEventListener('online', () => S && refresh());
let tick = 0; setInterval(() => { tick++; if (unlock && !unlockedNow()) relock(); if (S && !document.hidden && !dlg.open && (tab === 'mesaje' || tick % 4 === 0)) refresh(); }, 10000);
openUrl(location.href);
