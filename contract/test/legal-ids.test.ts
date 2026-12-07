// The four Moroccan legal ids (0197): one rule, legal-ids.ts. ICE strict 15 digits; IF / RC / patente
// digits within wide bounds (refusal), unusual length = a French warning only; header synonyms for the import.
import { describe, expect, it } from 'vitest';
import {
  customersCreate,
  customersUpdate,
  CompanyLegalInput,
  foldHeader,
  LEGAL_ID_HEADER_SYNONYMS,
  LEGAL_ID_KINDS,
  LEGAL_ID_RULES,
  legalIdError,
  legalIdForHeader,
  legalIdHint,
  legalIdProblem,
  splitTradeRegister,
  legalIdWarning,
  normalizeLegalId,
  rcCityWarning,
  suppliersCreate,
} from '../src/index.js';

describe('normalizeLegalId', () => {
  it('removes spaces (also non-breaking), dots and dashes, nothing else', () => {
    expect(normalizeLegalId(' 12.345-678 ')).toBe('12345678');
    expect(normalizeLegalId('12 345 678')).toBe('12345678');
    expect(normalizeLegalId('IF 123')).toBe('IF123');
  });
});

describe('hard rule (the server refuses the same)', () => {
  it('ICE: exactly 15 digits', () => {
    expect(legalIdProblem('ice', '001234567000089')).toBeNull();
    expect(legalIdProblem('ice', '001 234 567 000 089')).toBeNull();
    expect(legalIdProblem('ice', '00123456700008')).toBe('too_short');
    expect(legalIdProblem('ice', '0012345670000891')).toBe('too_long');
    expect(legalIdProblem('ice', '00123456700008A')).toBe('not_digits');
    expect(legalIdProblem('ice', '000000000000000')).toBe('repeated_digit');
    expect(legalIdProblem('ice', '111111111111111')).toBe('repeated_digit');
    expect(legalIdProblem('ice', '000 000 000 000 000')).toBe('repeated_digit');
    expect(legalIdError('ice', '123')).toBe("L'ICE doit avoir 15 chiffres.");
    expect(legalIdError('ice', '000000000000000')).toBe("L'ICE ne peut pas être composé d'un seul chiffre répété.");
  });

  it('IF 6-10, RC 1-10, patente 5-12 digits; letters refused; empty = none', () => {
    const cases: [Parameters<typeof legalIdProblem>[0], string, ReturnType<typeof legalIdProblem>][] = [
      ['taxId', '123456', null],
      ['taxId', '1234567890', null],
      ['taxId', '12345', 'too_short'],
      ['taxId', '12345678901', 'too_long'],
      ['taxId', 'IF-1234567', 'not_digits'],
      ['tradeRegister', '5', null],
      ['tradeRegister', '1234567890', null],
      ['tradeRegister', '12345678901', 'too_long'],
      ['tradeRegister', 'RC 1234', 'not_digits'],
      ['professionalTax', '12345', null],
      ['professionalTax', '123456789012', null],
      ['professionalTax', '1234', 'too_short'],
      ['professionalTax', '1234567890123', 'too_long'],
      ['professionalTax', '', null],
    ];
    for (const [k, v, want] of cases) expect([k, v, legalIdProblem(k, v)]).toEqual([k, v, want]);
    expect(legalIdError('tradeRegister', 'RC 12')).toBe('RC : uniquement des chiffres (1 à 10).');
    expect(legalIdError('taxId', '12345')).toBe('IF : 5 chiffres, il en faut 6 à 10.');
  });

  it('bounds are wide: every usual range sits inside its hard range', () => {
    for (const k of LEGAL_ID_KINDS) {
      const r = LEGAL_ID_RULES[k];
      expect(r.min <= r.usualMin && r.usualMin <= r.usualMax && r.usualMax <= r.max).toBe(true);
    }
  });
});

describe('soft rule (warning, never a refusal)', () => {
  it('usual lengths: nothing; unusual but accepted: French warning; refused: no warning (the error says it)', () => {
    expect(legalIdWarning('taxId', '12345678')).toBeNull();
    expect(legalIdWarning('taxId', '123456789')).toBe("IF inhabituel : 9 chiffres (d'habitude 7 à 8). Vérifiez le numéro.");
    expect(legalIdWarning('tradeRegister', '5')).toBe("RC inhabituel : 1 chiffres (d'habitude 2 à 7). Vérifiez le numéro.");
    expect(legalIdWarning('professionalTax', '12345')).toMatch(/^Patente inhabituel/);
    expect(legalIdWarning('professionalTax', '50123456')).toBeNull();
    expect(legalIdWarning('taxId', '12')).toBeNull();
    expect(legalIdWarning('ice', '001234567000089')).toBeNull();
    expect(legalIdHint('taxId', '12')).toBe('IF : 2 chiffres, il en faut 6 à 10.');
    expect(legalIdHint('taxId', '123456789')).toMatch(/^IF inhabituel/);
  });

  it('RC without its court city: warning', () => {
    expect(rcCityWarning('12345', '')).toMatch(/^RC sans ville/);
    expect(rcCityWarning('12345', 'Casablanca')).toBeNull();
    expect(rcCityWarning('', '')).toBeNull();
  });
});

