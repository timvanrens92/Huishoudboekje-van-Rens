// Bankbestanden (CSV) van Rabobank en RegioBank/ASN Bank lezen, zonder browser of database.
// Getest in tests/import.test.js.
import { parseAmount, payee, looksLike, sameExpected, isoDate } from './lib.js';

/** Banken leveren UTF-8 of het oudere Windows-1252; een verkeerde keuze verminkt é en ë. */
export function decode(buffer) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); } catch { return new TextDecoder('windows-1252').decode(buffer); }
}

/** CSV met "aanhalingstekens", ook met regeleinden binnen een veld. */
export function parseCsv(text, sep) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  const endCell = () => { row.push(cell); cell = ''; };
  const endRow = () => { endCell(); if (row.some(Boolean)) rows.push(row); row = []; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += c; i++; }
      else quoted = false;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === sep) endCell();
    else if (c === '\n') endRow();
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) endRow();
  return rows;
}

const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();
const iban = s => clean(s).replaceAll(' ', '').toUpperCase();
function isoDay(s) {
  const nl = /^(\d\d)-(\d\d)-(\d{4})$/.exec(clean(s));
  const iso = nl ? `${nl[3]}-${nl[2]}-${nl[1]}` : clean(s);
  return /^\d{4}-\d\d-\d\d$/.test(iso) && !Number.isNaN(Date.parse(iso)) ? iso : null;
}

/** "-12,34" of "+0,00" → centen met teken; null als het geen bedrag is. */
function signedCents(s) {
  const [, sign, digits] = /^([+-]?)(.*)$/.exec(clean(s));
  const n = /^0+([.,]0+)?$/.test(digits) ? 0 : parseAmount(digits);
  return n && sign === '-' ? -n : n;
}

/** Eén bankregel in de vorm van de app; null als datum, bedrag, munt of rekening niet klopt. */
function toRow({ account, other, name, text, date, amount, currency, ref, bankCategory = '', before, after }) {
  const change = signedCents(amount);
  const amount_cents = Math.abs(change);
  const [b, a] = [signedCents(before), signedCents(after)];
  const day = isoDay(date);
  if (!amount_cents || !day || !iban(account) || clean(currency) !== 'EUR') return null;
  return {
    account: iban(account), other: iban(other), date: day, amount_cents,
    kind: change < 0 ? 'uitgave' : 'inkomst',
    // Bij pinnen staat de winkel vaak alleen in de omschrijving, met achter ">" de plaats en het tijdstip.
    // "CCV*" en dergelijke is de betaaldienst, niet de winkel.
    description: (clean(name) || clean(text).split(/ ?>/)[0].replace(/^[A-Z]{3,6}\s?\*\s?/i, '') || 'Onbekend').slice(0, 200),
    ref: clean(ref),
    reversal: /^(storno|terugboeking)\b/i.test(clean(text)), // een incasso die is teruggedraaid
    bankCategory: clean(bankCategory), text: clean(text),
    // Saldo voor en na deze regel, om te zien of er regels ontbreken; de bank geeft er één van de twee.
    saldo: b !== null ? [b, b + change] : a !== null ? [a - change, a] : null,
  };
}

function readRabobank(text) {
  const [head, ...lines] = parseCsv(text, text.split('\n', 1)[0].includes(';') ? ';' : ',');
  const names = head.map(h => clean(h).toLowerCase());
  const missing = ['iban/bban', 'munt', 'volgnr', 'datum', 'bedrag', 'naam tegenpartij'].filter(n => !names.includes(n));
  if (missing.length) throw new Error(`In dit bestand van Rabobank ontbreekt de kolom "${missing[0]}".`);
  return lines.map(line => {
    const get = n => line[names.indexOf(n)] ?? '';
    return toRow({
      account: get('iban/bban'), other: get('tegenrekening iban/bban'), name: get('naam tegenpartij'),
      text: ['omschrijving-1', 'omschrijving-2', 'omschrijving-3'].map(get).join(' '),
      date: get('datum'), amount: get('bedrag'), currency: get('munt'), after: get('saldo na trn'), ref: get('volgnr').replace(/^0+/, ''),
    });
  });
}

