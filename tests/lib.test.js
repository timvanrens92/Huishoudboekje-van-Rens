import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAmount, shiftMonth, occurrencesBetween, perMonth, totals, toCsv } from '../src/lib.js';

test('bedragen lezen', () => {
  for (const [s, c] of [['12,50', 1250], ['12,5', 1250], ['12.50', 1250], ['1.234,56', 123456], ['1.234', 123400],
    ['€ 8', 800], ['0,01', 1], ['1234567,89', 123456789], ['19,99', 1999]]) assert.equal(parseAmount(s), c, s);
  for (const s of ['', '0', '-5', 'abc', '1,234', '1,2,3', '12,345', '99999999999']) assert.equal(parseAmount(s), null, s);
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

test('csv', () => {
  const csv = toCsv([{ date: '2026-12-01', kind: 'uitgave', amount_cents: 1250, category_id: 1, description: '=HYPERLINK("x");a', paid_by: null }],
    () => 'Overig', () => 'Samen');
  assert.ok(csv.endsWith('2026-12-01;uitgave;12,50;Overig;"\'=HYPERLINK(""x"");a";Samen\r\n'));
});
