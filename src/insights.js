// Overzichten uit de boekingen: opvallende uitgaven, per winkel, per jaar en of het maandelijks past.
// Zonder browser of database; getest in tests/insights.test.js.
import { payee, monthOf, shiftMonth, totals, occurrencesBetween, onlyComplete } from './lib.js';

/** Hooguit zes volle maanden met boekingen vóór `month`; een eerste maand die halverwege begint telt niet mee als er meer zijn, net als maanden in `incomplete`. */
export function monthsBefore(month, transactions, incomplete = new Set()) {
  const used = new Set(transactions.map(t => monthOf(t.date)));
  const basis = Array.from({ length: 6 }, (_, i) => shiftMonth(month, i - 6)).filter(m => used.has(m));
  const first = transactions.reduce((d, t) => (t.date < d ? t.date : d), '9999');
  return onlyComplete(basis.length > 1 && basis[0] === monthOf(first) && Number(first.slice(8)) > 7 ? basis.slice(1) : basis, incomplete);
}

/** Categorieën waar in `month` duidelijk meer aan uitging dan normaal; null als er nog geen twee maanden zijn om mee te vergelijken. */
export function unusual(transactions, month, incomplete) {
  const basis = monthsBefore(month, transactions, incomplete);
  if (basis.length < 2) return null;
  const now = new Map(), past = new Map();
  for (const t of transactions) {
    if (t.kind !== 'uitgave') continue;
    const m = monthOf(t.date), to = m === month ? now : basis.includes(m) ? past : null;
    to?.set(t.category_id, (to.get(t.category_id) || 0) + t.amount_cents);
  }
  return [...now].map(([category_id, amount]) => ({ category_id, amount, usual: Math.round((past.get(category_id) || 0) / basis.length) }))
    .filter(x => x.amount - x.usual >= 3000 && x.amount >= x.usual * 1.3)
    .sort((a, b) => (b.amount - b.usual) - (a.amount - a.usual)).slice(0, 3);
}

// Ketens staan bij de bank met plaats of filiaal erachter; hier horen ze bij elkaar.
const CHAINS = ['Albert Heijn', 'Jumbo', 'PLUS', 'Aldi', 'Lidl', 'Dirk', 'Coop', 'Spar', 'Picnic', 'HEMA', 'Action', 'Kruidvat', 'Etos', 'Trekpleister',
  'Blokker', 'Gamma', 'Karwei', 'Praxis', 'Hornbach', 'Hubo', 'Intratuin', 'Welkoop', 'IKEA', 'Primark', 'Zeeman', 'Wibra', 'C&A', 'H&M', 'Decathlon', 'Intertoys',
  'MediaMarkt', 'Coolblue', 'bol.com', 'Zalando', 'Klarna', 'Riverty', 'Shell', 'Esso', 'Tango', 'Tinq', 'Texaco', 'TotalEnergies', 'Q-Park', 'NS',
  'McDonald\'s', 'Burger King', 'KFC', 'Landal', 'Center Parcs', 'Netflix', 'Spotify', 'Odido', 'KPN', 'Ziggo', 'Vodafone', 'VGZ', 'CZ', 'Zilveren Kruis', 'Menzis', 'ANWB']
  .map(name => ({ name, key: payee(name) }));

/** De winkel of het bedrijf achter een omschrijving: { key, name }. */
export function shop(description) {
  // "BCK*Winkel" en "Winkel via Stichting Mollie Payments" zijn gewoon die winkel.
  const text = String(description ?? '').replace(/^[\p{L}\d ]{2,7}\*\s*/u, '').replace(/\s+via\s.+$/i, '').trim();
  const key = payee(text);
  const chain = CHAINS.find(c => `${key} `.startsWith(`${c.key} `));
  return chain ?? { key, name: text };
}

/** Uitgaven per winkel, hoogste eerst; elke winkel heeft de eigen boekingen in `list`. */
export function byShop(transactions) {
  const m = new Map();
  for (const t of transactions) {
    if (t.kind !== 'uitgave') continue;
    const { key, name } = shop(t.description);
    if (!key) continue;
    if (!m.has(key)) m.set(key, { key, name, amount: 0, list: [] });
    const s = m.get(key);
    s.amount += t.amount_cents;
    s.list.push(t);
  }
  return [...m.values()].sort((a, b) => b.amount - a.amount);
}

/**
 * Eén jaar per soort en categorie. `before` is vorig jaar over dezelfde maanden, of null als niet al die maanden er zijn;
 * anders lijkt het verschil groter dan het is.
 */
