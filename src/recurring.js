// Vaste posten herkennen in de boekingen. Zonder browser of database; getest in tests/recurring.test.js.
import { payee, occurrence, occurrencesBetween, looksLike, sameExpected } from './lib.js';

const days = (a, b) => (Date.parse(b) - Date.parse(a)) / 864e5;
// Hoe ver een betaling van de verwachte dag mag liggen, bijvoorbeeld door een weekend.
const PERIODS = [
  { every: 1, unit: 'week', slack: 1, least: 4 },
  { every: 1, unit: 'month', slack: 5, least: 2 },
  { every: 4, unit: 'week', slack: 1, least: 3 },
  { every: 3, unit: 'month', slack: 8, least: 2 },
  { every: 6, unit: 'month', slack: 10, least: 2 },
  { every: 12, unit: 'month', slack: 15, least: 2 },
];
const MONTHLY = PERIODS[1], FOUR_WEEKS = PERIODS[2];

// Hier is één betaling al genoeg voor een vermoeden, want dit betaal of krijg je bijna altijd elke maand.
const STEADY = new Set(['wonen', 'energie en water', 'verzekeringen', 'abonnementen', 'internet en telefoon', 'salaris', 'toeslagen']);
const STEADY_NAME = /(?<!\p{L})(zilveren kruis|vgz|cz|menzis|zorg en zekerheid|dsw|onvz|sportschool|basic fit|fitness\p{L}*|kinderopvang|kinderdagverblijf|bso)(?!\p{L})/u;
// Winkelen is geen vaste post, ook niet als het toevallig twee keer hetzelfde kost.
const LOOSE = new Set(['boodschappen', 'eten en drinken', 'auto en brandstof', 'kleding', 'kapper en verzorging', 'huis en tuin',
  'online winkelen', 'cadeaus', 'contant geld', 'uit en vrije tijd', 'vakantie', 'verkoop', 'teruggaven']);

const next = (date, p, i = 1) => occurrence({ ...p, start_date: date }, i);

/** Hoe vaak een reeks betalingen terugkomt; null als er geen vast ritme in zit. */
function rhythm(list) {
  const p = PERIODS.find(x => list.length >= x.least
    && list.every((t, i) => !i || Math.abs(days(next(list[i - 1].date, x), t.date)) <= x.slack));
  // Elke 4 weken lijkt op elke maand, maar schuift steeds verder op.
  if (p === MONTHLY && list.length >= FOUR_WEEKS.least && list.every((t, i) => !i || Math.abs(days(list[i - 1].date, t.date) - 28) <= 1)
    && Math.abs(days(next(list[0].date, MONTHLY, list.length - 1), list.at(-1).date)) >= 4) return FOUR_WEEKS;
  return p ?? null;
}

/** Verdeelt boekingen op datumvolgorde over reeksen; `fits` zegt hoe goed een boeking past (0 is best, null is niet). */
function chains(list, gap, fits) {
  const out = [];
  for (const t of list) {
    const best = out.filter(c => days(c.at(-1).date, t.date) >= gap)
      .map(c => [fits(c.at(-1), t), c]).filter(([n]) => n !== null).sort((a, b) => a[0] - b[0])[0];
    if (best) best[1].push(t); else out.push([t]);
  }
  return out;
}

/** De gebruikelijke dag van de maand, zo dicht mogelijk bij de laatste keer; één verschoven betaling telt zo niet. */
function startDate(list, p) {
  const last = list.at(-1).date;
  if (p.unit === 'week') return last;
  const count = new Map();
  for (const t of list) count.set(t.date.slice(8), (count.get(t.date.slice(8)) || 0) + 1);
  const most = Math.max(...count.values());
  if (count.get(last.slice(8)) === most) return last;
  const day = [...count].findLast(([, n]) => n === most)[0];
  // Tel vanaf een maand met 31 dagen, dan blijft elke dag bestaan.
  const around = `${Number(last.slice(0, 4)) - 1}-12-${day}`;
  return Array.from({ length: 14 }, (_, i) => next(around, MONTHLY, i))
    .sort((a, b) => Math.abs(days(a, last)) - Math.abs(days(b, last)))[0];
}

/**
 * Zoekt vaste posten die nog niet zijn vastgelegd. `ignored` zijn id's van boekingen die je eerder hebt afgewezen.
 * `sure` is false als er nog maar één betaling is gezien en het dus een vermoeden is.
 */
