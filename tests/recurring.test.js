import test from 'node:test';
import assert from 'node:assert/strict';
import { findRecurring, priceChanges, newAmounts, checkBooked, paidEarly } from '../src/recurring.js';
import { forecast } from '../src/lib.js';
import { prepare } from '../src/import.js';

// Alles hieronder is verzonnen.
const categories = ['Wonen', 'Verzekeringen', 'Boodschappen', 'Overig', 'Salaris', 'Energie en water'].map(name => ({ id: name, name, kind: name === 'Salaris' ? 'inkomst' : 'uitgave' }));
let n = 0;
const tx = (date, description, amount_cents, category_id = 'Overig') => ({
  id: `t${++n}`, kind: category_id === 'Salaris' ? 'inkomst' : 'uitgave', date, description, amount_cents, category_id, paid_by: null, recurring_id: null, import_key: `k${n}`,
});
const find = (list, recurring = [], ignored) => findRecurring(list, recurring, categories, ignored);
const brief = list => list.map(f => [f.values.description, f.values.amount_cents, `${f.values.every}-${f.values.unit}`, f.sure]);
const winkel = (from, until) => [tx(from, 'Losse winkel', 111), tx(until, 'Losse winkel', 222)];

test('ritme herkennen', () => {
  const list = [
    ...winkel('2025-11-01', '2026-12-31'),
    ...['2026-10-01', '2026-11-02', '2026-12-01'].map(d => tx(d, 'Vereniging', 1500)),
    ...['2026-10-05', '2026-11-02', '2026-11-30', '2026-12-28'].map(d => tx(d, 'Vierweeks', 2000)),
    ...['2026-07-10', '2026-10-09'].map(d => tx(d, 'Kwartaal', 3000)),
    ...['2025-12-15', '2026-12-14'].map(d => tx(d, 'Jaarlijks', 4000)),
    ...['2026-12-04', '2026-12-11', '2026-12-18', '2026-12-25'].map(d => tx(d, 'Wekelijks', 500)),
  ];
  assert.deepEqual(brief(find(list)), [['Jaarlijks', 4000, '12-month', true], ['Kwartaal', 3000, '3-month', true],
    ['Vierweeks', 2000, '4-week', true], ['Vereniging', 1500, '1-month', true], ['Wekelijks', 500, '1-week', true]]);
});

test('gebruikelijke dag en al geboekt', () => {
  const [f] = find([...winkel('2026-09-01', '2026-12-31'), ...['2026-10-01', '2026-11-01', '2026-11-30'].map(d => tx(d, 'Huisbaas', 90000, 'Wonen'))]);
  assert.equal(f.values.start_date, '2026-12-01');
  assert.equal(f.values.booked_until, '2026-12-01');
});

test('meerdere posten bij hetzelfde bedrijf, en een prijsverhoging', () => {
  const list = ['2026-10', '2026-11', '2026-12'].flatMap((m, i) => [
    tx(`${m}-03`, 'Verzekeraar', 5000, 'Verzekeringen'), tx(`${m}-03`, 'Verzekeraar', 5500, 'Verzekeringen'),
    tx(`${m}-24`, 'Werkgever', 200000 + i * 1000, 'Salaris')]);
  assert.deepEqual(brief(find(list)), [['Werkgever', 202000, '1-month', true], ['Verzekeraar', 5500, '1-month', true], ['Verzekeraar', 5000, '1-month', true]]);
});

test('winkelen, toeval en gestopte posten niet', () => {
  assert.deepEqual(find([
    ...winkel('2026-08-01', '2026-12-31'),
    ...['2026-11-05', '2026-12-05'].map(d => tx(d, 'Supermarkt', 2500, 'Boodschappen')),
    ...['2026-11-05', '2026-12-05'].map((d, i) => tx(d, 'Kennis', 2500 + i * 100)),
    ...['2026-08-05', '2026-09-05', '2026-10-05'].map(d => tx(d, 'Opgezegd', 999)),
    ...['2026-10-01', '2026-10-13', '2026-12-20'].map(d => tx(d, 'Onregelmatig', 700)),
  ]), []);
});