// RegioBank, ASN en SNS delen één indeling met 19 of 20 vaste kolommen en meestal zonder kopregel:
// 0 boekdatum, 1 rekening, 2 tegenrekening, 3 naam, 4-6 adres, 7 munt saldo, 8 saldo vooraf, 9 munt,
// 10 bedrag, 11 journaaldatum, 12 valutadatum, 13-14 codes, 15 volgnummer, 16 kenmerk, 17 omschrijving, 18 afschrift, 19 categorie (nieuw).
const REGIO_ROW = /^"?\d\d-\d\d-\d{4}"?([,;])"?[A-Z]{2}\d\d[A-Z]{4}\d{10}\b/;
function readRegiobank(text, sep) {
  // De omschrijving staat tussen enkele aanhalingstekens en kan komma's en regeleinden bevatten.
  const records = [];
  for (const line of text.split(/\r?\n/)) {
    if (REGIO_ROW.test(line)) records.push(line);
    else if (records.length && line.trim()) records[records.length - 1] += ` ${line}`;
  }
  return records.map(record => {
    const c = parseCsv(record, sep)[0];
    const currency = s => /^[A-Z]{3}$/.test(clean(s));
    // Een komma in de naam schuift de rest op; de twee muntkolommen wijzen de juiste plek aan.
    let n = 0;
    while (n + 18 < c.length && !(currency(c[7 + n]) && currency(c[9 + n]))) n++;
    if (n + 18 >= c.length) return null;
    const tail = c.slice(17 + n).join(sep);
    const [, text, bankCategory] = /^\s*'(.*)'\s*[,;]\s*\d*\s*(?:[,;]\s*'?(.*?)'?\s*)?$/s.exec(tail) ?? [, c[17 + n], c[19 + n]];
    return toRow({
      account: c[1], other: c[2], name: c.slice(3, 4 + n).join(', '), text, bankCategory,
      date: c[0], amount: c[10 + n], currency: c[9 + n], before: c[8 + n],
      ref: clean(c[15 + n]) && `${clean(c[11 + n])}/${clean(c[15 + n])}`,
    });
  });
}

/** Leest een bankbestand; `bad` telt regels die niet te lezen waren. */
export function readBankFile(content) {
  const text = content.replace(/^\ufeff/, '').trimStart();
  const head = text.split('\n', 1)[0].toLowerCase();
  const regio = text.split(/\r?\n/).map(l => REGIO_ROW.exec(l)).find(Boolean);
  let lines;
  if (head.includes('creditcard')) throw new Error('Dit is een creditcardbestand. Kies bij Rabobank de transacties van je betaalrekening.');
  if (head.includes('iban/bban')) lines = readRabobank(text);
  else if (regio) lines = readRegiobank(text, regio[1]);
  else throw new Error('Dit bestand herken ik niet. Kies bij het downloaden van RegioBank of ASN Bank voor CSV, en bij Rabobank voor CSV of PDF.');
  const rows = lines.filter(Boolean);
  return { rows, bad: lines.length - rows.length };
}

/**
 * Geeft elke regel van één bestand een vaste, onleesbare sleutel, zodat dezelfde regel nooit twee keer geboekt wordt.
 * Per bestand aanroepen: gelijke betalingen op één dag worden binnen het bestand geteld.
 */
export async function addKeys(rows) {
  const seen = new Map();
  const out = [];
  for (const r of rows) {
    // Een PDF heeft geen volgnummer; de omschrijving telt niet mee, want die kan bij een betere lezing veranderen.
    const pdf = r.source === 'pdf';
    let id = [r.account, r.date, r.kind, r.amount_cents, pdf ? '' : r.ref || `${r.other}|${r.description}`].join('|');
    if (!r.ref) {
      const n = (seen.get(id) || 0) + 1;
      seen.set(id, n);
      id += `|${n}`;
    }
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id));
    const hex = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
    out.push({ ...r, import_key: (pdf ? 'pdf:' : '') + hex });
  }
  return uniqueRows(out);
}
export const uniqueRows = rows => [...new Map(rows.map(r => [r.import_key, r])).values()];

