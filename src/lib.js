// Rekenen en opmaken, zonder browser of database. Getest in tests/lib.test.js.

/** "1.234,56", "12,5", "12.50" of "€ 8" → centen; null als het geen geldig bedrag is. */
export function parseAmount(text) {
  let s = String(text ?? '').replace(/[€\s]/g, '');
  if (s.includes(',')) s = s.replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replaceAll('.', '');
  if (!/^\d+(\.\d{0,2})?$/.test(s)) return null;
  const cents = Math.round(Number(s) * 100);
  return cents > 0 && cents < 1e9 ? cents : null;
}

const euro = new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR' });
const euroRound = new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
export const formatAmount = cents => euro.format(cents / 100);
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
