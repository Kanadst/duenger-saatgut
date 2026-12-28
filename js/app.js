import { kvGet, kvSet, photoPut, photoGet, photoDel, photoAll, photoClear } from './db.js';
import { packsFor, DEFAULT_PRODUCTS, DEFAULT_LOCATIONS, DEFAULT_SUPPLIERS, DEFAULT_PURPOSES, SAAT_GRUPPEN, NUTRIENTS } from './defaults.js';

/* ------------------------------------------------------------------ */
/* Grundlagen                                                          */
/* ------------------------------------------------------------------ */

const APP_VERSION = '1.4.1';
let D = null;                 // alle Daten (außer Fotos)
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const today = () => new Date().toLocaleDateString('sv');
const thisYear = () => new Date().getFullYear();
const fmtDate = d => d ? d.split('-').reverse().join('.') : '';
const MONTHS = ['Jän', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
const MONTHS_LONG = ['Jänner', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];

const nf = (n, d = 2) => new Intl.NumberFormat('de-DE', { maximumFractionDigits: d }).format(n || 0);
const eur = n => new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(n || 0);

function parseNum(s) {
  if (s == null) return NaN;
  s = String(s).trim().replace(/\s/g, '').replace(/€/g, '');
  if (!s) return NaN;
  if (s.includes(',') && s.includes('.')) s = s.replace(/\./g, '').replace(',', '.');
  else if (s.includes(',')) s = s.replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  return Number(s);
}

const prod = id => D.products.find(p => p.id === id);
const listName = (list, id) => (D[list].find(x => x.id === id) || {}).name || '';
const unitLabel = p => (p && p.unit === 'E') ? 'Einh.' : 'kg';
function fmtQ(q, p) {
  if (p && p.unit === 'E') return `${nf(q, 2)} Einh.`;
  return `${nf(q, 1)} kg`;
}
const isKg = p => p && p.unit !== 'E';

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, 2600);
}

/* ------------------------------------------------------------------ */
/* Laden / Speichern                                                   */
/* ------------------------------------------------------------------ */

function freshData() {
  const mk = names => names.map(name => ({ id: uid(), name, hidden: false }));
  return {
    version: 1,
    products: DEFAULT_PRODUCTS.map(p => ({ id: uid(), hidden: false, lastPack: null, ...JSON.parse(JSON.stringify(p)) })),
    locations: mk(DEFAULT_LOCATIONS),
    suppliers: mk(DEFAULT_SUPPLIERS),
    purposes: mk(DEFAULT_PURPOSES),
    tx: [],
    meta: { created: Date.now(), lastBackup: null, lastLoc: null, lastProduct: {} },
  };
}

function normalize(d) {
  d.products ||= []; d.locations ||= []; d.suppliers ||= []; d.purposes ||= []; d.tx ||= [];
  d.meta ||= {}; d.meta.lastProduct ||= {};
  for (const p of d.products) { p.nut ||= {}; }
  return d;
}

async function load() {
  D = await kvGet('data');
  if (!D) { D = freshData(); await save(); }
  normalize(D);
}
async function save() { await kvSet('data', D); }

/* ------------------------------------------------------------------ */
/* Berechnungen                                                        */
/* ------------------------------------------------------------------ */

// Gleicher Tag: Inventur zählt immer zuletzt (= Stand am Ende des Tages)
const invRank = t => (t.type === 'inventur' ? 1 : 0);
const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (invRank(a) - invRank(b)) || ((a.created || 0) - (b.created || 0)));

// Bestand chronologisch berechnen. Eine Inventur setzt den Bestand am Lagerort auf den gezählten Wert.
function compute(until) {
  const stock = {}; const invDelta = {};
  // packs[produkt][lager][gebinde] = kg  (Gebinde-Schlüssel "Label|Größe", lose Ware = "lose")
  const packs = {};
  const add = (p, l, q) => { (stock[p] ||= {}); stock[p][l] = (stock[p][l] || 0) + q; };
  const pb = (p, l) => { ((packs[p] ||= {})[l] ||= {}); return packs[p][l]; };
  const keyOf = t => (t.packSize ? `${t.packLabel}|${t.packSize}` : 'lose');
  const take = (b, kg, pref) => {   // kg aus den Gebinden nehmen: zuerst das gewählte, dann lose, dann das größte
    const removed = {};
    const order = [pref, 'lose', ...Object.keys(b).sort((x, y) => b[y] - b[x])].filter((k, i, a) => k && a.indexOf(k) === i);
    let rest = kg;
    for (const k of order) {
      if (rest <= 1e-9) break;
      const have = b[k] || 0; if (have <= 0) continue;
      const n = Math.min(have, rest); b[k] = have - n; removed[k] = (removed[k] || 0) + n; rest -= n;
    }
    if (rest > 1e-9) { b.lose = (b.lose || 0) - rest; removed.lose = (removed.lose || 0) + rest; }
    return removed;
  };
  const list = D.tx.filter(t => t.type !== 'historie').sort(byDate);
  for (const t of list) {
    if (until && (t.id === until.excludeId)) continue;
    if (until && byDate(t, until) >= 0) continue;
    const p = t.productId;
    switch (t.type) {
      case 'kauf': add(p, t.loc, t.qty); { const b = pb(p, t.loc), k = keyOf(t); b[k] = (b[k] || 0) + t.qty; } break;
      case 'entnahme': add(p, t.loc, -t.qty); take(pb(p, t.loc), t.qty, t.packSize ? keyOf(t) : null); break;
      case 'umlagern': {
        add(p, t.loc, -t.qty); add(p, t.toLoc, t.qty);
        const moved = take(pb(p, t.loc), t.qty, t.packSize ? keyOf(t) : null), b2 = pb(p, t.toLoc);
        for (const [k, v] of Object.entries(moved)) b2[k] = (b2[k] || 0) + v;
        break;
      }
      case 'inventur': {
        const before = (stock[p] || {})[t.loc] || 0;
        invDelta[t.id] = t.qty - before;
        add(p, t.loc, t.qty - before);
        const b = pb(p, t.loc);
        if (t.packSize) { for (const k of Object.keys(b)) delete b[k]; b[keyOf(t)] = t.qty; }
        else {
          const pos = Object.entries(b).filter(([, v]) => v > 0), sum = pos.reduce((a, [, v]) => a + v, 0);
          for (const k of Object.keys(b)) delete b[k];
          if (sum > 0) for (const [k, v] of pos) b[k] = v * t.qty / sum; else b.lose = t.qty;
        }
        break;
      }
    }
  }
  return { stock, invDelta, packs };
}
const totalOf = m => Object.values(m || {}).reduce((a, b) => a + b, 0);
const round = (x, d = 3) => Math.round(x * 10 ** d) / 10 ** d;

const yearOf = t => t.type === 'historie' ? Number(t.year) : Number(t.date.slice(0, 4));
const isBuy = t => t.type === 'kauf' || (t.type === 'historie' && t.hist === 'kauf');
const isUse = t => t.type === 'entnahme' || (t.type === 'historie' && t.hist === 'verbrauch');

function nutrientsOf(p, qty) {
  const o = {};
  for (const [k] of NUTRIENTS) o[k] = (p && p.cat === 'duenger' && isKg(p)) ? qty * (Number(p.nut[k]) || 0) / 100 : 0;
  return o;
}

function allYears() {
  const ys = new Set([thisYear()]);
  for (const t of D.tx) ys.add(yearOf(t));
  return [...ys].filter(Boolean).sort((a, b) => a - b);
}

function yearData(year) {
  const { invDelta } = compute();
  const P = {}; const purposes = {}; const months = Array.from({ length: 12 }, () => ({}));
  const r = id => (P[id] ||= { buy: 0, cost: 0, costQty: 0, use: 0, corr: 0 });
  for (const t of D.tx) {
    if (yearOf(t) !== year) continue;
    if (isBuy(t)) {
      const x = r(t.productId); x.buy += t.qty;
      if (t.price) { x.cost += t.price; x.costQty += t.qty; }
    } else if (isUse(t)) {
      const x = r(t.productId); x.use += t.qty;
      const pu = t.purpose ? listName('purposes', t.purpose) : 'ohne Angabe';
      (purposes[pu] ||= {}); purposes[pu][t.productId] = (purposes[pu][t.productId] || 0) + t.qty;
      if (t.type === 'entnahme') { const m = Number(t.date.slice(5, 7)) - 1; months[m][t.productId] = (months[m][t.productId] || 0) + t.qty; }
    } else if (t.type === 'inventur') {
      r(t.productId).corr += invDelta[t.id] || 0;
    }
  }
  return { P, purposes, months };
}

/* ------------------------------------------------------------------ */
/* Router                                                              */
/* ------------------------------------------------------------------ */

const TABS = { bestand: 'Bestand', buchen: 'Buchen', verlauf: 'Verlauf', auswertung: 'Auswertung', mehr: 'Mehr' };
const routes = [
  [/^bestand$/, viewBestand, 'bestand'],
  [/^produkt\/([^/]+)$/, viewProdukt, 'bestand'],
  [/^buchen$/, viewBuchen, 'buchen'],
  [/^form\/(kauf|entnahme|umlagern|inventur|historie)(?:\/([^/]+))?$/, viewForm, 'buchen'],
  [/^verlauf$/, viewVerlauf, 'verlauf'],
  [/^auswertung$/, viewAuswertung, 'auswertung'],
  [/^mehr$/, viewMehr, 'mehr'],
  [/^einstellungen\/produkte$/, viewProdukte, 'mehr'],
  [/^einstellungen\/produkt\/([^/]+)$/, viewProduktEdit, 'mehr'],
  [/^einstellungen\/(locations|suppliers|purposes)$/, viewListEdit, 'mehr'],
  [/^sicherung$/, viewSicherung, 'mehr'],
  [/^info$/, viewInfo, 'mehr'],
  [/^bericht$/, viewBericht, 'auswertung'],
];

const navStack = [];
let leaveHook = null;   // Aufräumen, wenn ein Formular ohne Speichern verlassen wird
let currentTab = 'bestand';