describe('zod: partners and the company use the same rule', () => {
  it('customers / suppliers create and update', () => {
    const ok = { name: 'Atlas', legal: { ice: '001 234 567 000 089', taxId: '12.345.678', tradeRegister: '4567', tradeRegisterCity: 'Fès', professionalTax: '123456789' } };
    expect(customersCreate.input.safeParse(ok).success).toBe(true);
    expect(suppliersCreate.input.safeParse(ok).success).toBe(true);
    // unusual but within the wide bounds: accepted
    expect(customersCreate.input.safeParse({ name: 'A', legal: { tradeRegister: '1234567890' } }).success).toBe(true);
    for (const legal of [{ tradeRegister: 'RC12' }, { tradeRegister: '12345678901' }, { taxId: 'IF-1' }, { professionalTax: '1234' }, { ice: '12AB' }, { tradeRegisterCity: 'x'.repeat(61) }]) {
      expect([legal, customersCreate.input.safeParse({ name: 'A', legal }).success]).toEqual([legal, false]);
    }
    const id = '6f1d2c3b-4a59-4e8f-9a7b-1c2d3e4f5a6b';
    expect(customersUpdate.input.safeParse({ customerId: id, fields: { tradeRegister: '4567', professionalTax: null } }).success).toBe(true);
    expect(customersUpdate.input.safeParse({ customerId: id, fields: { tradeRegister: 'abc' } }).success).toBe(false);
  });

  it('company legal input: same bounds, dots / dashes allowed', () => {
    expect(CompanyLegalInput.safeParse({ taxId: '12.345.678', tradeRegister: '4567', professionalTax: '123-456-78' }).success).toBe(true);
    expect(CompanyLegalInput.safeParse({ taxId: '12345' }).success).toBe(false);
    expect(CompanyLegalInput.safeParse({ ice: '12345678901234' }).success).toBe(false);
  });
});

describe('header synonyms (Excel import)', () => {
  it('French, short and Arabic headers map to the id', () => {
    const want: [string, string][] = [
      ['RC', 'tradeRegister'],
      ['N° RC', 'tradeRegister'],
      ['n° rc', 'tradeRegister'],
      ['Num RC', 'tradeRegister'],
      ['Registre de commerce', 'tradeRegister'],
      ['REGISTRE DU COMMERCE', 'tradeRegister'],
      ['السجل التجاري', 'tradeRegister'],
      ['السجل التجاري (RC)', 'tradeRegister'],
      ['المعرف الجبائي', 'taxId'],
      ['التعريف الضريبي (IF)', 'taxId'],
      ['الرسم المهني (TP)', 'professionalTax'],
      ['التعريف الموحد للمقاولة (ICE)', 'ice'],
      ['المعرف الموحد للمقاولة', 'ice'],
      ['IF', 'taxId'],
      ['N° IF', 'taxId'],
      ['Identifiant fiscal', 'taxId'],
      ['التعريف الضريبي', 'taxId'],
      ['Patente', 'professionalTax'],
      ['TP', 'professionalTax'],
      ['Taxe professionnelle', 'professionalTax'],
      ['الضريبة المهنية', 'professionalTax'],
      ['ICE', 'ice'],
      ['N° ICE', 'ice'],
      ['Ville du RC', 'tradeRegisterCity'],
    ];
    for (const [h, k] of want) expect([h, legalIdForHeader(h)]).toEqual([h, k]);
    expect(legalIdForHeader('Nom')).toBeNull();
    expect(legalIdForHeader('Ville')).toBeNull();
  });

  it('no synonym belongs to two ids once folded', () => {
    const seen = new Map<string, string>();
    for (const [k, list] of Object.entries(LEGAL_ID_HEADER_SYNONYMS)) {
      for (const s of list) {
        const f = foldHeader(s);
        expect([s, seen.get(f) ?? k]).toEqual([s, k]);
        seen.set(f, k);
      }
    }
  });
});

describe('splitTradeRegister (BUG-5): an RC cell with its court city', () => {
  it.each([
    ['1001 Rabat', '1001', 'Rabat'],
    ['123456 Casablanca', '123456', 'Casablanca'],
    ['RC 4567/Rabat', '4567', 'Rabat'],
    ['4567 - Rabat', '4567', 'Rabat'],
    ['4567 – Rabat', '4567', 'Rabat'],
    ['RC 123456 - Tribunal de Casablanca', '123456', 'Casablanca'],
    ['R.C. n° 98765, Fès', '98765', 'Fès'],
    ['Registre de commerce : 1234 Tanger', '1234', 'Tanger'],
    ['12 345 Kénitra', '12345', 'Kénitra'],
    ['RC 4567', '4567', null],
    ['  777  ', '777', null],
  ])('%s -> number %s, city %s', (raw, number, city) => {
    expect(splitTradeRegister(raw)).toEqual({ number, city });
  });

  it.each(['Rabat', 'abc 123', '1001 Rabat 12', 'RC ???', '', '1001 / ???', `1001 ${'x'.repeat(61)}`])('junk %j -> null (still refused)', (raw) => {
    expect(splitTradeRegister(raw)).toBeNull();
  });

  it('the number is judged by the RC rule afterwards (too long stays refused)', () => {
    const s = splitTradeRegister('12345678901 Rabat');
    expect(s).toEqual({ number: '12345678901', city: 'Rabat' });
    expect(legalIdProblem('tradeRegister', s!.number)).toBe('too_long');
  });
});
