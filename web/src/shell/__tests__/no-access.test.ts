import { CONSTRUCTION_PACK_CODES } from '@erp/contract';
import { describe, expect, it } from 'vitest';
import { noAccessReason } from '../NoAccess';

const app = (needs: string[] = []) => ({ needs }) as unknown as Parameters<typeof noAccessReason>[0];
const action = (needs: string[] = [], extra: object = {}) => ({ needs, ...extra }) as unknown as Parameters<typeof noAccessReason>[1];

describe('why a screen is closed', () => {
  it('names the switch, the plan or the right', () => {
    const site = CONSTRUCTION_PACK_CODES[0]!;
    // The taxes are company-wide: said as such, not as a chantier screen.
    expect(noAccessReason(app(), action(['vat.view', 'sites.view_all'], { notSiteScoped: true }), { constructionPack: false, isOwner: true })).toBe('packScope');
    expect(noAccessReason(app([site]), action(), { constructionPack: false, isOwner: true })).toBe('pack');
    expect(noAccessReason(app(), action(['payroll.view']), { payrollEnabled: false, isOwner: false })).toBe('payroll');
    expect(noAccessReason(app(), action([], { plan: 'pro' }), { isOwner: true })).toBe('plan');
    expect(noAccessReason(app(), action(['sales.view'], { plan: 'pro' }), { isOwner: false })).toBe('right');
    expect(noAccessReason(app(['sales.view']), action(), undefined)).toBe('right');
  });
});
