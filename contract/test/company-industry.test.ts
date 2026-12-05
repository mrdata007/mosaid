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
      { industries: ['menuiserie'], companyId: 'other' },
      { industries: ['menuiserie'], sector: 'btp' },
    ]) {
      expect(input.safeParse(payload).success, JSON.stringify(payload)).toBe(false);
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
