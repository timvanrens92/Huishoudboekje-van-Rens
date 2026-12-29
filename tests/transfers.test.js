import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareTransfers, historyOf, paidAfter } from '../src/transfers.js';

// Alle rekeningen, namen en bedragen zijn verzonnen.
const accounts = [
  { id: 'b', iban: 'BETAAL', name: 'Betaal' }, { id: 's', iban: 'SPAAR', name: 'Spaar' }, { id: 'r', iban: 'ANDER', name: 'Andere bank' },
  { id: 'p1', parent_id: 's', name: 'Fiets' }, { id: 'p2', parent_id: 's', name: 'Fiets kind' }, { id: 'p3', parent_id: 's', name: 'Reis' },
];
const row = (import_key, kind, account, other, date, amount_cents, text = '') => ({ import_key, kind, account, other, date, amount_cents, text, description: 'Eigen naam' });

test('herkent overboekingen en potjes', () => {
  const got = prepareTransfers([
    row('1', 'uitgave', 'BETAAL', 'SPAAR', '2026-12-01', 5000, 'Naar fiets kind'),
    row('2', 'uitgave', 'BETAAL', 'SPAAR', '2026-12-02', 700, 'iets'),
    row('3', 'uitgave', 'BETAAL', 'SPAAR', '2026-12-02', 800, 'iets'),
    row('4', 'inkomst', 'BETAAL', 'SPAAR', '2026-12-03', 900, 'Uit Reis'),
    row('5', 'uitgave', 'BETAAL', 'ANDER', '2026-12-04', 100000),
    row('6', 'inkomst', 'ANDER', 'BETAAL', '2026-12-05', 100000), // de andere kant van 5
    row('7', 'uitgave', 'BETAAL', 'WINKEL', '2026-12-05', 1234),
  ], accounts, [], []);
  assert.deepEqual(got.rest.map(r => r.import_key), ['7']);
  assert.deepEqual(got.groups.map(g => [g.from_id, g.to_id, g.side, g.pot_id, g.items.map(t => t.key_out ?? t.key_in)]), [
    ['b', 's', 'to_id', '', ['2']], ['b', 's', 'to_id', '', ['3']],
    ['b', 's', 'to_id', 'p2', ['1']], ['s', 'b', 'from_id', 'p3', ['4']], ['b', 'r', '', '', ['5']],
  ]);
  assert.equal(got.groups[4].items[0].key_in, '6');
});

test('potnaam als naam van de tegenpartij', () => {
  const named = (r, description) => ({ ...r, description });
  const pot = rows => prepareTransfers(rows, accounts, [], []).groups.map(g => g.pot_id);
  assert.deepEqual(pot([named(row('1', 'uitgave', 'BETAAL', 'SPAAR', '2026-12-01', 5000, 'kenmerk 12'), 'Reis')]), ['p3']);
  assert.deepEqual(pot([row('1', 'uitgave', 'BETAAL', 'SPAAR', '2026-12-01', 5000), named(row('2', 'inkomst', 'SPAAR', 'BETAAL', '2026-12-01', 5000), 'Reis')]), ['p3']);
});

test('legt niets dubbel vast en onthoudt het potje', () => {
  const old = { id: 't', from_id: 'b', to_id: 'p3', date: '2026-12-01', amount_cents: 5000, description: 'maandbedrag', key_out: '1', key_in: null };
  const got = prepareTransfers([
    row('1', 'uitgave', 'BETAAL', 'SPAAR', '2026-12-01', 5000, 'maandbedrag'),
    row('2', 'inkomst', 'SPAAR', 'BETAAL', '2026-12-01', 5000, 'maandbedrag'),
    row('3', 'uitgave', 'BETAAL', 'SPAAR', '2027-01-01', 5000, 'maandbedrag'),
    row('8', 'uitgave', 'BETAAL', 'SPAAR', '2027-01-02', 1, ''),
  ], accounts, [old], [{ import_key: '8' }]);
  assert.equal(got.known, 1);
  assert.deepEqual(got.links, [{ id: 't', key: 'key_in', value: '2' }]);
  assert.deepEqual(got.groups.map(g => [g.pot_id, g.items.length]), [['p3', 1]]);
  assert.deepEqual(got.rest.map(r => r.import_key), ['8']); // al als boeking geïmporteerd
  assert.equal(prepareTransfers([row('pdf:1', 'uitgave', 'BETAAL', 'SPAAR', '2026-12-01', 5000)], accounts, [old], []).known, 1);
});

test('geschiedenis en betaling erna', () => {
  const t = (id, from_id, to_id, date) => ({ id, from_id, to_id, date, amount_cents: 500, created_at: '' });
  const list = [t(1, 'b', 'p1', '2026-12-01'), t(2, 'p3', 'b', '2026-12-05'), t(3, 'b', 'r', '2026-12-03')];
  const ids = id => historyOf(id, accounts, list).map(x => x.id);
  assert.deepEqual([ids('p1'), ids('s'), ids('b'), ids()], [[1], [2, 1], [2, 3, 1], [2, 3, 1]]);
  const pay = (date, amount_cents = 500) => ({ kind: 'uitgave', date, amount_cents });
  assert.equal(paidAfter(list[1], [pay('2026-12-04'), pay('2026-12-07'), pay('2026-12-06', 400), pay('2026-12-20')]).date, '2026-12-07');
  assert.equal(paidAfter(list[1], [pay('2026-12-06'), pay('2026-12-07')]), null); // niet te zeggen welke
});
