import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRate, yearInterest, potForecast, byPeriod } from '../src/pots.js';

// Alle namen, bedragen en rentes zijn verzonnen.
const tiers = [{ from_cents: 0, percent: 2 }, { from_cents: 100000, percent: 1 }];
const account = (id, x) => ({ id, parent_id: null, kind: 'spaar', name: id, balance_cents: 0, balance_date: '2026-06-30', created_at: id, interest: null, monthly_cents: null, ...x });
const t = (from_id, to_id, date, amount_cents) => ({ from_id, to_id, date, amount_cents });

test('rente per schijf', () => {
  assert.equal(yearInterest(50000, tiers), 1000);
  assert.equal(yearInterest(150000, tiers), 2500);
  assert.equal(yearInterest(150000, null), 0);
  assert.equal(yearInterest(-100, tiers), 0);
  assert.deepEqual(['1,60', '1.6%', '0', '', 'x', '21'].map(parseRate), [1.6, 1.6, 0, null, null, null]);
});

test('gemiddelde per maand, en rente in januari', () => {
  const list = [account('s', { balance_cents: 100000, interest: [{ from_cents: 0, percent: 1.2 }] })];
  const moves = [t('b', 's', '2026-04-01', 3000), t('b', 's', '2026-05-01', 3000), t('s', 'b', '2026-05-09', 2000)];
  const { basis, items } = potForecast(list, moves, '2026-06-30', 19);
  assert.deepEqual(basis, ['2026-04', '2026-05']);
  const s = items.get('s');
  assert.equal(s.net, 2000);
  assert.equal(s.accrued, 600); // half jaar over het saldo van nu
  assert.equal(s.months[0].balance, 100000); // de maand is voorbij
  assert.equal(s.months[6].balance, 112000);
  // 600 + zes maanden 0,1% over gemiddeld 101000 t/m 111000
  assert.deepEqual(s.months[7], { month: '2027-01', flow: 2000, interest: 1236, balance: 115236 });
  assert.equal(s.months.filter(m => m.interest).length, 1);
  assert.equal(items.has(''), false); // één rekening: geen totaal nodig
});

test('eigen bedrag wint en een potje gaat niet onder nul', () => {
  const list = [
    account('s', { interest: tiers }),
    account('p1', { parent_id: 's', kind: 'potje', balance_cents: 5000, name: 'Reis' }),
    account('p2', { parent_id: 's', kind: 'potje', balance_cents: 90000, name: 'Vrij geld', monthly_cents: 1000 }),
    account('k'),
  ];
  const { items } = potForecast(list, [t('p1', 'b', '2026-05-03', 3000), t('b', 'p2', '2026-05-03', 9999), t('b', 's', '2026-05-04', 1)], '2026-06-30', 8);
  assert.deepEqual(items.get('p1').months.slice(0, 4).map(m => m.balance), [5000, 2000, 0, 0]);
  assert.equal(items.get('p2').months[1].balance, 91000);
  assert.equal(items.get('p1').months[7].interest, 0); // rente komt op het vrije potje
  assert.ok(items.get('p2').months[7].interest > 1800);
  for (const i of [0, 3, 7]) {
    // Wat p1 na een lege bodem nog tekort komt, gaat van het totaal af.
    assert.equal(items.get('s').months[i].balance, 5000 - 3000 * i + items.get('p2').months[i].balance);
    assert.equal(items.get('').months[i].balance, items.get('s').months[i].balance);
  }
  assert.equal(items.get('s').unplaced, true);
  assert.equal(items.get('s').balance, 95000);
});

test('een ouder saldo loopt bij tot vandaag', () => {
  const list = [account('s', { balance_cents: 10000, balance_date: '2026-04-30' })];
  const moves = [t('b', 's', '2026-04-01', 3000), t('b', 's', '2026-05-31', 5000)];
  // Bekend: 5000 in mei. Daarna gemiddeld 4000 per maand, dus half juni 2000 erbij en eind juni nog eens.
  const s = potForecast(list, moves, '2026-06-15', 2).items.get('s');
  assert.equal(s.balance, 17000);
  assert.equal(s.known, 15000); // zonder schatting
  assert.deepEqual(s.months.map(m => m.balance), [19000, 23000]);
  // Een saldo van vorig jaar mist de rente die in januari is bijgeschreven.
  const old = [account('s', { balance_cents: 100000, balance_date: '2026-12-31', interest: [{ from_cents: 0, percent: 1.2 }] })];
  assert.equal(potForecast(old, [], '2027-01-31', 1).items.get('s').balance, 101200);
});

test('eenmalig telt niet mee in het gemiddelde, wel in het saldo', () => {
  const list = [account('s', { balance_cents: 10000, balance_date: '2026-05-10' })];
  const moves = [t('b', 's', '2026-05-01', 3000), { ...t('s', 'b', '2026-05-31', 8000), one_off: true }];
  const s = potForecast(list, moves, '2026-06-30', 2).items.get('s');
  assert.deepEqual([s.into, s.out, s.net], [3000, 0, 3000]);
  assert.equal(s.balance, 5000); // 10000 - 8000 in mei + 3000 in juni
  assert.equal(potForecast(list, [moves[1]], '2026-06-30', 2).items.get('s').net, 0);
});

test('zonder overboekingen blijft het saldo staan', () => {
  const { basis, items } = potForecast([account('s', { balance_cents: 700 })], [], '2026-06-10', 3);
  assert.deepEqual(basis, []);
  assert.deepEqual(items.get('s').months.map(m => m.balance), [700, 700, 700]);
});

test('per kwartaal en jaar', () => {
  const months = Array.from({ length: 14 }, (_, i) => ({ month: i < 2 ? `2026-1${i + 1}` : `2027-${String(i - 1).padStart(2, '0')}`, flow: 1, interest: i === 2 ? 5 : 0, balance: i }));
  assert.deepEqual(byPeriod(months, 'kwartaal', 2), [
    { key: '2026-3', month: '2026-12', flow: 2, interest: 0, balance: 1 }, { key: '2027-0', month: '2027-03', flow: 3, interest: 5, balance: 4 }]);
  assert.deepEqual(byPeriod(months, 'jaar', 9).map(p => [p.month, p.flow, p.balance]), [['2026-12', 2, 1], ['2027-12', 12, 13]]);
  assert.equal(byPeriod(months, 'maand', 5).length, 5);
});
