// Verloop van spaarrekeningen en potjes. Zonder browser of database; getest in tests/pots.test.js.
import { monthOf, shiftMonth } from './lib.js';

const dayOf = iso => Number(iso.slice(8));
const daysIn = month => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
/** Welk deel van de maand er na deze dag nog komt. */
const restOf = (month, after) => (month > monthOf(after) ? 1 : 1 - dayOf(after) / daysIn(month));

/** "1,6", "1.60%" of leeg → percentage; null als het geen rente tussen 0 en 20 is. */
export function parseRate(text) {
  const s = String(text ?? '').replace(/[%\s]/g, '').replace(',', '.');
  return /^\d{1,2}(\.\d{1,3})?$/.test(s) && Number(s) <= 20 ? Number(s) : null;
}

/** Rente over een heel jaar in centen; elke schijf ({ from_cents, percent }) telt alleen voor het geld dat erin valt. */
export function yearInterest(balance, tiers) {
  const list = [...(tiers ?? [])].sort((a, b) => a.from_cents - b.from_cents);
  return list.reduce((n, t, i) => {
    const part = Math.min(balance, list[i + 1]?.from_cents ?? Infinity) - t.from_cents;
    return n + Math.max(0, part) * t.percent / 100;
  }, 0);
}

/** Het potje waar de bank de rente op zet: bij Rabobank is dat het vrije spaargeld. */
export function interestPot(pots) {
  return pots.find(p => /^vrij/i.test(p.name)) ?? [...pots].sort((a, b) => a.created_at.localeCompare(b.created_at))[0];
}

/** De afgelopen maanden (hooguit zes) met overboekingen; een maand die halverwege begint telt alleen mee als er niets anders is. */
function basisMonths(transfers, now) {
  const used = new Set(transfers.map(t => monthOf(t.date)));
  const basis = Array.from({ length: 6 }, (_, i) => shiftMonth(now, i - 6)).filter(m => used.has(m));
  const first = transfers.reduce((d, t) => (t.date < d ? t.date : d), '9999');
  return basis.length > 1 && basis[0] === monthOf(first) && dayOf(first) > 7 ? basis.slice(1) : basis;
}

/**
 * Verwacht verloop per spaarrekening en potje, voor deze maand en de maanden erna.
 * Elke maand komt erbij wat je zelf invulde (monthly_cents), of anders het gemiddelde van wat erin en eruit ging.
 * Wat als eenmalig is aangevinkt, telt niet mee in dat gemiddelde.
 * Rente groeit elke dag aan en komt in januari op de rekening.
 * Een potje stopt bij nul. Wat er dan nog tekort komt, gaat wel van het totaal van de rekening af: dat geld komt ergens anders vandaan.
 * `known` is het saldo zonder schatting, `balance` is bijgewerkt tot vandaag met wat er gemiddeld bij komt.
 */
