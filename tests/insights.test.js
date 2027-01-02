import test from 'node:test';
import assert from 'node:assert/strict';
import { monthsBefore, unusual, shop, byShop, yearOverview, monthlyFit, payingBalance, comingMoves, fixedMoves, lowPoint, goalDate, perYear, spreadCosts } from '../src/insights.js';

// Alle bedragen zijn verzonnen.
const x = (date, amount_cents, category_id = 'a', kind = 'uitgave', description = '') => ({ date, amount_cents, category_id, kind, description });

test('opvallende uitgaven', () => {
  const past = [x('2026-01-01', 10000), x('2026-02-01', 12000), x('2026-01-05', 5000, 'b'), x('2026-02-05', 5000, 'b')];
  assert.equal(unusual(past, '2026-02'), null); // één maand is te weinig
  const now = [x('2026-03-02', 20000), x('2026-03-02', 6500, 'b'), x('2026-03-02', 4000, 'c'), x('2026-03-02', 99999, 'd', 'inkomst')];
  assert.deepEqual(unusual([...past, ...now], '2026-03'), [{ category_id: 'a', amount: 20000, usual: 11000 }, { category_id: 'c', amount: 4000, usual: 0 }]);
  assert.deepEqual(monthsBefore('2026-03', [x('2026-01-20', 1), x('2026-02-01', 1)]), ['2026-02']);
});

test('winkels bij elkaar', () => {
  assert.equal(shop('ALBERT HEIJN 1521 Utrecht').name, 'Albert Heijn');
  assert.equal(shop('bol.com').name, 'bol.com');
  assert.equal(shop('BCK*Speeltuin').name, 'Speeltuin');
  assert.equal(shop('Fietsenmaker via Stichting Betaaldienst').name, 'Fietsenmaker');
  assert.equal(shop('Plusklas').name, 'Plusklas'); // alleen hele woorden
  assert.equal(shop('NSX').name, 'NSX');
  const got = byShop([x('2026-01-01', 500, 'a', 'uitgave', 'Jumbo Utrecht'), x('2026-01-02', 700, 'a', 'uitgave', 'JUMBO Zeist'), x('2026-01-02', 900, 'a', 'uitgave', 'Bakker'), x('2026-01-02', 1, 'a', 'inkomst', 'Bakker'), x('2026-01-02', 1)]);
  assert.deepEqual(got.map(s => [s.name, s.amount, s.list.length]), [['Jumbo', 1200, 2], ['Bakker', 900, 1]]);
});

test('jaar naast vorig jaar', () => {
  const list = [x('2026-01-03', 100), x('2026-02-03', 300), x('2026-02-03', 50, 'i', 'inkomst'), x('2025-01-03', 80), x('2025-02-03', 20, 'b'), x('2025-12-03', 999)];
  const y = yearOverview(list, '2026');
  assert.deepEqual([y.uitgave, y.inkomst, y.over, y.before.uitgave], [400, 50, -350, 100]); // december telt niet mee
  assert.deepEqual(y.uitgaven, [{ kind: 'uitgave', category_id: 'a', amount: 400, before: 80 }, { kind: 'uitgave', category_id: 'b', amount: 0, before: 20 }]);
  assert.equal(yearOverview(list, '2025').before, null);
  assert.equal(yearOverview([...list, x('2026-03-01', 1)], '2026').before, null); // maart 2025 ontbreekt
});

test('past het maandelijks', () => {
  const accounts = [{ id: 'b', kind: 'betaal' }, { id: 'c', kind: 'betaal' }, { id: 's', kind: 'spaar' }, { id: 'p', kind: 'potje', parent_id: 's' }];
  const t = (from_id, to_id, amount_cents, date = '2026-05-20') => ({ from_id, to_id, amount_cents, date });
  const got = monthlyFit([x('2026-05-01', 300000, 'i', 'inkomst'), x('2026-05-02', 200000), x('2026-06-02', 7)],
    [t('b', 'p', 90000), t('b', 's', 30000), t('p', 'b', 10000), t('b', 'c', 500), t('b', 'p', 1, '2026-06-01')], accounts, '2026-06-10');
  assert.deepEqual(got, { basis: ['2026-05'], inkomst: 300000, uitgave: 200000, aside: 120000, back: 10000, left: -10000 });
  assert.equal(monthlyFit([], [], accounts, '2026-06-10'), null);
});

test('wanneer een doel gehaald is', () => {
  const g = (target_cents, saved_cents) => ({ account_id: 'p', target_cents, saved_cents });
  const item = { balance: 1000, months: [1000, 2000, 3000].map((balance, i) => ({ month: `2026-0${i + 1}`, balance })) };
  const goals = [g(500, 500), g(800, 300), g(1500, 0), g(9000, 0)];
  // 500 en 300 staan al opzij; het tweede doel vraagt nog 500, het derde daarna nog 1500.
  assert.deepEqual(goals.map(goal => goalDate(goal, goals, item)), ['gehaald', '2026-02', '2026-03', null]);
  assert.equal(goalDate(goals[1], [goals[1]], item), 'genoeg');
});

