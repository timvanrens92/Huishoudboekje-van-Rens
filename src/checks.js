// Controles of de cijfers compleet zijn.
// Zonder browser of database; getest in tests/checks.test.js.
import { monthOf } from './lib.js';

/**
 * Maanden waarvan het bankbestand van een betaalrekening ontbreekt: Map van maand naar rekeningen.
 * Van elke overboeking hebben beide rekeningen een bankregel. Kennen we die van de ene kant wel en zit er van de
 * andere rekening die maand geen enkele bij, dan is dat bestand nog niet ingelezen.
 */
export function missingFiles(transfers, accounts, today) {
  const read = new Set(), wanted = new Map();
  for (const t of transfers) {
    const month = monthOf(t.date);
    if (month >= monthOf(today)) continue; // deze maand kan nog niet compleet zijn
    for (const [id, own, other] of [[t.from_id, t.key_out, t.key_in], [t.to_id, t.key_in, t.key_out]]) {
      const a = accounts.find(x => x.id === id);
      if (a?.kind !== 'betaal' || !a.iban) continue; // alleen daar staan inkomsten en uitgaven op
      if (own) read.add(`${month}|${a.id}`);
      else if (other) wanted.set(`${month}|${a.id}`, { month, a });
    }
  }
  const out = new Map();
  for (const [key, { month, a }] of wanted) if (!read.has(key)) out.set(month, [...(out.get(month) ?? []), a]);
  return out;
}