export function yearOverview(transactions, year) {
  const list = transactions.filter(t => t.date.startsWith(`${year}-`));
  const months = [...new Set(list.map(t => monthOf(t.date)))].sort();
  const earlier = months.map(m => shiftMonth(m, -12));
  const old = transactions.filter(t => earlier.includes(monthOf(t.date)));
  const comparable = months.length > 0 && new Set(old.map(t => monthOf(t.date))).size === months.length;
  const sum = (from, kind) => from.reduce((m, t) => (t.kind === kind ? m.set(t.category_id, (m.get(t.category_id) || 0) + t.amount_cents) : m), new Map());
  const rows = kind => {
    const now = sum(list, kind), then = comparable ? sum(old, kind) : new Map();
    return [...new Set([...now.keys(), ...then.keys()])]
      .map(category_id => ({ kind, category_id, amount: now.get(category_id) || 0, before: comparable ? then.get(category_id) || 0 : null }))
      .sort((a, b) => b.amount - a.amount);
  };
  return { list, months, ...totals(list), before: comparable ? totals(old) : null, uitgaven: rows('uitgave'), inkomsten: rows('inkomst') };
}

/**
 * Gemiddeld per maand: wat er binnenkomt, uitgaat en naar spaarrekeningen en potjes gaat (min wat eruit terugkomt).
 * `left` is wat er dan op de betaalrekeningen bij komt; onder nul zet je meer weg dan er is. Ook eenmalige bedragen
 * tellen mee, want de uitgave die erbij hoort doet dat ook.
 */
export function monthlyFit(transactions, transfers, accounts, today, incomplete) {
  const basis = monthsBefore(monthOf(today), transactions, incomplete);
  if (!basis.length) return null;
  const paying = new Set(accounts.filter(a => a.kind === 'betaal').map(a => a.id));
  const saving = new Set(accounts.filter(a => a.kind === 'spaar' || a.kind === 'potje').map(a => a.id));
  const mean = n => Math.round(n / basis.length);
  const t = totals(transactions.filter(x => basis.includes(monthOf(x.date))));
  const moved = (from, to) => mean(transfers.reduce((n, x) => (basis.includes(monthOf(x.date)) && from.has(x.from_id) && to.has(x.to_id) ? n + x.amount_cents : n), 0));
  const inkomst = mean(t.inkomst), uitgave = mean(t.uitgave), aside = moved(paying, saving), back = moved(saving, paying);
  return { basis, inkomst, uitgave, aside, back, left: inkomst - uitgave - aside + back };
}

/**
 * Wat er nu op de betaalrekeningen samen staat: de ingevulde saldo's (`filled`) plus wat er na die dag bij kwam en af ging (`moved`).
 * Boekingen weten niet van welke rekening ze komen. Is niet elk saldo op dezelfde dag ingevuld (`mixed`), dan tellen ze
 * vanaf de laatste dag en is het een schatting. `unsure` is wat er op de dag van invullen zelf geboekt is: dat kan al in het
 * saldo zitten en telt daarom niet mee. Null zonder betaalrekening.
 */
export function payingBalance(transactions, transfers, accounts, today) {
  const paying = accounts.filter(a => a.kind === 'betaal');
  if (!paying.length) return null;
  const days = paying.map(a => a.balance_date).sort();
  const since = days.at(-1);
  // Per rekening, zodat een overboeking tussen twee betaalrekeningen tegen elkaar wegvalt.
  const sum = (booked, moved) => totals(transactions.filter(t => booked(t.date))).over
    + paying.reduce((n, a) => transfers.reduce((m, t) => (!moved(t.date, a) ? m
      : m + (t.to_id === a.id ? t.amount_cents : 0) - (t.from_id === a.id ? t.amount_cents : 0)), n), 0);
  const filled = paying.reduce((n, a) => n + a.balance_cents, 0);
  const moved = sum(d => d > since && d <= today, (d, a) => d > a.balance_date && d <= today);
  return { balance: filled + moved, filled, moved, since, unsure: sum(d => d === since, (d, a) => d === a.balance_date), mixed: days[0] !== since };
}

/**
 * Vaste overboekingen van de betaalrekeningen naar potjes en sparen: [{ from_id, to_id, amount_cents, date }]; `date` is de volgende keer.
 * Vast is hetzelfde bedrag naar dezelfde plek, twee maanden achter elkaar. De dag mag verschillen, want sommige gaan met de hand.
 * Was er vorige maand geen, dan is hij gestopt.
 */
