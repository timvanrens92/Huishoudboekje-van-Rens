import '@fontsource-variable/bricolage-grotesque';
import '@fontsource-variable/figtree';
import './style.css';
import { createClient } from '@supabase/supabase-js';
import {
  payee, parseAmount, parseBalance, parseIban, formatAmount, formatRound, amountInput, isoDate, monthOf, shiftMonth,
  occurrencesBetween, perMonth, totals, byCategory, forecast, onlyComplete, accountBalance, freeBalance, toCsv,
} from './lib.js';
import { prepareTransfers, historyOf, paidAfter, currentBalance, newBalance, movesSince, sameDayMoves } from './transfers.js';
import { decode, readBankFile, addKeys, uniqueRows, prepare, warnings, pastImports, importDue, suggestedCategories } from './import.js';
import { potForecast, byPeriod, parseRate } from './pots.js';
import { unusual, byShop, yearOverview, monthlyFit, payingBalance, comingMoves, fixedMoves, lowPoint, goalDate, perYear, spreadCosts } from './insights.js';
import { missingFiles } from './checks.js';
import { findRecurring, priceChanges, newAmounts, checkBooked, paidEarly } from './recurring.js';
import { pdfPages, readRaboPdf } from './rabopdf.js';

const URL_ = import.meta.env.VITE_SUPABASE_URL;
const KEY = import.meta.env.VITE_SUPABASE_KEY;
const sb = URL_ && KEY ? createClient(URL_, KEY) : null;

const TABLES = ['categories', 'recurring', 'transactions', 'accounts', 'transfers', 'goals'];
const today = () => isoDate(new Date());
const emptyState = () => ({
  user: null, members: [], categories: [], recurring: [], transactions: [], accounts: [], transfers: [], goals: [],
  tab: 'overzicht', month: monthOf(today()), ahead: shiftMonth(monthOf(today()), 1), span: 'maand', everywhere: false, fixedView: 'lijst', aheadView: 'geld', pot: '', potUnit: 'maand', potAt: '', search: '', category: '', person: '',
});
let S = emptyState();
let channel = null;
let shared = null; // bestanden die vanuit een andere app gedeeld zijn, tot ze bekeken worden

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const show = (id, text) => { $(id).textContent = text || ''; $(id).hidden = !text; };
let toastTimer;
function toast(text) {
  show('toast', text);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => show('toast', ''), 2600);
}

/* ---------- opslag ---------- */
async function run(query) {
  const { data, error } = await query;
  if (error) throw error;
  return data;
}
function errorText(e) {
  if (!navigator.onLine || /fetch/i.test(e?.message || '')) return 'Geen verbinding. Controleer je internet en probeer het opnieuw.';
  return `Dat lukte niet: ${e?.message || 'onbekende fout'}`;
}

async function fetchAll(table) {
  const size = 1000; // Supabase geeft per keer hooguit 1000 rijen
  const rows = [];
  for (;;) {
    const page = await run(sb.from(table).select('*').order('id').range(rows.length, rows.length + size - 1));
    rows.push(...page);
    if (page.length < size) return rows;
  }
}
async function loadData() {
  const rows = await Promise.all(TABLES.map(fetchAll));
  TABLES.forEach((t, i) => { S[t] = rows[i]; });
}
function put(table, row) {
  const i = S[table].findIndex(x => x.id === row.id);
  if (i < 0) S[table].push(row); else S[table][i] = row;
}
const drop = (table, id) => { S[table] = S[table].filter(x => x.id !== id); };

async function save(table, id, values) {
  const q = id ? sb.from(table).update(values).eq('id', id) : sb.from(table).insert(values);
  put(table, await run(q.select().single()));
}
async function remove(table, id) {
  await run(sb.from(table).delete().eq('id', id));
  drop(table, id);
}

async function refresh() {
  try {
    await run(sb.rpc('book_recurring'));
    await loadData();
    show('notice', '');
  } catch (e) { show('notice', errorText(e)); }
  render();
}
function listen() {
  channel = sb.channel('huishouden');
  for (const table of TABLES) {
    channel.on('postgres_changes', { event: '*', schema: 'public', table }, p => {
      if (p.eventType === 'DELETE') drop(table, p.old.id); else put(table, p.new);
      render();
    });
  }
  channel.subscribe();
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && S.user) refresh(); // na slapen kan er iets gemist zijn
});

/* ---------- inloggen ---------- */
function showLogin(message, codeStep = false) {
  $('app').hidden = true;
  $('login').hidden = false;
  $('loginForm').hidden = codeStep;
  $('codeForm').hidden = !codeStep;
  show('loginMsg', message || (shared?.length ? 'Log in om het gedeelde bestand te bekijken.' : ''));
}
async function enter() {
  const { data: level, error } = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
  if (error) return showLogin(errorText(error));
  if (level.nextLevel === 'aal2' && level.currentLevel !== 'aal2') return showLogin('', true);
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return showLogin();
  try {
    S.members = await run(sb.from('members').select('*').order('name'));
  } catch (e) { return showLogin(errorText(e)); }
  const email = session.user.email.toLowerCase();
  if (!S.members.some(m => m.email === email)) {
    await sb.auth.signOut({ scope: 'local' });
    return showLogin('Dit account heeft geen toegang tot dit huishoudboekje.');
  }
  S.user = email;
  $('login').hidden = true;
  $('app').hidden = false;
  await refresh();
  if (!channel) listen();
  openShared();
}
async function logout() {
  await sb.auth.signOut({ scope: 'local' });
  location.reload(); // wist alle gegevens uit het geheugen
}
function onSubmit(form, handler) {
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const btn = form.querySelector('.btn');
    btn.disabled = true;
    try { await handler(Object.fromEntries(new FormData(form)), form); } finally { btn.disabled = false; }
  });
}
onSubmit($('loginForm'), async (v, form) => {
  const { error } = await sb.auth.signInWithPassword({ email: v.email.trim(), password: v.password });
  if (error) return showLogin(error.code === 'invalid_credentials' ? 'E-mailadres of wachtwoord klopt niet.' : errorText(error));
  form.reset();
  await enter();
});
onSubmit($('codeForm'), async (v, form) => {
  const { data } = await sb.auth.mfa.listFactors();
  const { error } = await sb.auth.mfa.challengeAndVerify({ factorId: data?.totp[0]?.id, code: v.code.replace(/\s/g, '') });
  form.reset();
  if (error) return showLogin('Die code klopt niet. Probeer de nieuwste code.', true);
  await enter();
});

/* ---------- namen ---------- */
const category = id => S.categories.find(c => c.id === id);
const categoryName = id => category(id)?.name ?? 'Onbekend';
const memberName = email => S.members.find(m => m.email === email)?.name ?? 'Samen';
const byName = (a, b) => a.name.localeCompare(b.name, 'nl');
const inMonth = m => S.transactions.filter(t => monthOf(t.date) === m);
const monthLabel = (m, opt = { month: 'long', year: 'numeric' }) =>
  new Date(m + '-15T12:00:00').toLocaleDateString('nl-NL', opt);
const dayLabel = d => new Date(d + 'T12:00:00').toLocaleDateString('nl-NL', { weekday: 'long', day: 'numeric', month: 'long' });
/** "3 dec", met het jaar erbij als het meer dan een half jaar weg is. */
const shortDate = d => new Date(d + 'T12:00:00').toLocaleDateString('nl-NL', { day: 'numeric', month: 'short', ...(Math.abs(Date.parse(d) - Date.parse(today())) > 180 * 864e5 && { year: 'numeric' }) });
const PERIODS = [
  ['1-week', 'Elke week'], ['4-week', 'Elke 4 weken'], ['1-month', 'Elke maand'],
  ['3-month', 'Elk kwartaal'], ['6-month', 'Elk half jaar'], ['12-month', 'Elk jaar'],
];
const periodName = r => PERIODS.find(p => p[0] === `${r.every}-${r.unit}`)?.[1] ?? '';
/** "Gestegen met € 2,00 (4%) op 3 dec 2026, was € 50,00"; duurder is rood, meer inkomen groen. */
function changeText(kind, { date, amount_cents, before }) {
  const up = amount_cents > before, diff = Math.abs(amount_cents - before);
  const percent = (diff / before * 100).toLocaleString('nl-NL', { maximumFractionDigits: diff / before < 0.1 ? 1 : 0 });
  return `<span class="change ${up === (kind === 'inkomst') ? 'plus' : 'over-text'}">${up ? 'Gestegen' : 'Gedaald'} met ${formatAmount(diff)} (${percent}%) op ${shortDate(date)}, was ${formatAmount(before)}</span>`;
}
const signed = t => (t.kind === 'inkomst' ? `<span class="num plus">+ ${formatAmount(t.amount_cents)}</span>` : `<span class="num">${formatAmount(t.amount_cents)}</span>`);

const KINDS = [['betaal', 'Betaalrekening', 'Betalen'], ['spaar', 'Spaarrekening', 'Sparen'], ['schuld', 'Hypotheek of lening', 'Hypotheek en leningen']];
// In de volgorde waarin ze zijn toegevoegd, net als bij de bank.
const byAdded = (a, b) => a.created_at.localeCompare(b.created_at) || byName(a, b);
const accountsOf = kind => S.accounts.filter(a => a.kind === kind).sort(byAdded);
const potsOf = id => S.accounts.filter(a => a.parent_id === id).sort(byAdded);
const ownBalance = a => currentBalance(a, S.transfers, today());
const balance = a => accountBalance(a, S.accounts, ownBalance);
const movable = a => a.kind === 'potje' || (a.kind === 'spaar' && !potsOf(a.id).length);
/** Overboekingen op de dag van het ingevulde saldo waarvan nog niet gezegd is of ze er al in zaten. */
const openMoves = a => (movable(a) ? sameDayMoves(a, S.transfers).filter(t => a.same_day?.[t.id] === undefined) : []);
const openText = a => (openMoves(a).length ? '<span class="change over-text">Zit alles in dit saldo? Tik om te kijken</span>' : '');
const sumBalance = list => list.reduce((n, a) => n + balance(a), 0);
const money = cents => `<span class="num${cents < 0 ? ' over-text' : ''}">${formatAmount(cents)}</span>`;