export { payee };

// Eerste gok voor winkels en bedrijven die je nog niet eerder hebt ingedeeld. De eerste treffer telt:
// abonnementen eerst, want "Disney Plus" is geen supermarkt. Een sterretje staat voor de rest van een woord.
const HINTS = [
  ['Abonnementen', 'netflix, spotify, disney, videoland, npo plus, hbo, viaplay, apple com bill, youtube, storytel, dpg media, mediahuis, de limburger'],
  ['Internet en telefoon', 'kpn, ziggo, vodafone, odido, t mobile, simyo, youfone, delta fiber, lebara, ben nederland, hollandsnieuwe'],
  ['Toeslagen', 'toeslagen, svb, sociale verzekeringsbank'],
  ['Belastingen en heffingen', 'belastingdienst, belastingsamenwerking*, bsgw, gblt, waterschap*, gemeente, gemeentebelasting*, cjib, cocensus, munitax, sabewa'],
  ['Zorg', 'zilveren kruis, vgz, cz, menzis, zorg en zekerheid, dsw, onvz, a s r zorg, *apotheek*, *tandarts*, mondzorg, orthodont*, *huisarts*, *ziekenhuis*, fysio*, infomedics, famed, opticien*, specsavers, pearle, hans anders'],
  ['Verzekeringen', '*verzekering*, verzekeraar, centraal beheer, nationale nederlanden, interpolis, univé, unive, ohra, fbto, inshared, aegon, dela, monuta, allianz'],
  ['Boodschappen', 'albert heijn, ah, ah to go, jumbo, lidl, aldi, plus, dirk, coop, vomar, dekamarkt, hoogvliet, nettorama, picnic, spar, ekoplaza, poiesz, jan linders, boni, crisp, *bakkerij*, bakker, slagerij*, groenteboer, versmarkt, kaashandel'],
  ['Eten en drinken', '*restaurant*, *café*, *cafe*, eetcafe, mcdonald*, burger king, kfc, domino*, new york pizza, thuisbezorgd*, uber eats, cafetaria, snackbar, frituur, lunchroom, ijssalon, pizzeria, starbucks, la place, sushi*, kiosk'],
  ['Energie en water', 'vattenfall, essent, eneco, energiedirect, *waterleiding*, greenchoice, budget energie, engie, vandebron, frank energie, tibber, vitens, evides, brabant water, waternet, pwn, dunea, wml, oasen, enexis, stedin, liander'],
  ['Vervoer', 'q park, qpark, parkmobile, easypark, yellowbrick, parkeer*, parkeren, parking, park, ns, ns groep, ov chipkaart, ovpay, translink, arriva, connexxion, gvb, ret, htm, uber, swapfiets, fietsenwinkel'],
  ['Auto en brandstof', 'shell, bp, esso, total energies, totalenergies, tinq, tango, texaco, tamoil, firezone, gulf, avia, fastned, allego, *garage*, autobedrijf, kwikfit, euromaster, profile, carwash, autowas*, rdw, anwb'],
  ['Sport en hobby', 'sportschool, basic fit, fitness*, zwembad*, decathlon, intersport, voetbal*, tennis*, hockey*, sportvereniging*, muziekschool, zwemschool, dansschool'],
  ['Kinderen en school', 'kinderopvang, kinderdagverblijf, bso, peuterspeelzaal, basisschool, *school, *college, prenatal, baby dump, intertoys, bibliotheek, duo'],
  ['Kleding', 'zeeman, h m, c a, zalando, wibra, primark, wehkamp, vanharen, van haren, zara, only, we fashion, jack jones, scapino, bristol, terstal, shoeby, vinted'],
  ['Kapper en verzorging', '*kapper*, kapsalon, hairstyl*, barbershop, kruidvat, etos, trekpleister, douglas, rituals, ici paris*, schoonheidssalon, huidtherap*, huidzorg'],
  ['Huis en tuin', 'gamma, praxis, karwei, hornbach, hubo, ikea, jysk, leen bakker, kwantum, action, blokker, xenos, big bazar, welkoop, intratuin, groenrijk, tuincentrum, boerenbond, casa, coolblue, mediamarkt, media markt'],
  ['Huisdieren', '*dierenarts*, dierenkliniek, pets place, jumper, zooplus, ranzijn'],
  ['Online winkelen', 'bol, bol com, amazon*, aliexpress, temu, shein, marktplaats*'],
  ['Uit en vrije tijd', 'pathé, pathe, vue, *bioscoop*, kinepolis, efteling, toverland, dierentuin, zooparc, museum*, theater*, ticketmaster, ticketswap, speeltuin'],
  ['Vakantie', 'booking, booking com, airbnb, tui, corendon, sunweb, transavia, klm, ryanair, center parcs, landal, roompot, camping*, *hotel*, d reizen, vrijuit, eliza was here'],
  ['Cadeaus', 'bloemen*, bloemist*, greetz, hallmark, fleurop, boekhandel*, bruna, primera'],
  ['Goede doelen', 'kwf*, rode kruis, unicef, artsen zonder grenzen, greenpeace, wwf, hartstichting, collecte*, whydonate, geef nl'],
  ['Contant geld', 'geldmaat, geldautomaat, geldopname'],
  ['Bankkosten', 'kosten gebruik betaalrekening'],
  ['Wonen', 'huur, hypotheek, hypotheken, *woningstichting*, woningcorporatie, woonstichting, wonen limburg'],
].map(([name, words]) => [name, matcher(words)]);
// Zegt de naam niets, dan soms de omschrijving wel. Hier alleen woorden die niets anders kunnen betekenen.
const TEXT_HINTS = [
  ['Belastingen en heffingen', 'gemeentelijke belasting*, gemeentebelasting*, waterschapsbelasting, motorrijtuigenbelasting, onroerendezaakbelasting'],
  ['Kinderen en school', 'ouderbijdrage, schoolfoto*, schoolgeld, schoolreis*, kinderopvang'],
  ['Verzekeringen', 'verzekeringspremie, pakketpremie'], ['Sport en hobby', 'contributie'],
  ['Wonen', 'huur, hypotheek'], ['Contant geld', 'geldopname, geldautomaat'], ['Bankkosten', 'rabo directpakket, rabo totaalpakket'],
].map(([name, words]) => [name, matcher(words)]);

