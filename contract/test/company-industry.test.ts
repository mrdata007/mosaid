import { describe, expect, it } from 'vitest';
import {
  COMPANY_INDUSTRIES,
  companyIndustryGet,
  companySetIndustry,
  onboardingSetLater,
  onboardingStatus,
  planReadOnlyWriteAllowed,
  isPlanReadOp,
  PLAN_BLOCKED_ALLOW,
} from '../src/index.js';

// Zero-width, bidi and BOM controls (U+200B-200F, U+202A-202E, U+2066-2069, U+FEFF).
const INVISIBLE = [0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069, 0xfeff]
  .map((c) => String.fromCodePoint(c));

describe('company industry contract (1370)', () => {
  const input = companySetIndustry.input;

  it('lists the twelve industries the owner can pick', () => {
    expect(COMPANY_INDUSTRIES).toHaveLength(12);
    expect(new Set(COMPANY_INDUSTRIES).size).toBe(12);
  });

  it('accepts one or several industries with one primary and an optional free text on autre', () => {
    expect(input.parse({ industries: ['menuiserie'] })).toEqual({ industries: ['menuiserie'] });
    expect(input.parse({ industries: ['menuiserie', 'peinture'], primary: 'peinture' })).toMatchObject({ primary: 'peinture' });
    expect(input.parse({ industries: ['autre'], detail: '  Marbrerie  ' })).toMatchObject({ detail: 'Marbrerie' });
    expect(input.parse({ industries: [] })).toEqual({ industries: [] });
  });

  it('rejects an unknown code, a missing or foreign primary, duplicates, a stray detail and caller identities', () => {
    for (const payload of [
      { industries: ['forge'] },
      { industries: ['menuiserie', 'peinture'] },
      { industries: ['menuiserie'], primary: 'peinture' },
      { industries: [], primary: 'peinture' },
      { industries: ['menuiserie', 'menuiserie'], primary: 'menuiserie' },
      { industries: ['menuiserie'], detail: 'Marbrerie' },
      { industries: ['autre'], detail: 'x'.repeat(81) },
      { industries: ['autre'], detail: ' ' },
      { industries: ['autre'], detail: 'a\nb' },
      ...INVISIBLE.flatMap((ch) => [`Marb${ch}rerie`, `${ch}Marbrerie`, `Marbrerie${ch}`].map((detail) => ({ industries: ['autre'], detail }))),
      { industries: ['menuiserie'], companyId: 'other' },
      { industries: ['menuiserie'], sector: 'btp' },
    ]) {
      expect(input.safeParse(payload).success, JSON.stringify(payload)).toBe(false);
    }
  });

  it('still accepts accented and Arabic free text (only invisible controls are banned)', () => {
    for (const detail of ['Marbrerie', 'Menuiserie alu \u00e9l\u00e9gante', '\u0646\u062c\u0627\u0631\u0629 \u0623\u0644\u0645\u0646\u064a\u0648\u0645']) {
      expect(input.safeParse({ industries: ['autre'], detail }).success, detail).toBe(true);
    }
  });

  it('cannot carry a sector or pack field through the read answer', () => {
    const answer = { industries: ['menuiserie'], primary: 'menuiserie', detail: null, suggested: null };
    expect(companyIndustryGet.output.safeParse(answer).success).toBe(true);
    expect(companyIndustryGet.output.safeParse({ ...answer, sectors: ['btp'] }).success).toBe(false);
  });

  it('adds the industry step to the guide and lets a limited account skip it, never write it', () => {
    expect(onboardingSetLater.input.safeParse({ key: 'industry', later: true }).success).toBe(true);
    const step = { key: 'industry', state: 'open', destinations: ['industry'] };
    const rest = ['company', 'data', 'team', 'document', 'phone'].map((key) => ({ key, state: 'open', destinations: ['company'] }));
    const six = { isOwner: true, hidden: false, steps: [step, ...rest], done: 0, total: 6 };
    expect(onboardingStatus.output.safeParse(six).success).toBe(true);
    expect(onboardingStatus.output.safeParse({ ...six, steps: [...six.steps, step], total: 7 }).success).toBe(false);
    expect(isPlanReadOp('company.industry_get')).toBe(true);
    expect(isPlanReadOp('company.set_industry')).toBe(false);
    expect(PLAN_BLOCKED_ALLOW).not.toContain('company.set_industry');
    expect(planReadOnlyWriteAllowed('company.set_industry', {})).toBe(false);
  });
});