const free = a => freeBalance(a, S.accounts, S.goals, ownBalance);
const accountName = id => S.accounts.find(a => a.id === id)?.name ?? 'Onbekend';
/** Eén overboeking; vanuit een rekening of potje gezien staat er plus of min voor. */
function transferItem(t, id) {
  const inside = new Set([id, ...potsOf(id).map(p => p.id)]);
  const into = inside.has(t.to_id), out = inside.has(t.from_id);
  const amount = formatAmount(t.amount_cents);
  const title = into === out ? `${accountName(t.from_id)} naar ${accountName(t.to_id)}`
    : into ? `Van ${accountName(t.from_id)}${t.to_id === id ? '' : ` naar ${accountName(t.to_id)}`}`
      : `Naar ${accountName(t.to_id)}${t.from_id === id ? '' : ` uit ${accountName(t.from_id)}`}`;
  const isPot = S.accounts.find(a => a.id === t.from_id)?.kind === 'potje';
  // Het eigen rekeningnummer en "naar: potje" zeggen niets nieuws.
  const text = [t.from_id, t.to_id].reduce((s, a) => s.replace(new RegExp(`(van|naar): ${accountName(a).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'), ''), t.description.replace(/\b[A-Z]{2}\d{2}[A-Z]{4}\d{10}-?/, '')).trim();
  const paid = isPot && paidAfter(t, S.transactions);
  return `<button class="item" data-act="edit-transfer" data-id="${t.id}"><span><strong>${esc(title)}</strong>
    <span class="muted">${shortDate(t.date)}${text ? `, ${esc(text)}` : ''}${t.one_off ? ', eenmalig' : ''}</span>
    ${paid ? `<span class="muted paid">Daarna waarschijnlijk betaald: ${esc(paid.description || categoryName(paid.category_id))}, ${shortDate(paid.date)}</span>` : ''}</span>
    ${into === out ? `<span class="num">${amount}</span>` : into ? `<span class="num plus">+ ${amount}</span>` : `<span class="num">− ${amount}</span>`}</button>`;
}

/* ---------- doelen ---------- */
const goalsOf = id => S.goals.filter(g => !id || g.account_id === id).sort(byAdded);
const goalTrack = g => `<span class="track"><i data-width="${Math.min(100, (g.saved_cents / g.target_cents) * 100).toFixed(1)}"></i></span>`;
const goalLeft = g => (g.saved_cents >= g.target_cents ? 'Doel gehaald' : `nog ${formatAmount(g.target_cents - g.saved_cents)}`);
/** Wanneer het doel met dit tempo gehaald is, als zin zonder punt. */
function goalWhen(g) {
  const item = potForecast(S.accounts, S.transfers, today(), 132).items.get(g.account_id);
  const when = item && goalDate(g, goalsOf(), item);
  if (!item || when === 'gehaald') return '';
  if (when === 'genoeg') return 'Er is al genoeg vrij in het potje';
  return when ? `Met dit tempo in ${monthLabel(when)}` : item.net > 0 ? 'Met dit tempo duurt het langer dan 10 jaar' : 'Er komt per maand niets bij in dit potje';
}
const goalItem = g => `<button class="goal" data-act="show-goal" data-id="${g.id}">
  <span class="row"><strong>${esc(g.name)}</strong><span class="num">${formatAmount(g.saved_cents)}</span></span>${goalTrack(g)}
  <span class="row muted"><span>${goalLeft(g)}</span><span class="num">doel ${formatAmount(g.target_cents)}</span></span>${goalWhen(g) ? `<span class="muted">${goalWhen(g)}</span>` : ''}</button>`;
const freeText = a => {
  const left = free(a);
  return left < 0 ? `<p class="over-text">Er staat ${formatAmount(-left)} meer opzij dan er in ${esc(a.name)} zit. Haal geld van een doel af of werk het saldo bij.</p>`
    : `<p class="muted">Nog vrij in ${esc(a.name)}: <b class="num">${formatAmount(left)}</b></p>`;
};
/** Rekeningen en potjes waar een doel geld uit kan halen. */
const goalSources = () => accountsOf('spaar').flatMap(a => (potsOf(a.id).length ? potsOf(a.id) : [a]));
const setWidths = root => { for (const el of root.querySelectorAll('[data-width]')) el.style.width = `${el.dataset.width}%`; };

/* ---------- schermen ---------- */
function render() {
  if (!S.user) return;
  const everywhere = S.tab === 'boekingen' && S.everywhere;
  const title = { boekingen: everywhere && 'Alle maanden', rekeningen: 'Rekeningen en potjes', voorspelling: 'Voorspelling', vast: 'Vaste posten', categorieen: 'Categorieën' }[S.tab];
  const yearly = S.tab === 'overzicht' && S.span === 'jaar';
  $('monthTitle').textContent = title || (yearly ? S.month.slice(0, 4) : monthLabel(S.month));
  document.querySelectorAll('[data-act=month]').forEach((b, i) => b.setAttribute('aria-label', `${['Vorig', 'Volgend'][i]}${yearly ? ' jaar' : 'e maand'}`));
  document.querySelector('.month').classList.toggle('plain', !!title);
  for (const b of document.querySelectorAll('nav button')) {
    b.toggleAttribute('aria-current', b.dataset.tab === S.tab);
  }
  // Bij live bijwerken mag het zoekveld de focus en de cursor niet kwijtraken.
  const focused = document.activeElement;
  const keep = $('view').contains(focused) && focused.id
    ? { id: focused.id, at: focused.tagName === 'INPUT' ? focused.selectionStart : null } : null;
  $('view').innerHTML = VIEWS[S.tab]();
  setWidths($('view'));
  if (keep && $(keep.id)) {
    $(keep.id).focus({ preventScroll: true });
    if (keep.at != null) $(keep.id).setSelectionRange(keep.at, keep.at);
  }
}

const spentRow = (c, spent, max) => `<button class="meter" data-act="show-category" data-id="${c.id}"><span class="row"><span>${esc(c.name)}</span><span class="num">${formatAmount(spent)}</span></span>
  <span class="track"><i data-width="${(spent / max * 100).toFixed(1)}"></i></span></button>`;
/** De eerste `count` regels, met de rest achter "Nog 12 bekijken". */
const firstFew = (rows, count, wrap = x => x) => wrap(rows.slice(0, count).join(''))
  + (rows.length > count ? `<details><summary>Nog ${rows.length - count} bekijken</summary>${wrap(rows.slice(count).join(''))}</details>` : '');

/** Staven voor inkomsten en uitgaven; `data` is een lijst van { m, inkomst, uitgave, over }. */
function chart(title, all, selected, act) {
  // Maanden van vóór de eerste boeking zijn geen maanden zonder uitgaven.
  const from = all.findIndex(d => d.inkomst || d.uitgave);
  const data = all.slice(Math.max(0, from));
  const max = Math.max(...data.flatMap(d => [d.inkomst, d.uitgave]));
  if (!max) return '';
  const power = 10 ** Math.floor(Math.log10(max));
  const top = [1, 1.2, 1.6, 2, 3, 4, 5, 6, 8, 10].map(n => n * power).find(n => n >= max);
  const W = 400, H = 210, L = 66, B = 180, T = 14, band = (W - L) / data.length, bw = Math.min(17, band / 2 - 3);
  const y = v => B - (v / top) * (B - T);
  const bar = (x, v, cls) => {
    const h = B - y(v), r = Math.min(4, h);
    return h > 0 ? `<path class="${cls}" d="M${x} ${B}V${y(v) + r}q0 ${-r} ${r} ${-r}h${bw - 2 * r}q${r} 0 ${r} ${r}V${B}z"/>` : '';
  };
  return `<section>
    <h2>${title}</h2>
    <div class="legend"><span class="key k-in">Inkomsten</span><span class="key k-out">Uitgaven</span></div>
    <svg class="chart" viewBox="0 0 ${W} ${H}" role="group" aria-label="Inkomsten en uitgaven per maand">
      ${[0, top / 2, top].map(v => `<path class="grid" d="M${L} ${y(v)}H${W}"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${formatRound(v)}</text>`).join('')}
      ${data.map((d, i) => {
        const x = L + band * i, c = x + band / 2;
        const label = `${monthLabel(d.m)}: ${formatAmount(d.inkomst)} in, ${formatAmount(d.uitgave)} uit`;
        return `<g class="${d.m === selected ? 'now' : ''}" tabindex="0" role="button" data-act="${act}" data-month="${d.m}" aria-label="${label}">
          <title>${label}</title>${bar(c - bw - 1, d.inkomst, 'in')}${bar(c + 1, d.uitgave, 'out')}
          <text x="${c}" y="${H - 8}" text-anchor="middle">${monthLabel(d.m, { month: 'short' })}</text>
          <rect class="hit" x="${x}" y="0" width="${band}" height="${H}" rx="8"/></g>`;
      }).join('')}
    </svg>
    <details><summary>Bekijk als tabel</summary><table>
      <tr><th>Maand</th><th>In</th><th>Uit</th><th>Over</th></tr>
      ${data.map(d => `<tr><td>${monthLabel(d.m)}</td><td>${formatAmount(d.inkomst)}</td><td>${formatAmount(d.uitgave)}</td><td>${formatAmount(d.over)}</td></tr>`).join('')}
    </table></details>
  </section>`;
}

/* ---------- verloop van potjes en sparen ---------- */
const segButtons = (act, label, list, current) => `<div class="seg n${list.length}" role="group" aria-label="${label}">${list.map(([v, n]) =>
  `<button data-act="${act}" data-value="${v}" aria-pressed="${v === current}">${n}</button>`).join('')}</div>`;
const aheadSwitch = () => segButtons('ahead-view', 'Wat wil je zien', [['geld', 'Inkomsten en uitgaven'], ['potjes', 'Potjes en sparen']], S.aheadView);
const UNITS = [['maand', 'Maand', 13], ['kwartaal', 'Kwartaal', 9], ['jaar', 'Jaar', 11]];
const periodLabel = (p, unit) => {
  const [year, n] = p.key.split('-');
  return { maand: () => monthLabel(p.month), kwartaal: () => `${Number(n) + 1}e kwartaal ${year}`, jaar: () => year }[unit]();
};
/** "+ € 25,00", "− € 10,00" of "€ 0,00" */
const change = cents => `${cents > 0 ? '+ ' : cents < 0 ? '− ' : ''}${formatAmount(Math.abs(cents))}`;

/** Lijn met het saldo aan het eind van elke periode; tik op een punt om die periode te kiezen. */
function lineChart(points, selected, unit) {
  const max = Math.max(...points.map(p => p.balance));
  if (max <= 0) return '';
  const power = 10 ** Math.floor(Math.log10(max));
  const top = [1, 1.2, 1.6, 2, 3, 4, 5, 6, 8, 10].map(n => n * power).find(n => n >= max);
  const W = 400, H = 210, L = 66, B = 180, T = 14, band = (W - L) / points.length;
  const x = i => L + band * (i + 0.5), y = v => B - (Math.max(0, v) / top) * (B - T);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.balance).toFixed(1)}`).join('');
  const short = p => ({ maand: () => monthLabel(p.month, { month: 'short' }), kwartaal: () => `K${Number(p.key.split('-')[1]) + 1}`, jaar: () => `'${p.key.slice(2, 4)}` })[unit]();
  const every = unit === 'maand' ? 2 : 1;
  const [a, z] = [x(0), x(points.length - 1)];
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="group" aria-label="Verwacht saldo per ${unit}">
    ${[0, top / 2, top].map(v => `<path class="grid" d="M${L} ${y(v)}H${W}"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${formatRound(v)}</text>`).join('')}
    <path class="area" d="${line}L${z.toFixed(1)} ${B}L${a.toFixed(1)} ${B}z"/><path class="line" d="${line}"/>
    ${points.map((p, i) => {
      const label = `${periodLabel(p, unit)}: ${formatAmount(p.balance)}`, now = p.key === selected;
      return `<g class="${now ? 'now' : ''}" tabindex="0" role="button" data-act="pot-at" data-value="${p.key}" aria-label="${label}"><title>${label}</title>
        ${now ? `<circle class="dot" cx="${x(i)}" cy="${y(p.balance)}" r="5"/>` : ''}
        ${i % every === 0 ? `<text x="${x(i)}" y="${H - 8}" text-anchor="middle">${short(p)}</text>` : ''}
        <rect class="hit" x="${L + band * i}" y="0" width="${band}" height="${H}" rx="6"/></g>`;
    }).join('')}
  </svg>`;
}

function potsAhead() {
  const saving = accountsOf('spaar');
  if (!saving.length) {
    return `<section><p class="empty">Voeg bij Saldo je spaarrekeningen en potjes toe, dan zie je hier hoe ze verlopen.</p>
      <button class="btn" data-act="tab" data-tab="rekeningen">Naar Saldo</button></section>`;
  }
  const { basis, items } = potForecast(S.accounts, S.transfers, today(), 132);
  const id = items.has(S.pot) ? S.pot : saving[0].id; // zonder '' is er maar één rekening
  const x = items.get(id), name = id ? x.a.name : 'Alles samen';
  const [, , count] = UNITS.find(u => u[0] === S.potUnit);
  const points = byPeriod(x.months, S.potUnit, count);
  const at = points.find(p => p.key === S.potAt) ?? points.at(-1);
  const shown = x.months.slice(0, x.months.findIndex(m => m.month === points.at(-1).month) + 1);
  const dry = item => item.balance > 0 && item.months.slice(0, shown.length).find(m => m.balance <= 0);
  const empty = dry(x);
  const seen = basis.length === 1 ? monthLabel(basis[0]) : `${basis.length} maanden (${monthLabel(basis[0] ?? monthOf(today()))} t/m ${monthLabel(basis.at(-1) ?? monthOf(today()))})`;
  const group = !!id && potsOf(id).length > 0;
  const own = x.a?.monthly_cents != null;
  const moves = id && !group && !own ? countedMoves(id, basis) : [];
  const once = moves.filter(t => t.one_off).length;
  const dryText = ' Raakt een potje leeg, dan gaat wat er daarna nog uit zou gaan van dit totaal af.';
  const why = !id ? `De som van al je spaarrekeningen en potjes.${dryText}`
    : group ? `De som van de potjes in deze rekening.${dryText}`
      : own ? `Je hebt zelf ingevuld: ${change(x.net)} per maand.`
        : x.into || x.out ? `Geschat op ${change(x.net)} per maand: gemiddeld ${formatAmount(x.into)} erin en ${formatAmount(x.out)} eruit in ${seen}.${once ? ` Zonder ${once === 1 ? '1 eenmalige overboeking' : `${once} eenmalige overboekingen`}.` : ''}`
          : once ? 'Alle overboekingen van en naar deze plek zijn als eenmalig aangevinkt, dus de app rekent met € 0,00 per maand.'
          : 'De app heeft nog geen overboekingen van of naar deze plek gezien. Vul zelf in wat er per maand bij komt.';
  const interest = points.reduce((n, p) => n + p.interest, 0);
  const row = ([k, item], cls = '') => {
    const end = item.months.find(m => m.month === at.month).balance;
    return `<button class="item${cls}" data-act="pick-pot" data-value="${k}"${k === id ? ' aria-current="true"' : ''}><span><strong>${esc(k ? item.a.name : 'Alles samen')}</strong>
      <span class="muted">nu ${formatAmount(item.known)}<br>${change(item.net)} per maand</span>${dry(item) ? `<span class="change over-text">Zo leeg in ${monthLabel(dry(item).month)}</span>` : ''}</span>${money(end)}</button>`;
  };
  const get = a => [a.id, items.get(a.id)];
  const until = S.potUnit === 'maand' ? monthLabel(at.month) : periodLabel(at, S.potUnit);
  return `<section id="potTop">
      <div class="hero"><span class="muted">${esc(name)}, eind ${until}</span><b>${formatAmount(at.balance)}</b></div>
      <div class="flow"><span>Nu<b class="num">${formatAmount(x.known)}</b></span><span>Per maand<b class="num">${change(x.net)}</b></span>
        <span>Rente tot dan<b class="num">${formatAmount(points.slice(0, points.indexOf(at) + 1).reduce((n, p) => n + p.interest, 0))}</b></span></div>
      ${segButtons('pot-unit', 'Per', UNITS, S.potUnit)}
      ${lineChart(points, at.key, S.potUnit)}
      ${empty ? `<p class="over-text">Als het zo doorgaat, is ${esc(name)} eind ${monthLabel(empty.month)} leeg. ${own ? '' : 'Was er een eenmalige opname? Vink die dan hieronder aan.'}</p>` : ''}
      <p class="expect">${why}${interest || !id || x.rated ? '' : group || x.a.kind === 'spaar' ? ' Er is nog geen rente ingevuld.' : ''}</p>
      ${moves.length ? `<button class="btn ghost" data-act="one-off" data-id="${id}">Eenmalige bedragen aanvinken</button>` : ''}
      ${id ? `<button class="btn ghost" data-act="edit-ahead" data-id="${id}">${group ? 'Rente aanpassen' : x.a.kind === 'spaar' ? 'Bedrag of rente aanpassen' : 'Bedrag per maand aanpassen'}</button>` : ''}
      <details><summary>Bekijk als tabel</summary><table>
        <tr><th>Eind van</th><th>Erbij of eraf</th><th>Rente</th><th>Saldo</th></tr>
        ${points.map(p => `<tr><td>${S.potUnit === 'maand' ? monthLabel(p.month, { month: 'short', year: 'numeric' }) : S.potUnit === 'kwartaal' ? `K${Number(p.key.split('-')[1]) + 1} ${p.key.split('-')[0]}` : p.key.split('-')[0]}</td><td>${change(p.flow)}</td><td>${formatAmount(p.interest)}</td><td>${formatAmount(p.balance)}</td></tr>`).join('')}
      </table></details>
    </section>
    <section><div class="head"><h2>Rekeningen en potjes</h2><span class="muted">eind ${until}</span></div>
      <div class="list">${items.has('') ? row(['', items.get('')]) : ''}${saving.map(a => row(get(a)) + potsOf(a.id).map(p => row(get(p), ' pot')).join('')).join('')}</div>
      <p class="muted">Tik op een rekening of potje om het verloop te zien.</p></section>
    <section><h2>Zo is het gerekend</h2>
      <p class="muted">${basis.length ? `Wat er per maand bij komt of af gaat is het gemiddelde van ${basis.length === 1 ? 'alleen ' : ''}${seen}, tenzij je zelf een bedrag invult. Wat je als eenmalig aanvinkt, telt niet mee.` : 'Er zijn nog geen hele maanden met overboekingen om een gemiddelde van te nemen.'} ${basis.length < 3 ? 'Dat is nog weinig, dus zeker de bedragen per jaar zijn een ruwe schatting. Met elke maand die je importeert wordt het beter.' : 'Verder vooruit wordt het onzekerder.'}</p>
      <p class="muted">De rente groeit elke dag aan en komt in januari op de rekening${saving.some(a => potsOf(a.id).length) ? ', bij potjes op je vrije spaargeld' : ''}. De rente over dit jaar tot nu toe is geschat met je saldo van nu. Verandert de bank de rente, pas die dan hier aan.</p>
      ${[...items.values()].some(i => i.unplaced) ? '<p class="muted">Overboekingen waarvan het potje onbekend is, tellen niet mee.</p>' : ''}</section>`;
}

/** De overboekingen waar het gemiddelde van een potje of rekening op rust. */
const countedMoves = (id, basis) => historyOf(id, S.accounts, S.transfers).filter(t => basis.includes(monthOf(t.date)));

/** Vink in één keer aan wat eenmalig was. */
function oneOffForm(a) {
  const { basis } = potForecast(S.accounts, S.transfers, today(), 1);
  const list = countedMoves(a.id, basis);
  openDialog(esc(a.name), `<form><p>Vink aan wat eenmalig was. Dat telt dan niet mee in het bedrag per maand. Je saldo verandert er niet door.</p>
    <div class="list">${list.map((t, i) => `<label class="pick check"><input type="checkbox" name="once-${i}"${t.one_off ? ' checked' : ''}>
      <span><span class="row"><strong>${t.to_id === a.id ? `Van ${esc(accountName(t.from_id))}` : `Naar ${esc(accountName(t.to_id))}`}</strong><span class="num${t.to_id === a.id ? ' plus' : ''}">${change(t.to_id === a.id ? t.amount_cents : -t.amount_cents)}</span></span>
      <span class="muted">${shortDate(t.date)}${t.description ? `, ${esc(t.description)}` : ''}</span></span></label>`).join('')}</div>
    <button class="btn">Opslaan</button></form>`);
  dialog.scrollTop = 0;
  onSubmit(dialog.querySelector('form'), async v => {
    show('dialogMsg', '');
    try {
      for (const one_off of [true, false]) {
        const ids = list.filter((t, i) => !!v[`once-${i}`] === one_off && !!t.one_off !== one_off).map(t => t.id);
        if (ids.length) (await run(sb.from('transfers').update({ one_off }).in('id', ids).select())).forEach(r => put('transfers', r));
      }
      dialog.close();
      toast('Opgeslagen');
    } catch (e) { show('dialogMsg', errorText(e)); $('dialogMsg').scrollIntoView(); }
    render();
  });
}

/** Bedrag per maand en, voor een spaarrekening, de rente per schijf. */
function aheadForm(a) {
  const pots = potsOf(a.id);
  const tiers = [0, 1, 2, 3].map(i => a.interest?.[i]);
  const rate = t => (t ? String(t.percent).replace('.', ',') : '');
  editForm({
    title: esc(a.name), table: 'accounts', row: a, removable: false,
    fields: `${pots.length ? '' : `<label>Per maand erbij <input name="monthly" inputmode="text" autocomplete="off" placeholder="Laat de app schatten" value="${amountInput(a.monthly_cents)}"></label>
        <p class="muted">Gaat er per saldo geld af, zet er dan een min voor. Laat je het leeg, dan neemt de app het gemiddelde van je overboekingen.</p>`}
      ${a.kind === 'spaar' ? `<h3>Rente per jaar</h3>${tiers.map((t, i) => `<div class="pair"><label>${i ? 'Boven (mag leeg)' : 'Vanaf'} <input name="from-${i}" inputmode="decimal" autocomplete="off" ${i ? `value="${t ? amountInput(t.from_cents) : ''}"` : 'value="0,00" readonly'}></label>
        <label>Rente in % <input name="rate-${i}" inputmode="decimal" autocomplete="off" value="${rate(t)}"></label></div>`).join('')}
        <p class="muted">Je bank kan voor een hoger saldo een andere rente geven. Is de rente overal gelijk, vul dan alleen de eerste regel in.</p>` : ''}`,
    values(v) {
      const out = {};
      if (!pots.length) {
        out.monthly_cents = v.monthly.trim() ? parseBalance(v.monthly) : null;
        if (v.monthly.trim() && out.monthly_cents === null) return BAD_AMOUNT;
      }
      if (a.kind === 'spaar') {
        const list = [];
        for (const i of [0, 1, 2, 3]) {
          const [from, percent] = [v[`from-${i}`].trim(), v[`rate-${i}`].trim()];
          if (!percent && (!i || !from)) continue;
          const tier = { from_cents: i ? parseAmount(from) : 0, percent: parseRate(percent) };
          if (tier.percent === null) return 'Vul een rente in tussen 0 en 20, bijvoorbeeld 1,60.';
          if (tier.from_cents === null) return 'Vul bij elke rente het bedrag in waarboven die geldt.';
          if (i && !list.length) return 'Vul eerst de rente op de eerste regel in.';
          if (list.length && tier.from_cents <= list.at(-1).from_cents) return 'Zet de bedragen van laag naar hoog.';
          list.push(tier);
        }
        out.interest = list.length ? list : null;
      }
      return out;
    },
  });
}

function moneyAhead() {
  const { basis, months } = forecast(S.transactions, S.recurring, today(), 6, incomplete());
  if (!months.some(m => m.rows.length)) {
    return `<section><p class="empty">Er is nog niets om mee te rekenen. Voeg je vaste posten toe of importeer je bankafschriften, dan zie je hier wat je de komende maanden kunt verwachten.</p>
      <button class="btn" data-act="new-rec">Vaste post toevoegen</button>
      <button class="btn ghost" data-act="import">Importeren van je bank</button></section>`;
  }
  const x = months.find(m => m.month === S.ahead) ?? months[0]; // de app kan over een maandgrens open blijven staan
  const short = m => monthLabel(m, { month: 'short', year: 'numeric' });
  const why = basis.length
    ? `Je vaste posten, plus wat je verder gemiddeld uitgaf en ontving in ${basis.length === 1 ? monthLabel(basis[0]) : `${basis.length} maanden (${short(basis[0])} t/m ${short(basis.at(-1))})`}.`
    : 'Dit zijn alleen je vaste posten en wat al geboekt is. Zodra er een hele maand aan andere boekingen in staat, tellen die ook mee.';
  const aside = sumCents(fixedMoves(S.transfers, S.accounts, today()));
  const block = (kind, title) => {
    const list = x.rows.filter(r => r.kind === kind).sort((a, b) => b.amount_cents - a.amount_cents);
    return list.length ? `<section><div class="head"><h2>${title}</h2><span class="muted num">${formatAmount(x[kind])}</span></div>
      <div class="list">${list.map(r => `<div class="item"><span><strong>${esc(categoryName(r.category_id))}</strong>
        <span class="muted">${[r.fixed && `${formatAmount(r.fixed)} vast`, r.loose && `${formatAmount(r.loose)} geschat`].filter(Boolean).join(', ')}</span></span>${signed(r)}</div>`).join('')}</div></section>` : '';
  };
  return `<section>
      <div class="hero"><span class="muted">Verwacht ${x.over < 0 ? 'tekort' : 'over'} in ${monthLabel(x.month)}</span><b>${formatAmount(Math.abs(x.over))}</b></div>
      <div class="flow"><span><span class="key k-in">Inkomsten</span><b class="num">${formatAmount(x.inkomst)}</b></span>
        <span><span class="key k-out">Uitgaven</span><b class="num">${formatAmount(x.uitgave)}</b></span></div>
      ${aside ? `<div class="list"><div class="item"><span><strong>Vast naar potjes en sparen</strong><span class="muted">je vaste overboekingen per maand</span></span><span class="num">− ${formatAmount(aside)}</span></div>
        <div class="item total"><span><strong>Blijft op je betaalrekeningen</strong><span class="muted">als je niets uit potjes haalt</span></span>${money(x.over - aside)}</div></div>` : ''}
      <p class="muted">${why}</p>
      ${missingNotice([...incomplete()].filter(m => m < monthOf(today()) && m >= shiftMonth(monthOf(today()), -6)))}
    </section>
    ${chart('Komende maanden', months.map(m => ({ m: m.month, ...m })), x.month, 'go-ahead')}
    <p class="muted">Tik op een maand om te zien waar het bedrag uit bestaat.</p>
    ${fitBlock()}${block('uitgave', 'Verwachte uitgaven')}${block('inkomst', 'Verwachte inkomsten')}`;
}

/* ---------- overzicht per maand en jaar ---------- */
const missing = () => missingFiles(S.transfers, S.accounts, today());
const incomplete = () => new Set(missing().keys());
/** Zegt welke bankbestanden er in deze maanden ontbreken, want dan kloppen de totalen niet. */
function missingNotice(months) {
  const all = missing();
  const list = months.sort().flatMap(m => (all.get(m) ?? []).map(a => `${esc(a.name)}${a.bank ? ` (${esc(a.bank)})` : ''} van ${monthLabel(m)}`));
  return list.length ? `<div class="expect remind"><p><b>Nog niet compleet.</b> Het bankbestand van deze rekening is niet ingelezen, dus daarvan ontbreken inkomsten en uitgaven: ${list.join(', ')}. In gemiddelden telt die maand niet mee.</p>
    <div class="row"><button class="link" data-act="import">Importeren</button></div></div>` : '';
}

function monthView() {
  const list = inMonth(S.month);
  const t = totals(list);
  const spent = byCategory(list);
  const now = monthOf(today());
  // Deze maand telt wat er op de betaalrekeningen staat: geld voor de vaste lasten kwam vaak vorige maand al binnen.
  const pay = S.month === now ? payingNow() : null;
  const data = Array.from({ length: 6 }, (_, i) => shiftMonth(S.month, i - 5)).map(m => ({ m, ...totals(inMonth(m)) }));
  const rows = S.categories
    .filter(c => c.kind === 'uitgave' && spent.get(c.id))
    .sort((a, b) => spent.get(b.id) - spent.get(a.id) || byName(a, b));
  const flow = `<div class="flow"><span><span class="key k-in">Inkomsten</span><b class="num">${formatAmount(t.inkomst)}</b></span>
        <span><span class="key k-out">Uitgaven</span><b class="num">${formatAmount(t.uitgave)}</b></span></div>`;
  const top = pay ? `<section><div class="hero"><span class="muted">Nu op je betaalrekeningen</span><b>${formatAmount(pay.balance)}</b></div>
      <details><summary>Hoe komt de app hierbij?</summary>${payingText(pay)}</details></section>`
    : `<section><div class="hero"><span class="muted">${S.month < now ? 'Overgehouden' : 'Nu over'}</span><b>${formatAmount(t.over)}</b></div>${flow}
      ${S.month === now ? '' : missingNotice([S.month])}</section>`;
  const max = Math.max(...spent.values());
  return `${top}${S.month === now ? planBlock(pay, t, list) : ''}${S.month === now && importReminder() ? `<section>${importReminder()}</section>` : ''}
    ${checkBlock()}${pay ? `<section><h2>${monthLabel(now, { month: 'long' }).replace(/^./, c => c.toUpperCase())} tot nu toe</h2>${flow}</section>` : ''}${unusualBlock()}
    <section><div class="head"><h2>Waar het heen ging</h2><button class="link" data-act="tab" data-tab="categorieen">Categorieën</button></div>
      ${rows.length ? `<div>${firstFew(rows.map(c => spentRow(c, spent.get(c.id), max)), 7)}</div>`
        : '<p class="empty">Nog geen uitgaven deze maand.</p>'}
    </section>${incomeBlock(list)}${chart('Laatste zes maanden', data, S.month, 'go-month')}`;
}

const payingNow = () => payingBalance(S.transactions, S.transfers, S.accounts, today());
/** Wat er deze maand nog komt: vaste posten met hun datum en vaste overboekingen naar potjes. */
function comingNow() {
  const dated = S.recurring.flatMap(r => occurrencesBetween(r, today(), `${monthOf(today())}-31`).map(date => ({ ...r, date }))).sort((a, b) => a.date.localeCompare(b.date));
  return { out: dated.filter(r => r.kind === 'uitgave'), in: dated.filter(r => r.kind === 'inkomst'), moves: comingMoves(S.transfers, S.accounts, today()) };
}
const sumCents = list => list.reduce((n, x) => n + x.amount_cents, 0);

/** De rest van deze maand als optelsom, zodat te zien is hoe de app aan het bedrag onderaan komt. */
function planBlock(pay, t, list) {
  const c = comingNow();
  const later = list.filter(x => x.date > today()); // zelf vooruit ingevoerd
  const extra = totals(later).over;
  const moves = pay ? c.moves : [];
  if (!c.out.length && !c.in.length && !moves.length && !later.length) return '';
  const left = (pay ? pay.balance + extra : t.over) + sumCents(c.in) - sumCents(c.out) - sumCents(moves);
  const row = (name, cents, what, n, one, many) => (n ? `<button class="item" data-act="show-coming" data-id="${what}"><span><strong>${name}</strong>
    <span class="muted">${n === 1 ? `1 ${one}` : `${n} ${many}`}</span></span><span class="num${cents > 0 ? ' plus' : ''}">${change(cents)}</span></button>` : '');
  const end = monthLabel(monthOf(today()), { month: 'long' });
  const low = pay && lowPoint(pay.balance, [...[...c.out, ...moves].map(x => ({ date: x.date, cents: -x.amount_cents })), ...c.in.map(x => ({ date: x.date, cents: x.amount_cents })),
    ...later.map(x => ({ date: x.date, cents: x.kind === 'inkomst' ? x.amount_cents : -x.amount_cents }))]);
  const worst = low && low.balance + Math.min(0, pay.unsure);
  const lowText = low && worst < 30000 ? `<p class="expect alert"><b>Tot ${shortDate(low.next)} is het krap.</b> Dan pas komt er weer inkomen binnen. Na de vaste lasten ${low.balance < 0
    ? `kom je op ${shortDate(low.date)} ongeveer <b class="num">${formatAmount(-low.balance)}</b> tekort.` : `is er op ${shortDate(low.date)} nog ongeveer <b class="num">${formatAmount(low.balance)}</b>.`}${low.balance >= 0 && worst < 0
    ? ` Zat wat op ${shortDate(pay.since)} is geboekt nog niet in je saldo, dan kom je ${formatAmount(-worst)} tekort.` : ''}</p>` : '';
  // Gemiddelde van de losse uitgaven; volgende maand is er nog niets geboekt, dus dat is het zuivere gemiddelde.
  const { basis, months } = forecast(S.transactions, S.recurring, today(), 2, incomplete());
  const loose = months[1].rows.reduce((n, r) => (r.kind === 'uitgave' ? n + r.loose : n), 0);
  const back = pay && loose ? monthlyFit(S.transactions, S.transfers, S.accounts, today(), incomplete())?.back : 0;
  return `<section><h2>Tot eind ${end}</h2>${lowText}
    <div class="list"><div class="item"><span><strong>${pay ? 'Nu op je betaalrekeningen' : 'Nu over'}</strong></span><span class="num">${formatAmount(pay ? pay.balance : t.over)}</span></div>
      ${row('Inkomsten', sumCents(c.in), 'in', c.in.length, 'bedrag', 'bedragen')}
      ${row('Vaste lasten', -sumCents(c.out), 'out', c.out.length, 'betaling', 'betalingen')}
      ${row('Naar je potjes en sparen', -sumCents(moves), 'moves', moves.length, 'overboeking', 'overboekingen')}
      ${pay && later.length ? `<div class="item"><span><strong>Zelf vooruit ingevoerd</strong></span><span class="num">${change(extra)}</span></div>` : ''}
      <div class="item total"><span><strong>Over voor losse uitgaven</strong><span class="muted">boodschappen, tanken, uitjes</span></span>${money(left)}</div></div>
    ${loose && basis.length ? `<p class="muted">Losse uitgaven waren de afgelopen ${basis.length === 1 ? 'maand' : `${basis.length} maanden`} gemiddeld <span class="num">${formatAmount(loose)}</span> per maand.${back > 0 ? ` Je haalde toen per maand ook <span class="num">${formatAmount(back)}</span> uit potjes.` : ''}</p>` : ''}</section>`;
}

/** Waar een regel uit de optelsom uit bestaat. */
function comingDialog(what) {
  const c = comingNow();
  const [title, text] = { in: ['Inkomsten die nog komen', 'Je vaste inkomsten met het laatst bekende bedrag.'], out: ['Vaste lasten die nog komen', 'Je vaste posten die deze maand nog worden afgeschreven.'],
    moves: ['Overboekingen naar potjes', 'Deze gingen de laatste twee maanden met hetzelfde bedrag naar een potje of spaarrekening, automatisch of met de hand. De app verwacht ze deze maand weer.'] }[what];
  const row = m => `<div class="item"><span><strong>${esc(what === 'moves' ? accountName(m.to_id) : m.description || categoryName(m.category_id))}</strong><span class="muted">${shortDate(m.date)}${what === 'moves' ? `, van ${esc(accountName(m.from_id))}` : ''}</span></span><span class="num">${formatAmount(m.amount_cents)}</span></div>`;
  openDialog(title, `<div class="stack"><p class="muted">${text}</p><div class="list">${c[what].map(row).join('')}<div class="item total"><strong>Samen</strong><span class="num">${formatAmount(sumCents(c[what]))}</span></div></div></div>`);
  dialog.scrollTop = 0;
}

/** Waar het bedrag op de betaalrekeningen vandaan komt en wat er onzeker aan is. */
function payingText({ balance: sum, filled, moved, since, unsure, mixed }) {
  const day = shortDate(since);
  const line = (name, cents) => `<div class="item"><span>${name}</span><span class="num">${cents}</span></div>`;
  return `<div class="list">${line(`Ingevuld op ${day}`, formatAmount(filled))}${line('Geboekt sinds die dag', change(moved))}<div class="item total"><strong>Nu ongeveer</strong><span class="num">${formatAmount(sum)}</span></div></div>
    ${unsure ? `<p class="muted">Op ${day} zelf is er ook ${formatAmount(Math.abs(unsure))} ${unsure < 0 ? 'af' : 'bij'} geboekt. Dat telt niet mee, want het kan al in je saldo zitten.</p>` : ''}
    ${mixed ? '<p class="muted">Niet elk saldo is op dezelfde dag ingevuld, dus dit is een schatting.</p>' : ''}
    <button class="link" data-act="tab" data-tab="rekeningen">Naar Saldo</button>`;
}

/** Van wie de inkomsten komen, hoogste eerst; samen precies het bedrag bovenaan. */
function incomeBlock(list) {
  const payers = new Map();
  for (const t of list.filter(x => x.kind === 'inkomst')) {
    const key = payee(t.description) || t.category_id;
    payers.set(key, [...(payers.get(key) || []), t]);
  }
  const sum = l => l.reduce((n, t) => n + t.amount_cents, 0);
  const rows = [...payers.values()].sort((a, b) => sum(b) - sum(a));
  if (!rows.length) return '';
  const row = l => `<button class="item" data-act="show-payer" data-id="${l[0].id}"><span><strong>${esc(l[0].description || categoryName(l[0].category_id))}</strong>
    <span class="muted">${[...new Set(l.map(t => esc(categoryName(t.category_id))))].join(', ')}, ${l.length === 1 ? shortDate(l[0].date) : `${l.length} keer`}${l.some(t => t.recurring_id && !t.import_key) ? '. Vooruit geboekt, nog niet gezien bij je bank' : ''}</span></span>
    <span class="num plus">+ ${formatAmount(sum(l))}</span></button>`;
  return `<section><div class="head"><h2>Waar het vandaan kwam</h2><span class="muted num">${formatAmount(sum(rows.flat()))}</span></div>${firstFew(rows.map(row), 5, x => `<div class="list">${x}</div>`)}</section>`;
}

const CHECKED = 'vooruit-gecontroleerd';
const toCheck = () => checkBooked(S.transactions, savedIds(CHECKED), incomplete());
function checkBlock() {
  const { doubles, unseen } = toCheck();
  const text = [doubles.length && `${doubles.length === 1 ? '1 boeking staat' : `${doubles.length} boekingen staan`} waarschijnlijk dubbel.`,
    unseen.length && `${unseen.length === 1 ? '1 vaste post is' : `${unseen.length} vaste posten zijn`} niet bij je bank gezien.`].filter(Boolean).join(' ');
  return text ? `<section><div class="expect stack"><p><b>${text}</b> De app boekte vooruit, maar je bank gaf iets anders.</p>
    <button class="btn" data-act="check-booked">Controleren</button></div></section>` : '';
}
/** Ruimt op wat vooruit geboekt is en niet klopt; een bankregel blijft altijd staan. */
function checkDialog() {
  const { doubles, unseen } = toCheck();
  if (!doubles.length && !unseen.length) return;
  openDialog('Klopt dit?', `<form>
    <p>Wat aangevinkt is, haalt de app weg. Bedragen van je bank blijven altijd staan. Wat je niet aanvinkt, blijft zoals het is.</p>
    ${doubles.length ? `<div><h3>Waarschijnlijk dubbel</h3><div class="list">${doubles.map(({ booked, bank }, i) => `<label class="pick check"><input type="checkbox" name="double-${i}" checked>
      <span><strong>${esc(bank.description)}</strong>
      <span class="row"><span class="muted">Weg, vooruit geboekt op ${shortDate(booked.date)}</span>${signed(booked)}</span>
      <span class="row"><span class="muted">Blijft, van je bank op ${shortDate(bank.date)}</span>${signed(bank)}</span></span></label>`).join('')}</div></div>` : ''}
    ${unseen.length ? `<div><h3>Niet gezien bij je bank</h3><p class="muted">Vink dit alleen aan als je alle rekeningen over die periode hebt ingelezen.</p><div class="list">${unseen.map((t, i) => `<label class="pick check"><input type="checkbox" name="unseen-${i}">
      <span><span class="row"><strong>${esc(t.description)}</strong>${signed(t)}</span><span class="muted">Vooruit geboekt op ${shortDate(t.date)}</span></span></label>`).join('')}</div></div>` : ''}
    <button class="btn">Opslaan</button></form>`);
  dialog.scrollTop = 0;
  onSubmit(dialog.querySelector('form'), async v => {
    show('dialogMsg', '');
    const fix = doubles.filter((d, i) => v[`double-${i}`]), gone = unseen.filter((t, i) => v[`unseen-${i}`]);
    try {
      const amounts = newAmounts(fix.map(d => ({ row: d.bank, transaction: d.booked })), S.recurring, S.transactions);
      for (const { booked, bank } of fix) {
        await remove('transactions', booked.id); // eerst weg: een vaste post kan maar één boeking per dag hebben
        await save('transactions', bank.id, { recurring_id: booked.recurring_id });
      }
      for (const t of gone) await remove('transactions', t.id);
      for (const [id, amount_cents] of amounts) await save('recurring', id, { amount_cents });
    } catch (e) { render(); show('dialogMsg', errorText(e)); return $('dialogMsg').scrollIntoView(); }
    saveIds(CHECKED, [...doubles.filter(d => !fix.includes(d)).map(d => d.booked), ...unseen.filter(t => !gone.includes(t))]);
    dialog.close();
    render();
    const n = fix.length + gone.length;
    toast(n ? `${n === 1 ? '1 boeking' : `${n} boekingen`} verwijderd` : 'Alles blijft staan');
  });
}

/** Wat deze maand duidelijk hoger is dan normaal. */
function unusualBlock() {
  const found = unusual(S.transactions, S.month, incomplete());
  if (!found?.length) return '';
  return `<section><h2>Hoger dan normaal</h2><div class="list">${found.map(x => `<button class="item" data-act="show-category" data-id="${x.category_id}"><span><strong>${esc(categoryName(x.category_id))}</strong>
    <span class="muted">${x.usual ? `normaal ongeveer ${formatAmount(x.usual)}` : 'normaal niets'}</span></span><span class="num">${formatAmount(x.amount)}</span></button>`).join('')}</div></section>`;
}

const SHOPS = 8;
const shopRow = x => `<button class="item" data-act="show-shop" data-id="${esc(x.key)}"><span><strong>${esc(x.name)}</strong>
  <span class="muted">${x.list.length === 1 ? '1 betaling' : `${x.list.length} betalingen`}</span></span><span class="num">${formatAmount(x.amount)}</span></button>`;

function yearView() {
  const year = S.month.slice(0, 4);
  const y = yearOverview(S.transactions, year);
  if (!y.list.length) return `<section><p class="empty">Er staan geen boekingen in ${year}.</p></section>`;
  const shops = byShop(y.list);
  const data = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`).map(m => ({ m, ...totals(inMonth(m)) }));
  const short = m => monthLabel(m, { month: 'long' });
  const months = y.months.length === 1 ? `Alleen ${short(y.months[0])} staat erin.` : `${y.months.length} maanden staan erin, van ${short(y.months[0])} t/m ${short(y.months.at(-1))}.`;
  // Een maand waarvan een bankbestand ontbreekt, trekt het gemiddelde scheef.
  const full = onlyComplete(y.months, incomplete());
  const mean = x => Math.round(y.list.reduce((n, t) => (t.kind === x.kind && t.category_id === x.category_id && full.includes(monthOf(t.date)) ? n + t.amount_cents : n), 0) / full.length);
  const diff = x => (x.before === null ? '' : `${x.amount === x.before ? 'gelijk aan vorig jaar' : `${formatAmount(Math.abs(x.amount - x.before))} ${x.amount > x.before ? 'meer' : 'minder'} dan vorig jaar`}`);
  const block = (title, rows, sum) => (rows.length ? `<section><div class="head"><h2>${title}</h2><span class="muted num">${formatAmount(sum)}</span></div>
 
    ${firstFew(rows.map(x => `<button class="item" data-act="show-year-category" data-id="${x.category_id}"><span><strong>${esc(categoryName(x.category_id))}</strong>
      ${mean(x) || diff(x) ? `<span class="muted">${[mean(x) && `gemiddeld ${formatAmount(mean(x))} per maand`, diff(x)].filter(Boolean).join(', ')}</span>` : ''}</span><span class="num">${formatAmount(x.amount)}</span></button>`), 7, l => `<div class="list">${l}</div>`)}</section>` : '');
  return `<section>
      <div class="hero"><span class="muted">${y.over < 0 ? 'Tekort' : 'Overgehouden'} in ${y.months.length < 12 && y.months.length > 1 ? `${short(y.months[0])} t/m ${short(y.months.at(-1))} ` : ''}${year}</span><b>${formatAmount(Math.abs(y.over))}</b></div>
      <div class="flow"><span><span class="key k-in">Inkomsten</span><b class="num">${formatAmount(y.inkomst)}</b></span>
        <span><span class="key k-out">Uitgaven</span><b class="num">${formatAmount(y.uitgave)}</b></span></div>
      <p class="expect">${months}${y.before ? ` In dezelfde maanden van ${year - 1} gaf je ${formatAmount(y.before.uitgave)} uit.` : ''}</p>
      ${missingNotice([...incomplete()].filter(m => m.startsWith(year)))}
    </section>
    ${block('Uitgaven per categorie', y.uitgaven, y.uitgave)}
    ${shops.length ? `<section><div class="head"><h2>Per winkel of bedrijf</h2>${shops.length > SHOPS ? '<button class="link" data-act="show-shops">Alles bekijken</button>' : ''}</div>
      <div class="list">${shops.slice(0, SHOPS).map(shopRow).join('')}</div>
      <p class="muted">Tik op een winkel of categorie om het per maand te zien.</p></section>` : ''}
    ${block('Inkomsten per categorie', y.inkomsten, y.inkomst)}
    ${chart(`Maanden in ${year}`, data, '', 'go-month-view')}`;
}

const thisYear = () => S.transactions.filter(t => t.date.startsWith(`${S.month.slice(0, 4)}-`));
const shopsDialog = () => openDialog(`Alle winkels en bedrijven in ${S.month.slice(0, 4)}`, `<div class="list">${byShop(thisYear()).map(shopRow).join('')}</div>`);
/** Bedrag per maand met de boekingen eronder. */
function monthsDialog(name, list) {
  const months = [...new Set(list.map(t => monthOf(t.date)))].sort().reverse();
  const sum = l => l.reduce((n, t) => n + t.amount_cents, 0);
  openDialog(esc(name), `<div class="stack"><div class="hero"><span class="muted">In ${S.month.slice(0, 4)}</span><b>${formatAmount(sum(list))}</b></div>
    <table><tr><th>Maand</th><th>Aantal</th><th>Bedrag</th></tr>${months.map(m => {
      const l = list.filter(t => monthOf(t.date) === m);
      return `<tr><td>${monthLabel(m)}</td><td>${l.length}</td><td>${formatAmount(sum(l))}</td></tr>`;
    }).join('')}</table>
    <h3>Boekingen</h3><div class="list">${[...list].sort((a, b) => b.date.localeCompare(a.date)).map(t => `<button class="item" data-act="edit-tx" data-id="${t.id}"><span><strong>${esc(t.description || categoryName(t.category_id))}</strong>
      <span class="muted">${shortDate(t.date)}, ${esc(categoryName(t.category_id))}</span></span>${signed(t)}</button>`).join('')}</div></div>`);
  dialog.scrollTop = 0;
}
const shopDialog = key => { const x = byShop(thisYear()).find(b => b.key === key); if (x) monthsDialog(x.name, x.list); };
const categoryDialog = id => monthsDialog(categoryName(id), thisYear().filter(t => t.category_id === id));

/** Past wat je wegzet bij wat er binnenkomt? */
function fitBlock() {
  const f = monthlyFit(S.transactions, S.transfers, S.accounts, today(), incomplete());
  if (!f || (!f.inkomst && !f.uitgave) || !S.accounts.some(a => a.kind === 'spaar')) return '';
  const near = Math.abs(f.left) < 2500;
  const line = (name, cents, note = '') => `<div class="item"><span><strong>${name}</strong>${note ? `<span class="muted">${note}</span>` : ''}</span><span class="num">${change(cents)}</span></div>`;
  return `<section><h2>Past het maandelijks?</h2>
    <p class="expect">${near ? 'Ja, wat je wegzet past bij wat er binnenkomt.'
      : f.left < 0 ? `Er gaat gemiddeld <b class="num">${formatAmount(-f.left)}</b> per maand meer uit dan erin komt, met wat je naar potjes zet meegeteld.`
        : `Er blijft gemiddeld <b class="num">${formatAmount(f.left)}</b> per maand op je betaalrekeningen staan. Dat kun je ook wegzetten.`}</p>
    <div class="list">${line('Inkomsten', f.inkomst)}${line('Uitgaven', -f.uitgave)}${line('Naar potjes en sparen', -f.aside)}${line('Terug uit potjes en sparen', f.back)}
      ${line(f.left < 0 ? 'Tekort per maand' : 'Blijft over per maand', f.left)}</div>
    <p class="muted">Gemiddeld ${f.basis.length === 1 ? `over alleen ${monthLabel(f.basis[0])}, dus nog een ruwe schatting` : `over ${f.basis.length} maanden (${monthLabel(f.basis[0])} t/m ${monthLabel(f.basis.at(-1))})`}. Eenmalige bedragen tellen hier wel mee.</p></section>`;
}

/* ---------- vaste posten ---------- */
function fixedList() {
  const sum = totals(S.recurring.filter(r => !r.end_date || r.end_date >= today())
    .map(r => ({ kind: r.kind, amount_cents: perMonth(r) })));
  const block = (kind, title) => {
    const list = S.recurring.filter(r => r.kind === kind).sort((a, b) => b.amount_cents - a.amount_cents);
    return list.length ? `<section><div class="head"><h2>${title}</h2><span class="muted num">${formatAmount(sum[kind])} per maand</span></div>
      <div class="list">${list.map(r => {
        const next = occurrencesBetween(r, today(), '9999')[0];
        const change = priceChanges(r, S.transactions, S.recurring)[0];
        const recent = change && change.date > `${shiftMonth(monthOf(today()), -12)}-01`;
        return `<button class="item" data-act="edit-rec" data-id="${r.id}"><span><strong>${esc(r.description || categoryName(r.category_id))}</strong>
          <span class="muted">${r.description ? `${esc(categoryName(r.category_id))}, ` : ''}${periodName(r).toLowerCase()}<br>${next ? `Volgende op ${shortDate(next)}` : 'Gestopt'}</span>${!recent ? ''
            : change.amount_cents === r.amount_cents ? changeText(kind, change) : `<span class="muted">Laatste keer ${formatAmount(change.amount_cents)} op ${shortDate(change.date)}</span>`}</span>${signed(r)}</button>`;
      }).join('')}</div></section>` : '';
  };
  const found = foundRecurring();
  const skipped = skippedIds().size;
  return `${found.length ? `<section><div class="expect stack"><p><b>${found.length === 1 ? '1 vaste post' : `${found.length} vaste posten`} herkend</b> in je boekingen.</p>
      <button class="btn" data-act="found-rec">Bekijken en toevoegen</button></div></section>` : ''}
    <section><p class="muted">Huur, abonnementen, salaris: ze worden op hun datum vanzelf geboekt. De app herkent ze ook zelf in wat je importeert.</p>
      ${skipped ? '<button class="link" data-act="unskip-rec">Overgeslagen vaste posten weer voorstellen</button>' : ''}
      <button class="btn" data-act="new-rec">Vaste post toevoegen</button></section>
    ${block('uitgave', 'Vaste lasten')}${block('inkomst', 'Vaste inkomsten')}`;
}

/** Alle vaste lasten met wat ze per jaar kosten, en wat je opzij zet voor wat niet elke maand komt. */
function fixedYear() {
  const list = S.recurring.filter(r => r.kind === 'uitgave' && (!r.end_date || r.end_date >= today())).sort((a, b) => perYear(b) - perYear(a));
  const found = foundRecurring().filter(f => f.values.kind === 'uitgave').length;
  const more = found ? `<section><div class="expect stack"><p><b>${found === 1 ? '1 vaste last' : `${found} vaste lasten`} herkend</b> maar nog niet toegevoegd, dus nog niet meegeteld.</p>
      <button class="btn" data-act="found-rec">Bekijken en toevoegen</button></div></section>` : '';
  if (!list.length) return `${more}<section><p class="empty">Je hebt nog geen vaste lasten. Voeg ze toe, dan zie je hier wat ze per jaar kosten.</p><button class="btn" data-act="new-rec">Vaste post toevoegen</button></section>`;
  const name = r => esc(r.description || categoryName(r.category_id));
  const year = list.reduce((n, r) => n + perYear(r), 0);
  const spread = spreadCosts(list, today());
  return `<section><div class="hero"><span class="muted">Vaste lasten per jaar</span><b>${formatAmount(year)}</b></div>
      <p class="muted">Gemiddeld ${formatAmount(Math.round(year / 12))} per maand.</p></section>${more}
    <section><h2>Opzij zetten</h2>
      ${spread.rows.length ? `<p class="expect">Zet <b class="num">${formatAmount(spread.month)}</b> per maand opzij voor kosten die niet elke maand komen. Om op schema te liggen hoort er nu ongeveer <b class="num">${formatAmount(spread.ready)}</b> voor klaar te staan.</p>
      <div class="list">${spread.rows.map(({ r, next, month }) => `<button class="item" data-act="edit-rec" data-id="${r.id}"><span><strong>${name(r)}</strong>
        <span class="muted">${formatAmount(r.amount_cents)} op ${shortDate(next)}</span></span><span class="num">${formatAmount(month)}<span class="muted"> p.m.</span></span></button>`).join('')}</div>`
        : `<p class="muted">Betaal je iets per kwartaal, half jaar of jaar, zoals gemeentelijke heffingen of een verzekering? Voeg het toe als vaste post, dan rekent de app uit wat je er per maand voor opzij zet.</p>
      <button class="btn ghost" data-act="new-rec">Vaste post toevoegen</button>`}</section>
    <section><h2>Alles op een rij</h2><div class="list">${list.map(r => `<button class="item" data-act="edit-rec" data-id="${r.id}"><span><strong>${name(r)}</strong>
      <span class="muted">${formatAmount(r.amount_cents)}, ${periodName(r).toLowerCase()}<br>${esc(categoryName(r.category_id))}</span></span><span class="num">${formatAmount(perYear(r))}</span></button>`).join('')}</div>
      <p class="muted">Tik op een vaste last om hem aan te passen of te stoppen.</p></section>`;
}

const VIEWS = {
  overzicht() {
    return segButtons('span', 'Periode', [['maand', 'Maand'], ['jaar', 'Jaar']], S.span) + (S.span === 'jaar' ? yearView() : monthView());
  },

  boekingen() {
    const options = (list, current) => list.map(([v, n]) => `<option value="${esc(v)}"${v === current ? ' selected' : ''}>${esc(n)}</option>`).join('');
    return `<section><button class="btn" data-act="new-tx">Boeking toevoegen</button>${segButtons('everywhere', 'Waar zoeken', [['', monthLabel(S.month, { month: 'long' }).replace(/^./, c => c.toUpperCase())], ['1', 'Alle maanden']], S.everywhere ? '1' : '')}
      <div class="filters">
        <input id="fSearch" type="search" placeholder="Zoek in ${S.everywhere ? 'alle maanden' : monthLabel(S.month, { month: 'long' })}" aria-label="Zoeken" value="${esc(S.search)}">
        <select id="fCategory" aria-label="Categorie">${options([['', 'Alle categorieën'], ...[...S.categories].sort(byName).map(c => [c.id, c.kind === 'inkomst' ? `${c.name} (inkomst)` : c.name])], S.category)}</select>
        <select id="fPerson" aria-label="Van wie">${options([['', 'Iedereen'], ...S.members.map(m => [m.email, m.name]), ['samen', 'Samen']], S.person)}</select>
      </div></section><section id="results">${results()}</section>`;
  },

  rekeningen() {
    if (!S.accounts.length) {
      return `<section><p class="empty">Voeg je rekeningen en potjes toe, dan zie je hier wat er op staat en bij Voorspelling hoe je potjes en spaarrekeningen verlopen.</p>
        <button class="btn" data-act="new-account">Rekening toevoegen</button></section>`;
    }
    const own = [...accountsOf('betaal'), ...accountsOf('spaar')];
    const pay = payingNow();
    const row = a => {
      const pots = potsOf(a.id);
      const day = pots.length ? pots.reduce((d, p) => (p.balance_date < d ? p.balance_date : d), '9999') : a.balance_date;
      return `<button class="item" data-act="show-account" data-id="${a.id}"><span><strong>${esc(a.name)}</strong>
          <span class="muted">${a.bank ? `${esc(a.bank)}, ` : ''}ingevuld op ${shortDate(day)}</span>${openText(a)}</span>${money(balance(a))}</button>
        ${pots.map(p => `<button class="item pot" data-act="show-account" data-id="${p.id}"><span>${esc(p.name)}${openText(p)}</span>${money(balance(p))}</button>`).join('')}`;
    };
    return `<section>
        <div class="hero"><span class="muted">Samen op betaal- en spaarrekeningen</span><b>${formatAmount(sumBalance(own) + (pay?.moved ?? 0))}</b></div>
        <div class="flow">${pay ? `<span>Betalen<b class="num">${formatAmount(pay.balance)}</b></span>` : ''}${accountsOf('spaar').length ? `<span>Sparen<b class="num">${formatAmount(sumBalance(accountsOf('spaar')))}</b></span>` : ''}</div>
        <button class="btn" data-act="balances">Saldo's bijwerken</button>
      </section>
      ${KINDS.map(([kind, , title]) => {
        const list = accountsOf(kind);
        return list.length ? `<section><div class="head"><h2>${title}</h2><span class="muted num">${formatAmount(kind === 'betaal' ? pay.balance : sumBalance(list))}</span></div>
          <div class="list">${list.map(row).join('')}${kind === 'betaal' && pay?.moved ? `<div class="item"><span>Geboekt na het invullen<span class="muted"><br>niet per rekening bekend</span></span><span class="num">${change(pay.moved)}</span></div>` : ''}</div></section>` : '';
      }).join('')}
      <section><p class="muted">Potjes en spaarrekeningen lopen mee met de overboekingen die je importeert of toevoegt. De rente van je bank vul je zelf in bij Saldo's bijwerken, en werk ook je betaalrekeningen daar af en toe bij. Tik op een rekening of potje om te zien wat erin en eruit ging, of om iets aan te passen.</p>
        <button class="btn ghost" data-act="new-account">Rekening toevoegen</button></section>
      ${goalSources().length ? `<section><h2>Doelen</h2>
        ${S.goals.length ? `<div class="list">${goalsOf().map(goalItem).join('')}</div>${S.accounts.filter(a => goalsOf(a.id).length).map(freeText).join('')}`
          : '<p class="muted">Spaar ergens voor met geld dat al in een potje staat. Je ziet per doel hoeveel er is en wat er in het potje nog vrij is.</p>'}
        <button class="btn ghost" data-act="new-goal">Doel toevoegen</button></section>` : ''}
      <section><div class="head"><h2>Laatste overboekingen</h2>${S.transfers.length > 5 ? '<button class="link" data-act="transfers">Alles bekijken</button>' : ''}</div>
        ${S.transfers.length ? `<div class="list">${historyOf(null, S.accounts, S.transfers).slice(0, 5).map(t => transferItem(t)).join('')}</div>`
          : '<p class="muted">Hier komt wat je tussen je eigen rekeningen en potjes overzet. Importeer je bankbestand of voeg een overboeking zelf toe.</p>'}
        <button class="btn ghost" data-act="new-transfer">Overboeking toevoegen</button></section>`;
  },

  voorspelling() {
    return `${aheadSwitch()}${S.aheadView === 'potjes' ? potsAhead() : moneyAhead()}`;
  },
  vast() {
    return segButtons('fixed-view', 'Vaste posten', [['lijst', 'Vaste posten'], ['jaar', 'Kosten per jaar']], S.fixedView) + (S.fixedView === 'jaar' ? fixedYear() : fixedList());
  },

  categorieen() {
    const active = S.categories.filter(c => !c.archived).sort(byName);
    const block = (kind, title) => `<section><h2>${title}</h2>
      <div class="list">${active.filter(c => c.kind === kind).map(c => `<button class="item" data-act="edit-cat" data-id="${c.id}"><strong>${esc(c.name)}</strong></button>`).join('')}</div></section>`;
    return `<section><p class="muted">Tik op een categorie om de naam aan te passen of hem te verwijderen.</p>
        <button class="btn" data-act="new-cat">Categorie toevoegen</button></section>
      ${block('uitgave', 'Uitgaven')}${block('inkomst', 'Inkomsten')}`;
  },
};

const MOST = 200; // meer regels tegelijk maakt de telefoon traag
function results() {
  const q = S.search.trim().toLowerCase();
  const list = (S.everywhere ? S.transactions : inMonth(S.month))
    .filter(t => (!S.category || t.category_id === S.category)
      && (!S.person || (t.paid_by ?? 'samen') === S.person)
      && (!q || `${t.description} ${categoryName(t.category_id)} ${amountInput(t.amount_cents)}`.toLowerCase().includes(q)))
    .sort((a, b) => b.date.localeCompare(a.date) || b.created_at.localeCompare(a.created_at));
  if (!list.length) return `<p class="empty">${q || S.category || S.person ? 'Niets gevonden met deze filters.' : S.everywhere ? 'Nog geen boekingen.' : 'Nog geen boekingen deze maand.'}</p>`;
  const t = totals(list);
  const shown = list.slice(0, MOST);
  const days = Map.groupBy ? Map.groupBy(shown, x => x.date)
    : shown.reduce((m, x) => m.set(x.date, [...(m.get(x.date) || []), x]), new Map());
  return `<p class="muted num">${formatAmount(t.inkomst)} in, ${formatAmount(t.uitgave)} uit${S.everywhere ? `, ${list.length === 1 ? '1 boeking' : `${list.length} boekingen`}` : ''}</p>${[...days].map(([d, rows]) => `<div><h3 class="day">${dayLabel(d)}${S.everywhere ? ` ${d.slice(0, 4)}` : ''}</h3>
    <div class="list">${rows.map(x => `<button class="item" data-act="edit-tx" data-id="${x.id}">
      <span><strong>${esc(x.description || categoryName(x.category_id))}</strong><span class="muted">${esc(categoryName(x.category_id))}, ${esc(memberName(x.paid_by))}${x.recurring_id ? ', vast' : ''}</span></span>${signed(x)}</button>`).join('')}</div></div>`).join('')}${list.length > MOST ? `<p class="muted">Je ziet de nieuwste ${MOST}. Zoek preciezer om oudere boekingen te zien.</p>` : ''}`;
}

/* ---------- vensters ---------- */
const dialog = $('dialog');
function openDialog(title, body) {
  dialog.innerHTML = `<div class="head"><h2>${title}</h2><button class="icon" data-act="close" aria-label="Sluiten"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>${body}<p class="notice" id="dialogMsg" role="alert" hidden></p>`;
  if (!dialog.open) dialog.showModal();
}
dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });

