import test from 'node:test';
import assert from 'node:assert/strict';
import { decode, readBankFile, addKeys, payee, prepare, warnings, pastImports, importDue, suggestedCategories } from '../src/import.js';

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
  assert.deepEqual(rows[0], { account: RABO, other: '', date: '2026-12-01', amount_cents: 101250, kind: 'uitgave', description: 'Bakker "De Korst", Utrecht', ref: '1', reversal: false, bankCategory: '', text: '', saldo: [111250, 10000] });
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
    regio(14, '04-12-2026', '-1.00', '', '', 'WINKEL MET LANGE NAAM>UTRECHT 4.12.2026 12U34'),
  ];
  for (const text of [file(...lines), file('Datum,Je rekening,Van / naar', ...lines)]) {
    const { rows, bad } = readBankFile(text);
    assert.equal(bad, 0);
    assert.deepEqual(rows.map(r => [r.date, r.kind, r.amount_cents, r.description]), [
      ['2026-12-01', 'uitgave', 1234, 'SUPER 1521'], ['2026-12-02', 'inkomst', 5000, 'jansen, p'], ['2026-12-03', 'uitgave', 500, "'t Hoekje"],
      ['2026-12-04', 'uitgave', 100, 'WINKEL MET LANGE NAAM'],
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
  assert.deepEqual(p.groups.map(g => [g.name, g.rows.length, g.category_id, g.skip]), [
    ['ALBERT HEIJN 1521', 2, 'b', ''], ['Winkeltje', 1, 'k', ''], ['T', 1, 'o', 'transfer'], ['T', 1, 'i', 'transfer']]);
  assert.equal(payee('ALBERT HEIJN 1521'), payee('Albert Heijn 8810'));
});

test('RegioBank met categoriekolom', async () => {
  const line = (nr, date, amount, name, other, text, category) => `${regio(nr, date, amount, name, other, text)},'${category}'`;
  const EIGEN = 'NL55RABO0111222333', VERZ = 'NL66ABNA0444555666';
  const { rows, bad } = readBankFile(file(
    line(1, '01-12-2026', '-4.00', '', '', 'Kosten gebruik, betaalrekening', 'Bankkosten'),
    line(2, '02-12-2026', '-9.00', '', '', 'CCV*Eetcafe Voorbeeld >DORP 2.12.2026', 'Eten & drinken'),
    line(3, '03-12-2026', '-80.00', 'Polis NV', VERZ, 'Europese incasso: premie', 'Verzekeringen'),
    line(4, '09-12-2026', '80.00', 'Polis NV', VERZ, 'Storno Europese incasso Reden: AM04', 'Verzekeringen'),
    line(5, '10-12-2026', '-80.00', 'Polis NV', VERZ, 'Europese incasso: premie', 'Verzekeringen'),
    line(6, '11-12-2026', '750.00', 'E Voorbeeld', EIGEN, 'overboeking', 'Salaris')));
  assert.equal(bad, 0);
  assert.equal(rows[0].description, 'Kosten gebruik, betaalrekening');
  assert.equal(rows[1].description, 'Eetcafe Voorbeeld');
  const keyed = await addKeys(rows);
  const all = [...cats, { id: 'v', kind: 'uitgave', name: 'Verzekeringen' }, { id: 'u', kind: 'uitgave', name: 'Eten en drinken' }, { id: 's', kind: 'inkomst', name: 'Salaris' }];
  const view = own => prepare(keyed, [], all, own).groups.map(g => [g.name, g.kind, g.rows.length, g.category_id, g.sure, g.skip]);
  const rest = [['Eetcafe Voorbeeld', 'uitgave', 1, 'u', true, ''], ['Kosten gebruik, betaalrekening', 'uitgave', 1, '', true, ''],
    ['Polis NV', 'uitgave', 1, 'v', true, '']];
  const cancelled = [['Polis NV', 'uitgave', 1, 'v', true, 'cancelled'], ['Polis NV', 'inkomst', 1, '', true, 'cancelled']];
  assert.deepEqual(view(['nl55 rabo 0111 2223 33', null]), [...rest, ['E Voorbeeld', 'inkomst', 1, 'i', false, 'transfer'], ...cancelled]);
  // Onbekende rekening: wel tonen, maar niet als salaris en bovenaan om te kiezen.
  assert.deepEqual(view([]), [['E Voorbeeld', 'inkomst', 1, 'i', false, ''], ...rest, ...cancelled]);
});

test('waarschuwt bij een verdacht bestand', () => {
  const line = (nr, date, before, amount) => regio(nr, date, amount, 'Winkel').replace(',EUR,100.00,', `,EUR,${before},`);
  const all = [line(1, '01-12-2026', '10.00', '-10.00'), line(2, '02-12-2026', '0.00', '-5.00'), line(3, '02-12-2026', '-5.00', '25.00'), line(4, '03-12-2026', '20.00', '-1.00')];
  const check = (lines, today = '2026-12-29', own = [REGIO]) => warnings(readBankFile(file(...lines)).rows, today, own);
  assert.deepEqual(check(all), []);
  assert.deepEqual(check([...all].reverse(), undefined, []), []);
  assert.match(check([all[0], all[1], all[3]]).join(), /loopt niet door/);
  assert.match(check(all, undefined, [RABO]).join(), /niet bij jullie rekeningen/);
  assert.match(check(all, '2027-06-01').join(), /drie maanden oud/);
  assert.match(check(all, '2026-12-01').join(), /toekomst/);
  const raboRow = (nr, amount, after) => rabo(nr, '2026-12-01', amount, 'x').replace('+100,00', after);
  assert.deepEqual(check([raboHead, raboRow(1, '-5,00', '+95,00'), raboRow(2, '-95,00', '+0,00')], undefined, []), []);
});

test('overzicht van eerdere imports', () => {
  const t = (import_id, date, created_at, import_linked = false) => ({ import_id, date, created_at, import_linked });
  const list = pastImports([t('a', '2026-11-30', '2026-12-01T10'), t('a', '2026-11-01', '2026-12-01T10'), t('a', '2026-10-31', '2020', true),
    t('b', '2026-12-05', '2026-12-29T10'), t(null, '2026-12-05', '2026-12-30')]);
  assert.deepEqual(list.map(i => [i.id, i.added.length, i.linked, i.from, i.until]), [['b', 1, 0, '2026-12-05', '2026-12-05'], ['a', 2, 1, '2026-11-01', '2026-11-30']]);
});

test('stelt ontbrekende categorieën voor', async () => {
  const line = (nr, amount, name, text, category) => `${regio(nr, '01-12-2026', amount, name, '', text)},'${category}'`;
  const rows = await addKeys(readBankFile(file(
    line(1, '-4.00', 'Bank', 'kosten', 'Bankkosten'), line(2, '-9.00', 'Winkel', '', 'Boodschappen'), line(3, '30.00', 'Stroom BV', 'korting', 'Gas water & licht'),
    line(4, '2000.00', 'Werkgever BV', 'Salaris december', 'Salaris'), line(5, '50.00', 'P Voorbeeld', '', 'Salaris'), line(6, '-7.00', 'Iets', '', 'Overig'),
    line(7, '-3.00', 'Oud', '', 'Vervallen'))).rows);
  const got = prepare(rows, [], [...cats, { id: 'x', kind: 'uitgave', name: 'Vervallen', archived: true }]).groups;
  assert.deepEqual(Object.fromEntries(got.map(g => [g.name, g.new_category ?? g.category_id])), {
    Bank: 'Bankkosten', Winkel: 'b', 'Stroom BV': 'Teruggaven', 'Werkgever BV': 'Salaris', 'P Voorbeeld': 'i', Iets: 'o', Oud: 'o' });
});

test('herkent winkels en bedrijven zonder categorie van de bank', () => {
  const find = (description, text = '', kind = 'uitgave') => {
    const g = prepare([{ key: description + text, date: '2026-12-01', amount_cents: 100, kind, description, text: `${description} ${text}`, other: '' }], [], cats, []).groups[0];
    return g.new_category || cats.find(c => c.id === g.category_id).name;
  };
  for (const [name, category] of [['Disney Plus', 'Abonnementen'], ['Kapsalon Voorbeeld', 'Kapper en verzorging'], ['Parkeergarage Centrum', 'Vervoer'],
    ['Garage Voorbeeld', 'Auto en brandstof'], ['Zwemschool Voorbeeld', 'Sport en hobby'], ['Basisschool Voorbeeld', 'Kinderen en school'],
    ['bol.com b.v.', 'Online winkelen'], ['Gemeente Voorbeeld', 'Belastingen en heffingen'], ['Belastingdienst', 'Belastingen en heffingen'],
    ['Tandartspraktijk Voorbeeld', 'Zorg'], ['Action 1234', 'Huis en tuin'], ['Geldmaat Dorp', 'Contant geld'], ['Onbekend BV', 'Overig']]) {
    assert.equal(find(name), category, name);
  }
  assert.equal(find('Rabobank', 'hypotheek december'), 'Wonen');
  assert.equal(find('Vereniging Voorbeeld', 'contributie 2027'), 'Sport en hobby');
  assert.equal(find('Belastingdienst', '', 'inkomst'), 'Toeslagen');
  assert.equal(find('Marktplaats', '', 'inkomst'), 'Verkoop');
  assert.equal(find('Action 1234', '', 'inkomst'), 'Teruggaven');
});

test('biedt alle categorieën aan, elk één keer', () => {
  for (const kind of ['uitgave', 'inkomst']) {
    const list = suggestedCategories(kind);
    assert.equal(new Set(list).size, list.length);
    assert.ok(list.includes('Overig'));
  }
  assert.ok(!suggestedCategories('uitgave').includes('Toeslagen'));
});

test('herinnert één keer per maand, en alleen wie al eens geïmporteerd heeft', () => {
  const t = (created_at, import_id = 'a') => ({ id: created_at, date: '2026-11-20', kind: 'uitgave', amount_cents: 1, created_at, import_id });
  assert.equal(importDue([], [], '2027-01-01'), false);
  assert.equal(importDue([t('2026-11-05T12:00:00Z', null)], [], '2027-01-01'), false);
  assert.equal(importDue([t('2026-12-29T12:00:00Z')], [], '2026-12-31'), false);
  assert.equal(importDue([t('2026-12-29T12:00:00Z')], [], '2027-01-01'), true);
  assert.equal(importDue([t('2026-12-29T12:00:00Z'), t('2027-01-02T12:00:00Z', 'b')], [], '2027-01-03'), false);
});