export function findRecurring(transactions, recurring, categories, ignored = new Set()) {
  // Geïmporteerde boekingen zeggen over welke periode we alles weten; zonder import tellen alle boekingen.
  const imported = transactions.filter(t => t.import_key);
  const seen = (imported.length ? imported : transactions).map(t => t.date).sort();
  if (!seen.length) return [];
  const [first, until] = [seen[0], seen.at(-1)];
  const nameOf = new Map(categories.map(c => [c.id, c.name.toLowerCase()]));
  const archived = new Set(categories.filter(c => c.archived).map(c => c.id));

  const groups = new Map();
  for (const t of [...transactions].sort((a, b) => a.date.localeCompare(b.date))) {
    if (t.recurring_id || !payee(t.description) || recurring.some(r => looksLike(r, t))) continue;
    const id = `${t.kind}|${payee(t.description)}`;
    groups.set(id, [...(groups.get(id) || []), t]);
  }

  const found = [];
  for (const [id, group] of groups) {
    const category = nameOf.get(group.at(-1).category_id);
    const steady = STEADY.has(category) || STEADY_NAME.test(id);
    const loose = !steady && LOOSE.has(category);
    let rest = group;
    const add = (list, p, sure) => {
      const last = list.at(-1);
      rest = rest.filter(t => !list.includes(t));
      // De volgende keer had er al moeten zijn: dan is het gestopt.
      if (days(next(last.date, p), until) > p.slack + 5) return;
      if (list.some(t => ignored.has(t.id)) || archived.has(last.category_id)) return;
      const start_date = startDate(list, p);
      found.push({
        sure, transactions: list, varies: list.some(t => t.amount_cents !== last.amount_cents),
        values: {
          kind: last.kind, amount_cents: last.amount_cents, category_id: last.category_id, description: last.description,
          paid_by: last.paid_by ?? null, every: p.every, unit: p.unit, start_date,
          // De laatste keer staat er al, dus pas daarna gaat de app zelf boeken.
          booked_until: start_date > last.date ? start_date : last.date,
        },
      });
    };
    for (const list of chains(rest, 6, (a, b) => (a.amount_cents === b.amount_cents ? 0 : null))) {
      const p = rhythm(list);
      if (p && !(loose && (list.length < 3 || p.unit === 'week'))) add(list, p, true);
    }
    // Wat overblijft mag wat verschillen, zoals een salaris of een abonnement dat duurder werd.
    if (!loose) for (const list of chains(rest, 20, (a, b) => (looksLike(a, b) ? Math.abs(a.amount_cents - b.amount_cents) : null))) {
      const p = list.length >= (steady ? 2 : 3) && rhythm(list);
      if (p) add(list, p, true);
    }
    // Nog te kort bijgehouden om herhaling te zien.
    if (steady && rest.length <= 4) for (const t of rest) {
      const alone = rest.every(x => x === t || x.amount_cents !== t.amount_cents);
      if (alone && days(first, next(t.date, MONTHLY, -1)) <= 5) add([t], MONTHLY, false);
    }
  }
  return found.sort((a, b) => b.sure - a.sure || b.values.amount_cents - a.values.amount_cents);
}

/**
 * Wanneer een vaste post duurder of goedkoper werd, nieuwste eerst. Alleen bankregels tellen,
 * want wat de app zelf vooruit boekt heeft nog het oude bedrag.
 */
export function priceChanges(r, transactions, recurring) {
  // Een boeking zonder koppeling telt mee als er maar één vaste post bij kan horen.
  const mine = t => (t.recurring_id ? t.recurring_id === r.id
    : looksLike(r, t) && recurring.filter(x => looksLike(x, t)).length === 1);
  const list = transactions.filter(t => t.import_key && mine(t)).sort((a, b) => a.date.localeCompare(b.date));
  return list.flatMap((t, i) => (i && t.amount_cents !== list[i - 1].amount_cents
    ? [{ date: t.date, amount_cents: t.amount_cents, before: list[i - 1].amount_cents }] : [])).reverse();
}

/**
 * Nieuwe bedragen voor vaste posten na een import. `linked` zijn de bankregels met de boeking die er al stond.
 * Heb je het bedrag intussen zelf aangepast, dan blijft jouw bedrag staan. Wijkt het meer dan een kwart af, dan kan het
 * eenmalig zijn: dan telt het middelste van de laatste drie bedragen, of blijft het oude staan als die er nog niet zijn.
 */
