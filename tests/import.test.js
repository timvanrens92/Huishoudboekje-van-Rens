import test from 'node:test';
import assert from 'node:assert/strict';
import { decode, readBankFile, addKeys, payee, prepare } from '../src/import.js';

// Alle rekeningen, namen en bedragen zijn verzonnen.
const RABO = 'NL11RABO0123456789', REGIO = 'NL22RBRB0987654321';
const raboHead = '"IBAN/BBAN","Munt","BIC","Volgnr","Datum","Rentedatum","Bedrag","Saldo na trn","Tegenrekening IBAN/BBAN","Naam tegenpartij","Naam uiteindelijke partij","Naam initiërende partij","BIC tegenpartij","Code","Batch ID","Transactiereferentie","Machtigingskenmerk","Incassant ID","Betalingskenmerk","Omschrijving-1","Omschrijving-2","Omschrijving-3","Reden retour","Oorspr bedrag","Oorspr munt","Koers"';
const rabo = (nr, date, amount, name, other = '', text = '') =>
  `"${RABO}","EUR","RABONL2U","${String(nr).padStart(18, '0')}","${date}","${date}","${amount}","+100,00","${other}","${name}","","","","bc","","","","","","${text}","","","","","",""`;
const regio = (nr, date, amount, name, other = '', text = '') =>
  `${date},${REGIO},${other},${name},,,,EUR,100.00,EUR,${amount},${date},${date},9999,BEA,${nr},,'${text}',12`;
const file = (...lines) => lines.join('\r\n') + '\r\n';
const cats = [
  { id: 'b', kind: 'uitgave', name: 'Boodschappen' }, { id: 'o', kind: 'uitgave', name: 'Overig' },
  { id: 'k', kind: 'uitgave', name: 'Kleding' }, { id: 'i', kind: 'inkomst', name: 'Overig' },
];

test('Rabobank', () => {
  const { rows, bad } = readBankFile(file(raboHead,
    rabo(1, '2026-12-01', '-1.012,50', 'Bakker ""De Korst"", Utrecht'), rabo(2, '2026-12-02', '+2500,00', 'Werkgever'),
    rabo(3, 'kapot', '-1,00', 'x')));
  assert.equal(bad, 1);
  assert.deepEqual(rows[0], { account: RABO, other: '', date: '2026-12-01', amount_cents: 101250, kind: 'uitgave', description: 'Bakker "De Korst", Utrecht', ref: '1' });
  assert.equal(rows[1].kind, 'inkomst');
  assert.equal(rows[1].amount_cents, 250000);
});

test('Rabobank in Windows-1252', () => {
  const bytes = Buffer.from(file(raboHead, rabo(1, '2026-12-01', '-3,00', 'Café Zoë')), 'latin1');
  assert.equal(readBankFile(decode(bytes)).rows[0].description, 'Café Zoë');
});

test('RegioBank en ASN', () => {
  const lines = [
    regio(11, '01-12-2026', '-12.34', '', '', 'SUPER 1521       >UTRECHT 1.12.2026 12:34, pas 1'),
    regio(12, '02-12-2026', '50.00', 'jansen, p', 'NL33INGB0001234567', 'cadeau\r\nvan oma, bedankt'),
    regio(13, '03-12-2026', '-5.00', "'t Hoekje", '', ''),
  ];
  for (const text of [file(...lines), file('Datum,Je rekening,Van / naar', ...lines)]) {
    const { rows, bad } = readBankFile(text);
    assert.equal(bad, 0);
    assert.deepEqual(rows.map(r => [r.date, r.kind, r.amount_cents, r.description]), [
      ['2026-12-01', 'uitgave', 1234, 'SUPER 1521'], ['2026-12-02', 'inkomst', 5000, 'jansen, p'], ['2026-12-03', 'uitgave', 500, "'t Hoekje"],
    ]);
  }
  const semicolons = `"01-12-2026";"${REGIO}";"";"Winkel";"";"";"";"EUR";"100,00";"EUR";"-1,50";"01-12-2026";"01-12-2026";"1";"BEA";"9";"";"'tekst'";"1"`;
  assert.equal(readBankFile(semicolons).rows[0].amount_cents, 150);
});

test('verkeerd bestand', () => {
  for (const s of ['', '%PDF-1.7', 'a,b,c\n1,2,3', '<?xml version="1.0"?>']) assert.throws(() => readBankFile(s), /herken ik niet/);
  assert.throws(() => readBankFile('"Tegenrekening IBAN","Munt","Creditcard Nummer"\n'), /creditcard/);
});

test('sleutels blijven gelijk bij overlappende bestanden', async () => {
  const a = regio(1, '01-12-2026', '-2.00', 'Winkel'), b = regio(2, '01-12-2026', '-2.00', 'Winkel'), c = regio(3, '02-12-2026', '-2.00', 'Winkel');
  const keys = async (...l) => (await addKeys(readBankFile(file(...l)).rows)).map(r => r.import_key);
  const first = await keys(a, b), second = await keys(b, c);
  assert.equal(new Set([...first, ...second]).size, 3);
  assert.equal((await keys(a, b, a)).length, 2);
  // Zonder volgnummer blijven twee gelijke betalingen op één dag allebei staan.
  const none = regio('', '01-12-2026', '-2.00', 'Winkel');
  assert.equal((await keys(none, none)).length, 2);
});

test('voorbereiden', async () => {
  const rows = await addKeys(readBankFile(file(raboHead,
    rabo(1, '2026-12-01', '-20,00', 'ALBERT HEIJN 1521'), rabo(2, '2026-12-08', '-30,00', 'Albert Heijn 8810'),
    rabo(3, '2026-12-02', '-900,00', 'Verhuurder BV'), rabo(4, '2026-12-05', '-15,00', 'Winkeltje'),
    rabo(5, '2026-12-06', '-100,00', 'T', REGIO), rabo(6, '2026-12-07', '-7,00', 'Onbekend')))
    .rows.concat(readBankFile(file(regio(1, '06-12-2026', '100.00', 'T', RABO))).rows));
  const p = prepare(rows, [
    { id: 1, kind: 'uitgave', amount_cents: 90000, date: '2026-12-01', description: 'Huur', category_id: 'o', recurring_id: 'r' },
    { id: 2, kind: 'uitgave', amount_cents: 700, date: '2026-11-01', description: 'Winkeltje', category_id: 'k' },
    { id: 3, kind: 'uitgave', amount_cents: 700, date: '2026-12-07', description: 'Onbekend', category_id: 'o', import_key: rows[5].import_key },
  ], cats);
  assert.equal(p.known, 1);
  assert.deepEqual(p.matches.map(m => m.transaction.id), [1]);
  assert.deepEqual(p.groups.map(g => [g.name, g.rows.length, g.category_id, g.transfer]), [
    ['ALBERT HEIJN 1521', 2, 'b', false], ['Winkeltje', 1, 'k', false], ['T', 1, 'o', true], ['T', 1, 'i', true]]);
  assert.equal(payee('ALBERT HEIJN 1521'), payee('Albert Heijn 8810'));
});
