import { CONSTRUCTION_PACK_CODES } from '@erp/contract';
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

  it('opens the cash page directly when it is the only permitted page', () => {
    const cash = new Set(['finance:enabled', 'finance:cash']);
    expect(visibleApps(APPS, cash)).toContain(FINANCE);
    expect(firstAction(FINANCE, cash)).toBe('tresorerie');
    expect(visibleMenu(FINANCE, cash).map(n => n.action)).toEqual(['tresorerie']);
    expect(grantsAction(allowed, FINANCE.actions.tresorerie!)).toBe(false);
    expect(grantsAction(cash, resume)).toBe(false);
    expect(visibleApps(APPS, new Set(['finance:enabled']))).not.toContain(FINANCE);
  });

  it('keeps permitted pages in order and outside the replica', () => {
    const full = new Set([...allowed, 'finance:cash']);
    expect(visibleMenu(FINANCE, full).map(n => n.action)).toEqual(['resume', 'tresorerie']);
    full.add('finance:receivables');
    full.add('finance:exposure');
    const actions = ['resume', 'creances', 'instruments', 'tresorerie'];
    expect(visibleMenu(FINANCE, full).map(n => n.action)).toEqual(actions);
    expect(firstAction(FINANCE, full)).toBe('resume');
    for (const action of actions) expect(findAction(APPS, 'finance', action, true)).toBeNull();
    expect(visibleMenu(FINANCE, full, true)).toEqual([]);
  });

  it('opens the fiscal view on the server\'s own answer and VAT access, never on a construction code', () => {
    const action = FINANCE.actions.fiscalite!;
    expect(grantsAction(new Set(['finance:taxSocial']), action)).toBe(false);
    expect(grantsAction(new Set(['vat.view']), action)).toBe(false);
    // Cash and VAT without the server's yes (a role that does not see every site): closed, with or without the pack.
    expect(grantsAction(new Set(['finance:cash', 'vat.view', 'sites.view_all']), action)).toBe(false);
    // The construction pack takes its codes out of me.permissions: no page of Finance may ask for one.
    for (const a of Object.values(FINANCE.actions)) expect(a.needs.filter(c => CONSTRUCTION_PACK_CODES.includes(c))).toEqual([]);
    const all = new Set(['finance:enabled', 'finance:cash', 'finance:taxSocial', 'vat.view']);
    expect(grantsAction(all, action)).toBe(true);
    expect(firstAction(FINANCE, all)).toBe('tresorerie');
    expect(findAction(APPS, 'finance', 'fiscalite', true)).toBeNull();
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

  it('requires cash access and both bank and ledger reads for reconciliation', () => {
    const action = FINANCE.actions.rapprochement!;
    const codes = new Set(['finance:enabled', 'finance:cash', 'bank.view', 'ledger.view']);
    expect(grantsAction(codes, action)).toBe(true);
    for (const code of ['finance:cash', 'bank.view', 'ledger.view']) {
      expect(grantsAction(new Set([...codes].filter(x => x !== code)), action)).toBe(false);
    }
    expect(grantsAction(new Set([...codes, 'sites.view']), action)).toBe(false);
  });

  it('keeps the customer route and menu out of the replica', () => {
    expect(findAction(APPS, 'finance', 'resume', true)).toBeNull();
    expect(visibleMenu(FINANCE, allowed, true)).toEqual([]);
  });
});
