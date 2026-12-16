import { describe, expect, it } from 'vitest';
import { PERMISSION_CODES } from '../../permissions';
import { APPS, findAction, firstAction, grantsAction, grantsApp, visibleApps, visibleMenu } from '../../registry';
import { FINANCE } from '../app';

describe('Mosaid Finance navigation', () => {
  const allowed = new Set(['finance:enabled', 'finance:weekly']);
  const resume = FINANCE.actions.resume!;

  it('requires the company capability even when every assignable permission is granted', () => {
    const codes = new Set(PERMISSION_CODES);
    expect(grantsApp(codes, FINANCE)).toBe(false);
    expect(grantsAction(codes, resume)).toBe(false);
    expect(visibleApps(APPS, codes)).not.toContain(FINANCE);
    expect(firstAction(FINANCE, codes)).toBeNull();
  });

  it('opens the weekly summary directly from the launcher', () => {
    expect(visibleApps(APPS, allowed)).toContain(FINANCE);
    expect(firstAction(FINANCE, allowed)).toBe('resume');
    expect(findAction(APPS, 'finance', 'resume')).toEqual({ app: FINANCE, action: resume });
    expect(visibleMenu(FINANCE, allowed).map(n => n.action)).toEqual(['resume']);
  });

  it('requires the receivables grant even for a user with a weekly summary', () => {
    const action = FINANCE.actions.creances!;
    expect(grantsAction(allowed, action)).toBe(false);
    const collector = new Set([...allowed, 'finance:receivables']);
    expect(findAction(APPS, 'finance', 'creances')).toEqual({ app: FINANCE, action });
    expect(visibleMenu(FINANCE, collector).map(n => n.action)).toEqual(['resume', 'creances']);
    expect(firstAction(FINANCE, collector)).toBe('resume');
  });

  it('offers cheques and LCN only to users with portfolio access', () => {
    const action = FINANCE.actions.instruments!;
    expect(grantsAction(allowed, action)).toBe(false);
    const portfolio = new Set([...allowed, 'finance:exposure']);
    expect(findAction(APPS, 'finance', 'instruments')).toEqual({ app: FINANCE, action });
    expect(visibleMenu(FINANCE, portfolio).map(n => n.action)).toEqual(['resume', 'instruments']);
    portfolio.add('finance:receivables');
    expect(visibleMenu(FINANCE, portfolio).map(n => n.action)).toEqual(['resume', 'creances', 'instruments']);
  });

  it('keeps the customer route and menu out of the replica', () => {
    expect(findAction(APPS, 'finance', 'resume', true)).toBeNull();
    expect(visibleMenu(FINANCE, allowed, true)).toEqual([]);
  });
});
