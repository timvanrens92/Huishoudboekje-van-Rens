import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareTransfers, historyOf, paidAfter, currentBalance, newBalance } from '../src/transfers.js';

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

test('leert van eerder gekozen potjes', () => {
  const old = (date, amount_cents, description, to_id) => ({ id: date + to_id + amount_cents, from_id: 'b', to_id, date, amount_cents, description, key_out: date + to_id + amount_cents, key_in: null });
  const pot = (before, date, amount, text) => prepareTransfers([{ ...row('n', 'uitgave', 'BETAAL', 'SPAAR', date, amount, text), description: text }], accounts, before, []).groups[0].pot_id;
  // Maand en jaar in de omschrijving maken niet uit, een ander bedrag ook niet.
  assert.equal(pot([old('2026-11-01', 5000, 'opzij november 2026', 'p1')], '2026-12-01', 6000, 'opzij december 2026'), 'p1');
  // De laatste keuze wint, ook van een potnaam in de tekst.
  const changed = [old('2026-10-01', 5000, 'opzij', 'p1'), old('2026-11-01', 5000, 'opzij', 'p3')];
  assert.equal(pot(changed, '2026-12-01', 5000, 'opzij'), 'p3');
  assert.equal(pot([old('2026-11-01', 5000, 'fiets', 'p3')], '2026-12-01', 5000, 'fiets'), 'p3');
  // Zelfde tekst naar meer potjes: het bedrag beslist, en anders blijft het open.
  const more = [old('2026-11-01', 5000, 'sparen', 'p1'), old('2026-11-01', 2500, 'sparen', 'p3')];
  assert.deepEqual([5000, 2500, 100].map(n => pot(more, '2026-12-01', n, 'sparen')), ['p1', 'p3', '']);
  // Zonder omschrijving alleen bij hetzelfde bedrag rond dezelfde dag.
  const bare = [old('2026-11-30', 5000, '', 'p1')];
  assert.deepEqual([pot(bare, '2027-01-02', 5000, ''), pot(bare, '2026-12-15', 5000, ''), pot(bare, '2026-12-30', 4000, '')], ['p1', '', '']);
  // Een overboeking waarvan het potje onbekend bleef, telt niet mee.
  assert.equal(pot([...changed, old('2026-11-20', 5000, 'opzij', 's')], '2026-12-01', 5000, 'opzij'), 'p3');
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

test('saldo van een potje loopt mee met overboekingen na de dag van invullen', () => {
  const pot = { id: 'p', kind: 'potje', balance_cents: 10000, balance_date: '2026-05-10', same_day: { c: true, d: false } };
  const list = [
    ['a', 'b', 'p', 500, '2026-05-09'], ['c', 'p', 'b', 3000, '2026-05-10'], ['d', 'b', 'p', 700, '2026-05-10'], ['e', 'b', 'p', 90, '2026-05-10'],
    ['f', 'p', 'b', 2000, '2026-05-12'], ['g', 'b', 'x', 1, '2026-05-12'], ['h', 'b', 'p', 9999, '2026-06-01'],
  ].map(([id, from_id, to_id, amount_cents, date]) => ({ id, from_id, to_id, amount_cents, date }));
  assert.equal(currentBalance(pot, list, '2026-05-20'), 5000);
  assert.equal(currentBalance({ ...pot, kind: 'betaal' }, list, '2026-05-20'), 10000);
  assert.deepEqual(newBalance(pot, 5000, list, '2026-05-12'), { balance_cents: 5000, balance_date: '2026-05-12', same_day: { f: false } });
  assert.equal(currentBalance({ ...pot, ...newBalance(pot, 5000, list, '2026-05-12') }, list, '2026-05-20'), 5000);
});

test('het potje dat de bank noemt gaat voor op de eigen omschrijving', () => {
  const pots = (rows, before = []) => prepareTransfers(rows, accounts, before, []);
  const one = text => pots([row('1', 'inkomst', 'BETAAL', 'SPAAR', '2026-12-01', 5000, text)]).groups[0].pot_id;
  assert.deepEqual(['Fiets kind van: Reis', 'van: Fiets kind', 'Reis van: Fiets'].map(one), ['p3', 'p2', 'p1']);
  const wrong = { id: 't', from_id: 'p2', to_id: 'b', date: '2026-11-01', amount_cents: 5000, description: 'Fiets kind van: Reis', key_out: 'a', key_in: 'b' };
  assert.equal(pots([row('1', 'inkomst', 'BETAAL', 'SPAAR', '2026-12-01', 5000, 'Fiets kind van: Reis')], [wrong]).groups[0].pot_id, 'p3');
});

test('zelfde bedrag naar meer potjes op één dag: de twee kanten horen bij hetzelfde potje', () => {
  const out = (k, pot) => row(k, 'uitgave', 'BETAAL', 'SPAAR', '2026-12-27', 2500, `naar: ${pot}`);
  const into = (k, pot) => row(k, 'inkomst', 'SPAAR', 'BETAAL', '2026-12-27', 2500, `naar: ${pot}`);
  const got = prepareTransfers([out('1', 'Fiets'), out('2', 'Fiets kind'), out('3', 'Reis'), into('4', 'Reis'), into('5', 'Fiets'), into('6', 'Fiets kind')], accounts, [], []);
  assert.deepEqual(got.groups.map(g => [g.pot_id, g.items[0].key_out, g.items[0].key_in]), [['p1', '1', '5'], ['p2', '2', '6'], ['p3', '3', '4']]);
  const saved = (id, pot, name) => ({ id, from_id: 'b', to_id: pot, date: '2026-12-27', amount_cents: 2500, description: `naar: ${name}`, key_out: id, key_in: null });
  const later = prepareTransfers([into('4', 'Reis'), into('5', 'Fiets'), into('6', 'Fiets kind')], accounts, [saved('1', 'p1', 'Fiets'), saved('3', 'p3', 'Reis')], []);
  assert.deepEqual(later.links.map(l => [l.id, l.value]), [['3', '4'], ['1', '5']]);
  assert.deepEqual(later.groups.map(g => [g.pot_id, g.items.length]), [['p2', 1]]);
});
