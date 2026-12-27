import test from 'node:test';
import assert from 'node:assert/strict';
import { readRaboPdf } from '../src/rabopdf.js';
import { addKeys, prepare } from '../src/import.js';

// Nagemaakt afschrift; alle namen, rekeningen en bedragen zijn verzonnen.
const at = (y, ...cells) => cells.map(([x, str]) => ({ str, x, y, right: x + str.length * 5 }));
const amount = (right, str) => ({ str, x: right - str.length * 5, right });
const AF = 450, BIJ = 540;
const row = (y, day, code, iban, name, right, str, ...extra) => [
  ...at(y, [30, day], [70, code], ...(iban ? [[100, iban]] : []), [220, name]), { ...amount(right, str), y },
  ...extra.flatMap((t, i) => at(y - 10 * (i + 1), [220, t]))];
const head = ({ from = '01-12-2025', until = '10-01-2026', off = '1.074,20', on = '2.500,00', blad = '1 van 1', column = true } = {}) => [
  ...at(800, [30, 'Rabobank'], [200, 'Rekeningafschrift']), ...at(780, [30, 'Datum aanmaak afschrift'], [200, 'Blad']), ...at(770, [30, '11-01-2026'], [200, blad]),
  ...at(750, [30, 'Datum vanaf'], [150, 'Beginsaldo'], [300, 'Totaal afgeschreven']), ...at(740, [30, from], [150, '100,00 CR'], [300, off]),
  ...at(730, [30, 'Datum tot en met'], [150, 'Eindsaldo'], [300, 'Totaal bijgeschreven']), ...at(720, [30, until], [150, '1.525,80 CR'], [300, on]),
  ...at(710, [30, 'NL11 RABO 0123 4567 89']),
  ...(column ? at(700, [30, 'datum'], [70, 'Type'], [100, 'Tegenrekening'], [220, 'Naam/omschrijving'], [400, 'Bedrag af'], [490, 'Bedrag bij']) : [])];
const lines = [
  ...row(680, '30-12', 'bc', '', 'Albert Heijn 1521', AF, '54,20', 'Betaalautomaat 12:00 pasnr. 001', 'Verwerkingsdatum: 31-12-2025'),
  ...row(640, '02-01', 'cb', 'NL33 INGB 0001 2345 67', 'Werkgever BV', BIJ, '2.500,00', 'Salaris'),
  ...row(610, '03-01', 'ei', 'NL44 ABNA 0001 2345 67', 'Verhuurder', AF, '1.020,00')];

test('afschrift over de jaarwisseling', () => {
  for (const column of [true, false]) {
    const { rows } = readRaboPdf([[...head({ column }), ...lines]]);
    assert.deepEqual(rows.map(r => [r.date, r.kind, r.amount_cents, r.description, r.other]), [
      ['2025-12-30', 'uitgave', 5420, 'Albert Heijn 1521', ''], ['2026-01-02', 'inkomst', 250000, 'Werkgever BV', 'NL33INGB0001234567'],
      ['2026-01-03', 'uitgave', 102000, 'Verhuurder', 'NL44ABNA0001234567']]);
    assert.equal(rows[0].account, 'NL11RABO0123456789');
  }
});

test('meerdere bladzijden en afschriften', () => {
  const two = [[...head({ blad: '1 van 2' }), ...lines.slice(0, 6)], [...at(800, [30, 'vervolg Rekeningafschrift'], [200, '2 van 2']), ...lines.slice(6)]];
  assert.equal(readRaboPdf(two).rows.length, 3);
  assert.equal(readRaboPdf([...two, [...head(), ...lines]]).rows.length, 6);
});

test('weigert bij twijfel', () => {
  assert.throws(() => readRaboPdf([[...head(), ...lines.slice(6)]]), /tellen niet op.*niets geïmporteerd/);
  assert.throws(() => readRaboPdf([[...head({ from: '01-12-2024' }), ...lines]]), /welk jaar/);
  assert.throws(() => readRaboPdf([at(1, [1, 'Rabobank'])]), /herken ik niet/);
  assert.throws(() => readRaboPdf([at(1, [1, 'Andere bank'])]), /alleen die van Rabobank/);
  assert.throws(() => readRaboPdf([[]]), /geen leesbare tekst/);
  // Eén bijschrijving zonder kolomkop: het bedrag past bij beide totalen, dus niet gokken.
  assert.throws(() => readRaboPdf([[...head({ column: false, off: '0,00' }), ...lines.filter(t => t.y === 640)]]), /tellen niet op/);
  assert.equal(readRaboPdf([[...head({ off: '0,00' }), ...lines.filter(t => t.y === 640)]]).rows[0].kind, 'inkomst');
});

test('dezelfde betaling uit PDF en CSV', async () => {
  const [pdf] = await addKeys(readRaboPdf([[...head(), ...lines]]).rows);
  const [csv] = await addKeys([{ ...pdf, source: undefined, ref: '7' }]);
  assert.notEqual(pdf.import_key, csv.import_key);
  const booked = { id: 1, ...csv, category_id: 'b' };
  assert.equal(prepare([pdf], [booked], []).matches.length, 1);
  assert.equal(prepare([pdf], [{ ...booked, description: 'Andere winkel' }], []).matches.length, 0);
  assert.equal(prepare([csv], [{ ...booked, description: 'x', import_key: 'andere' }], []).matches.length, 0);
});
