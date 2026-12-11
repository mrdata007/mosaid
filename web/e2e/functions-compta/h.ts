// Shared set-up helpers for the function specs: documents made through the API, screens driven through the UI.
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, op, STATE } from './lib';

export interface Ctx { owner: Page; checker: Page }

export async function customers(owner: Page, n = 40): Promise<{ id: string; name: string }[]> {
  const r = await op(owner, 'customers.list', { limit: n });
  return r.data.rows;
}
export async function suppliers(owner: Page, n = 40): Promise<{ id: string; name: string }[]> {
  const r = await op(owner, 'suppliers.list', { limit: n });
  return r.data.rows;
}

/** A posted service invoice (TTC prices) for `custId`, return id + number + ttc. */
export async function postedInvoice(c: Ctx, custId: string, ttcCentimes: number, date: string | null = null): Promise<{ id: string; no: string; ttc: number }> {
  const cr = await op(c.owner, 'invoices.create', {
    clientEventId: randomUUID(), customerId: custId, invoiceDate: date, dueDate: null,
    lines: [{ description: 'Prestation test', qty: 1, unitPriceCentimes: ttcCentimes, vatRateBp: 2000 }],
  });
  expect(cr.status, JSON.stringify(cr)).toBe(200);
  const id: string = cr.data.id;
  const rq = await op(c.owner, 'invoices.request_check', { invoiceId: id });
  if (rq.status === 200) expect((await op(c.checker, 'checks.decide', { checkId: rq.data.checkId, approve: true })).status).toBe(200);
  const p = await op(c.owner, 'invoices.post', { invoiceId: id, deliverLocationId: null });
  expect(p.status, JSON.stringify(p)).toBe(200);
  const g = await op(c.owner, 'invoices.get', { invoiceId: id });
  return { id, no: g.data.displayNumber, ttc: g.data.ttcCentimes };
}

export async function recordPay(c: Ctx, custId: string, invId: string | null, amount: number, method: 'cash' | 'cheque' | 'transfer' | 'lcn', n: number): Promise<string> {
  const instrument = method === 'cheque' ? { instrumentNumber: String(9100000 + n), bankName: 'CIH', drawerName: 'Tireur Test' }
    : method === 'lcn' ? { instrumentNumber: String(9200000 + n), bankName: 'BMCE', drawerName: 'Tireur Test', dueDate: '2027-01-20' } : {};
  const r = await op(c.owner, 'payments.record', {
    clientEventId: randomUUID(), customerId: custId, method, amountCentimes: amount, paidOn: new Date().toISOString().slice(0, 10), instrument,
    allocations: invId ? [{ documentId: invId, amountCentimes: amount }] : [],
  });
  expect(r.status, JSON.stringify(r)).toBe(200);
  return r.data.id;
}

export async function dialogText(page: Page): Promise<string> {
  return (await page.getByRole('dialog').last().innerText()).replace(/\s+/g, ' ');
}
export async function buttonsOf(page: Page, scope = 'body'): Promise<string[]> {
  return page.locator(scope).getByRole('button').evaluateAll((els) => els.map((e) => (e.getAttribute('aria-label') || e.textContent || '').trim()).filter(Boolean));
}
export { STATE };
