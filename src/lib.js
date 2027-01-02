// Rekenen en opmaken, zonder browser of database. Getest in tests/lib.test.js.

/** "1.234,56", "12,5", "12.50" of "€ 8" → centen; null als het geen geldig bedrag is. */
export function parseAmount(text) {
  const cents = readCents(text);
  return cents > 0 ? cents : null;
}

/** Als parseAmount, maar een saldo mag ook nul zijn of in de min staan. */
export function parseBalance(text) {
  const s = String(text ?? '').replace(/[€\s]/g, '').replace(/^[−–]/, '-');
  const cents = readCents(s.replace(/^-/, ''));
  return cents && s.startsWith('-') ? -cents : cents;
}

function readCents(text) {
  let s = String(text ?? '').replace(/[€\s]/g, '');
  if (s.includes(',')) s = s.replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replaceAll('.', '');
  if (!/^\d+(\.\d{0,2})?$/.test(s)) return null;
  const cents = Math.round(Number(s) * 100);
  return cents < 1e9 ? cents : null;
}

const euro = new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR' });
const euroRound = new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
/** € 1.234,56; onder nul staat de min voorop, net als in de rest van de app. */
export const formatAmount = cents => `${cents < 0 ? '− ' : ''}${euro.format(Math.abs(cents) / 100)}`;
export const formatRound = cents => euroRound.format(cents / 100);
export const amountInput = cents => (cents == null ? '' : (cents / 100).toFixed(2).replace('.', ','));

const pad = n => String(n).padStart(2, '0');
export const isoDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const utc = iso => new Date(iso + 'T00:00:00Z');
export const monthOf = iso => iso.slice(0, 7);

export function shiftMonth(month, n) {
  const [y, m] = month.split('-').map(Number);
  const i = y * 12 + (m - 1) + n;
  return `${Math.floor(i / 12)}-${pad((i % 12) + 1)}`;
}

/** "Albert Heijn 1521" en "ALBERT HEIJN 8810" zijn dezelfde winkel. */
export function payee(text) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  return s.replace(/[^\p{L}\s]+/gu, ' ').replace(/\s+/g, ' ').trim() || s;
}

/** Zelfde naam en ongeveer hetzelfde bedrag (hooguit een kwart verschil), zoals een vaste post die duurder werd. */
export const looksLike = (a, b) => a.kind === b.kind && !!payee(a.description) && payee(a.description) === payee(b.description)
  && Math.abs(a.amount_cents - b.amount_cents) <= Math.max(a.amount_cents, b.amount_cents) / 4;

/** Hoort een bankregel bij wat de app zelf vooruit boekte? Het bedrag mag flink schelen (salaris met een extraatje), maar hooguit het dubbele. */
export const sameExpected = (booked, t) => !!booked.recurring_id && !booked.import_key && booked.kind === t.kind
  && !!payee(t.description) && payee(booked.description) === payee(t.description)
  && Math.abs(Date.parse(booked.date) - Date.parse(t.date)) <= 5 * 864e5
  && Math.max(booked.amount_cents, t.amount_cents) <= 2 * Math.min(booked.amount_cents, t.amount_cents);

