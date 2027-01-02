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

/** Het potje dat de bank zelf noemt: achter het laatste "van:" of "naar:"; wat ervoor staat is je eigen omschrijving. */
function bankPot(text, pots) {
  const named = String(text ?? '').split(/(?<!\p{L})(?:van|naar):/iu);
  const end = named.length > 1 ? `${payee(named.at(-1))} ` : '';
  return pots.filter(p => end.startsWith(`${payee(p.name)} `)).sort((a, b) => b.name.length - a.name.length)[0]?.id;
}

const MONTH = /(?<!\p{L})(jan(uari)?|feb(ruari)?|maart|mrt|apr(il)?|mei|juni?|juli?|aug(ustus)?|sept?(ember)?|okt(ober)?|nov(ember)?|dec(ember)?)(?!\p{L})/gu;
/** Omschrijving zonder cijfers en maandnamen, zodat "kapper december" en "kapper januari 2027" hetzelfde zijn. */
const label = text => (/\p{L}/u.test(text) ? payee(text).replace(MONTH, ' ').replace(/\s+/g, ' ').trim() : '');

/**
 * Het potje dat je eerder bij zo'n overboeking koos; `before` zijn alleen overboekingen met een potje.
 * De laatste maand telt, zodat een verbeterde keuze wint. Zijn er dan nog meer potjes mogelijk, dan is het gissen.
 */
function learnedPot(t, before, side) {
  const name = label(t.description);
  const same = before.filter(o => label(o.description) === name);
  const day = d => +d.slice(8);
  const gap = o => { const n = Math.abs(day(o.date) - day(t.date)); return Math.min(n, 31 - n); };
  const latest = list => {
    const month = list.map(o => o.date.slice(0, 7)).sort().at(-1);
    const found = new Set(list.filter(o => o.date.slice(0, 7) === month).map(o => o[side]));
    return found.size === 1 ? [...found][0] : '';
  };
  const amount = same.filter(o => o.amount_cents === t.amount_cents);
  // Zonder omschrijving zegt alleen hetzelfde bedrag rond dezelfde dag van de maand genoeg.
  if (!name) return latest(amount.filter(o => gap(o) <= 4));
  return latest(amount) || latest(amount.filter(o => gap(o) <= 4)) || (amount.length ? '' : latest(same));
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
  const pots = accounts.filter(a => a.parent_id);
  const rest = [], links = [], items = [];
  let known = 0;
  // Een paar overboekingen met hetzelfde bedrag op één dag: kies die met hetzelfde potje.
  const best = (list, pot, strict) => {
    const named = t => bankPot(t.search ?? t.description, pots);
    const fit = t => (!pot ? 0 : named(t) === pot ? 3 : named(t) ? 0 : t.from_id === pot || t.to_id === pot ? 2 : 1);
    return list.filter(t => !strict || !pot || fit(t)).sort((a, b) => fit(b) - fit(a))[0];
  };

  for (const r of [...rows].sort((a, b) => a.date.localeCompare(b.date))) {
    const here = byIban.get(r.account), there = byIban.get(r.other);
    if (!here || !there || here === there || booked.has(r.import_key)) { rest.push(r); continue; }
    if (keys.has(r.import_key)) { known++; continue; }
    const out = r.kind === 'uitgave';
    const key = out ? 'key_out' : 'key_in';
    const from = out ? here : there, to = out ? there : here;
    const same = t => t.amount_cents === r.amount_cents && near(t.date, r.date) && top(t.from_id) === from.id && top(t.to_id) === to.id;
    const text = r.text || r.description;
    const pot = bankPot(`${r.description} ${text}`, pots.filter(p => p.parent_id === from.id || p.parent_id === to.id));
    // Al vastgelegd uit de andere bestandssoort (PDF of CSV) van dezelfde rekening.
    const twin = best([...open].filter(t => same(t) && t[key] && t.date === r.date && isPdf(t[key]) !== isPdf(r.import_key)), pot);
    if (twin) { open.delete(twin); known++; continue; }
    const old = best([...open].filter(t => same(t) && !t[key]), pot, true);
    if (old) { open.delete(old); links.push({ id: old.id, key, value: r.import_key }); continue; }
    const pair = best(items.filter(t => same(t) && !t[key]), pot, true);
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
      pot_id = bankPot(search, pots) || learnedPot(t, transfers.filter(o => top(o.from_id) === t.from_id && top(o.to_id) === t.to_id && pots.some(p => p.id === o[side])), side)
        || potInText(search, pots) || '';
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

/** Overboekingen van de dag waarop het saldo is ingevuld; of die er toen al in zaten, weet alleen de gebruiker (same_day). */
export const sameDayMoves = (a, transfers) => transfers.filter(t => t.date === a.balance_date && (t.from_id === a.id || t.to_id === a.id));

/** Overboekingen die nog niet in het ingevulde saldo zaten, tot en met `until`. */
export const movesSince = (a, transfers, until) => transfers.filter(t => (t.from_id === a.id || t.to_id === a.id)
  && (t.date === a.balance_date ? a.same_day?.[t.id] === true : t.date > a.balance_date && t.date <= until));

/**
 * Het saldo van nu: het ingevulde saldo plus en min de overboekingen erna.
 * Alleen voor spaarrekeningen en potjes; op een betaalrekening gebeurt meer dan overboeken.
 */
export function currentBalance(a, transfers, today) {
  if (a.kind !== 'spaar' && a.kind !== 'potje') return a.balance_cents;
  return movesSince(a, transfers, today).reduce((n, t) => n + (t.to_id === a.id ? t.amount_cents : -t.amount_cents), a.balance_cents);
}

/** Wat er opgeslagen wordt bij een nieuw saldo; overboekingen van vandaag die al in de app staan, horen daar dan bij. */
export const newBalance = (a, cents, transfers, today) => ({
  balance_cents: cents, balance_date: today,
  same_day: Object.fromEntries(sameDayMoves({ id: a?.id, balance_date: today }, transfers).map(t => [t.id, false])),
});

/** De betaling die waarschijnlijk uit een potje kwam: zelfde bedrag, binnen een week erna, en er is er maar één. */
export function paidAfter(transfer, transactions) {
  const found = transactions.filter(t => t.kind === 'uitgave' && t.amount_cents === transfer.amount_cents
    && days(transfer.date, t.date) >= 0 && days(transfer.date, t.date) <= 7);
  return found.length === 1 ? found[0] : null;
}