export function newAmounts(linked, recurring, transactions = []) {
  const out = new Map(), done = new Map();
  for (const { row, transaction: t } of [...linked].sort((a, b) => a.row.date.localeCompare(b.row.date))) {
    const r = recurring.find(x => x.id === t.recurring_id);
    if (!r || t.import_key || t.amount_cents !== r.amount_cents) continue;
    const earlier = done.get(r.id) || [];
    done.set(r.id, [...earlier, row]);
    const now = out.get(r.id) ?? r.amount_cents;
    if (Math.abs(now - row.amount_cents) <= Math.max(now, row.amount_cents) / 4) { out.set(r.id, row.amount_cents); continue; }
    const same = x => x.kind === r.kind && payee(x.description) === payee(r.description);
    const only = recurring.filter(same).length === 1;
    const before = [...earlier, ...transactions.filter(x => x.import_key && x.id !== row.id && x.date < row.date
      && !earlier.includes(x) && (x.recurring_id ? x.recurring_id === r.id : only && same(x)))]
      .sort((a, b) => a.date.localeCompare(b.date)).slice(-2).map(x => x.amount_cents);
    if (before.length === 2) out.set(r.id, [...before, row.amount_cents].sort((a, b) => a - b)[1]);
  }
  return [...out].filter(([id, cents]) => recurring.find(r => r.id === id).amount_cents !== cents);
}

/**
 * Bankregels die al binnen zijn vóór de dag waarop de app zou boeken: [{ bank, r, date }]. Zonder koppeling
 * boekt de app die betaling op `date` nog een keer.
 */
export function paidEarly(added, recurring) {
  const taken = new Set(), out = [];
  for (const bank of added.filter(t => t.import_key && !t.recurring_id).sort((a, b) => a.date.localeCompare(b.date))) {
    const until = new Date(Date.parse(bank.date) + 5 * 864e5).toISOString().slice(0, 10);
    const best = recurring.filter(r => r.booked_until && !taken.has(r.id)).flatMap(r => {
      const from = r.booked_until > bank.date ? r.booked_until : bank.date;
      const date = occurrencesBetween(r, from, until)[0];
      return date && sameExpected({ ...r, recurring_id: r.id, import_key: null, date }, bank) ? [{ bank, r, date }] : [];
    }).sort((a, b) => Math.abs(a.r.amount_cents - bank.amount_cents) - Math.abs(b.r.amount_cents - bank.amount_cents))[0];
    if (best) { taken.add(best.r.id); out.push(best); }
  }
  return out;
}

/**
 * Controleert wat de app vooruit boekte tegen wat de bank gaf. `doubles`: de bankregel staat er ook los in, [{ booked, bank }].
 * `unseen`: er is al ruim over die datum heen geïmporteerd, maar de betaling kwam niet. `ignored` zijn id's die je hebt goedgekeurd.
 * In maanden uit `incomplete` ontbreekt nog een bankbestand, dus daar is niets als niet gezien te melden.
 */
export function checkBooked(transactions, ignored = new Set(), incomplete = new Set()) {
  const bankRows = transactions.filter(t => t.import_key);
  const until = bankRows.reduce((d, t) => (t.date > d ? t.date : d), '');
  const open = new Set(bankRows.filter(t => !t.recurring_id));
  const doubles = [], unseen = [];
  for (const booked of transactions.filter(t => t.recurring_id && !t.import_key && !ignored.has(t.id)).sort((a, b) => a.date.localeCompare(b.date))) {
    const off = t => Math.abs(t.amount_cents - booked.amount_cents);
    const bank = [...open].filter(t => sameExpected(booked, t)).sort((a, b) => off(a) - off(b))[0];
    if (bank) { open.delete(bank); doubles.push({ booked, bank }); }
    // In zo'n maand kan de betaling in het bestand staan dat nog ontbreekt.
    else if (incomplete.has(booked.date.slice(0, 7))) continue;
    // Gaf hetzelfde bedrijf rond die dag een heel ander bedrag, zoals een jaarafrekening, dan hoeven we niet te wachten.
    else if (days(booked.date, until) > 10 || (booked.date <= until && bankRows.some(t => !t.recurring_id && t.kind === booked.kind
      && payee(t.description) === payee(booked.description) && Math.abs(days(t.date, booked.date)) <= 5))) unseen.push(booked);
  }
  return { doubles, unseen };
}