test('na één maand een vermoeden, alleen bij wat bijna altijd vast is', () => {
  const list = [...winkel('2026-11-01', '2026-11-30'), tx('2026-11-03', 'Huisbaas', 90000, 'Wonen'), tx('2026-11-04', 'Iets anders', 800)];
  assert.deepEqual(brief(find(list)), [['Huisbaas', 90000, '1-month', false]]);
  // Is er genoeg geschiedenis en kwam het maar één keer voor, dan is het geen vaste post.
  assert.deepEqual(find([...list, tx('2026-08-01', 'Losse winkel', 5)]), []);
});

test('afgewezen of al vastgelegd', () => {
  const list = [...winkel('2026-10-01', '2026-12-31'), ...['2026-11-03', '2026-12-03'].map(d => tx(d, 'Huisbaas', 90000, 'Wonen'))];
  const [f] = find(list);
  assert.deepEqual(find(list, [], new Set([list[2].id])), []); // ook als er later een maand bij komt
  assert.deepEqual(find(list, [{ ...f.values, id: 'r' }]), []);
});

test('import koppelt een vaste post met een ander bedrag', () => {
  const booked = (id, amount_cents) => ({ ...tx('2026-12-03', 'Verzekeraar', amount_cents, 'Verzekeringen'), id, import_key: null, recurring_id: id });
  const row = amount_cents => ({ account: 'A', other: 'B', date: '2026-12-04', kind: 'uitgave', amount_cents, description: 'Verzekeraar', text: '', import_key: `n${amount_cents}` });
  const { matches, groups } = prepare([row(5600), row(5500), row(9900)], [booked('a', 5500), booked('b', 5400)], categories);
  assert.deepEqual(matches.map(m => [m.row.amount_cents, m.transaction.id]), [[5600, 'b'], [5500, 'a']]);
  assert.equal(groups[0].rows[0].amount_cents, 9900);
});

test('voorspelling telt een iets ander bedrag niet dubbel', () => {
  const vast = { kind: 'uitgave', amount_cents: 5000, category_id: 'Verzekeringen', description: 'Verzekeraar', every: 1, unit: 'month', start_date: '2026-11-03' };
  const { months } = forecast([tx('2026-11-03', 'Verzekeraar', 4800, 'Verzekeringen'), tx('2026-11-04', 'Losse winkel', 100)], [vast], '2026-12-31', 2);
  assert.equal(months[1].uitgave, 5100);
});

test('gestegen en gedaald', () => {
  const r = { id: 'r', kind: 'uitgave', description: 'Verzekeraar', amount_cents: 5200 };
  const linked = (date, cents, extra) => ({ ...tx(date, 'Verzekeraar', cents), recurring_id: 'r', ...extra });
  const list = [linked('2026-11-03', 5200), tx('2026-09-03', 'Verzekeraar', 5000), linked('2026-10-03', 5000),
    linked('2027-01-03', 5100), linked('2027-02-03', 5200, { import_key: null })]; // de laatste boekte de app zelf
  assert.deepEqual(priceChanges(r, list, [r]), [{ date: '2027-01-03', amount_cents: 5100, before: 5200 }, { date: '2026-11-03', amount_cents: 5200, before: 5000 }]);
  // Losse boekingen tellen niet als ze bij twee posten kunnen horen.
  assert.deepEqual(priceChanges(r, list.slice(0, 2), [r, { ...r, id: 's', amount_cents: 5000 }]), []);
});

test('nieuw bedrag na import', () => {
  const r = { id: 'r', amount_cents: 5000 };
  const link = (date, cents, booked = 5000, import_key = null) => ({ row: { date, amount_cents: cents }, transaction: { recurring_id: 'r', amount_cents: booked, import_key } });
  assert.deepEqual(newAmounts([link('2026-12-03', 5200), link('2026-11-03', 5100)], [r]), [['r', 5200]]);
  assert.deepEqual(newAmounts([link('2026-12-03', 5000)], [r]), []);
  assert.deepEqual(newAmounts([link('2026-12-03', 5200)], [{ ...r, amount_cents: 5500 }]), []); // zelf al aangepast
});