function parseHash() {
  const h = location.hash.replace(/^#\/?/, '');
  const [path, qs] = h.split('?');
  const q = Object.fromEntries(new URLSearchParams(qs || ''));
  return { path: path || 'bestand', q };
}

async function render() {
  if (leaveHook) { const h = leaveHook; leaveHook = null; await h(); }
  const h = location.hash;
  if (navStack.length > 1 && navStack[navStack.length - 2] === h) navStack.pop();
  else if (navStack[navStack.length - 1] !== h) navStack.push(h);
  const { path, q } = parseHash();
  let found = false;
  for (const [re, fn, tab] of routes) {
    const m = path.match(re);
    if (m) {
      currentTab = tab;
      $$('#tabs a').forEach(a => a.classList.toggle('active', a.dataset.tab === tab));
      const isRoot = Object.prototype.hasOwnProperty.call(TABS, path);
      $('#backBtn').hidden = isRoot;
      if (isRoot) setTitle(path === 'bestand' ? 'Dünger & Saatgut' : TABS[path]);
      window.scrollTo(0, 0);
      await fn(m, q);
      found = true;
      break;
    }
  }
  if (!found) location.replace('#/bestand');
}
function setTitle(t) { $('#title').textContent = t; document.title = t === 'Dünger & Saatgut' ? t : `${t} – Dünger & Saatgut`; }
function back() {
  if (navStack.length > 1) history.back();
  else location.hash = '#/' + currentTab;
}
const V = html => { $('#view').innerHTML = html; };

/* ------------------------------------------------------------------ */
/* Bestand                                                             */
/* ------------------------------------------------------------------ */

const ui = { cat: 'alle', loc: 'alle', vYear: 'alle', vType: 'alle', vProd: 'alle', aYear: thisYear(), aMonth: 'duenger', aCmp: 'duenger' };

// Zeigt, in welchen Gebinden der Bestand liegt, z. B. „13 × Big Bag 600 kg“ oder „2 × Sack 25 kg + 15 kg offen“
function packText(p, buckets) {
  const sum = {};
  for (const b of buckets) for (const [k, v] of Object.entries(b || {})) sum[k] = (sum[k] || 0) + v;
  const parts = []; let loose = 0;
  for (const [k, v] of Object.entries(sum)) {
    if (round(v) <= 0) continue;
    if (k === 'lose') { loose += v; continue; }
    const [l, sz] = k.split('|'); const s = Number(sz);
    const n = v / s, full = Math.floor(n + 1e-9), part = round(v - full * s);
    if (full > 0) parts.push({ s, t: `${nf(full, 0)} × ${l}` });
    if (part > 0) parts.push({ s: s - 0.1, t: `1 × ${l} angebrochen (${fmtQ(part, p)})` });
  }
  parts.sort((a, b) => b.s - a.s);
  const out = parts.map(x => x.t);
  if (round(loose) > 0 && out.length) out.push(`${fmtQ(loose, p)} offen / lose`);
  if (p.unit === 'E') { const tot = Object.values(sum).reduce((a, v) => a + Math.max(0, v), 0); if (tot > 0) out.push(`${nf(tot * 50000, 0)} Körner`); }
  return out.join(' + ');
}

function viewBestand() {
  const { stock, packs } = compute();
  const locs = D.locations.filter(l => !l.hidden);
  const prods = D.products.filter(p => (ui.cat === 'alle' || p.cat === ui.cat));
  const rows = [];
  for (const p of prods) {
    const m = stock[p.id] || {};
    const q = ui.loc === 'alle' ? totalOf(m) : (m[ui.loc] || 0);
    const qr = round(q);
    if (p.hidden && qr === 0) continue;
    rows.push({ p, q: qr, m, pk: ui.loc === 'alle' ? Object.values(packs[p.id] || {}) : [(packs[p.id] || {})[ui.loc]] });
  }
  rows.sort((a, b) => (b.q !== 0) - (a.q !== 0) || (a.p.cat === b.p.cat ? 0 : a.p.cat === 'duenger' ? -1 : 1) || a.p.name.localeCompare(b.p.name, 'de'));

  const backupDays = D.meta.lastBackup ? Math.floor((Date.now() - D.meta.lastBackup) / 864e5) : null;
  const needBackup = D.tx.length > 0 && (backupDays === null || backupDays >= 30);

  let html = '';
  html += `<div class="quick">
    <a class="btn primary" href="#/form/kauf">🛒 Einkauf</a>
    <a class="btn primary" href="#/form/entnahme">📤 Entnahme</a>
  </div>`;
  if (D.tx.length === 0) {
    html += `<div class="card info"><b>Willkommen!</b><br>Trag zuerst ein, was jetzt im Lager liegt: <b>Buchen → Inventur</b> pro Produkt. Danach buchst du nur noch Einkäufe und Entnahmen.<br><br><a class="btn block" href="#/form/inventur">🧮 Bestand jetzt erfassen</a></div>`;
  } else if (needBackup) {
    html += `<a class="card info" style="display:block;text-decoration:none" href="#/sicherung">💾 ${backupDays === null ? 'Noch keine Datensicherung gemacht.' : `Letzte Datensicherung vor ${backupDays} Tagen.`} <b>Jetzt sichern ›</b></a>`;
  }
  html += `<div class="seg" id="catSeg">
    <button data-v="alle" class="${ui.cat === 'alle' ? 'on' : ''}">Alle</button>
    <button data-v="duenger" class="${ui.cat === 'duenger' ? 'on' : ''}">Dünger</button>
    <button data-v="saatgut" class="${ui.cat === 'saatgut' ? 'on' : ''}">Saatgut</button>
  </div>`;
  if (locs.length > 1) {
    html += `<label class="f"><select id="locSel"><option value="alle">Alle Lagerorte</option>${locs.map(l => `<option value="${l.id}" ${ui.loc === l.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></label>`;
  }
  const withStock = rows.filter(r => r.q !== 0);
  const without = rows.filter(r => r.q === 0);
  const card = r => {
    const p = r.p;
    const locLine = (ui.loc === 'alle' && locs.length > 1)
      ? Object.entries(r.m).filter(([, v]) => round(v) !== 0).map(([l, v]) => `${esc(listName('locations', l))}: ${fmtQ(v, p)}`).join(' · ') : '';
    const big = isKg(p) && Math.abs(r.q) >= 1000 ? `<small>${nf(r.q / 1000, 2)} t</small>` : '';
    return `<a class="card stock ${r.q === 0 ? 'zero' : ''}" href="#/produkt/${p.id}">
      <div><div class="name">${esc(p.name)} ${p.cat === 'saatgut' ? '<span class="badge seed">Saatgut</span>' : ''}</div>
        ${r.q > 0 && packText(p, r.pk) ? `<div class="locs">${esc(packText(p, r.pk))}</div>` : ''}
        ${locLine ? `<div class="locs">${locLine}</div>` : ''}
        ${r.q < 0 ? `<div class="locs" style="color:var(--danger)">Minus-Bestand – bitte Inventur machen</div>` : ''}</div>
      <div class="qty">${fmtQ(r.q, p)}${big}</div></a>`;
  };
  if (withStock.length) html += `<h2>Auf Lager</h2>` + withStock.map(card).join('');
  else if (D.tx.length) html += `<div class="empty"><span class="ti">📦</span>Nichts auf Lager.</div>`;
  if (without.length) {
    html += `<details class="more"><summary>Ohne Bestand (${without.length})</summary>${without.map(card).join('')}</details>`;
  }
  V(html);
  $$('#catSeg button').forEach(b => b.onclick = () => { ui.cat = b.dataset.v; viewBestand(); });
  const ls = $('#locSel'); if (ls) ls.onchange = () => { ui.loc = ls.value; viewBestand(); };
}

function viewProdukt(m) {
  const p = prod(m[1]);
  if (!p) return V(`<div class="empty">Produkt nicht gefunden.</div>`);
  setTitle(p.name);
  const { stock, invDelta, packs } = compute();
  const sm = stock[p.id] || {};
  const tot = round(totalOf(sm));
  const yd = yearData(thisYear()).P[p.id] || { buy: 0, use: 0 };
  const txs = D.tx.filter(t => t.productId === p.id).sort(byDate).reverse().slice(0, 15);
  const nut = p.cat === 'duenger' ? NUTRIENTS.filter(([k]) => Number(p.nut[k])).map(([k, l]) => `${nf(p.nut[k], 1)} % ${l}`).join(' · ') : (SAAT_GRUPPEN[p.group] || '');
  V(`
    <div class="card">
      <div class="muted small">${esc(nut)}</div>
      <div style="font-size:2rem;font-weight:700;margin:6px 0">${fmtQ(tot, p)}</div>
      ${isKg(p) && tot >= 1000 ? `<div class="muted">${nf(tot / 1000, 2)} t</div>` : ''}
      <div class="muted small">${esc(packText(p, Object.values(packs[p.id] || {})))}</div>
      ${Object.keys(sm).length > 1 ? `<div class="spacer"></div>${Object.entries(sm).filter(([, v]) => round(v) !== 0).map(([l, v]) => `<div class="row small"><span>${esc(listName('locations', l))}</span><b style="text-align:right">${fmtQ(v, p)}</b></div>`).join('')}` : ''}
    </div>
    <div class="quick">
      <a class="btn primary" href="#/form/kauf?p=${p.id}">🛒 Einkauf</a>
      <a class="btn primary" href="#/form/entnahme?p=${p.id}">📤 Entnahme</a>
      <a class="btn" href="#/form/umlagern?p=${p.id}">🔁 Umlagern</a>
      <a class="btn" href="#/form/inventur?p=${p.id}">🧮 Inventur</a>
    </div>
    <div class="kpis">
      <div class="kpi"><div class="v">${fmtQ(yd.buy, p)}</div><div class="l">gekauft ${thisYear()}</div></div>
      <div class="kpi"><div class="v">${fmtQ(yd.use, p)}</div><div class="l">verbraucht ${thisYear()}</div></div>
    </div>
    <h2>Letzte Buchungen</h2>
    <div class="card">${txs.length ? txs.map(t => txRow(t, invDelta)).join('') : '<div class="muted">Noch keine Buchungen.</div>'}</div>
    <a class="btn block" href="#/einstellungen/produkt/${p.id}">✏️ Produkt bearbeiten</a>
  `);
}

/* ------------------------------------------------------------------ */
/* Buchen                                                              */
/* ------------------------------------------------------------------ */

const TYPE_INFO = {
  kauf: { icon: '🛒', name: 'Einkauf', sub: 'Zukauf mit Preis & Rechnungsfoto' },
  entnahme: { icon: '📤', name: 'Entnahme', sub: 'Verbrauch aus dem Lager' },
  umlagern: { icon: '🔁', name: 'Umlagern', sub: 'Von einem Lager ins andere' },
  inventur: { icon: '🧮', name: 'Inventur', sub: 'Bestand zählen & korrigieren' },
  historie: { icon: '🗂️', name: 'Vorjahr nachtragen', sub: 'Alte Zahlen für den Vergleich' },
};

function viewBuchen() {
  V(`<div class="tiles">
    ${['kauf', 'entnahme', 'umlagern', 'inventur'].map(k => `<a class="tile" href="#/form/${k}"><span class="ti">${TYPE_INFO[k].icon}</span><b>${TYPE_INFO[k].name}</b><span class="sub">${TYPE_INFO[k].sub}</span></a>`).join('')}
    <a class="tile wide" href="#/form/historie"><span class="ti">${TYPE_INFO.historie.icon}</span><b>${TYPE_INFO.historie.name}</b><span class="sub">${TYPE_INFO.historie.sub} – ändert den Lagerbestand nicht</span></a>
  </div>`);
}

/* --- Auswahlfelder mit „Neu anlegen“ --- */
function selectWithNew(id, list, selected, { allowNone = false, noneLabel = '— keine Angabe —', newLabel = '➕ Neu anlegen …' } = {}) {
  const items = D[list].filter(x => !x.hidden || x.id === selected);
  return `<select id="${id}">
    ${allowNone ? `<option value="">${noneLabel}</option>` : ''}
    ${items.map(x => `<option value="${x.id}" ${x.id === selected ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}
    <option value="__new">${newLabel}</option>
  </select>
  <input id="${id}New" placeholder="Name eingeben" hidden style="margin-top:8px">`;
}
function bindNew(id) {
  const s = $('#' + id), n = $('#' + id + 'New');
  if (!s) return;
  const upd = () => { n.hidden = s.value !== '__new'; if (!n.hidden) n.focus(); };
  s.addEventListener('change', upd);
}
function readSelectWithNew(id, list) {
  const s = $('#' + id);
  if (!s) return null;
  if (s.value !== '__new') return s.value || null;
  const name = $('#' + id + 'New').value.trim();
  if (!name) return undefined;
  const ex = D[list].find(x => x.name.toLowerCase() === name.toLowerCase());
  if (ex) { ex.hidden = false; return ex.id; }
  const it = { id: uid(), name, hidden: false };
  D[list].push(it);
  return it.id;
}

function productSelect(selected) {
  const vis = p => !p.hidden || p.id === selected;
  const grp = (cat, label) => {
    const ps = D.products.filter(p => p.cat === cat && vis(p)).sort((a, b) => a.name.localeCompare(b.name, 'de'));
    return `<optgroup label="${label}">${ps.map(p => `<option value="${p.id}" ${p.id === selected ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</optgroup>`;
  };
  return `<select id="fProd"><option value="">— Produkt wählen —</option>${grp('duenger', 'Mineraldünger')}${grp('saatgut', 'Saatgut')}<option value="__new">➕ Neues Produkt anlegen …</option></select>
  <div id="newProd" class="card" hidden style="margin-top:8px;background:#f8f9f6">
    <label class="f"><span>Name</span><input id="npName" placeholder="z. B. NP 20/20"></label>
    <label class="f"><span>Art</span><select id="npCat"><option value="duenger">Mineraldünger</option><option value="saatgut">Saatgut</option></select></label>
    <label class="f" id="npGroupL" hidden><span>Saatgut-Gruppe</span><select id="npGroup">${Object.entries(SAAT_GRUPPEN).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></label>
    <div id="npNut"><div class="small muted" style="margin-bottom:6px">Nährstoffe in % (optional, später änderbar)</div>
      <div class="row">${NUTRIENTS.slice(0, 3).map(([k, l]) => `<label class="f"><span>${l}</span><input id="np_${k}" inputmode="decimal"></label>`).join('')}</div>
      <div class="row">${NUTRIENTS.slice(3).map(([k, l]) => `<label class="f"><span>${l}</span><input id="np_${k}" inputmode="decimal"></label>`).join('')}</div></div>
  </div>`;
}

function readNewProduct() {
  const name = $('#npName').value.trim();
  if (!name) return null;
  const cat = $('#npCat').value;
  const group = cat === 'saatgut' ? $('#npGroup').value : undefined;
  const nut = {};
  if (cat === 'duenger') for (const [k] of NUTRIENTS) nut[k] = parseNum($('#np_' + k).value) || 0;
  const p = { id: uid(), cat, name, group, unit: group === 'mais' ? 'E' : 'kg', nut, hidden: false, lastPack: null };
  return p;
}

/* --- Mengen-Eingabe (Gebinde / eigene Größe / direkt) --- */
function qtyWidget(root, { label = 'Menge', init = null, directFirst = false, onChange = () => { } } = {}) {
  let p = null; let packs = [];
  let st = { sel: null, count: '', size: '', direct: '', dunit: 'kg' };
  let initUsed = false;

  function pickInitial() {
    if (init && !initUsed) {
      initUsed = true;
      if (init.packSize) {
        const i = packs.findIndex(k => k.s === init.packSize && k.l === init.packLabel);
        if (i >= 0) return { sel: String(i), count: nf(init.packCount, 3), size: '', direct: '', dunit: 'kg' };
        return { sel: 'custom', count: nf(init.packCount, 3), size: nf(init.packSize, 3), direct: '', dunit: 'kg' };
      }
      return { sel: 'direct', count: '', size: '', direct: nf(init.qty, 3), dunit: 'kg' };
    }
    if (directFirst) return { sel: 'direct', count: '', size: '', direct: '', dunit: 'kg' };
    const lp = p && p.lastPack;
    if (lp) {
      const i = packs.findIndex(k => k.s === lp.s && k.l === lp.l);
      if (i >= 0) return { sel: String(i), count: '1', size: '', direct: '', dunit: 'kg' };
      return { sel: 'custom', count: '1', size: nf(lp.s, 3), direct: '', dunit: 'kg' };
    }
    if (p && p.unit === 'E') return { sel: '0', count: '', size: '', direct: '', dunit: 'kg' };
    return { sel: packs.length ? 'none' : 'direct', count: '1', size: '', direct: '', dunit: 'kg' };
  }

  function setProduct(np) {
    p = np; packs = packsFor(p);
    st = pickInitial();
    draw();
  }

  function draw() {
    if (!p) { root.innerHTML = `<label class="f"><span>${label}</span><input disabled placeholder="Zuerst Produkt wählen"></label>`; return; }
    const kg = isKg(p);
    const directLabel = p.cat === 'duenger' ? 'Lose / Menge direkt eingeben' : 'Menge direkt eingeben';
    root.innerHTML = `
      <label class="f"><span>${label}: Gebinde</span><select id="qSel">
        ${st.sel === 'none' ? '<option value="none" selected>— Gebinde wählen —</option>' : ''}
        ${packs.map((k, i) => `<option value="${i}" ${st.sel === String(i) ? 'selected' : ''}>${esc(k.l)}</option>`).join('')}
        <option value="custom" ${st.sel === 'custom' ? 'selected' : ''}>Eigene Gebindegröße …</option>
        <option value="direct" ${st.sel === 'direct' ? 'selected' : ''}>${directLabel}</option>
      </select></label>
      ${st.sel === 'custom' ? `<label class="f"><span>Größe eines Gebindes (${kg ? 'kg' : 'Einheiten'})</span><input id="qSize" inputmode="decimal" value="${esc(st.size)}" placeholder="${kg ? 'z. B. 800' : 'z. B. 1,6'}"></label>` : ''}
      ${st.sel === 'direct' ? `<div class="row"><label class="f" style="flex:2"><span>Menge</span><input id="qDirect" inputmode="decimal" value="${esc(st.direct)}"></label>
          ${kg ? `<label class="f"><span>Einheit</span><select id="qUnit"><option value="kg" ${st.dunit === 'kg' ? 'selected' : ''}>kg</option><option value="t" ${st.dunit === 't' ? 'selected' : ''}>t</option></select></label>` : '<label class="f"><span>&nbsp;</span><input disabled value="Einheiten"></label>'}</div>`
        : (st.sel !== 'none' ? `<label class="f"><span>Anzahl Gebinde</span><input id="qCount" inputmode="decimal" value="${esc(st.count)}" placeholder="z. B. 2 oder 0,5"></label>` : '')}
      <div class="calc" id="qCalc" ${get() ? '' : 'hidden'}></div>`;
    $('#qSel', root).onchange = e => { st.sel = e.target.value; if (st.sel !== 'direct' && !st.count) st.count = '1'; draw(); onChange(); const f = $('#qCount', root) || $('#qDirect', root) || $('#qSize', root); if (f) f.focus(); };
    for (const [idn, key] of [['#qSize', 'size'], ['#qDirect', 'direct'], ['#qCount', 'count'], ['#qUnit', 'dunit']]) {
      const el = $(idn, root);
      if (el) el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', () => { st[key] = el.value; upd(); onChange(); });
    }
    upd();
  }

  function upd() {
    const c = $('#qCalc', root); if (!c) return;
    const v = get();
    c.hidden = !v;
    if (v) c.textContent = `= ${fmtQ(v.qty, p)}` + (isKg(p) && v.qty >= 1000 ? ` (${nf(v.qty / 1000, 3)} t)` : '') + (p.unit === 'E' ? ` (${nf(v.qty * 50000, 0)} Körner)` : '');
  }

  function get() {
    if (!p) return null;
    if (st.sel === 'none') return null;
    if (st.sel === 'direct') {
      let q = parseNum(st.direct); if (!(q >= 0)) return null;
      if (isKg(p) && st.dunit === 't') q *= 1000;
      return { qty: round(q), packLabel: p.cat === 'duenger' ? 'lose / direkt' : 'direkt', packSize: null, packCount: null };
    }
    const count = parseNum(st.count); if (!(count >= 0)) return null;
    if (st.sel === 'custom') {
      const s = parseNum(st.size); if (!(s > 0)) return null;
      const l = isKg(p) ? (s >= 300 ? `Big Bag ${nf(s, 1)} kg` : `Sack ${nf(s, 1)} kg`) : `Gebinde ${nf(s, 3)} Einh.`;
      return { qty: round(count * s), packLabel: l, packSize: s, packCount: count };
    }
    const k = packs[Number(st.sel)]; if (!k) return null;
    return { qty: round(count * k.s), packLabel: k.l, packSize: k.s, packCount: count };
  }

  return { setProduct, get, product: () => p };
}

/* --- Fotos (Rechnungen) --- */
const urlCache = new Map();
async function thumbUrl(id) {
  if (urlCache.has(id)) return urlCache.get(id);
  const ph = await photoGet(id); if (!ph) return '';
  const u = URL.createObjectURL(ph.thumb || ph.blob); urlCache.set(id, u); return u;
}

async function loadImage(file) {
  try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) { /* Fallback */ }
  return await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); });
}
async function scaleTo(img, max, q) {
  const w = img.width, h = img.height, sc = Math.min(1, max / Math.max(w, h));
  const c = document.createElement('canvas'); c.width = Math.round(w * sc); c.height = Math.round(h * sc);
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(img, 0, 0, c.width, c.height);
  return await new Promise(r => c.toBlob(r, 'image/jpeg', q));
}
async function storePhoto(file) {
  const img = await loadImage(file);
  const blob = await scaleTo(img, 2000, 0.75);
  const thumb = await scaleTo(img, 300, 0.7);
  const ph = { id: uid(), blob, thumb, created: Date.now() };
  await photoPut(ph);
  return ph.id;
}

async function openViewer(id) {
  const ph = await photoGet(id); if (!ph) return;
  const url = URL.createObjectURL(ph.blob);
  const v = $('#viewer'); $('#viewerImg').src = url; v.hidden = false;
  $('#viewerClose').onclick = () => { v.hidden = true; URL.revokeObjectURL(url); };
  const sh = $('#viewerShare');
  const file = new File([ph.blob], `rechnung-${id}.jpg`, { type: 'image/jpeg' });
  sh.hidden = !(navigator.canShare && navigator.canShare({ files: [file] }));
  sh.onclick = () => navigator.share({ files: [file], title: 'Rechnung' }).catch(() => { });
}

function photoSection(label = 'Rechnung / Lieferschein (Foto)') {
  return `<label class="f"><span>${label}</span></label>
    <div class="photo-btns">
      <label class="btn primary" for="camIn"><span class="big">📷</span> Foto machen</label>
      <label class="btn" for="galIn"><span class="big">🖼️</span> Aus Galerie</label>
    </div>
    <input type="file" id="camIn" accept="image/*" capture="environment">
    <input type="file" id="galIn" accept="image/*" multiple>
    <div class="thumbs" id="thumbs"></div>`;
}

function bindPhotos(photos) {
  async function drawThumbs() {
    const box = $('#thumbs'); if (!box) return;
    const parts = await Promise.all(photos.map(async id => `<div class="thumb" data-id="${id}"><img src="${await thumbUrl(id)}" alt="Rechnung"><button type="button" class="x" data-del="${id}" aria-label="Foto entfernen">✕</button></div>`));
    box.innerHTML = parts.join('');
    $$('.thumb img', box).forEach(img => img.onclick = () => openViewer(img.parentElement.dataset.id));
    $$('[data-del]', box).forEach(b => b.onclick = () => {
      if (!confirm('Dieses Foto entfernen?')) return;
      const i = photos.indexOf(b.dataset.del); if (i >= 0) photos.splice(i, 1); drawThumbs();
    });
  }
  async function handle(input) {
    const files = [...input.files]; input.value = '';
    if (!files.length) return;
    toast('Foto wird gespeichert …');
    for (const f of files) {
      try { photos.push(await storePhoto(f)); } catch (e) { toast('Foto konnte nicht gelesen werden.'); }
    }
    await drawThumbs();
    toast(files.length > 1 ? `${files.length} Fotos hinzugefügt` : 'Foto hinzugefügt');
  }
  $('#camIn').onchange = e => handle(e.target);
  $('#galIn').onchange = e => handle(e.target);
  drawThumbs();
}

/* --- Formular --- */
function viewForm(m, q) {
  const type = m[1];
  const t = m[2] ? D.tx.find(x => x.id === m[2]) : null;
  if (m[2] && !t) return V(`<div class="empty">Buchung nicht gefunden.</div>`);
  const info = TYPE_INFO[type];
  setTitle((t ? 'Ändern: ' : '') + info.name);

  const visLocs = D.locations.filter(l => !l.hidden);
  const v = t ? JSON.parse(JSON.stringify(t)) : {
    date: today(),
    productId: q.p || D.meta.lastProduct[type] || '',
    loc: (q.l || D.meta.lastLoc || (visLocs[0] || {}).id || ''),
    year: thisYear() - 1, hist: 'kauf', photos: [],
  };
  if (!prod(v.productId)) v.productId = '';
  const origPhotos = [...(t ? t.photos || [] : [])];
  const photos = [...(v.photos || [])];
  let saved = false;

  const yearOpts = () => { const ys = []; for (let y = thisYear(); y >= thisYear() - 15; y--) ys.push(y); return ys.map(y => `<option ${Number(v.year) === y ? 'selected' : ''}>${y}</option>`).join(''); };
  const isSeed = () => { const p = prod($('#fProd').value); return p && p.cat === 'saatgut'; };

  let html = `<form id="txForm" autocomplete="off">`;
  if (type === 'historie') {
    html += `<div class="info">Diese Zahlen zählen nur für die Auswertung und den Jahresvergleich. Der Lagerbestand ändert sich dadurch nicht.</div>
      <div class="row"><label class="f"><span>Jahr</span><select id="fYear">${yearOpts()}</select></label>
      <label class="f"><span>Art</span><select id="fHist"><option value="kauf" ${v.hist === 'kauf' ? 'selected' : ''}>Zukauf</option><option value="verbrauch" ${v.hist === 'verbrauch' ? 'selected' : ''}>Verbrauch</option></select></label></div>`;
  } else {
    html += `<label class="f"><span>Datum</span><input type="date" id="fDate" value="${esc(v.date)}" required></label>`;
  }
  html += `<label class="f"><span>Produkt</span>${productSelect(v.productId)}</label>`;
  if (type === 'umlagern') {
    html += `<div class="row"><label class="f"><span>Von Lager</span>${selectWithNew('fLoc', 'locations', v.loc)}</label>
      <label class="f"><span>Nach Lager</span>${selectWithNew('fToLoc', 'locations', v.toLoc || (visLocs.find(l => l.id !== v.loc) || {}).id)}</label></div>`;
  } else if (type !== 'historie') {
    html += `<label class="f"><span>Lagerort</span>${selectWithNew('fLoc', 'locations', v.loc)}</label>`;
  }
  html += `<div id="stockInfo"></div>`;
  html += `<div id="qtyBox"></div>`;
  html += `<div id="invInfo"></div>`;

  if (type === 'kauf' || type === 'historie') {
    html += `<div id="priceBox">
      <div class="row"><label class="f" style="flex:1.3"><span>Preis</span><select id="fPriceMode">
        <option value="total">Gesamtpreis €</option><option value="pack">€ pro Gebinde</option><option value="ton">€ pro Tonne</option><option value="unit">€ pro Einheit</option>
      </select></label>
      <label class="f"><span>Betrag €</span><input id="fPrice" inputmode="decimal" value="${v.priceInput != null ? esc(nf(v.priceInput, 2)) : (v.price ? esc(nf(v.price, 2)) : '')}"></label></div>
      <div class="calc" id="priceCalc" hidden></div></div>
      <label class="f"><span>Lieferant</span>${selectWithNew('fSupp', 'suppliers', v.supplier || (t ? '' : (D.suppliers.find(s => !s.hidden) || {}).id), { allowNone: true })}</label>
      <label class="f"><span>Rechnungsnummer (optional)</span><input id="fInv" value="${esc(v.invoice)}"></label>
      ${photoSection()}`;
  }
  if (type === 'inventur' || type === 'entnahme' || type === 'umlagern') {
    html += `<details class="more" ${photos.length ? 'open' : ''}><summary>📷 Foto dazu (optional)</summary>${photoSection()}</details>`;
  }
  if (type === 'entnahme' || (type === 'historie')) {
    html += `<label class="f" id="purpL" ${type === 'historie' && v.hist !== 'verbrauch' ? 'hidden' : ''}><span>Wofür? (optional)</span>${selectWithNew('fPurp', 'purposes', v.purpose, { allowNone: true })}</label>`;
  }
  if (type === 'kauf') {
    html += `<details class="more" id="seedBox" ${v.sorte || v.charge || v.saatjahr ? 'open' : ''} hidden><summary>Saatgut-Details (optional)</summary>
      <label class="f"><span>Sorte (z. B. Maissorte mit Reifezahl)</span><input id="fSorte" value="${esc(v.sorte)}"></label>
      <div class="row"><label class="f"><span>Partie / Charge</span><input id="fCharge" value="${esc(v.charge)}"></label>
      <label class="f"><span>Saatgutjahr / Ablauf</span><input id="fSaatjahr" value="${esc(v.saatjahr)}" placeholder="z. B. 2027"></label></div>
    </details>`;
  }
  html += `<label class="f"><span>Notiz (optional)</span><textarea id="fNote">${esc(v.note)}</textarea></label>
    <div class="form-actions">
      <button class="btn primary block" type="submit">💾 Speichern</button>
      ${t ? `<button class="btn danger block" type="button" id="delBtn">🗑️ Buchung löschen</button>` : ''}
      <button class="btn block" type="button" id="cancelBtn">Abbrechen</button>
    </div></form>`;
  V(html);

  // Mengenfeld
  const qw = qtyWidget($('#qtyBox'), {
    label: type === 'inventur' ? 'Tatsächlich vorhanden' : 'Menge',
    init: t, directFirst: type === 'inventur',
    onChange: () => { updPrice(); updInv(); updStock(); },
  });

  function curProduct() {
    const val = $('#fProd').value;
    if (val === '__new') {
      const cat = $('#npCat').value; const group = cat === 'saatgut' ? $('#npGroup').value : undefined;
      return { id: '__new', cat, group, unit: group === 'mais' ? 'E' : 'kg', nut: {}, lastPack: null };
    }
    return prod(val) || null;
  }
  function onProd() {
    const p = curProduct();
    $('#newProd').hidden = $('#fProd').value !== '__new';
    $('#npGroupL').hidden = $('#npCat').value !== 'saatgut';
    $('#npNut').hidden = $('#npCat').value !== 'duenger';
    qw.setProduct(p);
    if (!t && !locTouched && p && p.id !== '__new' && $('#fLoc')) {
      const sm = compute().stock[p.id] || {};
      const best = Object.entries(sm).filter(([l, q]) => q > 0 && D.locations.some(x => x.id === l && !x.hidden)).sort((a, b) => b[1] - a[1])[0];
      if (best) $('#fLoc').value = best[0];
      if (type === 'umlagern' && $('#fToLoc').value === $('#fLoc').value) { const o = D.locations.find(l => !l.hidden && l.id !== $('#fLoc').value); if (o) $('#fToLoc').value = o.id; }
    }
    const sb = $('#seedBox'); if (sb) sb.hidden = !isSeed() && !(p && p.cat === 'saatgut');
    const pm = $('#fPriceMode');
    if (pm) {
      const kg = !p || isKg(p);
      pm.querySelector('[value=ton]').hidden = !kg;
      pm.querySelector('[value=unit]').hidden = kg;
      if (t && t.priceMode) pm.value = t.priceMode;
      if ((pm.value === 'ton' && !kg) || (pm.value === 'unit' && kg)) pm.value = 'total';
    }
    updPrice(); updStock(); updInv();
  }
  function updStock() {
    const box = $('#stockInfo'); if (!box) return;
    const p = curProduct();
    if (!p || p.id === '__new' || type === 'historie' || type === 'inventur') { box.innerHTML = ''; return; }
    const loc = $('#fLoc') && $('#fLoc').value;
    const date = $('#fDate').value || today();
    const { stock } = compute({ date, type, created: t ? t.created : Date.now(), excludeId: t && t.id });
    const cur = (stock[p.id] || {})[loc] || 0;
    const qv = qw.get();
    let msg = `Bestand an diesem Lager: <b>${fmtQ(cur, p)}</b>`;
    if ((type === 'entnahme' || type === 'umlagern') && qv && qv.qty > cur + 1e-9) msg = `⚠️ Mehr als am Lager ist (${fmtQ(cur, p)}). Speichern geht trotzdem – später Inventur machen.`;
    let invWarn = '';
    if (type === 'kauf' || type === 'entnahme') {
      const inv = D.tx.filter(x => x.type === 'inventur' && x.productId === p.id && x.loc === loc && x.date >= date).sort(byDate)[0];
      if (inv) invWarn = `<div class="info">ℹ️ Für dieses Produkt gibt es eine <b>Inventur vom ${fmtDate(inv.date)}</b>${inv.date === date ? ' (gleicher Tag)' : ''}. ${type === 'kauf' ? 'Dieser Einkauf' : 'Diese Entnahme'} ist darin schon enthalten – der gezählte Bestand ändert sich nicht, ${type === 'kauf' ? 'aber die Menge zählt als Zukauf' : 'aber die Menge zählt als Verbrauch'} in der Auswertung.${inv.date === date ? ` Ist die Ware erst <b>nach</b> dem Zählen ${type === 'kauf' ? 'gekommen' : 'entnommen worden'}, bitte den nächsten Tag als Datum wählen.` : ''}</div>`;
    }
    box.innerHTML = `<div class="${msg.startsWith('⚠️') ? 'warn' : 'muted small'}" style="margin:-4px 0 12px">${msg}</div>${invWarn}`;
  }
  function updInv() {
    const box = $('#invInfo'); if (!box || type !== 'inventur') return;
    const p = curProduct(); if (!p || p.id === '__new') { box.innerHTML = ''; return; }
    const { stock } = compute({ date: $('#fDate').value || today(), type, created: t ? t.created : Date.now(), excludeId: t && t.id });
    const cur = (stock[p.id] || {})[$('#fLoc').value] || 0;
    const qv = qw.get();
    const diff = qv ? qv.qty - cur : null;
    box.innerHTML = `<div class="info">Laut App sollten da sein: <b>${fmtQ(cur, p)}</b>${qv ? `<br>Differenz: <b>${diff > 0 ? '+' : ''}${fmtQ(diff, p)}</b>` : ''}</div>`;
  }
  function priceTotal() {
    const pm = $('#fPriceMode'); if (!pm) return null;
    const a = parseNum($('#fPrice').value); if (!(a >= 0)) return null;
    const qv = qw.get();
    switch (pm.value) {
      case 'total': return a;
      case 'pack': return qv && qv.packCount != null ? a * qv.packCount : null;
      case 'ton': return qv ? a * qv.qty / 1000 : null;
      case 'unit': return qv ? a * qv.qty : null;
    }
    return null;
  }
  function updPrice() {
    const c = $('#priceCalc'); if (!c) return;
    const pm = $('#fPriceMode').value; const tot = priceTotal(); const qv = qw.get(); const p = curProduct();
    if (pm === 'pack' && qv && qv.packCount == null && $('#fPrice').value) { c.hidden = false; c.textContent = 'Bei loser Ware bitte Gesamtpreis oder € pro Tonne wählen.'; return; }
    if (tot == null || !qv || !qv.qty) { c.hidden = true; return; }
    c.hidden = false;
    c.textContent = `= ${eur(tot)} gesamt` + (p && isKg(p) ? ` · ${eur(tot / qv.qty * 1000)} pro t` : ` · ${eur(tot / qv.qty)} pro Einheit`);
  }

  let locTouched = !!q.l;
  $('#fProd').onchange = onProd;
  $('#npCat').onchange = onProd;
  $('#npGroup').onchange = onProd;
  ['fLoc', 'fToLoc', 'fSupp', 'fPurp'].forEach(bindNew);
  if ($('#fLoc')) $('#fLoc').addEventListener('change', () => { locTouched = true; updStock(); updInv(); });
  if ($('#fDate')) $('#fDate').addEventListener('change', () => { updStock(); updInv(); });
  if ($('#fPriceMode')) { $('#fPriceMode').onchange = updPrice; $('#fPrice').oninput = updPrice; if (t && t.priceMode) $('#fPriceMode').value = t.priceMode; }
  if ($('#fHist')) $('#fHist').onchange = () => { $('#purpL').hidden = $('#fHist').value !== 'verbrauch'; $('#priceBox').hidden = $('#fHist').value !== 'kauf'; };
  if ($('#fHist') && v.hist === 'verbrauch') $('#priceBox').hidden = true;
  if ($('#thumbs')) bindPhotos(photos);
  onProd();

  leaveHook = async () => {
    if (saved) return;
    for (const id of photos) if (!origPhotos.includes(id)) await photoDel(id);
  };

  $('#cancelBtn').onclick = () => back();
  if ($('#delBtn')) $('#delBtn').onclick = async () => {
    if (!confirm('Diese Buchung wirklich löschen? Das kann nicht rückgängig gemacht werden.')) return;
    D.tx = D.tx.filter(x => x.id !== t.id);
    await save();
    for (const id of origPhotos) await photoDel(id);
    for (const id of photos) if (!origPhotos.includes(id)) await photoDel(id);
    saved = true;
    toast('Buchung gelöscht');
    back();
  };

  $('#txForm').onsubmit = async e => {
    e.preventDefault();
    // Produkt
    let p = curProduct();
    let newProduct = null;
    if (!p) return toast('Bitte ein Produkt wählen.');
    if (p.id === '__new') { newProduct = readNewProduct(); if (!newProduct) return toast('Bitte einen Namen für das neue Produkt eingeben.'); p = newProduct; }
    const qv = qw.get();
    if (!qv) return toast('Bitte die Menge eingeben.');
    if (type !== 'inventur' && !(qv.qty > 0)) return toast('Die Menge muss größer als 0 sein.');
    const loc = type !== 'historie' ? readSelectWithNew('fLoc', 'locations') : null;
    if (type !== 'historie' && !loc) return toast('Bitte einen Lagerort wählen oder eingeben.');
    let toLoc = null;
    if (type === 'umlagern') {
      toLoc = readSelectWithNew('fToLoc', 'locations');
      if (!toLoc) return toast('Bitte das Ziel-Lager wählen.');
      if (toLoc === loc) return toast('Von- und Nach-Lager sind gleich.');
    }
    const rec = t ? t : { id: uid(), created: Date.now() };
    Object.assign(rec, {
      type, productId: p.id, qty: qv.qty, packLabel: qv.packLabel, packSize: qv.packSize, packCount: qv.packCount,
      note: $('#fNote').value.trim(), changed: Date.now(),
    });
    if (type === 'historie') {
      rec.year = Number($('#fYear').value); rec.hist = $('#fHist').value; rec.date = `${rec.year}-12-31`;
    } else {
      rec.date = $('#fDate').value || today(); rec.loc = loc;
    }
    if (type === 'umlagern') rec.toLoc = toLoc; else delete rec.toLoc;
    if (type === 'kauf' || (type === 'historie' && rec.hist === 'kauf')) {
      const tot = priceTotal();
      rec.price = tot != null ? Math.round(tot * 100) / 100 : null;
      rec.priceMode = $('#fPriceMode').value;
      rec.priceInput = parseNum($('#fPrice').value) >= 0 ? parseNum($('#fPrice').value) : null;
      const sup = readSelectWithNew('fSupp', 'suppliers');
      rec.supplier = sup || null;
      rec.invoice = $('#fInv').value.trim();
    } else { delete rec.price; delete rec.priceMode; delete rec.priceInput; delete rec.supplier; delete rec.invoice; }
    if ($('#fPurp') && (type === 'entnahme' || rec.hist === 'verbrauch')) rec.purpose = readSelectWithNew('fPurp', 'purposes') || null; else delete rec.purpose;
    if (type === 'kauf' && p.cat === 'saatgut') {
      rec.sorte = $('#fSorte').value.trim(); rec.charge = $('#fCharge').value.trim(); rec.saatjahr = $('#fSaatjahr').value.trim();
    }
    rec.photos = $('#thumbs') ? [...photos] : [];

    if (newProduct) D.products.push(newProduct);
    if (qv.packSize && type === 'kauf') p.lastPack = { l: qv.packLabel, s: qv.packSize };
    else if (qv.packSize && !p.lastPack) p.lastPack = { l: qv.packLabel, s: qv.packSize };
    if (!t) D.tx.push(rec);
    D.meta.lastProduct[type] = p.id;
    if (loc) D.meta.lastLoc = loc;
    await save();
    for (const id of origPhotos) if (!photos.includes(id)) await photoDel(id);
    saved = true;
    toast(t ? 'Änderung gespeichert ✔' : `${info.name} gespeichert ✔`);
    back();
  };
}

/* ------------------------------------------------------------------ */
/* Verlauf                                                             */
/* ------------------------------------------------------------------ */

function txRow(t, invDelta) {
  const p = prod(t.productId) || { name: '(gelöschtes Produkt)', unit: 'kg' };
  const ic = TYPE_INFO[t.type].icon;
  let amt = '', cls = '';
  switch (t.type) {
    case 'kauf': amt = '+' + fmtQ(t.qty, p); cls = 'plus'; break;
    case 'entnahme': amt = '−' + fmtQ(t.qty, p); cls = 'minus'; break;
    case 'umlagern': amt = fmtQ(t.qty, p); break;
    case 'inventur': { const d = invDelta ? invDelta[t.id] : null; amt = `= ${fmtQ(t.qty, p)}` + (d != null && round(d) !== 0 ? `<div class="small ${d > 0 ? 'plus' : 'minus'}">${d > 0 ? '+' : '−'}${fmtQ(Math.abs(d), p)}</div>` : ''); break; }
    case 'historie': amt = (t.hist === 'kauf' ? 'Zukauf ' : 'Verbr. ') + fmtQ(t.qty, p); break;
  }
  const bits = [];
  if (t.type === 'historie') bits.push(`Jahr ${t.year} (nachgetragen)`); else bits.push(fmtDate(t.date));
  if (t.type === 'umlagern') bits.push(`${esc(listName('locations', t.loc))} → ${esc(listName('locations', t.toLoc))}`);
  else if (t.loc && D.locations.filter(l => !l.hidden).length > 1) bits.push(esc(listName('locations', t.loc)));
  if (t.packSize && t.packCount != null) bits.push(`${nf(t.packCount, 2)} × ${esc(t.packLabel)}`);
  if (t.purpose) bits.push(esc(listName('purposes', t.purpose)));
  if (t.supplier) bits.push(esc(listName('suppliers', t.supplier)));
  if (t.price) bits.push(eur(t.price));
  if (t.photos && t.photos.length) bits.push('📷');
  return `<a class="tx" href="#/form/${t.type}/${t.id}"><div class="ic">${ic}</div>
    <div class="body"><div class="t1">${esc(p.name)}</div><div class="t2">${bits.join(' · ')}</div>${t.note ? `<div class="t2">📝 ${esc(t.note)}</div>` : ''}</div>
    <div class="amt ${cls}">${amt}</div></a>`;
}

function viewVerlauf() {
  const { invDelta } = compute();
  const years = allYears().reverse();
  let list = D.tx.slice();
  if (ui.vYear !== 'alle') list = list.filter(t => yearOf(t) === Number(ui.vYear));
  if (ui.vType === 'foto') list = list.filter(t => t.photos && t.photos.length);
  else if (ui.vType !== 'alle') list = list.filter(t => t.type === ui.vType);
  if (ui.vProd !== 'alle') list = list.filter(t => t.productId === ui.vProd);
  list.sort(byDate).reverse();

  let html = `<div class="filters">
    <select id="vYear"><option value="alle">Alle Jahre</option>${years.map(y => `<option ${String(y) === String(ui.vYear) ? 'selected' : ''}>${y}</option>`).join('')}</select>
    <select id="vType"><option value="alle">Alle Arten</option>${Object.entries(TYPE_INFO).map(([k, i]) => `<option value="${k}" ${ui.vType === k ? 'selected' : ''}>${i.icon} ${i.name}</option>`).join('')}<option value="foto" ${ui.vType === 'foto' ? 'selected' : ''}>📷 Mit Rechnungsfoto</option></select>
    <select id="vProd" style="grid-column:1/-1"><option value="alle">Alle Produkte</option>${D.products.slice().sort((a, b) => a.name.localeCompare(b.name, 'de')).map(p => `<option value="${p.id}" ${ui.vProd === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
  </div>`;
  if (!list.length) html += `<div class="empty"><span class="ti">📋</span>Keine Buchungen gefunden.</div>`;
  else {
    let lastKey = null, open = false;
    for (const t of list) {
      const key = t.type === 'historie' ? `Nachgetragen ${t.year}` : `${MONTHS_LONG[Number(t.date.slice(5, 7)) - 1]} ${t.date.slice(0, 4)}`;
      if (key !== lastKey) { if (open) html += `</div>`; html += `<div class="month">${key}</div><div class="card">`; open = true; lastKey = key; }
      html += txRow(t, invDelta);
    }
    if (open) html += `</div>`;
  }
  V(html);
  $('#vYear').onchange = e => { ui.vYear = e.target.value; viewVerlauf(); };
  $('#vType').onchange = e => { ui.vType = e.target.value; viewVerlauf(); };
  $('#vProd').onchange = e => { ui.vProd = e.target.value; viewVerlauf(); };
}

/* ------------------------------------------------------------------ */
/* Auswertung                                                          */
/* ------------------------------------------------------------------ */

function niceMax(max) {
  if (!(max > 0)) return 1;
  const e = 10 ** Math.floor(Math.log10(max)); const f = max / e;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * e;
}
function barChart(labels, series, fmtVal) {
  const W = 360, H = 210, ml = 46, mr = 4, mt = 10, mb = 24;
  const max = Math.max(0, ...series.flatMap(s => s.values));
  const top = niceMax(max);
  const pw = W - ml - mr, ph = H - mt - mb, n = labels.length, gw = pw / n, k = series.length;
  const bw = Math.max(4, Math.min(26, (gw * 0.72 - 2 * (k - 1)) / k));
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Diagramm">`;
  for (let i = 0; i <= 4; i++) {
    const val = top * i / 4, y = mt + ph - ph * i / 4;
    s += `<line x1="${ml}" x2="${W - mr}" y1="${y}" y2="${y}" stroke="${i === 0 ? '#b9beb4' : '#e7e9e4'}" stroke-width="1"/>`;
    s += `<text x="${ml - 8}" y="${y + 4}" text-anchor="end" font-size="11" fill="#62675f">${esc(nf(val, val < 10 ? 1 : 0))}</text>`;
  }
  labels.forEach((lb, i) => {
    const gx = ml + gw * i + gw / 2;
    s += `<text x="${gx}" y="${H - 7}" text-anchor="middle" font-size="11" fill="#62675f">${esc(lb)}</text>`;
    series.forEach((se, j) => {
      const val = se.values[i] || 0; const h = top ? ph * val / top : 0;
      const x = gx - (bw * k + 2 * (k - 1)) / 2 + j * (bw + 2); const y = mt + ph - h;
      if (h > 0.5) { const r = Math.min(4, h, bw / 2); s += `<path d="M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + bw - r}Q${x + bw},${y} ${x + bw},${y + r}V${y + h}Z" fill="${se.color}"/>`; }
    });
    const tip = `${lb}: ` + series.map(se => `${k > 1 ? se.name + ' ' : ''}${fmtVal(se.values[i] || 0)}`).join(' · ');
    s += `<rect class="hit" x="${ml + gw * i}" y="${mt}" width="${gw}" height="${ph + 20}" fill="transparent" data-tip="${esc(tip)}"/>`;
  });
  s += `</svg>`;
  const legend = k > 1 ? `<div class="legend">${series.map(se => `<span><i style="background:${se.color}"></i>${esc(se.name)}</span>`).join('')}</div>` : '';
  return `<div class="chart">${legend}${s}<div class="chart-tip muted">Auf einen Balken tippen für die Werte.</div></div>`;
}
function bindCharts() {
  $$('.chart').forEach(c => {
    const tip = $('.chart-tip', c);
    $$('.hit', c).forEach(r => {
      const show = () => { tip.textContent = r.dataset.tip; tip.classList.remove('muted'); $$('.hit', c).forEach(x => x.setAttribute('fill', 'transparent')); r.setAttribute('fill', 'rgba(0,0,0,.05)'); };
      r.addEventListener('click', show); r.addEventListener('mouseenter', show);
    });
  });
}

// Messgrößen für Diagramme: alle Dünger kg, Nährstoffe, einzelne Produkte
function metricOptions(selected, withCost) {
  const opts = [['duenger', 'Alle Mineraldünger (kg)']];
  for (const [k, l] of NUTRIENTS) opts.push(['n_' + k, `Reinnährstoff ${l} (kg)`]);
  if (withCost) opts.push(['cost', 'Kosten Zukauf (€)']);
  const prods = D.products.filter(p => D.tx.some(t => t.productId === p.id)).sort((a, b) => a.cat.localeCompare(b.cat) || a.name.localeCompare(b.name, 'de'));
  for (const p of prods) opts.push(['p_' + p.id, `${p.name} (${unitLabel(p)})`]);
  return opts.map(([v, l]) => `<option value="${v}" ${v === selected ? 'selected' : ''}>${esc(l)}</option>`).join('');
}
function metricValue(metric, pid, qty) {
  const p = prod(pid); if (!p) return 0;
  if (metric === 'duenger') return p.cat === 'duenger' && isKg(p) ? qty : 0;
  if (metric.startsWith('n_')) return nutrientsOf(p, qty)[metric.slice(2)];
  if (metric.startsWith('p_')) return metric.slice(2) === pid ? qty : 0;
  return 0;
}
function metricFmt(metric) {
  if (metric === 'cost') return v => eur(v);
  if (metric.startsWith('p_')) { const p = prod(metric.slice(2)); return v => fmtQ(v, p); }
  return v => `${nf(v, 0)} kg`;
}

// „N 27 % · P₂O₅ 0 % · K₂O 0 %“ (+ MgO, S, CaO nur wenn vorhanden)
function nutLine(p) {
  const v = k => Number(p.nut[k]) || 0;
  const parts = [['N', 'N'], ['P', 'P₂O₅'], ['K', 'K₂O']].map(([k, l]) => `${l} ${nf(v(k), 1)} %`);
  for (const [k, l] of [['Mg', 'MgO'], ['S', 'S'], ['Ca', 'CaO']]) if (v(k)) parts.push(`${l} ${nf(v(k), 1)} %`);
  return parts.join(' · ');
}

function viewAuswertung() {
  const years = allYears();
  if (!years.includes(ui.aYear)) ui.aYear = years[years.length - 1];
  const Y = ui.aYear;
  const { P, purposes, months } = yearData(Y);
  const ids = Object.keys(P).filter(prod);

  let costD = 0, costS = 0, useD = 0, buyD = 0;
  const nutBuy = {}, nutUse = {};
  for (const [k] of NUTRIENTS) { nutBuy[k] = 0; nutUse[k] = 0; }
  for (const id of ids) {
    const p = prod(id), r = P[id];
    if (p.cat === 'duenger') { costD += r.cost; if (isKg(p)) { useD += r.use; buyD += r.buy; } } else costS += r.cost;
    const nb = nutrientsOf(p, r.buy), nu = nutrientsOf(p, r.use);
    for (const [k] of NUTRIENTS) { nutBuy[k] += nb[k]; nutUse[k] += nu[k]; }
  }

  let html = `<label class="f"><select id="aYear">${years.slice().reverse().map(y => `<option ${y === Y ? 'selected' : ''}>${y}</option>`).join('')}</select></label>`;
  html += `<a class="btn block" href="#/bericht" style="margin-bottom:12px">🖨️ Jahresbericht drucken / als PDF</a>`;
  if (!ids.length) {
    html += `<div class="empty"><span class="ti">📊</span>Für ${Y} gibt es noch keine Buchungen.</div>`;
  } else {
    html += `<div class="kpis">
      <div class="kpi"><div class="v">${eur(costD)}</div><div class="l">Zukauf Dünger ${Y}</div></div>
      <div class="kpi"><div class="v">${eur(costS)}</div><div class="l">Zukauf Saatgut ${Y}</div></div>
      <div class="kpi"><div class="v">${nf(useD / 1000, 2)} t</div><div class="l">Dünger verbraucht</div></div>
      <div class="kpi"><div class="v">${nf(nutUse.N, 0)} kg</div><div class="l">Reinstickstoff N verbraucht</div></div>
    </div>`;

    const nutRows = NUTRIENTS.filter(([k]) => nutBuy[k] || nutUse[k]);
    if (nutRows.length) {
      html += `<h2>Reinnährstoffe ${Y}</h2><div class="card"><table class="t"><tr><th>Nährstoff</th><th>Zukauf</th><th>Verbrauch</th></tr>
        ${nutRows.map(([k, l]) => `<tr><td>${l}</td><td>${nf(nutBuy[k], 0)} kg</td><td>${nf(nutUse[k], 0)} kg</td></tr>`).join('')}</table></div>`;
    }

    const prodTable = cat => {
      const list = ids.filter(id => prod(id).cat === cat).sort((a, b) => prod(a).name.localeCompare(prod(b).name, 'de'));
      if (!list.length) return '';
      return `<h2>${cat === 'duenger' ? 'Mineraldünger' : 'Saatgut'} ${Y}</h2><div class="card scroll-x"><table class="t">
        <tr class="nums"><th>Zukauf</th><th>Kosten</th><th>Ø Preis</th><th>Verbrauch</th></tr>
        ${list.map(id => {
          const p = prod(id), r = P[id];
          const avg = r.costQty ? (isKg(p) ? `${eur(r.cost / r.costQty * 1000)}/t` : `${eur(r.cost / r.costQty)}/E`) : '–';
          return `<tr class="pname"><td colspan="4"><div class="pn"><b>${esc(p.name)}</b>${p.cat === 'duenger' ? `<span class="nut">${esc(nutLine(p))}</span>` : ''}</div>${round(r.corr) ? ` <span class="small muted">· Inventur-Korrektur ${r.corr > 0 ? '+' : ''}${fmtQ(r.corr, p)}</span>` : ''}</td></tr>
            <tr class="nums"><td>${fmtQ(r.buy, p)}</td><td>${r.cost ? eur(r.cost) : '–'}</td><td>${avg}</td><td>${fmtQ(r.use, p)}</td></tr>`;
        }).join('')}</table></div>`;
    };
    html += prodTable('duenger') + prodTable('saatgut');

    const pk = Object.keys(purposes);
    if (pk.length) {
      html += `<h2>Verbrauch nach Verwendung ${Y}</h2><div class="card scroll-x"><table class="t"><tr><th>Wofür</th><th>Produkt</th><th>Menge</th><th>N</th></tr>`;
      for (const pu of pk.sort((a, b) => a.localeCompare(b, 'de'))) {
        const entries = Object.entries(purposes[pu]);
        entries.forEach(([pid, q], i) => {
          const p = prod(pid); if (!p) return;
          html += `<tr><td>${i === 0 ? `<b>${esc(pu)}</b>` : ''}</td><td>${esc(p.name)}</td><td>${fmtQ(q, p)}</td><td>${p.cat === 'duenger' ? nf(nutrientsOf(p, q).N, 0) + ' kg' : ''}</td></tr>`;
        });
      }
      html += `</table></div>`;
    }

    // Verbrauch nach Monat
    const mVals = months.map(m => Object.entries(m).reduce((s, [pid, q]) => s + metricValue(ui.aMonth, pid, q), 0));
    html += `<h2>Wann verbraucht? (${Y})</h2><div class="card">
      <label class="f"><select id="aMonth">${metricOptions(ui.aMonth, false)}</select></label>
      ${barChart(MONTHS, [{ name: 'Verbrauch', color: 'var(--series-2)', values: mVals }], metricFmt(ui.aMonth))}
      <div class="small muted">Nur Entnahmen mit Datum, ohne nachgetragene Vorjahreswerte.</div></div>`;
  }

  // Jahresvergleich
  if (years.length) {
    const cmp = ui.aCmp;
    const buy = [], use = [], cd = [], cs = [];
    for (const y of years) {
      const { P: PY } = yearData(y);
      let b = 0, u = 0, d = 0, s = 0;
      for (const [pid, r] of Object.entries(PY)) {
        const p = prod(pid); if (!p) continue;
        b += metricValue(cmp, pid, r.buy); u += metricValue(cmp, pid, r.use);
        if (p.cat === 'duenger') d += r.cost; else s += r.cost;
      }
      buy.push(b); use.push(u); cd.push(d); cs.push(s);
    }
    const fmt = metricFmt(cmp);
    const series = cmp === 'cost'
      ? [{ name: 'Dünger', color: 'var(--series-1)', values: cd }, { name: 'Saatgut', color: 'var(--series-2)', values: cs }]
      : [{ name: 'Zukauf', color: 'var(--series-1)', values: buy }, { name: 'Verbrauch', color: 'var(--series-2)', values: use }];
    html += `<h2>Jahresvergleich</h2><div class="card">
      <label class="f"><select id="aCmp">${metricOptions(cmp, true)}</select></label>
      ${barChart(years.map(String), series, fmt)}
      <div class="scroll-x"><table class="t"><tr><th>Jahr</th>${series.map(s => `<th>${esc(s.name)}</th>`).join('')}</tr>
      ${years.slice().reverse().map(y => { const i = years.indexOf(y); return `<tr><td>${y}</td>${series.map(s => `<td>${fmt(s.values[i])}</td>`).join('')}</tr>`; }).join('')}</table></div>
    </div>`;
  }
  V(html);
  bindCharts();
  $('#aYear').onchange = e => { ui.aYear = Number(e.target.value); viewAuswertung(); };
  if ($('#aMonth')) $('#aMonth').onchange = e => { ui.aMonth = e.target.value; viewAuswertung(); };
  if ($('#aCmp')) $('#aCmp').onchange = e => { ui.aCmp = e.target.value; viewAuswertung(); };
}

/* ------------------------------------------------------------------ */
/* Jahresbericht zum Drucken / als PDF                                 */
/* ------------------------------------------------------------------ */

function viewBericht() {
  setTitle('Jahresbericht');
  const years = allYears().slice().reverse();
  const r = (ui.rep ||= { year: ui.aYear || thisYear(), cat: 'duenger', kind: 'verbrauch', detail: true });
  if (!years.includes(r.year)) r.year = years[0];
  const opt = (id, val, list) => `<select id="${id}">${list.map(([v, l]) => `<option value="${v}" ${String(v) === String(val) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  V(`<div class="no-print">
      <div class="row">
        <label class="f" id="rYearL"><span>Jahr</span>${opt('rYear', r.year, years.map(y => [y, y]))}</label>
        <label class="f"><span>Was</span>${opt('rCat', r.cat, [['duenger', 'Mineraldünger'], ['saatgut', 'Saatgut']])}</label>
      </div>
      <label class="f"><span>Art</span>${opt('rKind', r.kind, [['bestand', 'Aktueller Lagerbestand'], ['verbrauch', 'Verbrauch'], ['zukauf', 'Zukauf'], ['beides', 'Zukauf und Verbrauch']])}</label>
      <label class="f"><span>Betrieb / Name für die Kopfzeile (optional)</span><input id="rFarm" value="${esc(D.meta.farmName || '')}" placeholder="z. B. Betrieb Mustermann"></label>
      <label class="f row" style="align-items:center"><input type="checkbox" id="rDetail" ${r.detail ? 'checked' : ''} style="width:26px;min-height:26px;flex:0 0 26px"><span style="margin:0">Einzelbuchungen mit ausdrucken</span></label>
      <button class="btn primary block" id="rPrint">🖨️ Drucken / als PDF speichern</button>
      <p class="small muted">Im Druckfenster oben den <b>Drucker</b> wählen – oder <b>„Als PDF speichern“</b>.</p>
      <h2>Vorschau</h2>
    </div>
    <div id="report" class="report">${reportHtml(r)}</div>`);
  const upd = () => {
    r.year = Number($('#rYear').value); r.cat = $('#rCat').value; r.kind = $('#rKind').value; r.detail = $('#rDetail').checked;
    $('#rYearL').hidden = r.kind === 'bestand';
    $('#report').innerHTML = reportHtml(r);
  };
  $('#rYearL').hidden = r.kind === 'bestand';
  ['rYear', 'rCat', 'rKind', 'rDetail'].forEach(id => $('#' + id).addEventListener('change', upd));
  $('#rFarm').addEventListener('change', async () => { D.meta.farmName = $('#rFarm').value.trim(); await save(); $('#report').innerHTML = reportHtml(r); });
  $('#rPrint').onclick = async () => {
    D.meta.farmName = $('#rFarm').value.trim(); await save(); $('#report').innerHTML = reportHtml(r);
    const old = document.title;
    const what = (r.cat === 'duenger' ? 'Mineraldünger' : 'Saatgut') + '-' + ({ bestand: 'Lagerbestand', verbrauch: 'Verbrauch', zukauf: 'Zukauf', beides: 'Zukauf-Verbrauch' }[r.kind]);
    document.title = r.kind === 'bestand' ? `${what}-${today()}` : `${what}-${r.year}`;   // wird als Dateiname für das PDF vorgeschlagen
    window.print();
    setTimeout(() => { document.title = old; }, 1500);
  };
}

function bestandHtml(r) {
  const isD = r.cat === 'duenger', catName = isD ? 'Mineraldünger' : 'Saatgut';
  const { stock, packs } = compute();
  let html = `<div class="rep-head"><div><div class="rep-title">${catName} – Lagerbestand</div>${D.meta.farmName ? `<div>${esc(D.meta.farmName)}</div>` : ''}</div>
    <div class="rep-date">Stand ${new Date().toLocaleDateString('de-AT')}</div></div>`;
  const ids = D.products.filter(p => p.cat === r.cat && round(totalOf(stock[p.id])) > 0).sort((a, b) => a.name.localeCompare(b.name, 'de'));
  if (!ids.length) return html + `<p>Derzeit kein ${catName} auf Lager.</p>`;
  const tot = { qty: 0, N: 0, P: 0, K: 0, S: 0 };
  let rows = '';
  for (const p of ids) {
    const m = stock[p.id], q = totalOf(m), n = nutrientsOf(p, q);
    if (isKg(p)) tot.qty += q; for (const k of ['N', 'P', 'K', 'S']) tot[k] += n[k];
    const locs = Object.entries(m).filter(([, v]) => round(v) > 0).map(([l, v]) => {
      const pt = packText(p, [(packs[p.id] || {})[l]]);
      return `<div class="rep-sub">${esc(listName('locations', l))}: ${fmtQ(v, p)}${pt ? ' – ' + esc(pt) : ''}</div>`;
    }).join('');
    rows += `<tr><td><b>${esc(p.name)}</b><div class="rep-sub">${esc(isD ? nutLine(p) : (SAAT_GRUPPEN[p.group] || ''))}</div>${locs}</td>
      <td>${fmtQ(q, p)}${p.unit === 'E' ? `<div class="rep-sub">${nf(q * 50000, 0)} Körner</div>` : ''}</td>
      ${isD ? `<td>${nf(n.N, 0)}</td><td>${nf(n.P, 0)}</td><td>${nf(n.K, 0)}</td><td>${nf(n.S, 0)}</td>` : ''}</tr>`;
  }
  html += isD
    ? `<table class="rep-t"><thead><tr><th>Dünger · Lagerort · Gebinde</th><th>Bestand</th><th>N kg</th><th>P₂O₅ kg</th><th>K₂O kg</th><th>S kg</th></tr></thead><tbody>${rows}</tbody>
       <tfoot><tr><td>Summe</td><td>${nf(tot.qty, 0)} kg</td><td>${nf(tot.N, 0)}</td><td>${nf(tot.P, 0)}</td><td>${nf(tot.K, 0)}</td><td>${nf(tot.S, 0)}</td></tr></tfoot></table>`
    : `<table class="rep-t"><thead><tr><th>Saatgut · Lagerort · Gebinde</th><th>Bestand</th></tr></thead><tbody>${rows}</tbody></table>`;
  return html + `<div class="rep-foot">Dünger &amp; Saatgut · Bestand laut Buchungen und Inventuren</div>`;
}

function reportHtml(r) {
  if (r.kind === 'bestand') return bestandHtml(r);
  const Y = r.year, isD = r.cat === 'duenger';
  const kinds = r.kind === 'beides' ? ['zukauf', 'verbrauch'] : [r.kind];
  const catName = isD ? 'Mineraldünger' : 'Saatgut';
  const title = `${catName} – ${r.kind === 'beides' ? 'Zukauf und Verbrauch' : r.kind === 'zukauf' ? 'Zukauf' : 'Verbrauch'} ${Y}`;
  const txs = D.tx.filter(t => yearOf(t) === Y && prod(t.productId) && prod(t.productId).cat === r.cat);
  let html = `<div class="rep-head"><div><div class="rep-title">${esc(title)}</div>${D.meta.farmName ? `<div>${esc(D.meta.farmName)}</div>` : ''}</div>
    <div class="rep-date">Erstellt am ${new Date().toLocaleDateString('de-AT')}</div></div>`;

  for (const kind of kinds) {
    const sel = txs.filter(t => kind === 'zukauf' ? isBuy(t) : isUse(t));
    if (kinds.length > 1) html += `<h3 class="rep-h">${kind === 'zukauf' ? 'Zukauf' : 'Verbrauch'} ${Y}</h3>`;
    if (!sel.length) { html += `<p>Keine ${kind === 'zukauf' ? 'Zukäufe' : 'Verbräuche'} im Jahr ${Y} erfasst.</p>`; continue; }
    // Summen pro Produkt
    const agg = {};
    for (const t of sel) {
      const a = (agg[t.productId] ||= { qty: 0, cost: 0, costQty: 0, supp: new Set(), purp: new Set() });
      a.qty += t.qty;
      if (t.price) { a.cost += t.price; a.costQty += t.qty; }
      if (t.supplier) a.supp.add(listName('suppliers', t.supplier));
      if (t.purpose) a.purp.add(listName('purposes', t.purpose));
    }
    const ids = Object.keys(agg).sort((a, b) => prod(a).name.localeCompare(prod(b).name, 'de'));
    const tot = { qty: 0, cost: 0, N: 0, P: 0, K: 0, S: 0 };
    let rows = '';
    for (const id of ids) {
      const p = prod(id), a = agg[id], n = nutrientsOf(p, a.qty);
      tot.cost += a.cost; if (isKg(p)) tot.qty += a.qty;
      for (const k of ['N', 'P', 'K', 'S']) tot[k] += n[k];
      const extra = kind === 'zukauf' ? [...a.supp].join(', ') : [...a.purp].join(', ');
      if (isD) {
        rows += `<tr><td><b>${esc(p.name)}</b><div class="rep-sub">${esc(nutLine(p))}</div>${extra ? `<div class="rep-sub">${esc(extra)}</div>` : ''}</td>
          <td>${fmtQ(a.qty, p)}</td>${kind === 'zukauf' ? `<td>${a.cost ? eur(a.cost) : '–'}</td>` : ''}
          <td>${nf(n.N, 0)}</td><td>${nf(n.P, 0)}</td><td>${nf(n.K, 0)}</td><td>${nf(n.S, 0)}</td></tr>`;
      } else {
        rows += `<tr><td><b>${esc(p.name)}</b><div class="rep-sub">${esc(SAAT_GRUPPEN[p.group] || '')}${extra ? ' · ' + esc(extra) : ''}</div></td>
          <td>${fmtQ(a.qty, p)}${p.unit === 'E' ? `<div class="rep-sub">${nf(a.qty * 50000, 0)} Körner</div>` : ''}</td>${kind === 'zukauf' ? `<td>${a.cost ? eur(a.cost) : '–'}</td>` : ''}</tr>`;
      }
    }
    const zk = kind === 'zukauf';
    if (isD) {
      html += `<table class="rep-t"><thead><tr><th>Dünger</th><th>Menge</th>${zk ? '<th>Kosten</th>' : ''}<th>N kg</th><th>P₂O₅ kg</th><th>K₂O kg</th><th>S kg</th></tr></thead>
        <tbody>${rows}</tbody><tfoot><tr><td>Summe</td><td>${nf(tot.qty, 0)} kg</td>${zk ? `<td>${tot.cost ? eur(tot.cost) : '–'}</td>` : ''}
        <td>${nf(tot.N, 0)}</td><td>${nf(tot.P, 0)}</td><td>${nf(tot.K, 0)}</td><td>${nf(tot.S, 0)}</td></tr></tfoot></table>`;
    } else {
      html += `<table class="rep-t"><thead><tr><th>Saatgut</th><th>Menge</th>${zk ? '<th>Kosten</th>' : ''}</tr></thead>
        <tbody>${rows}</tbody>${zk ? `<tfoot><tr><td>Summe</td><td></td><td>${tot.cost ? eur(tot.cost) : '–'}</td></tr></tfoot>` : ''}</table>`;
    }
    if (r.detail) {
      const list = sel.slice().sort(byDate);
      html += `<div class="rep-small-h">Einzelbuchungen</div><table class="rep-t rep-detail"><thead><tr><th>Datum</th><th>Produkt</th><th>Menge</th><th>Gebinde</th><th>${zk ? 'Lieferant / Rechnung' : 'Wofür'}</th>${zk ? '<th>Preis</th>' : ''}</tr></thead><tbody>
        ${list.map(t => { const p = prod(t.productId); return `<tr><td>${t.type === 'historie' ? 'Jahressumme' : fmtDate(t.date)}</td><td>${esc(p.name)}</td><td>${fmtQ(t.qty, p)}</td>
          <td>${t.packSize && t.packCount != null ? `${nf(t.packCount, 2)} × ${esc(t.packLabel)}` : ''}</td>
          <td>${zk ? esc([listName('suppliers', t.supplier), t.invoice].filter(Boolean).join(' · ')) : esc(listName('purposes', t.purpose))}${t.note ? `<div class="rep-sub">${esc(t.note)}</div>` : ''}</td>
          ${zk ? `<td>${t.price ? eur(t.price) : '–'}</td>` : ''}</tr>`; }).join('')}</tbody></table>`;
    }
  }
  html += `<div class="rep-foot">Dünger &amp; Saatgut · Mengen in kg${isD ? ' · Nährstoffe = Menge × Gehalt laut Produktangabe' : ''}</div>`;
  return html;
}

/* ------------------------------------------------------------------ */
/* Mehr / Einstellungen                                                */
/* ------------------------------------------------------------------ */

const LISTS = { locations: 'Lagerorte', suppliers: 'Lieferanten', purposes: 'Verwendungszwecke' };

async function viewMehr() {
  const lb = D.meta.lastBackup ? new Date(D.meta.lastBackup).toLocaleDateString('de-AT') : 'noch nie';
  V(`<div class="card">
      <a class="list-item" href="#/einstellungen/produkte"><span>🧪 Produkte (Dünger & Saatgut)</span><span class="chev">›</span></a>
      <a class="list-item" href="#/einstellungen/locations"><span>🏠 Lagerorte</span><span class="chev">›</span></a>
      <a class="list-item" href="#/einstellungen/suppliers"><span>🚚 Lieferanten</span><span class="chev">›</span></a>
      <a class="list-item" href="#/einstellungen/purposes"><span>🌱 Verwendungszwecke</span><span class="chev">›</span></a>
    </div>
    <div class="card">
      <a class="list-item" href="#/bericht"><span>🖨️ Jahresbericht drucken / PDF</span><span class="chev">›</span></a>
      <a class="list-item" href="#/sicherung"><span>💾 Datensicherung & Excel-Export<div class="small muted">Letzte Sicherung: ${lb}</div></span><span class="chev">›</span></a>
      <a class="list-item" href="#/info"><span>ℹ️ Über die App</span><span class="chev">›</span></a>
    </div>`);
}

function viewProdukte() {
  setTitle('Produkte');
  const grp = cat => D.products.filter(p => p.cat === cat).sort((a, b) => (a.hidden - b.hidden) || a.name.localeCompare(b.name, 'de'))
    .map(p => `<a class="list-item" href="#/einstellungen/produkt/${p.id}"><span>${esc(p.name)}${p.hidden ? ' <span class="small muted">(ausgeblendet)</span>' : ''}
      <div class="small muted">${p.cat === 'duenger' ? NUTRIENTS.filter(([k]) => Number(p.nut[k])).map(([k, l]) => `${nf(p.nut[k], 1)} ${l}`).join(' · ') : esc(SAAT_GRUPPEN[p.group] || '')}</div></span><span class="chev">›</span></a>`).join('');
  V(`<a class="btn primary block" href="#/einstellungen/produkt/neu">➕ Neues Produkt</a><div class="spacer"></div>
    <h2>Mineraldünger</h2><div class="card">${grp('duenger') || '<span class="muted">keine</span>'}</div>
    <h2>Saatgut</h2><div class="card">${grp('saatgut') || '<span class="muted">keine</span>'}</div>
    <p class="small muted">Produkte, die du nicht brauchst, kannst du ausblenden. Sie verschwinden dann aus den Auswahllisten.</p>`);
}

function viewProduktEdit(m) {
  const isNew = m[1] === 'neu';
  const p = isNew ? { id: uid(), cat: 'duenger', name: '', group: 'gras', unit: 'kg', nut: {}, hidden: false, lastPack: null } : prod(m[1]);
  if (!p) return V(`<div class="empty">Produkt nicht gefunden.</div>`);
  setTitle(isNew ? 'Neues Produkt' : 'Produkt bearbeiten');
  const used = D.tx.some(t => t.productId === p.id);
  V(`<form id="pForm">
    <label class="f"><span>Name</span><input id="pName" value="${esc(p.name)}" required></label>
    <label class="f"><span>Art</span><select id="pCat" ${used ? 'disabled' : ''}><option value="duenger" ${p.cat === 'duenger' ? 'selected' : ''}>Mineraldünger</option><option value="saatgut" ${p.cat === 'saatgut' ? 'selected' : ''}>Saatgut</option></select></label>
    <label class="f" id="pGroupL"><span>Saatgut-Gruppe (bestimmt die Sackgrößen)</span><select id="pGroup">${Object.entries(SAAT_GRUPPEN).map(([k, v]) => `<option value="${k}" ${p.group === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label>
    <label class="f" id="pUnitL"><span>Mengeneinheit</span><select id="pUnit" ${used ? 'disabled' : ''}><option value="kg" ${p.unit !== 'E' ? 'selected' : ''}>kg</option><option value="E" ${p.unit === 'E' ? 'selected' : ''}>Einheiten (z. B. Saatmais 50.000 Körner)</option></select></label>
    <div id="pNut"><div class="small muted" style="margin-bottom:6px">Nährstoffgehalt in %</div>
      <div class="row">${NUTRIENTS.slice(0, 3).map(([k, l]) => `<label class="f"><span>${l}</span><input id="pn_${k}" inputmode="decimal" value="${p.nut[k] ? esc(nf(p.nut[k], 2)) : ''}"></label>`).join('')}</div>
      <div class="row">${NUTRIENTS.slice(3).map(([k, l]) => `<label class="f"><span>${l}</span><input id="pn_${k}" inputmode="decimal" value="${p.nut[k] ? esc(nf(p.nut[k], 2)) : ''}"></label>`).join('')}</div></div>
    <label class="f row" style="align-items:center"><input type="checkbox" id="pHidden" ${p.hidden ? 'checked' : ''} style="width:26px;min-height:26px;flex:0 0 26px"><span style="margin:0">In Auswahllisten ausblenden</span></label>
    <div class="form-actions">
      <button class="btn primary block" type="submit">💾 Speichern</button>
      ${!isNew ? (used ? `<div class="small muted center">Dieses Produkt hat Buchungen und kann nicht gelöscht werden – du kannst es aber ausblenden.</div>` : `<button class="btn danger block" type="button" id="pDel">🗑️ Produkt löschen</button>`) : ''}
      <button class="btn block" type="button" id="pCancel">Abbrechen</button>
    </div></form>`);
  const upd = () => {
    const cat = $('#pCat').value;
    $('#pGroupL').hidden = cat !== 'saatgut'; $('#pUnitL').hidden = cat !== 'saatgut'; $('#pNut').hidden = cat !== 'duenger';
  };
  $('#pCat').onchange = upd;
  $('#pGroup').onchange = () => { if (!used) $('#pUnit').value = $('#pGroup').value === 'mais' ? 'E' : 'kg'; };
  upd();
  $('#pCancel').onclick = back;
  if ($('#pDel')) $('#pDel').onclick = async () => {
    if (!confirm(`„${p.name}“ löschen?`)) return;
    D.products = D.products.filter(x => x.id !== p.id); await save(); toast('Produkt gelöscht'); back();
  };
  $('#pForm').onsubmit = async e => {
    e.preventDefault();
    const name = $('#pName').value.trim(); if (!name) return toast('Bitte einen Namen eingeben.');
    p.name = name;
    if (!used) p.cat = $('#pCat').value;
    if (p.cat === 'saatgut') { p.group = $('#pGroup').value; if (!used) p.unit = $('#pUnit').value; }
    else { p.group = undefined; if (!used) p.unit = 'kg'; }
    p.nut = {};
    if (p.cat === 'duenger') for (const [k] of NUTRIENTS) p.nut[k] = parseNum($('#pn_' + k).value) || 0;
    p.hidden = $('#pHidden').checked;
    if (isNew) D.products.push(p);
    await save(); toast('Gespeichert ✔'); back();
  };
}

function usedIn(list, id) {
  const key = { locations: ['loc', 'toLoc'], suppliers: ['supplier'], purposes: ['purpose'] }[list];
  return D.tx.some(t => key.some(k => t[k] === id));
}

function viewListEdit(m) {
  const list = m[1];
  setTitle(LISTS[list]);
  const items = D[list].slice().sort((a, b) => (a.hidden - b.hidden) || a.name.localeCompare(b.name, 'de'));
  V(`<form id="addForm" class="row" style="margin-bottom:12px"><input id="addName" placeholder="Neu: Name eingeben" style="flex:2"><button class="btn primary" type="submit">Hinzufügen</button></form>
    <div class="card">${items.map(x => `<div class="list-item"><span>${esc(x.name)}${x.hidden ? ' <span class="small muted">(ausgeblendet)</span>' : ''}</span>
      <span class="row" style="flex:0 0 auto;gap:6px"><button class="btn" data-ren="${x.id}" style="min-height:40px;padding:6px 10px">✏️</button>
      <button class="btn" data-hide="${x.id}" style="min-height:40px;padding:6px 10px">${usedIn(list, x.id) ? (x.hidden ? '👁️' : '🙈') : '🗑️'}</button></span></div>`).join('') || '<span class="muted">Noch keine Einträge.</span>'}</div>
    <p class="small muted">✏️ umbenennen · 🗑️ löschen · 🙈 ausblenden (wenn schon Buchungen darauf verweisen) · 👁️ wieder einblenden</p>`);
  $('#addForm').onsubmit = async e => {
    e.preventDefault(); const name = $('#addName').value.trim(); if (!name) return;
    if (D[list].some(x => x.name.toLowerCase() === name.toLowerCase())) return toast('Gibt es schon.');
    D[list].push({ id: uid(), name, hidden: false }); await save(); viewListEdit(m);
  };
  $$('[data-ren]').forEach(b => b.onclick = async () => {
    const x = D[list].find(i => i.id === b.dataset.ren); const n = prompt('Neuer Name:', x.name);
    if (n && n.trim()) { x.name = n.trim(); await save(); viewListEdit(m); }
  });
  $$('[data-hide]').forEach(b => b.onclick = async () => {
    const x = D[list].find(i => i.id === b.dataset.hide);
    if (usedIn(list, x.id)) x.hidden = !x.hidden;
    else { if (!confirm(`„${x.name}“ löschen?`)) return; D[list] = D[list].filter(i => i.id !== x.id); }
    await save(); viewListEdit(m);
  });
}

/* --- Sicherung / Export / Import --- */
const blobToDataUrl = b => new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(b); });
const dataUrlToBlob = async u => (await fetch(u)).blob();

async function buildBackup(asText = false) {
  const photos = await photoAll();
  const used = new Set(D.tx.flatMap(t => t.photos || []));
  const ph = [];
  for (const p of photos) if (used.has(p.id)) ph.push({ id: p.id, created: p.created, blob: await blobToDataUrl(p.blob), thumb: p.thumb ? await blobToDataUrl(p.thumb) : null });
  const json = JSON.stringify({ app: 'duenger-saatgut', format: 1, appVersion: APP_VERSION, exported: new Date().toISOString(), data: D, photos: ph });
  if (asText) return new File([json], `duenger-saatgut-sicherung-${today()}.txt`, { type: 'text/plain' });
  return new File([json], `duenger-saatgut-sicherung-${today()}.json`, { type: 'application/json' });
}
function download(file) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
}

function buildCsv() {
  const { invDelta } = compute();
  const typeName = { kauf: 'Einkauf', entnahme: 'Entnahme', umlagern: 'Umlagern', inventur: 'Inventur', historie: 'Nachtrag' };
  const n = x => x == null || x === '' ? '' : String(Math.round(x * 1000) / 1000).replace('.', ',');
  const c = s => { s = String(s ?? ''); return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const head = ['Datum', 'Jahr', 'Art', 'Kategorie', 'Produkt', 'Lager', 'Nach Lager', 'Menge', 'Einheit', 'Inventur-Differenz', 'Gebinde', 'Anzahl Gebinde', 'Preis gesamt €', 'Lieferant', 'Rechnungsnr.', 'Verwendung', 'Sorte', 'Charge', 'Saatgutjahr', 'N kg', 'P2O5 kg', 'K2O kg', 'S kg', 'Notiz', 'Fotos'];
  const rows = [head.join(';')];
  for (const t of D.tx.slice().sort(byDate)) {
    const p = prod(t.productId) || { name: '?', cat: '', unit: 'kg', nut: {} };
    const sign = isUse(t) ? 1 : (isBuy(t) ? 1 : 0);
    const nut = nutrientsOf(p, t.qty * sign);
    const art = t.type === 'historie' ? `Nachtrag ${t.hist === 'kauf' ? 'Zukauf' : 'Verbrauch'}` : typeName[t.type];
    rows.push([t.type === 'historie' ? '' : fmtDate(t.date), yearOf(t), art, p.cat === 'duenger' ? 'Dünger' : 'Saatgut', p.name,
      listName('locations', t.loc), listName('locations', t.toLoc), n(t.qty), p.unit === 'E' ? 'Einheiten' : 'kg',
      t.type === 'inventur' ? n(invDelta[t.id]) : '', t.packLabel || '', n(t.packCount), n(t.price), listName('suppliers', t.supplier), t.invoice || '',
      listName('purposes', t.purpose), t.sorte || '', t.charge || '', t.saatjahr || '', n(nut.N), n(nut.P), n(nut.K), n(nut.S), t.note || '', (t.photos || []).length || ''].map(c).join(';'));
  }
  return new File(['\ufeff' + rows.join('\r\n')], `duenger-saatgut-buchungen-${today()}.csv`, { type: 'text/csv' });
}

async function shareOrDownload(file, title) {
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title }); return true; } catch (e) { if (e.name === 'AbortError') return false; }
  }
  download(file); return true;
}

async function viewSicherung() {
  setTitle('Datensicherung');
  let est = '';
  try { const e = await navigator.storage.estimate(); est = `Belegter Speicher: ca. ${nf(e.usage / 1048576, 1)} MB`; } catch (e) { /* egal */ }
  const persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : null;
  const lb = D.meta.lastBackup ? new Date(D.meta.lastBackup).toLocaleString('de-AT') : 'noch nie';
  V(`<div class="info">Alle Daten liegen nur auf diesem Handy. Mach regelmäßig (z. B. einmal im Monat) eine Sicherung und speichere sie in Google Drive oder schick sie dir per E-Mail. Bei einem neuen Handy spielst du sie hier wieder ein.</div>
    <div class="card">
      <div class="muted small">Letzte Sicherung: <b>${lb}</b><br>${D.tx.length} Buchungen · ${D.products.length} Produkte${est ? ' · ' + est : ''}${persisted === false ? '<br>⚠️ Speicher noch nicht als dauerhaft markiert – App am besten vom Startbildschirm öffnen.' : ''}</div>
      <div class="spacer"></div>
      <button class="btn primary block" id="bSend">📧 Sicherung per E-Mail / Drive senden</button>
      <div class="spacer"></div>
      <button class="btn block" id="bShare">💾 Sicherung aufs Handy speichern (Download)</button>
      <div class="small muted" style="margin-top:6px">Enthält alle Buchungen und Rechnungsfotos. Am sichersten ist eine Kopie <b>außerhalb</b> des Handys – also per E-Mail an dich selbst oder in Google Drive.</div>
    </div>
    <h2>Für Excel</h2>
    <div class="card"><button class="btn block" id="bCsv">📄 Alle Buchungen als Excel-Datei (CSV)</button></div>
    <h2>Sicherung einspielen</h2>
    <div class="card">
      <label class="btn block" for="impReplace">♻️ Sicherung wiederherstellen (ersetzt alles)</label>
      <input type="file" id="impReplace" accept=".json,.txt,application/json,text/plain">
      <div class="spacer"></div>
      <label class="btn block" for="impMerge">➕ Daten hinzufügen (z. B. Vorjahreszahlen)</label>
      <input type="file" id="impMerge" accept=".json,.txt,application/json,text/plain">
      <div class="small muted" style="margin-top:6px">„Hinzufügen“ übernimmt Buchungen aus einer Datei zusätzlich zu den vorhandenen. Doppelte Buchungen werden übersprungen.</div>
    </div>`);
  $('#bShare').onclick = async () => {
    toast('Sicherung wird erstellt …');
    download(await buildBackup());
    D.meta.lastBackup = Date.now(); await save(); toast('Sicherung im Download-Ordner gespeichert ✔'); viewSicherung();
  };
  $('#bSend').onclick = async () => {
    toast('Sicherung wird erstellt …');
    const f = await buildBackup(true);
    if (navigator.canShare && navigator.canShare({ files: [f] })) {
      try {
        await navigator.share({ files: [f], title: 'Dünger & Saatgut – Sicherung', text: `Datensicherung Dünger & Saatgut vom ${new Date().toLocaleDateString('de-AT')}` });
        D.meta.lastBackup = Date.now(); await save(); toast('Sicherung gesendet ✔'); viewSicherung();
      } catch (e) { if (e.name !== 'AbortError') toast('Teilen hat nicht geklappt – bitte „aufs Handy speichern“ verwenden.'); }
    } else {
      download(f);
      D.meta.lastBackup = Date.now(); await save();
      toast('Teilen geht hier nicht – Datei wurde heruntergeladen.');
      viewSicherung();
    }
  };
  $('#bCsv').onclick = () => shareOrDownload(buildCsv(), 'Dünger & Saatgut – Buchungen');
  $('#impReplace').onchange = e => importFile(e.target, 'replace');
  $('#impMerge').onchange = e => importFile(e.target, 'merge');
}

async function importFile(input, mode) {
  const f = input.files[0]; input.value = ''; if (!f) return;
  let obj;
  try { obj = JSON.parse(await f.text()); } catch (e) { return toast('Die Datei ist keine gültige Sicherung.'); }
  if (!obj || obj.app !== 'duenger-saatgut' || !obj.data) return toast('Die Datei ist keine Sicherung dieser App.');
  const nd = normalize(obj.data);
  if (mode === 'replace') {
    if (!confirm(`Alle aktuellen Daten durch die Sicherung vom ${new Date(obj.exported).toLocaleString('de-AT')} ersetzen?\n(${nd.tx.length} Buchungen)`)) return;
    await photoClear();
    for (const p of obj.photos || []) await photoPut({ id: p.id, created: p.created, blob: await dataUrlToBlob(p.blob), thumb: p.thumb ? await dataUrlToBlob(p.thumb) : null });
    D = nd; await save(); urlCache.clear();
    toast('Sicherung wiederhergestellt ✔');
  } else {
    // Zusammenführen: Stammdaten über den Namen zuordnen
    const mapIds = (list, keyFn) => {
      const map = {};
      for (const it of nd[list]) {
        const ex = D[list].find(x => keyFn(x) === keyFn(it));
        if (ex) map[it.id] = ex.id;
        else { const n = { ...it, id: D[list].some(x => x.id === it.id) ? uid() : it.id }; D[list].push(n); map[it.id] = n.id; }
      }
      return map;
    };
    const pm = mapIds('products', x => x.cat + '|' + x.name.toLowerCase());
    // Fehlende Nährstoffwerte bei vorhandenen Produkten ergänzen (nichts überschreiben)
    for (const it of nd.products) {
      const ex = D.products.find(x => x.id === pm[it.id]);
      if (!ex || ex === it || !it.nut) continue;
      for (const [k] of NUTRIENTS) if (!Number(ex.nut[k]) && Number(it.nut[k])) ex.nut[k] = Number(it.nut[k]);
      if (!ex.lastPack && it.lastPack) ex.lastPack = it.lastPack;
    }
    const lm = mapIds('locations', x => x.name.toLowerCase());
    const sm = mapIds('suppliers', x => x.name.toLowerCase());
    const um = mapIds('purposes', x => x.name.toLowerCase());
    const existing = new Set(D.tx.map(t => t.id));
    const photoIds = new Set();
    let added = 0;
    for (const t of nd.tx) {
      if (existing.has(t.id)) continue;
      const n = { ...t, productId: pm[t.productId] || t.productId };
      if (n.loc) n.loc = lm[n.loc] || n.loc; if (n.toLoc) n.toLoc = lm[n.toLoc] || n.toLoc;
      if (n.supplier) n.supplier = sm[n.supplier] || n.supplier; if (n.purpose) n.purpose = um[n.purpose] || n.purpose;
      (n.photos || []).forEach(id => photoIds.add(id));
      D.tx.push(n); added++;
    }
    for (const p of obj.photos || []) if (photoIds.has(p.id)) await photoPut({ id: p.id, created: p.created, blob: await dataUrlToBlob(p.blob), thumb: p.thumb ? await dataUrlToBlob(p.thumb) : null });
    await save();
    toast(`${added} Buchungen hinzugefügt ✔`);
  }
  viewSicherung();
}

function viewInfo() {
  setTitle('Über die App');
  V(`<div class="card"><b>Dünger &amp; Saatgut</b> · Version ${APP_VERSION}<br><br>
    Lagerverwaltung für zugekauften Mineraldünger und Saatgut.<br><br>
    • Alle Daten bleiben auf diesem Handy, es gibt kein Konto und keine Kosten.<br>
    • Funktioniert auch ohne Internet.<br>
    • Nährstoffgehalte der vorgegebenen Dünger sind Richtwerte – bitte mit dem Sackanhänger bzw. Lieferschein vergleichen und unter „Produkte“ anpassen.<br><br>
    <span class="small muted">Tipp: Im Chrome-Menü (⋮) „Zum Startbildschirm hinzufügen“ bzw. „App installieren“ wählen.</span></div>`);
}

/* ------------------------------------------------------------------ */
/* Start                                                               */
/* ------------------------------------------------------------------ */

async function start() {
  await load();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => { });
  $('#backBtn').onclick = back;
  window.addEventListener('hashchange', render);
  if (!location.hash) location.replace('#/bestand');
  await render();
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    const hadController = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloaded) return;
      reloaded = true;
      location.reload();   // neue Version sofort anzeigen
    });
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => r.update()).catch(() => { });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') navigator.serviceWorker.getRegistration().then(r => r && r.update()).catch(() => { });
    });
  }
}
start().catch(err => { V(`<div class="warn">Fehler beim Start: ${esc(err.message)}</div>`); console.error(err); });