export function potForecast(accounts, transfers, today, count) {
  const now = monthOf(today);
  const basis = basisMonths(transfers, now);
  const months = Array.from({ length: count }, (_, i) => shiftMonth(now, i));
  const known = transfers.reduce((d, t) => (t.date > d && t.date <= today ? t.date : d), '');
  const items = new Map();

  for (const account of accounts.filter(a => a.kind === 'spaar')) {
    const pots = accounts.filter(a => a.parent_id === account.id);
    const parts = pots.length ? pots : [account];
    const receiver = pots.length ? interestPot(pots) : account;
    const list = parts.map(a => {
      const sum = (side, f) => transfers.reduce((n, t) => (t[side] === a.id && f(t) ? n + t.amount_cents : n), 0);
      const mean = side => (basis.length ? Math.round(sum(side, t => !t.one_off && basis.includes(monthOf(t.date))) / basis.length) : 0);
      const [into, out] = [mean('to_id'), mean('from_id')];
      const net = a.monthly_cents ?? into - out;
      // Na de dag van het saldo tellen eerst de bekende overboekingen, en vanaf de laatste daarvan het gemiddelde.
      const since = a.balance_date;
      const until = known > since ? known : since;
      const after = t => t.date > since && t.date <= until;
      let balance = a.balance_cents + sum('to_id', after) - sum('from_id', after);
      const exact = balance;
      for (let m = monthOf(until); m <= now; m = shiftMonth(m, 1)) {
        balance = step(balance, net * (restOf(m, until) - (m === now ? restOf(m, today) : 0)));
      }
      return { a, into, out, net, known: exact, balance, short: 0, shorts: [], months: [] };
    });
    const total = () => Math.max(0, list.reduce((n, p) => n + p.balance - p.short, 0));
    const target = list.find(p => p.a === receiver);
    // Het saldo van eerder dit jaar kennen we niet, dus de rente tot nu toe is gerekend over het saldo van nu.
    const year = yearInterest(total(), account.interest);
    if (receiver.balance_date.slice(0, 4) < today.slice(0, 4)) { target.balance += Math.round(year); target.known += Math.round(year); }
    let accrued = year * (Number(now.slice(5)) - restOf(now, today)) / 12;
    const accruedNow = Math.round(accrued);
    for (const p of list) p.start = p.balance;

    months.forEach((month, i) => {
      const credit = i && month.endsWith('-01') ? Math.round(accrued) : 0;
      if (credit) accrued -= credit;
      const part = i ? 1 : restOf(month, today);
      const before = total() + credit;
      for (const p of list) {
        const interest = p === target ? credit : 0;
        const start = p.balance + interest;
        p.balance = step(start, p.net * part);
        p.short += Math.min(start, p.balance) < 0 ? 0 : p.balance - (start + Math.round(p.net * part));
        p.months.push({ month, flow: p.balance - start, interest, balance: p.balance });
        p.shorts.push(p.short);
      }
      accrued += yearInterest((before + total()) / 2, account.interest) / 12 * part;
    });

    const rated = !!account.interest?.length;
    for (const p of list) items.set(p.a.id, { ...p, balance: p.start, rated, accrued: p === target ? accruedNow : 0 });
    if (pots.length) {
      items.set(account.id, {
        ...addUp(list), a: account, rated, accrued: accruedNow,
        // Overboekingen zonder potje weten we niet te plaatsen.
        unplaced: transfers.some(t => basis.includes(monthOf(t.date)) && (t.to_id === account.id || t.from_id === account.id)),
      });
    }
  }
  const tops = [...items.values()].filter(x => x.a.kind === 'spaar');
  if (tops.length > 1) items.set('', { ...addUp(tops), rated: tops.some(x => x.rated), accrued: tops.reduce((n, x) => n + x.accrued, 0) });
  return { basis, items };
}

/** Een potje kan niet verder leeg dan nul. */
const step = (balance, change) => Math.max(Math.min(0, balance), balance + Math.round(change));

function addUp(list) {
  const sum = f => list.reduce((n, p) => n + f(p), 0);
  return {
    known: sum(p => p.known), balance: sum(p => p.start ?? p.balance), into: sum(p => p.into), out: sum(p => p.out), net: sum(p => p.net),
    months: list[0].months.map(({ month }, i) => {
      const short = sum(p => p.shorts?.[i] ?? 0), before = i ? sum(p => p.shorts?.[i - 1] ?? 0) : 0;
      return { month, flow: sum(p => p.months[i].flow) - (short - before), interest: sum(p => p.months[i].interest), balance: sum(p => p.months[i].balance) - short };
    }),
  };
}

const UNITS = { maand: 1, kwartaal: 3, jaar: 12 };
/** Voegt maanden samen tot hooguit `count` maanden, kwartalen of jaren; het saldo is dat aan het eind. */
export function byPeriod(months, unit, count) {
  const out = [];
  for (const m of months) {
    const [y, n] = m.month.split('-').map(Number);
    const key = `${y}-${Math.floor((n - 1) / UNITS[unit])}`;
    const last = out.at(-1);
    if (last?.key === key) Object.assign(last, { month: m.month, balance: m.balance, flow: last.flow + m.flow, interest: last.interest + m.interest });
    else if (out.length === count) break;
    else out.push({ key, ...m });
  }
  return out;
}