function matcher(words) {
  const one = w => (w.startsWith('*') ? '' : '(?<!\\p{L})') + w.replaceAll('*', '') + (w.endsWith('*') ? '' : '(?!\\p{L})');
  return new RegExp(words.split(', ').map(one).join('|'), 'u');
}

// Zo noemt RegioBank het in de laatste kolom, en zo heet het hier. 'Salaris' ontbreekt met opzet:
// dat plakt de bank ook op geld dat je van je eigen rekening overmaakt.
const BANK_CATEGORIES = {
  'eten & drinken': 'Eten en drinken', 'gas water & licht': 'Energie en water', 'huur & hypotheek': 'Wonen',
  'internet tv & bellen': 'Internet en telefoon', salaris: null, overig: null,
};

/** Alles waaruit je bij het importeren kunt kiezen, ook wat nog niet bestaat. */
export const suggestedCategories = kind => (kind === 'inkomst'
  ? ['Salaris', 'Toeslagen', 'Teruggaven', 'Cadeaus', 'Rente', 'Verkoop', 'Overig']
  : [...HINTS.map(([name]) => name).filter(n => n !== 'Toeslagen'), 'Sparen', 'Overig']);

/** Naam van de categorie die bij een bankregel past, ook als die categorie nog niet bestaat; null als het gissen is. */
function suggest(r) {
  if (r.kind === 'inkomst' && /(?<!\p{L})(salaris|loon)(?!\p{L})/iu.test(r.text)) return 'Salaris';
  const label = r.bankCategory?.toLowerCase();
  const find = (list, text) => list.find(([, re]) => re.test(payee(text)))?.[0];
  // Bekende namen gaan voor, zodat een winkel bij elke bank in dezelfde categorie komt.
  const name = find(HINTS, r.description) || (label in BANK_CATEGORIES ? BANK_CATEGORIES[label] : r.bankCategory)
    || find(TEXT_HINTS, r.text) || null;
  if (r.kind === 'uitgave') return name === 'Toeslagen' ? 'Belastingen en heffingen' : name === 'Salaris' ? null : name;
  if (/(?<!\p{L})(marktplaats|vinted)(?!\p{L})/iu.test(r.description)) return 'Verkoop';
  if (/belastingdienst/i.test(r.description)) return 'Toeslagen';
  // Geld terug van een winkel of energiebedrijf is geen inkomstensoort op zich.
  return name && name !== 'Toeslagen' ? 'Teruggaven' : name;
}

