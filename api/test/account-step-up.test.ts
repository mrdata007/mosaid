// Account security keeps a fresh 5-minute PIN; business step-up ops get the 60-minute sliding window.
// The HTTP behaviour is in auth.test.ts ("account security keeps a FRESH PIN"); here the pure gate.
import { describe, expect, it } from 'vitest';
import { ACCOUNT_STEP_UP_MS, ACCOUNT_STEP_UP_OPS, checkCaller, STEP_UP_MS, type Session } from '../src/executor.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../src/registry/index.js';

const NOW = new Date('2026-11-21T12:00:00Z');
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000);
const session = (pinMin: number, renewedMin: number | null = null): Session => ({
  userId: 'u',
  companyId: 'c',
  deviceId: 'd',
  isShop: false,
  pinVerifiedAt: ago(pinMin),
  stepUpRenewedAt: renewedMin === null ? null : ago(renewedMin),
});
const gate = (s: Session, name: string) => {
  try {
    checkCaller(s, { name, stepUp: true, shop: false }, NOW);
    return 'ok';
  } catch (e) {
    return (e as { code?: string }).code;
  }
};

describe('step-up windows', () => {
  it('5 minutes for account security, 60 for business', () => {
    expect(ACCOUNT_STEP_UP_MS).toBe(5 * 60_000);
    expect(STEP_UP_MS).toBe(60 * 60_000);
  });

  it('every account-security op exists and is a step-up op', () => {
    for (const name of ACCOUNT_STEP_UP_OPS) {
      const e = REGISTRY.get(name) ?? INTERNAL_REGISTRY.get(name);
      expect([name, e?.op.stepUp]).toEqual([name, true]);
    }
  });

  it('a 6-minute-old PIN: refused for account ops, accepted for a business op', () => {
    for (const name of ACCOUNT_STEP_UP_OPS) expect([name, gate(session(6), name)]).toEqual([name, 'pin_required']);
    expect(gate(session(6), 'employees.set_wage')).toBe('ok');
    expect(gate(session(4), 'people.reset_pin')).toBe('ok');
  });

  it('the admin rights ops are account security too (PIN review ruling)', () => {
    for (const name of ['people.set_role', 'roles.set_permissions', 'roles.create', 'roles.set_active', 'people.create', 'people.create_shop', 'people.set_active', 'devices.revoke', 'company.set_ai_connectors', 'company.set_ai_drafts', 'people.issue_credentials', 'company.owner_transfer_request', 'company.owner_transfer_confirm']) {
      expect([name, ACCOUNT_STEP_UP_OPS.has(name)]).toEqual([name, true]);
    }
    // PIN reduction 2026-12-04: the safe direction asks no PIN at all (withdrawing an unused code, cancelling a pending transfer)
    for (const name of ['enrolments.cancel', 'company.owner_transfer_cancel']) {
      expect([name, ACCOUNT_STEP_UP_OPS.has(name), (REGISTRY.get(name) ?? INTERNAL_REGISTRY.get(name))?.op.stepUp]).toEqual([name, false, false]);
    }
  });

  it('F4 (MCP go-live review): the "Brouillons autorisés" switch needs a PIN typed in the last 5 minutes, not the 60-minute window', () => {
    expect(REGISTRY.get('company.set_ai_drafts')?.op.stepUp).toBe(true);
    expect(ACCOUNT_STEP_UP_OPS.has('company.set_ai_drafts')).toBe(true);
    expect(gate(session(4), 'company.set_ai_drafts')).toBe('ok');
    expect(gate(session(6), 'company.set_ai_drafts')).toBe('pin_required');
    // 30-minute-old PIN, window renewed by a business op a minute ago: still asked again
    expect(gate(session(30, 1), 'company.set_ai_drafts')).toBe('pin_required');
  });

  it('a business renewal never counts for account ops; it does for business ops', () => {
    expect(gate(session(30, 1), 'people.reset_pin')).toBe('pin_required');
    // 6-minute-old PIN, window renewed by a business op a minute ago: the rights ops still ask.
    expect(gate(session(6, 1), 'people.set_role')).toBe('pin_required');
    expect(gate(session(6, 1), 'roles.set_permissions')).toBe('pin_required');
    expect(gate(session(90, 59), 'employees.set_wage')).toBe('ok');
    expect(gate(session(90, 61), 'employees.set_wage')).toBe('pin_required');
  });

  it('FW1 (MOS-UX-003): switching official invoicing on asks a PIN typed in the last 5 minutes, never the business window', () => {
    // the contract declares it step-up; the gate keeps it fresh (it starts legal numbering and locks the format for good)
    expect(REGISTRY.get('company.set_invoicing_live')?.op.stepUp).toBe(true);
    expect(ACCOUNT_STEP_UP_OPS.has('company.set_invoicing_live')).toBe(true);
    // a PIN typed 30 minutes ago, the window renewed by a business op a minute ago: asked again
    expect(gate(session(30, 1), 'company.set_invoicing_live')).toBe('pin_required');
    expect(gate(session(6), 'company.set_invoicing_live')).toBe('pin_required');
    expect(gate(session(4), 'company.set_invoicing_live')).toBe('ok');
    // the other owner switch (the number format) keeps the business window
    expect(gate(session(30, 1), 'company.set_invoice_number_format')).toBe('ok');
  });
});