const kindField = kind => `<fieldset class="seg" aria-label="Soort">
  ${[['uitgave', 'Uitgave'], ['inkomst', 'Inkomst']].map(([v, n]) => `<label><input type="radio" name="kind" value="${v}"${v === kind ? ' checked' : ''}><span>${n}</span></label>`).join('')}</fieldset>`;
const categoryOptions = (kind, current) => (current ? '' : '<option value="">Kies…</option>') + S.categories
  .filter(c => c.kind === kind && (!c.archived || c.id === current)).sort(byName)
  .map(c => `<option value="${c.id}"${c.id === current ? ' selected' : ''}>${esc(c.name)}</option>`).join('');
const personField = current => `<label>Van <select name="paid_by"><option value="">Samen</option>${S.members.map(m => `<option value="${esc(m.email)}"${m.email === current ? ' selected' : ''}>${esc(m.name)}</option>`).join('')}</select></label>`;
const amountField = cents => `<label>Bedrag <input class="amount" name="amount" inputmode="decimal" autocomplete="off" placeholder="0,00" value="${amountInput(cents)}" required></label>`;
const formActions = id => `<div class="actions"><button class="btn">Opslaan</button>${id ? '<button class="btn danger" type="button" data-act="delete">Verwijderen</button>' : ''}</div>`;