/** De i-de keer van een vaste post; de 31e wordt in korte maanden de laatste dag (net als in de database). */
export function occurrence(r, i) {
  if (r.unit === 'week') {
    const d = utc(r.start_date);
    d.setUTCDate(d.getUTCDate() + 7 * r.every * i);
    return d.toISOString().slice(0, 10);
  }
  const month = shiftMonth(monthOf(r.start_date), r.every * i);
  const [y, m] = month.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${month}-${pad(Math.min(Number(r.start_date.slice(8)), last))}`;
}

/** Datums ná `after` tot en met `until`. */
export function occurrencesBetween(r, after, until) {
  const out = [];
  for (let i = 0; i <= 2000; i++) {
    const d = occurrence(r, i);
    if (d > until || (r.end_date && d > r.end_date)) break;
    if (d > after) out.push(d);
  }
  return out;
}

export const perMonth = r => Math.round(r.amount_cents * (r.unit === 'week' ? 52 / 12 / r.every : 1 / r.every));

export function totals(transactions) {
  const t = { inkomst: 0, uitgave: 0 };
  for (const x of transactions) t[x.kind] += x.amount_cents;
  return { ...t, over: t.inkomst - t.uitgave };
}

export function byCategory(transactions) {
  const m = new Map();
  for (const x of transactions) m.set(x.category_id, (m.get(x.category_id) || 0) + x.amount_cents);
  return m;
}

/** Laat onvolledige maanden weg, tenzij er dan niets overblijft. */
export function onlyComplete(months, incomplete) {
  const full = months.filter(m => !incomplete.has(m));
  return full.length ? full : months;
}

/**
 * Verwachting voor deze maand en de maanden erna.
 * Vaste posten tellen op hun eigen datum; de rest is het gemiddelde per categorie van
 * hooguit zes afgelopen maanden. Wat al geboekt is, gaat van dat gemiddelde af.
 * Maanden in `incomplete` (er ontbreekt een bankbestand) tellen niet mee in het gemiddelde.
 */
export function forecast(transactions, recurring, today, count = 6, incomplete = new Set()) {
  const now = monthOf(today);
  const key = x => `${x.kind}|${x.category_id}`;
  // Een geïmporteerde betaling die precies op een vaste post lijkt, telt anders dubbel mee.
  const fixedKeys = new Set(recurring.map(r => `${key(r)}|${r.amount_cents}`));
  const isFixed = t => !!t.recurring_id || fixedKeys.has(`${key(t)}|${t.amount_cents}`) || recurring.some(r => looksLike(r, t));
  const loose = transactions.filter(t => !isFixed(t));

  // Maanden zonder losse boekingen zijn waarschijnlijk niet bijgehouden en tellen niet mee.
  const used = new Set(loose.map(t => monthOf(t.date)));
  let basis = Array.from({ length: 6 }, (_, i) => shiftMonth(now, i - 6)).filter(m => used.has(m));
  // De eerste maand telt alleen mee als die ongeveer vanaf het begin is bijgehouden.
  const first = loose.reduce((d, t) => (t.date < d ? t.date : d), '9999');
  if (basis.length > 1 && basis[0] === monthOf(first) && Number(first.slice(8)) > 7) basis = basis.slice(1);

  basis = onlyComplete(basis, incomplete);

  const past = new Map();
  for (const t of loose) if (basis.includes(monthOf(t.date))) past.set(key(t), (past.get(key(t)) || 0) + t.amount_cents);

  const months = Array.from({ length: count }, (_, i) => {
    const month = shiftMonth(now, i);
    const rows = new Map();
    const row = x => {
      if (!rows.has(key(x))) rows.set(key(x), { kind: x.kind, category_id: x.category_id, fixed: 0, loose: 0 });
      return rows.get(key(x));
    };
    for (const t of transactions) if (monthOf(t.date) === month) row(t)[isFixed(t) ? 'fixed' : 'loose'] += t.amount_cents;
    for (const r of recurring) {
      for (const d of occurrencesBetween(r, today, `${month}-31`)) if (monthOf(d) === month) row(r).fixed += r.amount_cents;
    }
    for (const [k, sum] of past) {
      const [kind, category_id] = k.split('|');
      const x = row({ kind, category_id });
      x.loose = Math.max(x.loose, Math.round(sum / basis.length));
    }
    const list = [...rows.values()].map(x => ({ ...x, amount_cents: x.fixed + x.loose }));
    return { month, rows: list, ...totals(list) };
  });
  return { basis, months };
}

/** "nl00 bank 0123…" → hoofdletters zonder spaties; null als het controlegetal niet klopt. */
export function parseIban(text) {
  const s = String(text ?? '').replace(/\s/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(s)) return null;
  const digits = (s.slice(4) + s.slice(0, 4)).replace(/[A-Z]/g, c => c.charCodeAt(0) - 55);
  return BigInt(digits) % 97n === 1n ? s : null;
}

/** Saldo van een rekening: de som van de potjes, of het eigen saldo als er geen potjes zijn. `of` geeft het saldo van één plek. */
export function accountBalance(account, accounts, of = a => a.balance_cents) {
  const pots = accounts.filter(a => a.parent_id === account.id);
  return pots.length ? pots.reduce((n, p) => n + of(p), 0) : of(account);
}

/** Wat er op een rekening of potje nog niet voor een doel opzij staat; min als er meer opzij staat dan erop. */
export function freeBalance(account, accounts, goals, of) {
  return goals.reduce((n, g) => n - (g.account_id === account.id ? g.saved_cents : 0), accountBalance(account, accounts, of));
}

/** CSV voor Excel in het Nederlands: puntkomma's, komma als decimaalteken. */
export function toCsv(transactions, categoryName, memberName) {
  const cell = v => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // voorkomt dat Excel tekst als formule uitvoert
    return /[";\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  const rows = [['Datum', 'Soort', 'Bedrag', 'Categorie', 'Omschrijving', 'Van']];
  for (const x of transactions) {
    rows.push([x.date, x.kind, amountInput(x.amount_cents), categoryName(x.category_id), x.description, memberName(x.paid_by)]);
  }
  return '\ufeff' + rows.map(r => r.map(cell).join(';')).join('\r\n') + '\r\n';
}
