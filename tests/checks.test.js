import test from 'node:test';
import assert from 'node:assert/strict';
import { missingFiles } from '../src/checks.js';
import { forecast } from '../src/lib.js';
import { monthsBefore } from '../src/insights.js';

// Alle bedragen zijn verzonnen.
test('ontbrekend bankbestand', () => {
  const accounts = [{ id: 'a', kind: 'betaal', iban: 'A' }, { id: 'b', kind: 'betaal', iban: 'B' }, { id: 's', kind: 'spaar', iban: 'S' }, { id: 'x', kind: 'betaal', iban: null }];
  const t = (from_id, to_id, date, key_out, key_in) => ({ from_id, to_id, date, key_out, key_in });
  const got = missingFiles([
    t('a', 'b', '2026-03-05', 'k1', null), t('a', 'b', '2026-03-25', 'k2', null), // b ontbreekt in maart
    t('a', 'b', '2026-04-05', 'k3', 'k4'), t('a', 'b', '2026-04-30', 'k5', null), // april is ingelezen, één regel viel in mei
    t('s', 'a', '2026-04-06', null, 'k6'), // op een spaarrekening staan geen uitgaven
    t('a', 'x', '2026-03-07', 'k7', null), t('a', 'b', '2026-02-07', null, null), // zonder rekeningnummer, of zelf ingevoerd
    t('a', 'b', '2026-05-05', 'k8', null), // deze maand loopt nog
  ], accounts, '2026-05-10');
  assert.deepEqual([...got].map(([m, l]) => [m, l.map(a => a.id)]), [['2026-03', ['b']]]);
});

test('een onvolledige maand telt niet mee in gemiddelden', () => {
  const x = (date, amount_cents) => ({ date, amount_cents, category_id: 'a', kind: 'uitgave', description: '' });
  const list = [x('2026-01-01', 1000), x('2026-02-01', 5000), x('2026-03-01', 7000)];
  assert.deepEqual(monthsBefore('2026-04', list, new Set(['2026-01'])), ['2026-02', '2026-03']);
  assert.deepEqual(monthsBefore('2026-04', list, new Set(['2026-01', '2026-02', '2026-03'])), ['2026-01', '2026-02', '2026-03']); // liever ruw dan niets
  const f = forecast(list, [], '2026-04-10', 2, new Set(['2026-01']));
  assert.deepEqual([f.basis, f.months[1].uitgave], [['2026-02', '2026-03'], 6000]);
});