/** Formulier in een venster; `values` maakt van de invoer een rij, of geeft een foutmelding als tekst. */
function editForm({ title, table, row, fields, values, saved, onDelete, removable = true }) {
  openDialog(title, `<form>${fields}${formActions(removable && row?.id)}</form>`);
  const form = dialog.querySelector('form');
  form.addEventListener('change', e => {
    if (e.target.name === 'kind' && form.category_id) form.category_id.innerHTML = categoryOptions(e.target.value);
  });
  onSubmit(form, async v => {
    const out = values(v);
    if (typeof out === 'string') return show('dialogMsg', out);
    try {
      await save(table, row?.id, out);
      await saved?.();
      dialog.close();
      render();
      toast('Opgeslagen');
    } catch (e) { show('dialogMsg', errorText(e)); }
  });
  const del = form.querySelector('[data-act=delete]');
  let armed = false;
  del?.addEventListener('click', async () => {
    if (!armed) { armed = true; del.textContent = 'Tik nog eens om te verwijderen'; return; }
    try {
      await (onDelete ? onDelete() : remove(table, row.id));
      dialog.close();
      render();
      toast('Verwijderd');
    } catch (e) { show('dialogMsg', errorText(e)); }
  });
  if (!row?.id) form.querySelector('[name=amount],[name=name]').focus();
}
const BAD_AMOUNT = 'Vul een bedrag in, bijvoorbeeld 12,50.';

