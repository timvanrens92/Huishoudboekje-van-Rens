import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAmount, parseBalance, parseIban, accountBalance, freeBalance, balancesAhead, shiftMonth, occurrencesBetween, perMonth, totals, forecast, toCsv } from '../src/lib.js';

test('bedragen lezen', () => {
  for (const [s, c] of [['12,50', 1250], ['12,5', 1250], ['12.50', 1250], ['1.234,56', 123456], ['1.234', 123400],
    ['€ 8', 800], ['0,01', 1], ['1234567,89', 123456789], ['19,99', 1999]]) assert.equal(parseAmount(s), c, s);
  for (const s of ['', '0', '-5', 'abc', '1,234', '1,2,3', '12,345', '99999999999']) assert.equal(parseAmount(s), null, s);
});

test('saldo lezen', () => {
  for (const [s, c] of [['0', 0], ['0,00', 0], ['-0', 0], ['-12,50', -1250], ['€ -1.234,56', -123456], ['− 8', -800], ['1.051,05', 105105]]) assert.equal(parseBalance(s), c, s);
  for (const s of ['', '-', '--5', 'abc', '5-']) assert.equal(parseBalance(s), null, s);
});

test('rekeningnummer lezen', () => {
  assert.equal(parseIban('nl91 abna 0417 1643 00'), 'NL91ABNA0417164300'); // bekend voorbeeldnummer
  for (const s of ['', 'NL91ABNA0417164301', '0417164300']) assert.equal(parseIban(s), null, s);
});

test('saldo met potjes', () => {
  const spaar = { id: 1, parent_id: null, balance_cents: 999 };
  assert.equal(accountBalance(spaar, [spaar]), 999);
  assert.equal(accountBalance(spaar, [spaar, { id: 2, parent_id: 1, balance_cents: 100 }, { id: 3, parent_id: 1, balance_cents: 50 }]), 150);
});

test('vrij naast de doelen', () => {
  const potje = { id: 2, parent_id: 1, balance_cents: 1000 };
  const doel = (account_id, saved_cents) => ({ account_id, saved_cents });
  assert.equal(freeBalance(potje, [potje], []), 1000);
  assert.equal(freeBalance(potje, [potje], [doel(2, 300), doel(2, 200), doel(3, 400)]), 500);
  assert.equal(freeBalance(potje, [potje], [doel(2, 1200)]), -200);
});

test('verwacht saldo', () => {
  const tx = (date, amount_cents, kind = 'uitgave') => ({ kind, date, amount_cents });
  const months = [{ month: '2026-12', over: -300 }, { month: '2027-01', over: 200 }];
  // Van de 300 in december was 100 al af op de dag van het saldo.
  assert.deepEqual(balancesAhead(months, [tx('2026-12-05', 100), tx('2026-12-12', 50)], 1000, '2026-12-10').map(m => m.balance), [800, 1000]);
  // Saldo van vorige maand: boekingen van daarna tellen eerst mee.
  assert.deepEqual(balancesAhead(months, [tx('2026-11-10', 70), tx('2026-11-25', 500, 'inkomst'), tx('2026-12-05', 100)], 1000, '2026-11-20').map(m => m.balance), [1200, 1400]);
});

test('maanden verschuiven', () => {
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
  assert.equal(shiftMonth('2026-03', -15), '2024-12');
});

test('vaste posten', () => {
  const m = { start_date: '2026-01-31', every: 1, unit: 'month' };
  assert.deepEqual(occurrencesBetween(m, '2026-01-31', '2026-04-30'), ['2026-02-28', '2026-03-31', '2026-04-30']);
  const w = { start_date: '2026-10-05', every: 4, unit: 'week', end_date: '2026-11-30' };
  assert.deepEqual(occurrencesBetween(w, '', '2026-12-31'), ['2026-10-05', '2026-11-02', '2026-11-30']);
  assert.equal(perMonth({ amount_cents: 1200, every: 12, unit: 'month' }), 100);
  assert.equal(perMonth({ amount_cents: 1200, every: 4, unit: 'week' }), 1300);
});

test('totalen', () => {
  assert.deepEqual(totals([{ kind: 'inkomst', amount_cents: 500 }, { kind: 'uitgave', amount_cents: 700 }]),
    { inkomst: 500, uitgave: 700, over: -200 });
});

test('voorspelling', () => {
  const tx = (date, amount_cents, category_id = 'eten', extra = {}) => ({ kind: 'uitgave', date, amount_cents, category_id, ...extra });
  const salaris = { kind: 'inkomst', amount_cents: 300000, category_id: 'salaris', every: 1, unit: 'month', start_date: '2026-10-25' };
  const jaarpremie = { kind: 'uitgave', amount_cents: 12000, category_id: 'zorg', every: 12, unit: 'month', start_date: '2026-02-01' };
  const { basis, months } = forecast([
    tx('2026-09-20', 99999), // begint halverwege de maand: telt niet mee
    tx('2026-10-05', 40000), tx('2026-11-05', 20000), tx('2026-12-02', 10000), tx('2026-12-03', 5000, 'kleding'),
    { ...salaris, date: '2026-11-25', recurring_id: 1 },
    { ...salaris, date: '2026-10-25' }, // geïmporteerd, zonder koppeling met de vaste post
  ], [salaris, jaarpremie], '2026-12-10', 3);
  assert.deepEqual(basis, ['2026-10', '2026-11']);
  assert.deepEqual(months.map(m => [m.month, m.inkomst, m.uitgave]),
    [['2026-12', 300000, 35000], ['2027-01', 300000, 30000], ['2027-02', 300000, 42000]]);
  assert.deepEqual(forecast([], [], '2026-12-10', 1), { basis: [], months: [{ month: '2026-12', rows: [], inkomst: 0, uitgave: 0, over: 0 }] });
  // Meer uitgegeven dan gemiddeld: dan telt het echte bedrag.
  assert.equal(forecast([tx('2026-11-01', 1000), tx('2026-12-01', 2500)], [], '2026-12-10', 1).months[0].uitgave, 2500);
});

test('csv', () => {
  const csv = toCsv([{ date: '2026-12-01', kind: 'uitgave', amount_cents: 1250, category_id: 1, description: '=HYPERLINK("x");a', paid_by: null }],
    () => 'Overig', () => 'Samen');
  assert.ok(csv.endsWith('2026-12-01;uitgave;12,50;Overig;"\'=HYPERLINK(""x"");a";Samen\r\n'));
});