const days = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 864e5;

/**
 * Verdeelt bankregels in: al geïmporteerd, waarschijnlijk al geboekt (vaste post of zelf ingevoerd), en nieuw.
 * Nieuwe regels zijn gegroepeerd per tegenpartij, zodat je per winkel één categorie kiest.
 * `ownAccounts` zijn de rekeningnummers van het huishouden; geld daartussen is geen inkomen of uitgave.
 */
export function prepare(rows, transactions, categories, ownAccounts = []) {
  const known = new Set(transactions.map(t => t.import_key).filter(Boolean));
  const own = new Set(rows.map(r => r.account));
  const ours = new Set([...own, ...ownAccounts.filter(Boolean).map(iban)]);
  const fresh = rows.filter(r => !known.has(r.import_key)).sort((a, b) => a.date.localeCompare(b.date));

  // Zelf ingevoerd of vast, of al uit de andere bestandssoort (PDF of CSV) gehaald: die hebben een andere sleutel.
  const isPdf = key => key.startsWith('pdf:');
  const sameName = (a, b) => payee(a).startsWith(payee(b)) || payee(b).startsWith(payee(a));
  const mayMatch = (t, r) => !t.import_key
    || (isPdf(t.import_key) !== isPdf(r.import_key) && sameName(t.description, r.description));
  const open = new Set(transactions);

  // Een teruggedraaide incasso en de incasso zelf heffen elkaar op, als ze allebei nog niet geboekt zijn.
  const cancelled = new Set();
  for (const back of fresh.filter(r => r.reversal && r.kind === 'inkomst')) {
    const first = fresh.findLast(r => r.kind === 'uitgave' && !cancelled.has(r) && r.amount_cents === back.amount_cents
      && r.account === back.account && r.other === back.other && sameName(r.description, back.description)
      && r.date <= back.date && days(r.date, back.date) <= 70);
    if (first) cancelled.add(first).add(back);
  }
  const matches = [];
  const groups = new Map();
  const learned = new Map();
  for (const t of [...transactions].sort((a, b) => a.date.localeCompare(b.date))) {
    learned.set(`${t.kind}|${payee(t.description)}`, t.category_id);
  }
  const active = new Map(categories.filter(c => !c.archived).map(c => [c.id, c]));
  // Een categorie die je zelf hebt verwijderd, komt niet terug.
  const pick = (kind, name) => {
    const c = name && categories.find(x => x.kind === kind && x.name.toLowerCase() === name.toLowerCase());
    if (!name || c?.archived) return null;
    return c ? { category_id: c.id } : { category_id: '', new_category: name.slice(0, 40) };
  };

  const skipOf = r => (ours.has(r.other) && r.other !== r.account ? 'transfer' : cancelled.has(r) ? 'cancelled' : '');
  // Eerst overal hetzelfde bedrag, daarna een vaste post die iets anders kost, en dan pas een die flink afwijkt.
  const matchOf = new Map();
  const exact = (t, r) => t.kind === r.kind && t.amount_cents === r.amount_cents && days(t.date, r.date) <= (t.recurring_id ? 5 : 3) && mayMatch(t, r);
  const changed = (t, r) => sameExpected(t, r) && looksLike(t, r);
  for (const fits of [exact, changed, sameExpected]) for (const r of fresh) {
    if (matchOf.has(r) || skipOf(r)) continue;
    const match = [...open].filter(t => fits(t, r)).sort((a, b) => days(a.date, r.date) - days(b.date, r.date))[0];
    if (match) { open.delete(match); matchOf.set(r, match); }
  }

  for (const r of fresh) {
    const skip = skipOf(r);
    const match = matchOf.get(r);
    if (match) {
      matches.push({ row: r, transaction: match });
      continue;
    }
    const name = payee(r.description);
    const id = `${r.kind}|${skip}|${name}`;
    if (!groups.has(id)) {
      const before = learned.get(`${r.kind}|${name}`);
      const sure = active.has(before) ? { category_id: before } : pick(r.kind, suggest(r));
      groups.set(id, {
        name: r.description, kind: r.kind, skip, rows: [], sure: !!sure,
        ...(sure || pick(r.kind, 'Overig') || { category_id: '' }),
      });
    }
    groups.get(id).rows.push(r);
  }
  // Wat nog een keuze nodig heeft staat bovenaan.
  const rank = g => (g.skip ? 2 : g.sure ? 1 : 0);
  return {
    accounts: [...own], known: rows.length - fresh.length, matches,
    groups: [...groups.values()].sort((a, b) => rank(a) - rank(b) || b.rows.length - a.rows.length || a.name.localeCompare(b.name, 'nl')),
  };
}