export function fixedMoves(transfers, accounts, today) {
  const account = new Map(accounts.map(a => [a.id, a]));
  const days = (a, b) => (Date.parse(b) - Date.parse(a)) / 864e5;
  const nextDate = date => occurrencesBetween({ start_date: date, every: 1, unit: 'month' }, date, '9999')[0];
  const known = transfers.filter(t => t.date <= today).sort((a, b) => a.date.localeCompare(b.date));
  const groups = new Map();
  for (const t of known) {
    if (t.one_off || account.get(t.from_id)?.kind !== 'betaal' || !['spaar', 'potje'].includes(account.get(t.to_id)?.kind)) continue;
    const key = `${t.from_id}|${t.to_id}|${t.amount_cents}`;
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  return [...groups.values()].flatMap(list => {
    const last = list.at(-1), date = nextDate(last.date);
    if (!list.some(t => t !== last && (monthOf(t.date) === shiftMonth(monthOf(last.date), -1) || Math.abs(days(nextDate(t.date), last.date)) <= 4))) return [];
    if (monthOf(date) < monthOf(today)) return [];
    return [{ from_id: last.from_id, to_id: last.to_id, amount_cents: last.amount_cents, date }];
  }).sort((a, b) => a.date.localeCompare(b.date) || b.amount_cents - a.amount_cents);
}

/** Welke daarvan deze maand nog komen. Valt de dag vóór het ingevulde saldo, dan zit hij daar al in. */
export function comingMoves(transfers, accounts, today) {
  const filled = new Map(accounts.map(a => [a.id, a.balance_date]));
  return fixedMoves(transfers, accounts, today).filter(m => monthOf(m.date) === monthOf(today) && m.date > filled.get(m.from_id));
}

/**
 * De dag waarop er het minst op de betaalrekeningen staat voordat er weer geld binnenkomt: { date, balance, next }.
 * `events` is wat er nog komt, [{ date, cents }] met uitgaven onder nul. Null als er geen inkomen of geen uitgave vóór dat inkomen meer komt.
 */
export function lowPoint(balance, events) {
  const next = events.filter(e => e.cents > 0).map(e => e.date).sort()[0];
  const before = events.filter(e => e.cents < 0 && e.date < next);
  if (!next || !before.length) return null;
  return { date: before.map(e => e.date).sort().at(-1), balance: balance + before.reduce((n, e) => n + e.cents, 0), next };
}

/**
 * Wanneer er genoeg in het potje zit voor een doel. Doelen uit hetzelfde potje komen op volgorde aan de beurt.
 * `item` komt uit potForecast(). Geeft 'gehaald', 'genoeg', een maand, of null als het er zo niet van komt.
 */
export function goalDate(goal, goals, item) {
  if (goal.saved_cents >= goal.target_cents) return 'gehaald';
  const all = goals.filter(g => g.account_id === goal.account_id);
  const until = all.slice(0, all.indexOf(goal) + 1);
  const need = all.reduce((n, g) => n + g.saved_cents, 0) + until.reduce((n, g) => n + Math.max(0, g.target_cents - g.saved_cents), 0);
  if (item.balance >= need) return 'genoeg';
  return item.months.find(m => m.balance >= need)?.month ?? null;
}

export const perYear = r => Math.round(r.amount_cents * (r.unit === 'week' ? 52 : 12) / r.every);

/**
 * Vaste lasten die niet elke maand komen, met wat je er per maand voor opzij zet. `ready` is wat er nu al zou
 * moeten staan om op tijd genoeg te hebben: het deel van de periode dat voorbij is.
 */
export function spreadCosts(recurring, today) {
  const rows = recurring.filter(r => r.kind === 'uitgave' && r.unit === 'month' && r.every > 1).flatMap(r => {
    const next = occurrencesBetween(r, today, '9999')[0];
    if (!next) return []; // gestopt
    const left = (Date.parse(next) - Date.parse(today)) / 864e5 / (r.every * 365.25 / 12);
    return [{ r, next, month: Math.round(r.amount_cents / r.every), ready: Math.round(r.amount_cents * Math.min(1, Math.max(0, 1 - left))) }];
  }).sort((a, b) => a.next.localeCompare(b.next));
  const sum = key => rows.reduce((n, x) => n + x[key], 0);
  return { rows, month: sum('month'), ready: sum('ready') };
}
