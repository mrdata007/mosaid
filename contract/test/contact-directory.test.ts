import { describe, expect, it } from 'vitest';
import { contactClassificationSave, contactDirectorySave } from '../src/ops/contact-directory.js';

const id = 'd3d4f231-5a7d-41a4-b000-000000000096';
const create = { clientEventId: id, target: { id: null, revision: null } };
const withDetails = (details: object) => ({ ...create, entry: { name: 'TEST', active: true, details } });

describe('Contact directory', () => {
  it.each([
    { kind: 'tag', color: 11 },
    { kind: 'title', abbreviation: 'Mme' },
    { kind: 'industry', fullName: 'Industrie du bois' },
    { kind: 'country', code: 'MA' },
    { kind: 'region', code: '01', countryId: id },
    { kind: 'country_group', countryIds: [id] },
    { kind: 'bank', countryId: id, bic: 'TESTMA12XXX' },
  ])('keeps $kind data and ties each update to a revision', (details) => {
    const input = withDetails(details);
    expect(contactDirectorySave.input.parse(input)).toEqual(input);
    expect(contactDirectorySave.input.safeParse({ ...input, target: { id, revision: 2 } }).success).toBe(true);
    expect(contactDirectorySave.input.safeParse({ ...input, target: { id, revision: null } }).success).toBe(false);
  });

  it.each([
    { kind: 'tag', color: 12 },
    { kind: 'title', abbreviation: ' ' },
    { kind: 'industry', fullName: '' },
    { kind: 'country', code: 'ß' },
    { kind: 'region', code: '01' },
    { kind: 'country_group', countryIds: [id, id.toUpperCase()] },
    { kind: 'bank', countryId: id, bic: '1234' },
    { kind: 'bank', countryId: id, bic: null, rib: '1234' },
  ])('rejects invalid $kind details', (details) => {
    expect(contactDirectorySave.input.safeParse(withDetails(details)).success).toBe(false);
  });

  it('requires a country before assigning a region and rejects repeated tags', () => {
    const classification = { tagIds: [id], regionId: id, countryId: id, titleId: null, industryId: null, bankId: null };
    const input = { clientEventId: id, partner: { id, kind: 'supplier' }, revision: null, classification };
    expect(contactClassificationSave.input.parse(input)).toEqual(input);
    for (const invalid of [{ countryId: null }, { tagIds: [id, id] }]) {
      expect(contactClassificationSave.input.safeParse({ ...input, classification: { ...classification, ...invalid } }).success).toBe(false);
    }
  });
});
