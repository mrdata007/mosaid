import { describe, expect, it } from 'vitest';
import { applyTab, selectedTab, type StatusTab } from '../StatusTabs';
import { DEVIS_LIST } from '../../apps/ventes/devis.list';
import { FACTURES_LIST } from '../../apps/ventes/factures.list';
import { DEVIS_TABS, FACTURES_TABS } from '../../apps/ventes/status-tabs';
import { activeFilters } from '../search/model';

const tabs = (d: typeof DEVIS_TABS | typeof FACTURES_TABS): StatusTab[] => d.map((x) => ({ id: x.id, label: x.id, filters: [...x.filters] }));

describe('status tabs', () => {
  it('every chip filter exists in the list definition', () => {
    for (const [def, t] of [[DEVIS_LIST.search, DEVIS_TABS], [FACTURES_LIST.search, FACTURES_TABS]] as const) {
      const ids = new Set(def.filters.map((f) => f.id));
      for (const x of t) for (const f of x.filters) expect(ids.has(f)).toBe(true);
    }
  });

  it('selects Tous when no chip filter is active, keeping Mes devis', () => {
    const t = tabs(DEVIS_TABS);
    expect(selectedTab(t, ['mine'])).toBeNull();
    expect(selectedTab(t, [])).toBe('all');
    expect(selectedTab(t, ['mine', 'sent'])).toBe('sent');
    expect(selectedTab(t, ['refused', 'expired'])).toBe('closed');
    expect(selectedTab(t, ['refused'])).toBeNull();
  });

  it('tapping a chip replaces the chip filters and keeps the others', () => {
    const t = tabs(DEVIS_TABS);
    const s = { filters: null, groupBy: [], search: [] };
    const sent = applyTab(DEVIS_LIST.search, s, t, t[2]!);
    expect(activeFilters(DEVIS_LIST.search, sent)).toEqual(['mine', 'sent']);
    const closed = applyTab(DEVIS_LIST.search, sent, t, t[4]!);
    expect(activeFilters(DEVIS_LIST.search, closed)).toEqual(['mine', 'refused', 'expired']);
    const all = applyTab(DEVIS_LIST.search, closed, t, t[0]!);
    expect(activeFilters(DEVIS_LIST.search, all)).toEqual([]);
  });

  it('factures chips: À payer then Payée', () => {
    const t = tabs(FACTURES_TABS);
    const s = { filters: null, groupBy: [], search: [] };
    const unpaid = applyTab(FACTURES_LIST.search, s, t, t[2]!);
    expect(activeFilters(FACTURES_LIST.search, unpaid)).toEqual(['unpaid']);
    const paid = applyTab(FACTURES_LIST.search, unpaid, t, t[4]!);
    expect(activeFilters(FACTURES_LIST.search, paid)).toEqual(['paid']);
    expect(selectedTab(t, ['paid'])).toBe('paid');
  });
});