function transactionForm(row) {
  const kind = row?.kind ?? 'uitgave';
  const date = row?.date ?? (S.month === monthOf(today()) ? today() : `${S.month}-01`);
  editForm({
    title: row ? 'Boeking aanpassen' : 'Nieuwe boeking', table: 'transactions', row,
    fields: `${kindField(kind)}${amountField(row?.amount_cents)}
      <label>Categorie <select name="category_id" required>${categoryOptions(kind, row?.category_id)}</select></label>
      <label>Omschrijving (mag leeg) <input name="description" maxlength="200" autocomplete="off" value="${esc(row?.description)}"></label>
      <div class="pair"><label>Datum <input name="date" type="date" value="${date}" required></label>${personField(row ? row.paid_by : S.user)}</div>`,
    values(v) {
      const amount_cents = parseAmount(v.amount);
      if (!amount_cents) return BAD_AMOUNT;
      return { kind: v.kind, amount_cents, category_id: v.category_id, date: v.date, description: v.description.trim(), paid_by: v.paid_by || null };
    },
  });
}

function recurringForm(row) {
  const kind = row?.kind ?? 'uitgave';
  const period = row ? `${row.every}-${row.unit}` : '1-month';
  const changes = row ? priceChanges(row, S.transactions, S.recurring).slice(0, 12) : [];
  editForm({
    title: row ? 'Vaste post aanpassen' : 'Nieuwe vaste post', table: 'recurring', row,
    fields: `${kindField(kind)}${amountField(row?.amount_cents)}
      <label>Omschrijving <input name="description" maxlength="200" autocomplete="off" placeholder="Bijvoorbeeld huur" value="${esc(row?.description)}" required></label>
      <div class="pair"><label>Categorie <select name="category_id" required>${categoryOptions(kind, row?.category_id)}</select></label>
      <label>Hoe vaak <select name="period">${PERIODS.map(([v, n]) => `<option value="${v}"${v === period ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
      <label>Eerste keer <input name="start_date" type="date" value="${row?.start_date ?? today()}" required></label>
      <label>Stopt op (mag leeg) <input name="end_date" type="date" value="${row?.end_date ?? ''}"></label></div>
      ${personField(row?.paid_by)}
      <p class="muted">${row ? 'Een nieuw bedrag geldt voor volgende boekingen. Wat al geboekt is, blijft staan.' : 'Ligt de eerste keer in het verleden, dan worden de boekingen vanaf die datum aangevuld.'}</p>
      ${changes.length ? `<div><h3>Veranderingen in het bedrag</h3>${changes.map(c => changeText(row.kind, c)).join('')}</div>` : ''}`,
    values(v) {
      const amount_cents = parseAmount(v.amount);
      if (!amount_cents) return BAD_AMOUNT;
      if (v.end_date && v.end_date < v.start_date) return 'De stopdatum ligt voor de eerste keer.';
      const [every, unit] = v.period.split('-');
      return {
        kind: v.kind, amount_cents, category_id: v.category_id, description: v.description.trim(), paid_by: v.paid_by || null,
        every: Number(every), unit, start_date: v.start_date, end_date: v.end_date || null,
      };
    },
    saved: refresh,
    async onDelete() {
      skipRecurring(S.transactions.filter(t => t.recurring_id === row.id)); // anders stelt de app hem meteen weer voor
      await remove('recurring', row.id);
      for (const t of S.transactions) if (t.recurring_id === row.id) t.recurring_id = null;
    },
  });
}

// Wat je niet als vaste post wilt, onthoudt dit apparaat; alleen id's van boekingen, geen namen of bedragen.
const SKIPPED = 'vast-overgeslagen';
function savedIds(key) {
  try { return new Set(JSON.parse(localStorage.getItem(key))); } catch { return new Set(); }
}
function saveIds(key, list) {
  if (!list.length) return;
  try { localStorage.setItem(key, JSON.stringify([...new Set([...savedIds(key), ...list.map(t => t.id)])])); } catch { /* opslag uit of vol: dan niet onthouden */ }
}
const skippedIds = () => savedIds(SKIPPED);
const skipRecurring = list => saveIds(SKIPPED, list);
function unskipRecurring() {
  try { localStorage.removeItem(SKIPPED); } catch { /* opslag uit: er is niets onthouden */ }
  render();
}
const foundRecurring = () => findRecurring(S.transactions, S.recurring, S.categories, skippedIds());

/** Herkende vaste posten; wat aangevinkt blijft, wordt toegevoegd. */
function foundDialog() {
  const found = foundRecurring().map(f => ({ ...f, id: crypto.randomUUID() })); // vast id, dus opnieuw proberen geeft geen dubbele
  if (!found.length) return;
  const row = ({ values: v, transactions: list, varies }, i) => `<label class="pick check"><input type="checkbox" name="rec-${i}" checked>
    <span><span class="row"><strong>${esc(v.description)}</strong>${signed(v)}</span>
    <span class="muted">${periodName(v)}, ${esc(categoryName(v.category_id))}. ${list.length === 1 ? 'Gezien op' : `${list.length} keer gezien, laatst op`} ${shortDate(list.at(-1).date)}${varies ? '. Het bedrag wisselt' : ''}</span></span></label>`;
  const block = (title, text, sure) => (found.some(f => f.sure === sure)
    ? `<div><h3>${title}</h3><p class="muted">${text}</p><div class="list">${found.map((f, i) => (f.sure === sure ? row(f, i) : '')).join('')}</div></div>` : '');
  openDialog('Vaste posten herkend', `<form>
    <p>Haal het vinkje weg bij wat geen vaste post is. De app stelt het dan niet meer voor.</p>
    ${block('Komt steeds terug', 'Deze betalingen zag de app met een vast ritme.', true)}
    ${block('Waarschijnlijk elke maand', 'Hiervan is nog maar één betaling gezien. De app gaat af op de naam en de categorie.', false)}
    <p class="muted">Is er sinds de laatste keer alweer een betaling geweest, dan vult de app die aan. Bij je volgende import wordt die gekoppeld en niet dubbel geboekt.</p>
    <button class="btn">Toevoegen</button></form>`);
  dialog.scrollTop = 0;
  onSubmit(dialog.querySelector('form'), async v => {
    show('dialogMsg', '');
    const add = found.filter((f, i) => v[`rec-${i}`]);
    try {
      if (add.length) await run(sb.from('recurring').upsert(add.map(f => ({ id: f.id, ...f.values })), { onConflict: 'id', ignoreDuplicates: true }));
      for (const f of add) await run(sb.from('transactions').update({ recurring_id: f.id }).in('id', f.transactions.map(t => t.id)));
    } catch (e) { show('dialogMsg', errorText(e)); return $('dialogMsg').scrollIntoView(); }
    skipRecurring(found.filter(f => !add.includes(f)).flatMap(f => f.transactions));
    dialog.close();
    if (add.length) await refresh(); else render();
    toast(add.length ? `${add.length === 1 ? '1 vaste post' : `${add.length} vaste posten`} toegevoegd` : 'Overgeslagen');
  });
}

function categoryForm(row) {
  const used = row && [...S.transactions, ...S.recurring].some(t => t.category_id === row.id);
  editForm({
    title: row ? 'Categorie aanpassen' : 'Nieuwe categorie', table: 'categories', row,
    fields: `${row ? '' : kindField('uitgave')}
      <label>Naam <input name="name" maxlength="40" autocomplete="off" value="${esc(row?.name)}" required></label>`,
    values(v) {
      if (!v.name.trim()) return 'Vul een naam in.';
      return { kind: row?.kind ?? v.kind, name: v.name.trim() };
    },
    // Een gebruikte categorie verdwijnt uit de lijsten, maar oude boekingen houden hun naam.
    onDelete: () => (used ? save('categories', row.id, { archived: true }) : remove('categories', row.id)),
  });
}

const balanceField = (name, label, cents) => `<label>${label} <input name="${name}" inputmode="text" autocomplete="off" placeholder="0,00" value="${amountInput(cents)}" required></label>`;
const BAD_BALANCE = 'Vul een saldo in, bijvoorbeeld 1.250,00. Sta je rood, zet er dan een min voor.';

/** Rekening of potje; een nieuw potje komt binnen als { parent_id }. */
function accountForm(row) {
  const isPot = !!row?.parent_id;
  const pots = row?.id && !isPot ? potsOf(row.id) : [];
  const what = isPot ? 'Potje' : 'Rekening';
  const first = isPot && !row.id && !potsOf(row.parent_id).length;
  editForm({
    title: row?.id ? `${what} aanpassen` : isPot ? 'Nieuw potje' : 'Nieuwe rekening', table: 'accounts', row,
    fields: `<label>Naam <input name="name" maxlength="60" autocomplete="off" value="${esc(row?.name)}" required></label>
      ${isPot ? '' : `<div class="pair"><label>Soort <select name="kind">${KINDS.map(([v, n]) => `<option value="${v}"${v === row?.kind ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
        <label>Bank (mag leeg) <input name="bank" maxlength="40" autocomplete="off" value="${esc(row?.bank)}"></label></div>
        <label>Rekeningnummer (mag leeg, om eigen overboekingen te herkennen) <input name="iban" maxlength="42" autocomplete="off" autocapitalize="characters" spellcheck="false" value="${esc(row?.iban?.replace(/(.{4})(?=.)/g, '$1 '))}"></label>`}
      ${pots.length ? '<p class="muted">Het saldo van deze rekening is de som van de potjes.</p>' : balanceField('balance', 'Saldo', row?.id ? balance(row) : null)}
      ${first ? '<p class="muted">Vanaf het eerste potje is het saldo van de rekening de som van de potjes. Maak dus ook een potje voor wat je vrij te besteden hebt.</p>' : ''}
      ${row?.id && row.kind === 'spaar' ? `<button class="btn ghost" type="button" data-act="new-pot" data-id="${row.id}">Potje toevoegen</button>` : ''}
      ${row?.id && row.kind !== 'schuld' ? `<p class="muted">Verwijder je ${isPot ? 'dit potje' : 'deze rekening'}, dan verdwijnen de overboekingen${pots.length ? ', potjes' : ''} en doelen die erbij horen ook.</p>` : ''}`,
    values(v) {
      const out = { name: v.name.trim() };
      if (!out.name) return 'Vul een naam in.';
      if (isPot) Object.assign(out, { kind: 'potje', parent_id: row.parent_id });
      else {
        const iban = v.iban.trim() ? parseIban(v.iban) : null;
        if (v.iban.trim() && !iban) return 'Dit rekeningnummer klopt niet. Controleer het of laat het leeg.';
        Object.assign(out, { kind: v.kind, bank: v.bank.trim(), iban });
      }
      if (pots.length) return out;
      const cents = parseBalance(v.balance);
      if (cents === null) return BAD_BALANCE;
      return !row?.id || cents !== balance(row) ? { ...out, ...newBalance(row, cents, S.transfers, today()) } : out;
    },
    async onDelete() {
      const gone = new Set([row.id, ...potsOf(row.id).map(p => p.id)]);
      await remove('accounts', row.id);
      S.accounts = S.accounts.filter(a => !gone.has(a.id));
      S.transfers = S.transfers.filter(t => !gone.has(t.from_id) && !gone.has(t.to_id));
      S.goals = S.goals.filter(g => !gone.has(g.account_id));
    },
  });
}

/** Hoe het saldo is opgebouwd, met de vraag over overboekingen van de dag waarop het is ingevuld. */
function balanceSteps(a) {
  if (!movable(a)) return '';
  const moves = movesSince(a, S.transfers, today()), same = sameDayMoves(a, S.transfers);
  const sum = side => moves.reduce((n, t) => n + (t[side] === a.id ? t.amount_cents : 0), 0);
  const day = shortDate(a.balance_date);
  return `${moves.length ? `<div class="flow steps"><span>Op ${day}<b class="num">${formatAmount(a.balance_cents)}</b></span><span>Erbij<b class="num plus">+ ${formatAmount(sum('to_id'))}</b></span><span>Eraf<b class="num">− ${formatAmount(sum('from_id'))}</b></span></div>`
    : `<p class="muted">Saldo ingevuld op ${day}. Sindsdien zijn er geen overboekingen bijgekomen.</p>`}
    ${same.length ? `<form><h3>Overboekingen van ${day}</h3><p class="muted">Die dag vulde je ook het saldo in. Vink aan wat er toen nog niet in zat, dan telt de app het alsnog mee.</p>
      <div class="list">${same.map((t, i) => `<label class="pick check"><input type="checkbox" name="same-${i}"${a.same_day?.[t.id] ? ' checked' : ''}>
        <span class="row"><span>${esc(t.to_id === a.id ? `Van ${accountName(t.from_id)}` : `Naar ${accountName(t.to_id)}`)}<br><span class="muted">${esc(t.description)}</span></span>
          <span class="num${t.to_id === a.id ? ' plus' : ''}">${t.to_id === a.id ? '+' : '−'} ${formatAmount(t.amount_cents)}</span></span></label>`).join('')}</div>
      <button class="btn">Opslaan</button></form>` : ''}`;
}

function accountDialog(a) {
  const pot = a.kind === 'potje';
  const list = historyOf(a.id, S.accounts, S.transfers);
  openDialog(esc(a.name), `<div class="stack"><div class="hero"><span class="muted">${pot ? `Potje in ${esc(accountName(a.parent_id))}` : 'Saldo'}</span><b>${formatAmount(balance(a))}</b></div>
    ${balanceSteps(a)}
    ${goalsOf(a.id).length ? `<h3>Doelen</h3><div class="list">${goalsOf(a.id).map(goalItem).join('')}</div>${freeText(a)}` : ''}
    <button class="btn ghost" data-act="edit-account" data-id="${a.id}">${pot ? 'Potje' : 'Rekening'} aanpassen</button>
    ${a.kind === 'schuld' ? '' : `<button class="btn ghost" data-act="new-transfer" data-id="${a.id}">Overboeking toevoegen</button>
    <h3>Erin en eruit</h3>${list.length ? `<div class="list">${list.map(t => transferItem(t, a.id)).join('')}</div>`
      : '<p class="muted">Nog geen overboekingen van of naar deze plek.</p>'}`}</div>`);
  const form = dialog.querySelector('form');
  if (form) {
    const same = sameDayMoves(a, S.transfers);
    onSubmit(form, async v => {
      try {
        // Is het saldo intussen op de andere telefoon bijgewerkt, dan hoort dit antwoord er niet meer bij.
        const rows = await run(sb.from('accounts').update({ same_day: Object.fromEntries(same.map((t, i) => [t.id, !!v[`same-${i}`]])) })
          .eq('id', a.id).eq('balance_date', a.balance_date).eq('balance_cents', a.balance_cents).select());
        if (rows.length) put('accounts', rows[0]); else await refresh();
        render();
        accountDialog(S.accounts.find(x => x.id === a.id));
        toast(rows.length ? 'Opgeslagen' : 'Het saldo was net bijgewerkt. Kijk het nog eens na.');
      } catch (e) { show('dialogMsg', errorText(e)); }
    });
  }
  setWidths(dialog);
  dialog.scrollTop = 0;
}

function goalForm(row) {
  const sources = goalSources();
  const current = S.accounts.find(a => a.id === row?.account_id);
  if (current && !sources.includes(current)) sources.push(current);
  // Een nieuw doel volgt het vorige; anders ligt het potje met vrij spaargeld voor de hand.
  const chosen = current?.id ?? goalsOf().at(-1)?.account_id ?? sources.find(a => /^vrij/i.test(a.name))?.id;
  editForm({
    title: row ? 'Doel aanpassen' : 'Nieuw doel', table: 'goals', row,
    fields: `<label>Waar spaar je voor? <input name="name" maxlength="60" autocomplete="off" value="${esc(row?.name)}" required></label>
      <label>Hoeveel heb je nodig? <input name="target" inputmode="decimal" autocomplete="off" placeholder="0,00" value="${amountInput(row?.target_cents)}" required></label>
      <label>Geld uit <select name="account_id" required>${chosen ? '' : '<option value="">Kies…</option>'}${sources.map(a => `<option value="${a.id}"${a.id === chosen ? ' selected' : ''}>${esc(a.name)} (vrij: ${formatAmount(free(a))})</option>`).join('')}</select></label>
      <label>Nu opzij gezet <input name="saved" inputmode="decimal" autocomplete="off" placeholder="0,00" value="${amountInput(row?.saved_cents)}"></label>
      <p class="muted">Het geld blijft in het potje staan, ook bij de bank.${row ? ' Verwijder je het doel, dan is het geld weer vrij.' : ''}</p>`,
    values(v) {
      const name = v.name.trim(), target_cents = parseAmount(v.target), saved_cents = v.saved.trim() ? parseBalance(v.saved) : 0;
      if (!name) return 'Vul in waar je voor spaart.';
      if (!target_cents || saved_cents === null || saved_cents < 0) return BAD_AMOUNT;
      const same = row?.account_id === v.account_id;
      const extra = saved_cents - (same ? row.saved_cents : 0);
      const left = free(S.accounts.find(a => a.id === v.account_id));
      if (extra > 0 && extra > left) return tooMuch(left + (same ? row.saved_cents : 0));
      return { name, target_cents, account_id: v.account_id, saved_cents };
    },
  });
}
const tooMuch = max => (max > 0 ? `Zoveel is er niet vrij in dit potje. Je kunt hooguit ${formatAmount(max)} invullen.` : 'Er is in dit potje geen geld meer vrij.');

function goalDialog(g) {
  const source = S.accounts.find(a => a.id === g.account_id);
  openDialog(esc(g.name), `<div class="stack"><div class="hero"><span class="muted">Opzij gezet van ${formatAmount(g.target_cents)}</span><b>${formatAmount(g.saved_cents)}</b></div>
    ${goalTrack(g)}<p class="muted">${goalLeft(g)}</p>${goalWhen(g) ? `<p class="expect">${goalWhen(g)}. Gerekend met het verloop van ${esc(source.name)} bij Voorspelling${goalsOf(g.account_id).length > 1 ? '; doelen die je eerder toevoegde gaan voor' : ''}.</p>` : ''}${freeText(source)}
    <form>${amountField()}<div class="pair"><button class="btn" value="1">Erbij</button><button class="btn ghost" value="-1">Eraf</button></div></form>
    <button class="btn ghost" data-act="edit-goal" data-id="${g.id}">Doel aanpassen</button></div>`);
  setWidths(dialog);
  const form = dialog.querySelector('form');
  form.addEventListener('submit', async e => {
    e.preventDefault();
    show('dialogMsg', '');
    const now = S.goals.find(x => x.id === g.id); // kan intussen op de andere telefoon veranderd zijn
    if (!now) return show('dialogMsg', 'Dit doel is intussen verwijderd.');
    const amount = parseAmount(form.amount.value), add = e.submitter?.value !== '-1';
    if (!amount) return show('dialogMsg', BAD_AMOUNT);
    const left = free(S.accounts.find(a => a.id === now.account_id));
    if (add && amount > left) return show('dialogMsg', tooMuch(left));
    if (!add && amount > now.saved_cents) return show('dialogMsg', `Er staat maar ${formatAmount(now.saved_cents)} opzij.`);
    const buttons = form.querySelectorAll('button');
    buttons.forEach(b => { b.disabled = true; });
    try {
      const rows = await run(sb.from('goals').update({ saved_cents: now.saved_cents + (add ? amount : -amount) })
        .eq('id', g.id).eq('saved_cents', now.saved_cents).select());
      if (!rows.length) {
        await refresh();
        return show('dialogMsg', 'Dit doel is net op een andere telefoon aangepast. Probeer het nog eens.');
      }
      put('goals', rows[0]);
      dialog.close();
      render();
      toast(add ? 'Opzij gezet' : 'Weer vrij in het potje');
    } catch (err) { show('dialogMsg', errorText(err)); } finally { buttons.forEach(b => { b.disabled = false; }); }
  });
}
const transfersDialog = () => openDialog('Alle overboekingen', `<div class="list">${historyOf(null, S.accounts, S.transfers).map(t => transferItem(t)).join('')}</div>`);

function transferForm(row, toId = '') {
  const options = current => (current ? '' : '<option value="">Kies…</option>') + [...accountsOf('betaal'), ...accountsOf('spaar')]
    .flatMap(a => [[a.id, a.name], ...potsOf(a.id).map(p => [p.id, `\u2003${p.name}`])])
    .map(([id, n]) => `<option value="${id}"${id === current ? ' selected' : ''}>${esc(n)}</option>`).join('');
  editForm({
    title: row ? 'Overboeking aanpassen' : 'Nieuwe overboeking', table: 'transfers', row,
    fields: `${amountField(row?.amount_cents)}
      <label>Van <select name="from_id" required>${options(row?.from_id)}</select></label>
      <label>Naar <select name="to_id" required>${options(row?.to_id ?? toId)}</select></label>
      <label>Datum <input name="date" type="date" value="${row?.date ?? today()}" required></label>
      <label>Omschrijving (mag leeg) <input name="description" maxlength="200" autocomplete="off" value="${esc(row?.description)}"></label>
      <label class="sure"><input type="checkbox" name="one_off"${row?.one_off ? ' checked' : ''}> Eenmalig, dus niet meetellen in de voorspelling</label>
      <p class="muted">Een overboeking telt niet als inkomst of uitgave. Het saldo van potjes en spaarrekeningen loopt mee.</p>`,
    values(v) {
      const amount_cents = parseAmount(v.amount);
      if (!amount_cents) return BAD_AMOUNT;
      if (v.from_id === v.to_id) return 'Van en naar zijn hetzelfde. Kies twee verschillende.';
      return { amount_cents, from_id: v.from_id, to_id: v.to_id, date: v.date, description: v.description.trim(), one_off: !!v.one_off };
    },
  });
}

/** Alle saldo's in één keer; opslaan betekent dat ze vandaag allemaal kloppen. */
function balancesForm() {
  const rows = [];
  const field = (a, label) => { rows.push(a); return balanceField(`b-${a.id}`, esc(label), balance(a)); };
  const blocks = KINDS.flatMap(([kind]) => accountsOf(kind)).map(a => {
    const pots = potsOf(a.id);
    const name = a.bank ? `${a.name} (${a.bank})` : a.name;
    return pots.length ? `<h3>${esc(name)}</h3>${pots.map(p => field(p, p.name)).join('')}` : field(a, name);
  }).join('');
  openDialog("Saldo's bijwerken", `<form class="balances"><p class="muted">Neem de bedragen over uit de app van je bank. Wat niet veranderd is, laat je staan.${payingNow()?.moved ? ' Vul je betaalrekeningen wel opnieuw in, want daar is sinds de vorige keer op geboekt.' : ''}</p>${blocks}<button class="btn">Opslaan</button></form>`);
  onSubmit(dialog.querySelector('form'), async v => {
    show('dialogMsg', '');
    const bad = rows.find(a => parseBalance(v[`b-${a.id}`]) === null);
    if (bad) {
      show('dialogMsg', `${bad.name}: ${BAD_BALANCE}`);
      return dialog.querySelector(`[name="b-${bad.id}"]`).focus();
    }
    try {
      await Promise.all(rows.map(a => save('accounts', a.id, newBalance(a, parseBalance(v[`b-${a.id}`]), S.transfers, today()))));
      dialog.close();
      toast("Saldo's bijgewerkt");
    } catch (e) { show('dialogMsg', errorText(e)); $('dialogMsg').scrollIntoView(); }
    render();
  });
}

async function menu() {
  openDialog('Menu', `<div class="stack"><p class="muted">Ingelogd als ${esc(memberName(S.user))}</p>
    <button class="btn ghost" data-act="import">Importeren van je bank</button>
    <button class="btn ghost" data-act="tab" data-tab="categorieen">Categorieën</button>
    <button class="btn ghost" data-act="undo-import">Import ongedaan maken</button>
    <button class="btn ghost" data-act="export">Alles downloaden voor Excel</button>
    <button class="btn ghost" data-act="mfa">Inloggen in twee stappen</button>
    <button class="btn ghost" data-act="password">Wachtwoord wijzigen</button>
    <button class="btn danger" data-act="logout">Uitloggen</button></div>`);
}
function exportCsv() {
  const list = [...S.transactions].sort((a, b) => a.date.localeCompare(b.date));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([toCsv(list, categoryName, memberName)], { type: 'text/csv;charset=utf-8' }));
  a.download = `huishoudboekje-${today()}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  dialog.close();
}

/* ---------- importeren van de bank ---------- */
const REMINDED = 'import-herinnering';
function importReminder() {
  let hidden = null;
  try { hidden = localStorage.getItem(REMINDED); } catch { /* opslag uit: dan blijft de herinnering staan */ }
  if (hidden === monthOf(today()) || !importDue(S.transactions, S.transfers, today())) return '';
  const last = monthLabel(shiftMonth(monthOf(today()), -1), { month: 'long' });
  return `<div class="expect remind"><p>Tijd om je bankbestanden van ${last} in te lezen. Deze maand is dat nog niet gedaan.</p>
    <div class="row"><button class="link" data-act="import">Importeren</button><button class="link" data-act="hide-reminder">Deze maand niet meer tonen</button></div></div>`;
}
function hideReminder() {
  try { localStorage.setItem(REMINDED, monthOf(today())); } catch { return toast('Dit apparaat kan dat niet onthouden'); }
  render();
}

/** Haalt op wat vanuit een andere app gedeeld is (zie public/sw.js). */
async function takeShared() {
  if (location.hash !== '#gedeeld') return;
  history.replaceState(null, '', location.pathname);
  shared = [];
  try {
    const res = await fetch('./delen', { cache: 'no-store' });
    if (res.status === 200) shared = (await res.formData()).getAll('bestanden');
  } catch { /* niets ontvangen: openShared meldt dat */ }
}
function openShared() {
  if (!shared) return;
  const files = shared;
  shared = null;
  importDialog(files);
  if (!files.length) show('dialogMsg', 'Het gedeelde bestand is niet aangekomen. Deel het nog eens of kies het hier.');
}

function importDialog(given = []) {
  openDialog('Importeren van je bank', `<form>
    ${given.length ? '' : '<p>Kies het bestand dat je bij je bank hebt gedownload: CSV of PDF van Rabobank, of CSV van RegioBank (nu ASN Bank). Heb je meerdere rekeningen, kies dan alle bestanden tegelijk. Overboekingen tussen je eigen rekeningen en potjes komen bij Saldo te staan en tellen niet als inkomst of uitgave.</p>'}
    ${given.length ? `<div><h3>Gedeeld met de app</h3><p>${given.map(f => esc(f.name)).join('<br>')}</p></div>` : ''}
    <label>${given.length ? 'Nog meer bestanden (hoeft niet)' : 'Bestanden'} <input name="files" type="file" multiple${given.length ? '' : ' required'}></label>
    <p class="muted">Het bestand blijft op dit apparaat. Alleen de boekingen die je hierna goedkeurt, worden opgeslagen.</p>
    <button class="btn">Bekijken</button></form>`);
  const form = dialog.querySelector('form');
  onSubmit(form, async () => {
    show('dialogMsg', '');
    const rows = [];
    let bad = 0;
    for (const file of [...given, ...form.files.files]) {
      try {
        const content = await file.arrayBuffer();
        const isPdf = decode(content.slice(0, 5)) === '%PDF-';
        const read = isPdf ? readRaboPdf(await pdfPages(content)) : readBankFile(decode(content));
        rows.push(...await addKeys(read.rows));
        bad += read.bad;
      } catch (e) { return show('dialogMsg', `${file.name}: ${e.message}`); }
    }
    try { await loadData(); } catch (e) { return show('dialogMsg', errorText(e)); }
    const own = (S.accounts ?? []).map(a => a.iban);
    const unique = uniqueRows(rows);
    const moved = prepareTransfers(unique, S.accounts, S.transfers, S.transactions);
    importPreview(prepare(moved.rest, S.transactions, S.categories, own), bad, unique, warnings(unique, today(), own), moved);
  });
}

const PAYERS = 'import-betalers';
function savedPayers() {
  try { return JSON.parse(localStorage.getItem(PAYERS)) ?? {}; } catch { return {}; }
}
function savePayers(payers) {
  try { localStorage.setItem(PAYERS, JSON.stringify(payers)); } catch { /* opslag uit of vol: dan niet onthouden */ }
}

function importPreview({ known, matches, groups }, bad, rows, doubts, moved) {
  const accounts = [...new Set(rows.map(r => r.account))];
  known += moved.known;
  const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const notes = [
    known && `${count(known, 'regel was', 'regels waren')} al geïmporteerd.`,
    bad && `Let op: ${count(bad, 'regel is', 'regels zijn')} niet gelezen en ${bad === 1 ? 'wordt' : 'worden'} overgeslagen.`,
  ].filter(Boolean).map(n => `<p class="muted">${n}</p>`).join('');
  if (!matches.length && !groups.length && !moved.groups.length && !moved.links.length) {
    return openDialog('Niets nieuws', `<div class="stack">${notes || '<p>Er staan geen transacties in dit bestand.</p>'}<button class="btn" data-act="close">Sluiten</button></div>`);
  }
  const ownAccount = a => S.accounts.find(x => x.iban === a);
  const label = a => (ownAccount(a) ? esc(ownAccount(a).name) : `Rekening op ${esc(a.slice(-4))}`);
  // Alleen rekeningen met boekingen; overboekingen naar een spaarrekening hebben geen betaler.
  const paying = accounts.filter(a => groups.some(g => g.rows.some(r => r.account === a)) || matches.some(m => m.row.account === a));
  const payerId = a => ownAccount(a)?.id ?? a.slice(-4); // geen volledig rekeningnummer op het toestel bewaren
  const payers = savedPayers();
  const people = paying.length ? `<details><summary>Wie betaalt van welke rekening? (mag je overslaan)</summary><div class="stack">
    <p class="muted">Dit zet de naam bij de boekingen, zodat je per persoon kunt filteren. De app onthoudt het op dit apparaat.</p>${
    paying.map((a, i) => `<label>${label(a)} <select name="account-${i}"><option value="">Samen</option>${
      S.members.map(m => `<option value="${esc(m.email)}"${payers[payerId(a)] === m.email ? ' selected' : ''}>${esc(m.name)}</option>`).join('')}</select></label>`).join('')}</div></details>` : '';
  const sum = rows => ({ kind: rows[0].kind, amount_cents: rows.reduce((n, r) => n + r.amount_cents, 0) });
  const NEW = 'new:'; // categorie die pas bij het importeren wordt aangemaakt
  const fresh = kind => [...new Set([...groups.filter(g => g.kind === kind && !g.skip && g.new_category).map(g => g.new_category), ...suggestedCategories(kind)])]
    .filter(n => !S.categories.some(c => c.kind === kind && c.name.toLowerCase() === n.toLowerCase()))
    .map(n => ({ id: NEW + n, name: `${n} (nieuw)` }));
  const choices = Object.fromEntries(['uitgave', 'inkomst'].map(kind => [kind, [...S.categories.filter(c => c.kind === kind && !c.archived), ...fresh(kind)].sort(byName)]));
  const chosen = g => g.category_id || (g.new_category ? NEW + g.new_category : '');
  const groupRow = (g, i) => `<label class="pick"><span class="row"><strong>${esc(g.name)}</strong>${signed(sum(g.rows))}</span>
    <span class="muted">${g.rows.length === 1 ? shortDate(g.rows[0].date) : `${g.rows.length} keer`}${{ transfer: ', tussen eigen rekeningen', cancelled: ', incasso die is teruggeboekt' }[g.skip] ?? ''}</span>
    <select name="group-${i}" required>${chosen(g) || g.skip ? '' : '<option value="">Kies…</option>'}
      <option value="skip"${g.skip ? ' selected' : ''}>Niet importeren</option>
      ${choices[g.kind].map(c => `<option value="${esc(c.id)}"${!g.skip && c.id === chosen(g) ? ' selected' : ''}>${esc(c.name)}</option>`).join('')}
    </select></label>`;
  const period = a => {
    const dates = rows.filter(r => r.account === a).map(r => r.date).sort();
    return `${shortDate(dates[0])} t/m ${shortDate(dates.at(-1))}`;
  };
  const total = totals(rows);
  const summary = `<div class="expect">${accounts.map(a => `<p><b>${label(a)}</b>, ${period(a)}</p>`).join('')}
    <p class="num">${count(rows.length, 'regel', 'regels')}, ${formatAmount(total.inkomst)} in, ${formatAmount(total.uitgave)} uit</p></div>`;
  const doubt = doubts.length ? `<div class="notice" role="alert"><b>Klopt dit bestand wel?</b><ul>${doubts.map(d => `<li>${esc(d)}</li>`).join('')}</ul></div>
    <label class="sure"><input type="checkbox" name="sure" required> Ik heb het gecontroleerd en wil toch importeren</label>` : '';
  const matchRow = ({ row, transaction: t }, i) => `<label class="pick check"><input type="checkbox" name="match-${i}" checked>
    <span><span class="row"><strong>${esc(row.description)}</strong>${signed(row)}</span>
    <span class="muted">${shortDate(row.date)}. Staat er al als ${esc(t.description || categoryName(t.category_id))}, ${shortDate(t.date)}${row.amount_cents === t.amount_cents ? '' : `. Het bedrag wordt aangepast, was ${formatAmount(t.amount_cents)}`}</span></span></label>`;
  const transferRow = (g, i) => `<label class="pick"><span class="row"><strong>${esc(accountName(g.from_id))} naar ${esc(accountName(g.to_id))}</strong><span class="num">${formatAmount(g.items.reduce((n, t) => n + t.amount_cents, 0))}</span></span>
    <span class="muted">${g.items.length === 1 ? shortDate(g.items[0].date) : `${g.items.length} keer`}${g.items[0].description ? `, ${esc(g.items[0].description)}` : ''}</span>
    <select name="transfer-${i}" aria-label="${g.side ? 'Potje' : 'Vastleggen'}">${g.side
      ? `<option value="">Potje onbekend</option>${[...g.pots].sort(byAdded).map(p => `<option value="${p.id}"${p.id === g.pot_id ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}`
      : '<option value="">Vastleggen</option>'}<option value="skip">Niet vastleggen</option></select></label>`;
  openDialog('Controleer de import', `<form>${summary}${notes}${doubt}${people}
    ${groups.length ? `<div><h3>Nieuw</h3><p class="muted">Controleer per naam de categorie. De app onthoudt je keuze voor de volgende keer. Een categorie met (nieuw) erachter wordt aangemaakt als je importeert.</p><div class="list">${groups.map(groupRow).join('')}</div></div>` : ''}
    ${matches.length ? `<div><h3>Waarschijnlijk al geboekt</h3><p class="muted">Deze worden niet nog eens toegevoegd. Haal het vinkje weg als het een andere betaling is.</p><div class="list">${matches.map(matchRow).join('')}</div></div>` : ''}
    ${moved.groups.length ? `<div><h3>Tussen eigen rekeningen</h3><p class="muted">Dit telt niet als inkomst of uitgave. Kies bij welk potje het hoort. Dat kan later ook nog.</p><div class="list">${moved.groups.map(transferRow).join('')}</div></div>` : ''}
    <button class="btn">Importeren</button></form>`);
  dialog.scrollTop = 0;

  onSubmit(dialog.querySelector('form'), async v => {
    show('dialogMsg', '');
    const import_id = crypto.randomUUID(); // hiermee is deze import later in zijn geheel terug te draaien
    const toTransaction = (r, category_id) => ({
      kind: r.kind, amount_cents: r.amount_cents, category_id, date: r.date, description: r.description,
      paid_by: v[`account-${paying.indexOf(r.account)}`] || null, import_key: r.import_key, import_id,
    });
    try {
      for (const [i, g] of groups.entries()) {
        const value = v[`group-${i}`];
        if (!value.startsWith(NEW)) continue;
        const name = value.slice(NEW.length);
        const existing = () => S.categories.find(c => c.kind === g.kind && !c.archived && c.name === name);
        if (!existing()) await save('categories', null, { kind: g.kind, name });
        v[`group-${i}`] = existing().id;
      }
    } catch (e) { return show('dialogMsg', errorText(e)); }
    const add = groups.flatMap((g, i) => (v[`group-${i}`] === 'skip' ? [] : g.rows.map(r => toTransaction(r, v[`group-${i}`]))));
    const link = [];
    matches.forEach((m, i) => {
      if (v[`match-${i}`]) link.push(m); else add.push(toTransaction(m.row, m.transaction.category_id));
    });
    try {
      const before = [...S.transactions]; // zoals het was voor het koppelen
      for (const { row, transaction } of link) {
        if (transaction.import_key) continue; // al geboekt uit een PDF of CSV
        const rows = await run(sb.from('transactions').update({ amount_cents: row.amount_cents, import_key: row.import_key, import_id, import_linked: true }).eq('id', transaction.id).is('import_key', null).select());
        rows.forEach(r => put('transactions', r));
      }
      for (const [id, amount_cents] of newAmounts(link, S.recurring, before)) await save('recurring', id, { amount_cents });
      for (const { id, key, value } of moved.links) await save('transfers', id, { [key]: value });
      const transfers = moved.groups.flatMap((g, i) => {
        const pot = v[`transfer-${i}`];
        return pot === 'skip' ? [] : g.items.map(t => ({ ...t, ...(pot && { [g.side]: pot }), import_id }));
      });
      for (const key of ['key_out', 'key_in']) {
        const list = transfers.filter(t => (key === 'key_out') === !!t.key_out);
        if (!list.length) continue;
        const rows = await run(sb.from('transfers').upsert(list, { onConflict: key, ignoreDuplicates: true }).select());
        rows.forEach(r => put('transfers', r));
      }
      let added = 0;
      for (let i = 0; i < add.length; i += 500) { // dubbele regels weigert de database, dus opnieuw proberen kan altijd
        const rows = await run(sb.from('transactions').upsert(add.slice(i, i + 500), { onConflict: 'import_key', ignoreDuplicates: true }).select());
        rows.forEach(r => put('transactions', r));
        added += rows.length;
      }
      const early = paidEarly(S.transactions.filter(t => t.import_id === import_id), S.recurring);
      for (const { bank, r, date } of early) {
        await save('recurring', r.id, { booked_until: date }); // deze keer boekt de app niet meer zelf
        await save('transactions', bank.id, { recurring_id: r.id });
      }
      for (const [id, amount_cents] of newAmounts(early.map(({ bank, r }) => ({ row: bank, transaction: { recurring_id: r.id, amount_cents: r.amount_cents } })), S.recurring, S.transactions)) await save('recurring', id, { amount_cents });
      savePayers({ ...payers, ...Object.fromEntries(paying.map((a, i) => [payerId(a), v[`account-${i}`]])) });
      dialog.close();
      if (added) {
        S.month = monthOf(add.reduce((d, t) => (t.date > d ? t.date : d), ''));
        Object.assign(S, { everywhere: false, search: '', category: '', person: '' });
        goTab('boekingen');
      } else if (transfers.length) goTab('rekeningen');
      else render();
      toast([(added || !transfers.length) && count(added, 'boeking', 'boekingen'), transfers.length && count(transfers.length, 'overboeking', 'overboekingen')].filter(Boolean).join(' en ') + ' toegevoegd');
      if (added) foundDialog();
    } catch (e) {
      show('dialogMsg', /import_/.test(e?.message) && e.code !== '23505'
        ? 'De database is nog niet bijgewerkt voor importeren. Voer supabase/schema.sql opnieuw uit in Supabase.' : errorText(e));
      $('dialogMsg').scrollIntoView();
    }
  });
}
function undoDialog() {
  const list = pastImports(S.transactions, S.transfers);
  const when = at => new Date(at).toLocaleString('nl-NL', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  openDialog('Import ongedaan maken', list.length ? `<p class="muted">Hiermee verdwijnen alle boekingen uit die import, ook als je ze daarna hebt aangepast. Vaste posten, zelf ingevoerde boekingen en andere imports blijven staan.</p>
    <div class="list">${list.map(i => {
      const t = totals(i.added);
      return `<div class="item"><span><strong>${i.at ? when(i.at) : 'Alleen gekoppeld'}</strong>
        <span class="muted">${i.added.length} ${i.added.length === 1 ? 'boeking' : 'boekingen'}, ${shortDate(i.from)} t/m ${shortDate(i.until)}<br>${formatAmount(t.inkomst)} in, ${formatAmount(t.uitgave)} uit${i.transfers ? `<br>${i.transfers} ${i.transfers === 1 ? 'overboeking' : 'overboekingen'} tussen eigen rekeningen` : ''}</span></span>
        <button class="btn danger" data-undo="${i.id}">Ongedaan maken</button></div>`;
    }).join('')}</div>` : '<p class="muted">Er is nog niets geïmporteerd.</p>');
  for (const b of dialog.querySelectorAll('[data-undo]')) {
    let armed = false;
    b.onclick = async () => {
      if (!armed) { armed = true; b.textContent = 'Tik nog eens'; return; }
      b.disabled = true;
      try {
        const n = await run(sb.rpc('undo_import', { which: b.dataset.undo }));
        await loadData();
        dialog.close();
        render();
        toast(n === 1 ? '1 boeking verwijderd' : `${n} boekingen verwijderd`);
      } catch (e) { b.disabled = false; show('dialogMsg', errorText(e)); }
    };
  }
}
function passwordForm() {
  openDialog('Wachtwoord wijzigen', `<form>
    <label>Huidig wachtwoord <input name="current" type="password" autocomplete="current-password" required></label>
    <label>Nieuw wachtwoord (minstens 12 tekens) <input name="password" type="password" autocomplete="new-password" minlength="12" required></label>
    <button class="btn">Wijzigen</button></form>`);
  onSubmit(dialog.querySelector('form'), async v => {
    const { error } = await sb.auth.updateUser({ password: v.password, current_password: v.current });
    if (error) return show('dialogMsg', errorText(error));
    dialog.close();
    toast('Wachtwoord gewijzigd');
  });
}
async function mfaDialog() {
  const { data, error } = await sb.auth.mfa.listFactors();
  if (error) return show('dialogMsg', errorText(error));
  const active = data.totp[0];
  if (active) {
    openDialog('Inloggen in twee stappen', `<div class="stack"><p>Staat aan. Bij het inloggen is ook een code uit je authenticator-app nodig.</p>
      <button class="btn danger" id="mfaOff">Uitzetten</button></div>`);
    $('mfaOff').onclick = async () => {
      const { error: e } = await sb.auth.mfa.unenroll({ factorId: active.id });
      if (e) return show('dialogMsg', errorText(e));
      dialog.close();
      toast('Inloggen in twee stappen staat uit');
    };
    return;
  }
  // Een eerdere, niet afgemaakte poging opruimen.
  for (const f of data.all.filter(x => x.status === 'unverified')) await sb.auth.mfa.unenroll({ factorId: f.id });
  const { data: factor, error: e } = await sb.auth.mfa.enroll({ factorType: 'totp', issuer: 'Huishoudboekje', friendlyName: 'Authenticator' });
  if (e) return show('dialogMsg', errorText(e));
  openDialog('Inloggen in twee stappen', `<form>
    <p>Scan deze code met een authenticator-app, zoals Google Authenticator of je wachtwoordmanager. Vul daarna de code van zes cijfers in.</p>
    <img class="qr" alt="QR-code voor je authenticator-app">
    <p class="muted">Op deze telefoon zelf? Kopieer deze sleutel: <code>${esc(factor.totp.secret)}</code></p>
    <label>Code <input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" required></label>
    <button class="btn">Aanzetten</button></form>`);
  dialog.querySelector('.qr').src = factor.totp.qr_code;
  onSubmit(dialog.querySelector('form'), async v => {
    const { error: bad } = await sb.auth.mfa.challengeAndVerify({ factorId: factor.id, code: v.code.replace(/\s/g, '') });
    if (bad) return show('dialogMsg', 'Die code klopt niet. Probeer de nieuwste code.');
    dialog.close();
    toast('Inloggen in twee stappen staat aan');
  });
}

/* ---------- knoppen ---------- */
const find = (table, el) => S[table].find(x => x.id === el.dataset.id);
const goTab = tab => { S.tab = tab; dialog.close(); render(); scrollTo(0, 0); };
const ACTIONS = {
  tab: el => goTab(el.dataset.tab),
  month: el => { S.month = shiftMonth(S.month, Number(el.dataset.n) * (S.tab === 'overzicht' && S.span === 'jaar' ? 12 : 1)); render(); },
  span: el => { S.span = el.dataset.value; render(); },
  'go-month-view': el => { Object.assign(S, { span: 'maand', month: el.dataset.month }); render(); scrollTo(0, 0); },
  'show-shop': el => shopDialog(el.dataset.id),
  'show-shops': shopsDialog,
  'show-year-category': el => categoryDialog(el.dataset.id),
  'go-month': el => { S.month = el.dataset.month; render(); },
  'go-ahead': el => { S.ahead = el.dataset.month; render(); },
  'ahead-view': el => { S.aheadView = el.dataset.value; render(); },
  'pot-unit': el => { Object.assign(S, { potUnit: el.dataset.value, potAt: '' }); render(); },
  'pot-at': el => { S.potAt = el.dataset.value; render(); },
  'pick-pot': el => { S.pot = el.dataset.value; render(); $('potTop').scrollIntoView(); },
  'one-off': el => oneOffForm(find('accounts', el)),
  'edit-ahead': el => aheadForm(find('accounts', el)),
  everywhere: el => { S.everywhere = !!el.dataset.value; render(); },
  'fixed-view': el => { S.fixedView = el.dataset.value; render(); },
  'show-category': el => { Object.assign(S, { everywhere: false, category: el.dataset.id, search: '', person: '' }); goTab('boekingen'); },
  'new-tx': () => transactionForm(),
  'edit-tx': el => transactionForm(find('transactions', el)),
  'new-rec': () => recurringForm(),
  'edit-rec': el => recurringForm(find('recurring', el)),
  'found-rec': foundDialog,
  'check-booked': checkDialog,
  'show-payer': el => { Object.assign(S, { everywhere: false, category: '', person: '', search: find('transactions', el).description }); goTab('boekingen'); },
  'unskip-rec': unskipRecurring,
  'new-cat': () => categoryForm(),
  'edit-cat': el => categoryForm(find('categories', el)),
  'new-account': () => accountForm(),
  'edit-account': el => accountForm(find('accounts', el)),
  'show-account': el => accountDialog(find('accounts', el)),
  'new-transfer': el => transferForm(null, el.dataset.id),
  'edit-transfer': el => transferForm(find('transfers', el)),
  'new-goal': () => goalForm(),
  'edit-goal': el => goalForm(find('goals', el)),
  'show-goal': el => goalDialog(find('goals', el)),
  transfers: transfersDialog,
  'show-coming': el => comingDialog(el.dataset.id),
  'new-pot': el => accountForm({ parent_id: el.dataset.id }),
  balances: balancesForm,
  menu, import: () => importDialog(), 'hide-reminder': hideReminder, 'undo-import': undoDialog, export: exportCsv, password: passwordForm, mfa: mfaDialog, logout,
  close: () => dialog.close(),
};
document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (el) ACTIONS[el.dataset.act]?.(el);
});
document.addEventListener('keydown', e => {
  const el = e.target.closest?.('g[data-act]');
  if (el && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); ACTIONS[el.dataset.act](el); }
});
$('view').addEventListener('input', e => {
  const key = { fSearch: 'search', fCategory: 'category', fPerson: 'person' }[e.target.id];
  if (key) { S[key] = e.target.value; $('results').innerHTML = results(); }
});

/* ---------- start ---------- */
if ('serviceWorker' in navigator && import.meta.env.PROD) navigator.serviceWorker.register('./sw.js');
if (!sb) {
  showLogin('De app is nog niet gekoppeld aan een database. Zie de handleiding in de README.');
  $('loginForm').hidden = true;
} else {
  await takeShared();
  const { data } = await sb.auth.getSession();
  if (data.session) await enter(); else showLogin();
}
