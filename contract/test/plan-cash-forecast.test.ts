// 2026-12-18 (owner): the cash forecast is sold in Pro and Marchés only. On Atelier (Basic) every forecast op is
// refused, reads included (the exception to the 2026-11-21 old-data-readable rule); Pro and Marchés run it.
import { describe, expect, it } from 'vitest';
import { isPlanReadOp, planGateFor, planNoReadWhenLocked, requiredPlanForOp, PLAN_NO_READ_WHEN_LOCKED_OPS } from '../src/index.js';

const FORECAST_OPS = [
  'cash_forecast.get',
  'money.cash_thirteen_weeks',
  'cash_recurring.list',
  'cash_recurring.create',
  'cash_recurring.update',
  'cash_recurring.archive',
  'company.set_cash_forecast',
];

describe('cash forecast plan gate (2026-12-18)', () => {
  it.each(FORECAST_OPS)('%s needs Pro and gets no read on Atelier', (op) => {
    expect(requiredPlanForOp(op, {})).toBe('pro');
    expect(planNoReadWhenLocked(op)).toBe(true);
    expect(planGateFor('atelier', op, {})).toBe('locked');
  });

  it.each(FORECAST_OPS)('%s runs on Pro and Marchés', (op) => {
    expect(planGateFor('pro', op, {})).toBe('ok');
    expect(planGateFor('marches', op, {})).toBe('ok');
  });

  it('the forecast reads stay classified as reads (Mosaid IA read tools, web retries)', () => {
    for (const op of ['cash_forecast.get', 'money.cash_thirteen_weeks', 'cash_recurring.list']) expect(isPlanReadOp(op)).toBe(true);
  });

  it('pointage keeps the old-data read on Atelier (the forecast is the only exception)', () => {
    expect(planGateFor('atelier', 'attendance.list', {})).toBe('read');
    expect(planNoReadWhenLocked('attendance.list')).toBe(false);
  });

  it('plain treasury and the rest of Mosaid Finance stay in every plan', () => {
    for (const op of ['accounting.dashboard', 'money.weekly', 'money.receivables', 'money.bank_gaps', 'money.tax_social', 'cash.registers', 'bank_accounts.list', 'me.company']) {
      expect(requiredPlanForOp(op, {})).toBeNull();
      expect(planGateFor('atelier', op, {})).toBe('ok');
    }
  });

  it('the set holds only forecast ops', () => {
    expect([...PLAN_NO_READ_WHEN_LOCKED_OPS].sort()).toEqual(['cash_forecast.get', 'cash_recurring.', 'company.set_cash_forecast', 'money.cash_thirteen_weeks']);
  });
});