test('kosten per jaar en opzij zetten', () => {
  const r = (amount_cents, every, unit, start_date, more) => ({ kind: 'uitgave', amount_cents, every, unit, start_date, ...more });
  assert.deepEqual([r(1000, 1, 'month'), r(1000, 4, 'week'), r(1000, 12, 'month')].map(perYear), [12000, 13000, 1000]);
  const got = spreadCosts([
    r(12000, 12, 'month', '2025-07-01'), r(3000, 3, 'month', '2026-06-01'), r(1000, 1, 'month', '2026-01-01'),
    r(9000, 12, 'month', '2025-02-01', { end_date: '2026-03-01' }), r(6000, 6, 'month', '2026-02-01', { kind: 'inkomst' }), r(2400, 12, 'month', '2028-01-01'),
  ], '2026-06-30');
  assert.deepEqual(got.rows.map(x => [x.next, x.month]), [['2026-07-01', 1000], ['2026-09-01', 1000], ['2028-01-01', 200]]);
  assert.ok(got.rows[0].ready > 11900 && got.rows[1].ready > 900 && got.rows[1].ready < 1000);
  assert.equal(got.rows[2].ready, 0); // begint pas over meer dan een jaar
  assert.equal(got.month, 2200);
});

test('wat er op de betaalrekeningen staat', () => {
  const accounts = [{ id: 'b', kind: 'betaal', balance_cents: 200000, balance_date: '2026-05-29' }, { id: 'c', kind: 'betaal', balance_cents: 10000, balance_date: '2026-05-29' },
    { id: 's', kind: 'spaar', balance_cents: 999, balance_date: '2026-05-29' }, { id: 'p', kind: 'potje', parent_id: 's' }];
  const t = (from_id, to_id, amount_cents, date) => ({ from_id, to_id, amount_cents, date });
  const list = [x('2026-05-28', 1), x('2026-05-29', 700), x('2026-05-30', 5000), x('2026-06-02', 150000), x('2026-06-02', 300, 'i', 'inkomst'), x('2026-06-20', 42)];
  const moves = [t('b', 'p', 100, '2026-05-29'), t('p', 'b', 4000, '2026-05-31'), t('b', 'c', 777, '2026-05-31'), t('c', 's', 1000, '2026-06-01'), t('b', 'p', 9, '2026-06-20')];
  assert.deepEqual(payingBalance(list, moves, accounts, '2026-06-02'),
    { balance: 58300, filled: 210000, moved: -151700, since: '2026-05-29', unsure: -800, mixed: false });
  // c is later ingevuld: boekingen tellen vanaf die dag, overboekingen per rekening vanaf de eigen dag.
  const later = accounts.map(a => (a.id === 'c' ? { ...a, balance_date: '2026-06-01' } : a));
  const got = payingBalance(list, moves, later, '2026-06-02');
  assert.deepEqual([got.moved, got.since, got.mixed], [-149700 + 4000 - 777, '2026-06-01', true]);
  assert.equal(payingBalance(list, moves, accounts.slice(2), '2026-06-02'), null);
});

test('vaste overboekingen die nog komen', () => {
  const day = '2026-05-29';
  const accounts = [{ id: 'b', kind: 'betaal', balance_date: day }, { id: 'c', kind: 'betaal', balance_date: day }, { id: 's', kind: 'spaar' }, { id: 'p', kind: 'potje', parent_id: 's' }];
  const t = (from_id, to_id, amount_cents, ...dates) => dates.map(date => ({ from_id, to_id, amount_cents, date }));
  const list = [
    ...t('b', 'p', 2500, '2026-04-27', '2026-05-27'), ...t('c', 's', 15000, '2026-04-24', '2026-05-22'),
    ...t('b', 'p', 999, '2026-05-27'), // pas één keer
    ...t('b', 'p', 888, '2026-03-27', '2026-04-27'), // gestopt
    ...t('b', 'p', 777, '2026-04-10', '2026-05-28'), // met de hand, dus niet op een vaste dag
    ...t('b', 'p', 778, '2026-03-27', '2026-05-27'), // een maand overgeslagen
    ...t('b', 'c', 666, '2026-04-27', '2026-05-27'), ...t('p', 'b', 555, '2026-04-27', '2026-05-27'), // niet naar sparen
    ...t('b', 'p', 1, '2026-05-31'),
  ];
  const got = (moves, today, own = accounts) => comingMoves(moves, own, today).map(m => [m.to_id, m.amount_cents, m.date]);
  assert.deepEqual(got(list, '2026-06-02'), [['s', 15000, '2026-06-22'], ['p', 2500, '2026-06-27'], ['p', 777, '2026-06-28']]);
  // Al gebeurd, of al verwerkt in een later ingevuld saldo.
  assert.deepEqual(got([...list, ...t('b', 'p', 2500, '2026-06-26')], '2026-06-26'), [['s', 15000, '2026-06-22'], ['p', 777, '2026-06-28']]);
  assert.deepEqual(got(list, '2026-06-28', accounts.map(a => ({ ...a, balance_date: '2026-06-28' }))), []);
  assert.deepEqual(got([], '2026-06-02'), []);
});

test('vaste overboekingen per maand en het laagste punt', () => {
  const accounts = [{ id: 'b', kind: 'betaal', balance_date: '2026-06-28' }, { id: 's', kind: 'spaar' }];
  const list = ['2026-04-27', '2026-05-27', '2026-06-27'].map(date => ({ from_id: 'b', to_id: 's', amount_cents: 2500, date }));
  assert.deepEqual(comingMoves(list, accounts, '2026-06-28'), []); // deze maand al gedaan
  assert.deepEqual(fixedMoves(list, accounts, '2026-06-28').map(m => [m.amount_cents, m.date]), [[2500, '2026-07-27']]);
  const e = (date, cents) => ({ date, cents });
  assert.deepEqual(lowPoint(1000, [e('2026-06-20', 5000), e('2026-06-03', -700), e('2026-06-10', -400), e('2026-06-25', -900)]),
    { date: '2026-06-10', balance: -100, next: '2026-06-20' });
  assert.equal(lowPoint(1000, [e('2026-06-20', 5000), e('2026-06-25', -900)]), null);
  assert.equal(lowPoint(1000, [e('2026-06-25', -900)]), null);
});