test('vooruit geboekt salaris en een flink ander bedrag van de bank', () => {
  const werk = (date, cents, extra) => ({ ...tx(date, 'Werkgever', cents, 'Salaris'), ...extra });
  const r = { id: 'r', kind: 'inkomst', description: 'Werkgever', amount_cents: 300000 };
  const old = [werk('2026-10-22', 190000), werk('2026-11-25', 300000, { recurring_id: 'r' })];
  const booked = werk('2026-12-25', 300000, { recurring_id: 'r', import_key: null });
  // Bij het importeren meteen koppelen.
  const row = { account: 'A', other: 'B', date: '2026-12-23', kind: 'inkomst', amount_cents: 180000, description: 'Werkgever', text: '', import_key: 'nieuw' };
  const { matches, groups } = prepare([row], [...old, booked], categories);
  assert.deepEqual([matches[0].transaction.id, groups.length], [booked.id, 0]);
  // Eenmalig hoger: de verwachting wordt het middelste van de laatste drie.
  assert.deepEqual(newAmounts(matches, [r], [...old, booked]), [['r', 190000]]);
  assert.deepEqual(newAmounts(matches, [r], [old[1], booked]), []);
  // Staat het al dubbel, dan is het te vinden.
  const bank = werk('2026-12-23', 180000);
  const other = [tx('2026-12-27', 'Bank', 18000), { ...tx('2026-12-31', 'Bank', 360), recurring_id: 's', import_key: null }]; // zelfde naam, heel ander bedrag
  const all = [...old, booked, bank, ...other];
  assert.deepEqual(checkBooked(all).doubles.map(d => [d.booked.id, d.bank.id]), [[booked.id, bank.id]]);
  assert.deepEqual(checkBooked(all, new Set([booked.id])).doubles, []);
  assert.deepEqual(newAmounts([{ row: bank, transaction: booked }], [r], all), [['r', 190000]]);
  // Opgezegd: de bank is al ruim verder, maar de betaling kwam niet.
  const gone = { ...tx('2026-12-05', 'Opgezegd', 999), recurring_id: 'o', import_key: null };
  assert.deepEqual(checkBooked([...all, gone]).unseen.map(t => t.id), [gone.id]);
});

test('bankregel komt voor de geplande dag', () => {
  const r = { id: 'r', kind: 'uitgave', description: 'Verzekeraar', amount_cents: 5000, every: 1, unit: 'month', start_date: '2026-11-25', booked_until: '2026-12-24' };
  const bank = tx('2026-12-23', 'Verzekeraar', 5200), later = tx('2026-12-10', 'Verzekeraar', 5000);
  const dearer = { ...r, id: 's', amount_cents: 9000 };
  assert.deepEqual(paidEarly([later, bank], [dearer, r]).map(x => [x.bank.id, x.r.id, x.date]), [[bank.id, 'r', '2026-12-25']]);
  assert.deepEqual(paidEarly([bank], [{ ...r, booked_until: '2026-12-25' }]), []); // al geboekt
});

test('afrekening in plaats van het vaste bedrag', () => {
  const booked = { ...tx('2026-12-30', 'Energie', 11000), recurring_id: 'e', import_key: null };
  const list = [booked, tx('2026-12-29', 'Energie', 40000), tx('2026-12-31', 'Losse winkel', 100)];
  assert.deepEqual(checkBooked(list), { doubles: [], unseen: [booked] });
  assert.deepEqual(checkBooked(list, new Set(), new Set([booked.date.slice(0, 7)])).unseen, []); // er ontbreekt nog een bestand
  assert.deepEqual(checkBooked(list.slice(0, 2)).unseen, []); // de bank is nog niet zover
});
