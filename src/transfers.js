// Geld tussen eigen rekeningen en potjes. Zonder browser of database; getest in tests/transfers.test.js.
import { payee } from './import.js';

const days = (a, b) => (Date.parse(b) - Date.parse(a)) / 864e5;
const near = (a, b) => Math.abs(days(a, b)) <= 3;
const isPdf = key => key.startsWith('pdf:');

/** Potje waarvan de naam in de tekst staat; de langste naam wint. */
function potInText(text, pots) {
  const line = ` ${payee(text)} `;
  return pots.filter(p => line.includes(` ${payee(p.name)} `)).sort((a, b) => b.name.length - a.name.length)[0]?.id;
}

/**
 * Haalt uit bankregels de overboekingen tussen eigen rekeningen; `rest` zijn de regels die gewoon geboekt worden.
 * Staat dezelfde overboeking in het bestand van beide rekeningen, dan wordt het er één.
 * `links` zijn al vastgelegde overboekingen waar de andere kant nu bij gevonden is.
 */
export function prepareTransfers(rows, accounts, transfers, transactions) {
  const byIban = new Map(accounts.filter(a => a.iban).map(a => [a.iban, a]));
  const top = id => accounts.find(a => a.id === id)?.parent_id ?? id;
  const booked = new Set(transactions.map(t => t.import_key).filter(Boolean));
  const keys = new Set(transfers.flatMap(t => [t.key_out, t.key_in]).filter(Boolean));
  const open = new Set(transfers);
  const rest = [], links = [], items = [];
  let known = 0;

  for (const r of [...rows].sort((a, b) => a.date.localeCompare(b.date))) {
    const here = byIban.get(r.account), there = byIban.get(r.other);
    if (!here || !there || here === there || booked.has(r.import_key)) { rest.push(r); continue; }
    if (keys.has(r.import_key)) { known++; continue; }
    const out = r.kind === 'uitgave';
    const key = out ? 'key_out' : 'key_in';
    const from = out ? here : there, to = out ? there : here;
    const same = t => t.amount_cents === r.amount_cents && near(t.date, r.date) && top(t.from_id) === from.id && top(t.to_id) === to.id;
    // Al vastgelegd uit de andere bestandssoort (PDF of CSV) van dezelfde rekening.
    const twin = [...open].find(t => same(t) && t[key] && t.date === r.date && isPdf(t[key]) !== isPdf(r.import_key));
    if (twin) { open.delete(twin); known++; continue; }
    const old = [...open].find(t => same(t) && !t[key]);
    if (old) { open.delete(old); links.push({ id: old.id, key, value: r.import_key }); continue; }
    const text = r.text || r.description;
    const pair = items.find(t => same(t) && !t[key]);
    if (pair) { pair[key] = r.import_key; pair.search += ` ${r.description} ${text}`; continue; }
    items.push({ from_id: from.id, to_id: to.id, date: r.date, amount_cents: r.amount_cents, description: text.slice(0, 200), key_out: null, key_in: null, [key]: r.import_key, search: `${r.description} ${text}` });
  }

  const groups = new Map();
  for (const { search, ...t } of items) {
    const potsOf = id => accounts.filter(a => a.parent_id === id);
    const side = potsOf(t.to_id).length ? 'to_id' : potsOf(t.from_id).length ? 'from_id' : '';
    const pots = side ? potsOf(t[side]) : [];
    let pot_id = '';
    if (side) {
      // Dezelfde omschrijving ging eerder steeds naar hetzelfde potje.
      const before = new Set(transfers.filter(o => payee(o.description) === payee(t.description)
        && top(o.from_id) === t.from_id && top(o.to_id) === t.to_id).map(o => o[side]));
      pot_id = potInText(search, pots) ?? (before.size === 1 && pots.some(p => before.has(p.id)) ? [...before][0] : '');
    }
    // Zonder bekend potje staat elke overboeking apart, want ze kunnen naar verschillende potjes gaan.
    const id = [t.from_id, t.to_id, payee(t.description), pot_id || (side && groups.size)].join('|');
    if (!groups.has(id)) groups.set(id, { from_id: t.from_id, to_id: t.to_id, side, pots, pot_id, items: [] });
    groups.get(id).items.push(t);
  }
  return { rest, known, links, groups: [...groups.values()].sort((a, b) => (a.side && !a.pot_id ? 0 : 1) - (b.side && !b.pot_id ? 0 : 1)) };
}

/** Overboekingen van en naar een rekening (met zijn potjes) of een potje, nieuwste eerst; zonder id allemaal. */
export function historyOf(id, accounts, transfers) {
  const ids = new Set([id, ...accounts.filter(a => a.parent_id === id).map(a => a.id)]);
  return transfers.filter(t => !id || ids.has(t.from_id) || ids.has(t.to_id))
    .sort((a, b) => b.date.localeCompare(a.date) || b.created_at.localeCompare(a.created_at));
}

/** De betaling die waarschijnlijk uit een potje kwam: zelfde bedrag, binnen een week erna, en er is er maar één. */
export function paidAfter(transfer, transactions) {
  const found = transactions.filter(t => t.kind === 'uitgave' && t.amount_cents === transfer.amount_cents
    && days(transfer.date, t.date) >= 0 && days(transfer.date, t.date) <= 7);
  return found.length === 1 ? found[0] : null;
}
