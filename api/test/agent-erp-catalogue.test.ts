import { describe, expect, it } from 'vitest';
import { isPlanReadOp, z } from '@erp/contract';
import { erpSales, permitsSalesOp, type SalesTool } from '../src/agent/tools/erp/catalogue.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../src/registry/index.js';
import { isRead } from './read-ops.js';

describe('ERP sales tool boundaries', () => {
  for (const tool of Object.keys(erpSales) as SalesTool[]) {
    const spec = erpSales[tool];
    it(tool + ' has strict logical inputs and only approved public operations', () => {
      const schema = JSON.stringify(z.toJSONSchema(spec.input));
      expect(schema).not.toMatch(/"(company_?id|user_?id|tenant|role|pin|clientEventId|actionId|approved|unitPriceCentimes|total)"\s*:/i);
      const entries = [...REGISTRY.values(), ...INTERNAL_REGISTRY.values()];
      const allowed = (phase: 'propose' | 'commit') => entries.filter(entry => permitsSalesOp(tool, phase, entry))
        .map(entry => entry.op.name).sort();
      expect(allowed('propose')).toEqual([...spec.reads].sort());
      expect(allowed('propose').every(name => isRead(name) && isPlanReadOp(name))).toBe(true);
      expect(allowed('commit')).toEqual([...spec.reads, ...('write' in spec && ['acceptQuote','createCustomer','createQuote','createSupplier','draftInboxBill','draftInvoice','draftJournal','draftPurchaseOrder','draftReceipt','draftTransfer'].includes(tool) ? [spec.write] : [])].sort());
      for (const entry of INTERNAL_REGISTRY.values()) expect(permitsSalesOp(tool, 'commit', entry)).toBe(false);
    });
  }

  it('refuses forged registry objects and unknown tools', () => {
    const op = REGISTRY.get('quotes.confirm')!;
    expect(permitsSalesOp('acceptQuote', 'commit', {...op})).toBe(false);
    expect(permitsSalesOp('constructor' as SalesTool, 'commit', op)).toBe(false);
    expect(permitsSalesOp('acceptQuote', 'propose', op)).toBe(false);
    expect(permitsSalesOp('inspectInvoice', 'commit', REGISTRY.get('invoices.post')!)).toBe(false);
  });

  it('refuses injected amounts, tenant selectors and confirmation flags including nested fields', () => {
    const line = {item:'Chaise', quantity:2};
    const input = {customerId:'00000000-0000-4000-8000-000000000001',lines:[line]};
    const schema = erpSales.createQuote.input;
    expect(schema.safeParse(input).success).toBe(true);
    for (const key of ['companyId','company_id','role','tenant','user_id','clientEventId','approved','total','unitPriceCentimes']) {
      expect(schema.safeParse({...input,[key]:1}).success).toBe(false);
      expect(schema.safeParse({...input,lines:[{...line,[key]:1}]}).success).toBe(false);
    }
  });
});
