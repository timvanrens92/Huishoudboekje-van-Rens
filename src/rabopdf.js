// PDF-afschrift van Rabobank lezen, voor wie alleen de Rabo App gebruikt. Getest in tests/rabopdf.test.js.
// Een PDF kent geen kolommen, alleen losse stukjes tekst met een plek. Daarom wordt een afschrift alleen
// geaccepteerd als alle gevonden bedragen precies optellen tot de totalen die Rabobank er zelf boven zet.
import { parseAmount } from './lib.js';

const AMOUNT = String.raw`\d{1,3}(?:\.\d{3})*,\d\d`;
const TRANSACTION = new RegExp(String.raw`^(\d\d-\d\d(?:-\d{4})?)\s+([a-zA-Z]{2})\s+(?:(.*?)\s+)?(${AMOUNT})$`);
const IBAN = /\b[A-Z]{2}\d\d ?[A-Z]{4}(?: ?\d){10}\b/;
const cents = s => parseAmount(s) ?? 0; // parseAmount geeft null bij 0,00
const sum = list => list.reduce((n, t) => n + t.amount_cents, 0);

/** Haalt per bladzijde de stukjes tekst met hun plek uit een PDF. */
export async function pdfPages(buffer) {
  const [pdfjs, worker] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const task = pdfjs.getDocument({ data: new Uint8Array(buffer), verbosity: 0 });
  try {
    const pdf = await task.promise;
    const pages = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const { items } = await (await pdf.getPage(i)).getTextContent();
      pages.push(items.filter(t => t.str?.trim()).map(t => ({
        str: t.str.trim(), x: t.transform[4], y: t.transform[5], right: t.transform[4] + t.width,
      })));
    }
    return pages;
  } finally { await task.destroy(); }
}

/** Stukjes op dezelfde hoogte vormen een regel, van boven naar beneden; een tab staat voor een brede tussenruimte. */
function toLines(items) {
  const lines = [];
  for (const t of [...items].sort((a, b) => b.y - a.y)) {
    const line = lines.at(-1);
    if (line && line.y - t.y < 3) line.items.push(t); else lines.push({ y: t.y, items: [t] });
  }
  return lines.map(({ items: row }) => {
    row.sort((a, b) => a.x - b.x);
    let text = '';
    row.forEach((t, i) => {
      const gap = i ? t.x - row[i - 1].right : 0;
      text += (gap > 8 ? '\t' : gap > 0.8 ? ' ' : '') + t.str;
    });
    return { text, items: row, right: row.at(-1).right };
  });
}

function readStatement(pages) {
  const lines = pages.flatMap(toLines);
  const found = lines.map((line, i) => ({ line, i, m: TRANSACTION.exec(line.text) })).filter(t => t.m);
  const head = lines.slice(0, found[0]?.i ?? lines.length);
  const headText = head.map(l => l.text).join('\n');
  const own = IBAN.exec(headText)?.[0];
  // Bovenaan staan de begindatum, de einddatum en daarna pas de dag waarop het afschrift is gemaakt.
  const dates = [...headText.matchAll(/\b(\d\d)-(\d\d)-(\d{4})\b/g)].map(m => `${m[3]}-${m[2]}-${m[1]}`).sort();
  const totals = new Set([...headText.matchAll(new RegExp(AMOUNT, 'g'))].map(m => cents(m[0])));
  // Zonder namen of bedragen, zodat je dit veilig kan doorgeven als er iets misgaat.
  const fail = why => new Error(`${why} Er is niets geïmporteerd. (Code: ${pages.length}-${lines.length}-${found.length}-${dates.length}-${totals.size}-${own ? 1 : 0})`);
  if (!own || dates.length < 2 || totals.size < 2) throw fail('De indeling van deze PDF herken ik niet.');

  const near = (iso, days) => new Date(Date.parse(iso) + days * 864e5).toISOString().slice(0, 10);
  const [from, until] = [near(dates[0], -7), near(dates[1], 7)];
  const toDate = s => {
    const [d, m, y] = s.split('-');
    if (y) return `${y}-${m}-${d}`;
    const fits = [];
    for (let year = Number(from.slice(0, 4)); year <= Number(until.slice(0, 4)); year++) {
      const date = `${year}-${m}-${d}`;
      if (date >= from && date <= until) fits.push(date);
    }
    return fits.length === 1 ? fits[0] : null;
  };

  const rows = found.map(({ line, i, m: [, day, , middle = '', amount] }) => {
    const cells = middle.split('\t');
    let other = '';
    if (/^[A-Z]{2}\d\d[A-Z0-9]{10,30}$/.test(cells[0].replaceAll(' ', ''))) other = cells.shift();
    let name = cells.join(' ');
    const loose = !other && IBAN.exec(name);
    if (loose?.index === 0) { [other] = loose; name = name.slice(other.length); }
    const next = lines[i + 1];
    if (!name.trim() && next && !TRANSACTION.test(next.text)) name = next.text;
    return {
      account: own.replaceAll(' ', ''), other: other.replaceAll(' ', ''), date: toDate(day), amount_cents: cents(amount),
      description: name.replace(/\s+/g, ' ').trim().slice(0, 200) || 'Onbekend', ref: '', source: 'pdf', right: line.right,
    };
  });
  if (rows.some(r => !r.date)) throw fail('Ik kan niet zien uit welk jaar elke transactie is. Kies een periode van hooguit een jaar.');

  // Afgeschreven staat in de linker bedragkolom, bijgeschreven in de rechter.
  const split = edge => [rows.filter(r => r.right <= edge), rows.filter(r => r.right > edge)];
  const fits = ([off, on]) => totals.has(sum(off)) && totals.has(sum(on));
  const column = lines.flatMap(l => l.items).find(t => /bedrag bij|^bij\b|\(credit\)/i.test(t.str));
  let parts = column && split(column.x);
  if (!parts || !fits(parts)) {
    // Kolomkop niet gevonden: neem de enige verdeling waarbij de totalen kloppen.
    const options = [0, ...new Set(rows.map(r => r.right))].map(split).filter(fits)
      .filter((o, i, all) => all.findIndex(p => p[0].length === o[0].length) === i);
    if (options.length !== 1) throw fail('De bedragen in deze PDF tellen niet op tot de totalen van Rabobank.');
    [parts] = options;
  }
  const [off] = parts;
  return rows.map(r => ({ ...r, right: undefined, kind: off.includes(r) ? 'uitgave' : 'inkomst' }))
    .filter(r => r.amount_cents);
}

/** Leest alle afschriften in de PDF; elk afschrift begint op blad "1 van …". */
export function readRaboPdf(pages) {
  if (!pages.flat().length) throw new Error('In deze PDF staat geen leesbare tekst, bijvoorbeeld omdat het een scan is.');
  if (!pages.flat().some(t => /rabo/i.test(t.str))) throw new Error('Van PDF\'s lees ik alleen die van Rabobank. Kies bij je andere bank voor CSV.');
  const statements = [];
  for (const page of pages) {
    if (!statements.length || toLines(page).some(l => /(^|\s)1 van \d+(\s|$)/.test(l.text))) statements.push([]);
    statements.at(-1).push(page);
  }
  return { rows: statements.flatMap(readStatement), bad: 0 };
}
