import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { loadPack } from '../src/load.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const commun = () => loadPack(join(root, 'commun'));

describe('commun pack: cheque', () => {
  const cheque = () => commun().doc_types.find((d) => d.code === 'cheque');

  it('has a cheque doc type', () => {
    expect(cheque()).toBeDefined();
  });

  it('has the expected fields with the right kinds', () => {
    const f = new Map(cheque()!.fields.map((x) => [x.key, x]));
    const want: Record<string, string> = {
      montant_chiffres: 'amount_centimes',
      montant_lettres: 'text',
      beneficiaire: 'text',
      lieu_emission: 'text',
      date_emission: 'date',
      banque: 'text',
      agence: 'text',
      serie_numero: 'text',
      non_endossable: 'text',
    };
    for (const [k, kind] of Object.entries(want)) expect(f.get(k)?.kind, k).toBe(kind);
    expect(f.get('montant_chiffres')!.required).toBe(true);
  });

  it('field keys carry no _bp or _centimes', () => {
    for (const f of cheque()!.fields) expect(f.key).not.toMatch(/_bp|_centimes/);
  });

  it('has no account-number field and no checks', () => {
    for (const f of cheque()!.fields) expect(f.key).not.toMatch(/compte/);
    expect(cheque()!.checks).toEqual([]);
  });

  it('is version 1.2.1 and looks_like describes both banks', () => {
    expect(commun().version).toBe('1.2.1');
    const t = cheque()!.looks_like;
    expect(t).toMatch(/Société Générale/);
    expect(t).toMatch(/Banque Populaire/);
  });
});
