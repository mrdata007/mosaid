// G6 small fixes (UI review 2026-11-30): each test fails on main and passes with the fix.
import { describe, expect, it } from 'vitest';
import { i18n } from '../../i18n';
import arCompta from '../../i18n/ar/compta.json';
import arParametres from '../../i18n/ar/parametres.json';
import { initialsOf } from '../../views/kanban/KanbanView';
import type { LabelKey } from '../registry';
import { paymentBadge, paymentValue } from '../comptabilite/clients';
import { REMISES_LIST } from '../comptabilite/remises';
import { ANALYSE_LIST, PIPELINE_LIST, PREVISION_LIST } from '../crm/opportunities';
import { analyseSearch } from '../achats/analyse';
import { CLIENTS_KANBAN } from '../ventes/clients.list';
import { RETOUR_FORM } from '../inventaire/retours';
import { ReorderBanner, STOCK_LIST } from '../inventaire/stock';
import '../../i18n';

const fr = (key: LabelKey) => i18n.t(key as 'accueil:app', { lng: 'fr' }) as string;

describe('G6 Stock', () => {
  it('opens on "en stock seulement" (the in_stock filter is a default facet)', () => {
    expect(STOCK_LIST.search.defaultFilters).toEqual(['in_stock']);
  });
});

describe('G6 Avoirs: the Paiement column', () => {
  const base = { kind: 'credit_note', status: 'posted', paymentState: null };
  it('a posted credit note shows "Imputé sur la facture" (the server never answers a state for it)', () => {
    expect(paymentValue(base)).toBe('applied');
    expect(paymentBadge(base)?.tone).toBe('success');
    expect(fr(paymentBadge(base)!.labelKey)).toBe('Imputé sur la facture');
  });
  it('a draft or cancelled credit note shows nothing; an invoice keeps the server state', () => {
    expect(paymentBadge({ ...base, status: 'draft' })).toBeNull();
    expect(paymentBadge({ ...base, status: 'cancelled' })).toBeNull();
    expect(paymentBadge({ kind: 'invoice', status: 'posted', paymentState: 'partial' })?.tone).toBe('warning');
    expect(paymentBadge({ kind: 'invoice', status: 'posted', paymentState: null })).toBeNull();
  });
  it('the label exists in Arabic', () => {
    expect(arCompta.factures.paymentState.applied.length).toBeGreaterThan(0);
  });
});

describe('G6 Achats Analyse', () => {
  it('the filter facets wrap on a second line', () => {
    expect(analyseSearch(new Date('2026-12-01')).wrapFacets).toBe(true);
  });
});

describe('G6 read-only screens say why they are empty, not "Cliquez sur Nouveau"', () => {
  for (const [name, def] of [['CRM Pipeline', PIPELINE_LIST], ['CRM Analyse', ANALYSE_LIST], ['CRM Prévision', PREVISION_LIST], ['Remises', REMISES_LIST]] as const) {
    it(name, () => {
      const help = def.emptyHelp;
      expect(help).toBeDefined();
      const text = [help!.titleKey, ...help!.bodyKeys].map(fr).join(' ');
      expect(text.length).toBeGreaterThan(20);
      expect(text).not.toMatch(/Nouveau/);
    });
  }
});

describe('G6 Coûts IA / voice spend: no foreign amount on the voice card', () => {
  it('voice spend is a share of the cap in both languages (A-15: no USD, no bare $)', () => {
    expect(fr('parametres:voice.spendShare' as LabelKey)).toBe('{{pct}} % du plafond du mois utilisé');
    expect(arParametres.voice.spendShare).toContain('{{pct}} %');
    expect(arParametres.voice.spendShare).not.toMatch(/USD|\$/);
  });
});

describe('G6 Clients cards', () => {
  it('draw initials, not the grey placeholder picture', () => {
    expect(CLIENTS_KANBAN.initials).toBe(true);
    expect(initialsOf('Atelier Atlas')).toBe('AA');
    expect(initialsOf('  Karim B. (18)')).toBe('KB');
    expect(initialsOf('Cimenterie')).toBe('CI');
    expect(initialsOf('élodie martin')).toBe('ÉM');
    expect(initialsOf('')).toBe('?');
  });
});

describe('G6 Retours', () => {
  it('the note is a field of the sheet, not behind a tab', () => {
    expect(RETOUR_FORM.tabs.map((t) => t.id)).toEqual(['operations']);
    expect(RETOUR_FORM.right.map((f) => f.id)).toContain('note');
  });
});

describe('G6 Réassort: Commander', () => {
  it('the banner button has a label in both languages (the click path is in e2e/g6-small.spec.ts)', () => {
    expect(ReorderBanner).toBeTypeOf('function');
    expect(i18n.t('reorder.commander', { ns: 'inventaire', lng: 'fr' })).toBe('Commander');
    expect(i18n.t('reorder.commander', { ns: 'inventaire', lng: 'ar' })).not.toBe('reorder.commander');
  });
});