/** Redenen om te twijfelen of dit het goede bestand is. */
export function warnings(rows, today, ownAccounts = []) {
  const out = [];
  const ours = new Set(ownAccounts.filter(Boolean).map(iban));
  for (const account of new Set(rows.map(r => r.account))) {
    const mine = rows.filter(r => r.account === account);
    const end = account.slice(-4);
    if (ours.size && !ours.has(account)) out.push(`Rekening op ${end} staat niet bij jullie rekeningen.`);
    const dates = mine.map(r => r.date).sort();
    if (dates.at(-1) > today) out.push(`Rekening op ${end} heeft transacties in de toekomst.`);
    else if (days(dates.at(-1), today) > 100) out.push(`De nieuwste transactie van rekening op ${end} is meer dan drie maanden oud.`);
    // Elk eindsaldo is het beginsaldo van een andere regel, op de eerste en laatste na. De volgorde maakt niet uit.
    const count = new Map();
    for (const { saldo } of mine) {
      if (!saldo) continue;
      count.set(saldo[0], (count.get(saldo[0]) || 0) + 1);
      count.set(saldo[1], (count.get(saldo[1]) || 0) - 1);
    }
    if ([...count.values()].filter(n => n > 0).reduce((n, x) => n + x, 0) > 1) {
      out.push(`Het saldo van rekening op ${end} loopt niet door. Er ontbreken misschien transacties.`);
    }
  }
  return out;
}

/** Eerdere imports, nieuwste eerst, om er een ongedaan te kunnen maken. */
export function pastImports(transactions, transfers = []) {
  const all = new Map();
  for (const t of [...transactions, ...transfers]) {
    if (!t.import_id) continue;
    if (!all.has(t.import_id)) all.set(t.import_id, { id: t.import_id, at: '', from: t.date, until: t.date, added: [], linked: 0, transfers: 0 });
    const i = all.get(t.import_id);
    if (t.from_id) {
      i.transfers++;
      if (t.created_at > i.at) i.at = t.created_at;
      continue;
    }
    if (t.import_linked) { i.linked++; continue; }
    i.added.push(t);
    if (t.created_at > i.at) i.at = t.created_at;
  }
  for (const i of all.values()) {
    const dates = i.added.map(t => t.date).sort();
    if (dates.length) [i.from, i.until] = [dates[0], dates.at(-1)];
  }
  return [...all.values()].sort((a, b) => b.at.localeCompare(a.at));
}

/** Is er deze maand nog niets geïmporteerd? Alleen voor wie de import al eens gebruikt heeft. */
export function importDue(transactions, transfers, today) {
  const last = pastImports(transactions, transfers)[0]?.at;
  return !!last && isoDate(new Date(last)).slice(0, 7) < today.slice(0, 7);
}
