// Ventes › Configuration › Paramètres (catalogue V-20, Ventes block, reference account: nothing toggled).
// One live setting: "Verrouiller les ventes confirmées" (0059, company.set_lock_confirmed_orders, company.edit;
// me.company.lockConfirmedOrders). Turning it on locks every order confirmed from then on; orders made before
// keep their state (as Odoo). Every other box is a stub of the replica build (the database has no such
// setting): drawn inert with its catalogued state, absent from the pilot build.
// V8 (Facturation, below the reference's fold, Mosaid's own): Prix TTC (company.set_prices_include_vat, company.edit)
// and Facturation en service (read-only) are read from me.company; Taux de TVA lists vat.rates (vat.save_rate is missing).
// The invoice number format is not drawn: me.company does not send it. FW1 (MOS-UX-018): while invoicing is off,
// the box links to Comptabilité › Configuration › Paramètres, where the owner switches it on (with its confirmation and PIN).
import { companySetLockConfirmedOrders, companySetPricesIncludeVat, invoicesList, meCompany, ordersList, quotesList, vatRates, type OpOutput } from '@erp/contract';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { formatNumber } from '../../i18n/format';
import { usePermissions } from '../../shell/context';
import { normalizeDigits } from '../../views/form/parse';
import { useOpenable } from '../links';
import { INVOICING_SWITCH_PATH } from './links';
import type { SettingsDef } from '../../views/settings/types';
import { isRetiredRate } from '../vat-rates-2026';

export const PARAMETRES: SettingsDef = {
  key: 'ventes.parametres',
  sidebar: [
    { id: 'general', labelKey: 'ventes:parametres.apps.general' },
    { id: 'crm', labelKey: 'shell:catalogueApps.crm' },
    { id: 'ventes', labelKey: 'shell:catalogueApps.ventes', selected: true },
    { id: 'calendrier', labelKey: 'shell:catalogueApps.calendrier' },
    { id: 'achats', labelKey: 'shell:catalogueApps.achats' },
    { id: 'inventaire', labelKey: 'shell:catalogueApps.inventaire' },
    { id: 'fabrication', labelKey: 'shell:catalogueApps.fabrication' },
    { id: 'comptabilite', labelKey: 'shell:catalogueApps.comptabilite' },
    { id: 'projet', labelKey: 'shell:catalogueApps.projet' },
    { id: 'signature', labelKey: 'shell:catalogueApps.signature' },
    { id: 'planning', labelKey: 'shell:catalogueApps.planning' },
    { id: 'feuilles', labelKey: 'shell:catalogueApps.feuillesDeTemps' },
  ],
  sections: [
    {
      id: 'catalogue',
      labelKey: 'ventes:parametres.sections.catalogue',
      boxes: [
        { id: 'variants', labelKey: 'ventes:parametres.boxes.variants', descKey: 'ventes:parametres.desc.variants', on: true, help: true, linkKey: 'ventes:parametres.links.attributes' },
        { id: 'variantGrid', labelKey: 'ventes:parametres.boxes.variantGrid', descKey: 'ventes:parametres.desc.variantGrid' },
        { id: 'uom', labelKey: 'ventes:parametres.boxes.uom', descKey: 'ventes:parametres.desc.uom', on: true, linkKey: 'ventes:parametres.links.uom' },
        { id: 'emailContent', labelKey: 'ventes:parametres.boxes.emailContent', descKey: 'ventes:parametres.desc.emailContent' },
        { id: 'packaging', labelKey: 'ventes:parametres.boxes.packaging', descKey: 'ventes:parametres.desc.packaging', on: true },
      ],
    },
    {
      id: 'pricing',
      labelKey: 'ventes:parametres.sections.pricing',
      boxes: [
        { id: 'discounts', labelKey: 'ventes:parametres.boxes.discounts' },
        { id: 'loyalty', labelKey: 'ventes:parametres.boxes.loyalty' },
        { id: 'pricelists', labelKey: 'ventes:parametres.boxes.pricelists' },
        { id: 'customerAccount', labelKey: 'ventes:parametres.boxes.customerAccount', checkbox: false },
        { id: 'margins', labelKey: 'ventes:parametres.boxes.margins' },
      ],
    },
    {
      id: 'orders',
      labelKey: 'ventes:parametres.sections.orders',
      boxes: [
        { id: 'defaults', labelKey: 'ventes:parametres.boxes.defaults', checkbox: false },
        { id: 'templates', labelKey: 'ventes:parametres.boxes.templates' },
        { id: 'warnings', labelKey: 'ventes:parametres.boxes.warnings' },
        { id: 'pdfBuilder', labelKey: 'ventes:parametres.boxes.pdfBuilder', checkbox: false },
        { id: 'lockConfirmedOrders', labelKey: 'ventes:parametres.boxes.lockConfirmedOrders', descKey: 'ventes:parametres.desc.lockConfirmedOrders', descAlways: true, live: 'lockConfirmedOrders' },
        { id: 'proforma', labelKey: 'ventes:parametres.boxes.proforma', on: true },
      ],
    },
    {
      id: 'shipping',
      labelKey: 'ventes:parametres.sections.shipping',
      boxes: [
        { id: 'deliveryMethods', labelKey: 'ventes:parametres.boxes.deliveryMethods', on: true },
        ...(['ups', 'dhl', 'fedex', 'usps', 'bpost', 'easypost', 'sendcloud', 'shiprocket'] as const).map((id) => ({ id, labelKey: `ventes:parametres.boxes.${id}` as const })),
      ],
    },
    {
      id: 'invoicing',
      labelKey: 'ventes:parametres.sections.invoicing',
      boxes: [
        { id: 'invoicingPolicy', labelKey: 'ventes:parametres.boxes.invoicingPolicy', checkbox: false },
        { id: 'downPayments', labelKey: 'ventes:parametres.boxes.downPayments', checkbox: false },
        {
          id: 'pricesIncludeVat',
          labelKey: 'ventes:parametres.boxes.pricesIncludeVat',
          descKey: 'ventes:parametres.desc.pricesIncludeVat',
          descAlways: true,
          live: 'pricesIncludeVat',
          showReadOnly: true,
          confirmChange: {
            titleKey: 'ventes:parametres.priceModeConfirm.title',
            bodyKey: 'ventes:parametres.priceModeConfirm.body',
            pointKeys: ['ventes:parametres.priceModeConfirm.existing', 'ventes:parametres.priceModeConfirm.newDocs'],
            confirmKey: 'ventes:parametres.priceModeConfirm.confirm',
            backKey: 'ventes:parametres.priceModeConfirm.back',
          },
        },
        { id: 'invoicingLive', labelKey: 'ventes:parametres.boxes.invoicingLive', descKey: 'ventes:parametres.desc.invoicingLive', descAlways: true, live: 'invoicingLive', readOnly: true },
        { id: 'vatRates', labelKey: 'ventes:parametres.boxes.vatRates', text: 'vatRates' },
      ],
    },
    {
      id: 'connectors',
      labelKey: 'ventes:parametres.sections.connectors',
      boxes: [{ id: 'amazon', labelKey: 'ventes:parametres.boxes.amazon' }],
    },
  ],
  live: {
    needs: ['company.edit'],
    useValues() {
      const q = useOp(meCompany, {});
      const rates = useOp(vatRates, {});
      const granted = usePermissions();
      const canCheckDocs = granted.has('company.edit') && granted.has('sales.view');
      const oneDoc = { filters: [] as [], groupBy: null, groupKey: null, search: null, sort: { field: 'date' as const, dir: 'desc' as const }, offset: 0, limit: 1 };
      const quotes = useOp(quotesList, oneDoc, { enabled: canCheckDocs });
      const orders = useOp(ordersList, oneDoc, { enabled: canCheckDocs });
      const invoices = useOp(invoicesList, oneDoc, { enabled: canCheckDocs });
      const noDocuments =
        canCheckDocs &&
        quotes.isSuccess &&
        orders.isSuccess &&
        invoices.isSuccess &&
        quotes.data.total === 0 &&
        orders.data.total === 0 &&
        invoices.data.total === 0;
      // FW1 (MOS-UX-018): the read-only "Facturation en service" leads to the screen where the owner switches it on
      const switchPath = useOpenable()(INVOICING_SWITCH_PATH);
      const goSwitch = switchPath && q.data && !q.data.invoicingLive ? { to: switchPath, label: i18n.t('parametres.invoicingLiveLink', { ns: 'ventes' }) } : undefined;
      return {
        data: q.data ? { lockConfirmedOrders: q.data.lockConfirmedOrders, pricesIncludeVat: q.data.pricesIncludeVat, invoicingLive: q.data.invoicingLive } : undefined,
        texts: rates.data ? { vatRates: vatRatesText(rates.data) } : undefined,
        links: { invoicingLive: goSwitch },
        askConfirm: { pricesIncludeVat: !noDocuments },
        isPending: q.isPending || rates.isPending,
        error: q.error ?? rates.error,
        refetch: () => {
          void q.refetch();
          void rates.refetch();
        },
      };
    },
    async save(client, changed) {
      if (changed.lockConfirmedOrders !== undefined) await client.callOp(companySetLockConfirmedOrders, { on: changed.lockConfirmedOrders });
      if (changed.pricesIncludeVat !== undefined) await client.callOp(companySetPricesIncludeVat, { on: changed.pricesIncludeVat });
    },
  },
};

/** "20 %, 14 %, Exonéré (0 %)": the active rates of vat.rates, highest first, as the database gives them. */
export function vatRatesText(rates: OpOutput<typeof vatRates>): string {
  const active = rates.filter((r) => r.active).sort((a, b) => b.rateBp - a.rateBp);
  if (active.length === 0) return i18n.t('parametres.noVatRate', { ns: 'ventes' });
  // Keep each percentage in reading order inside an Arabic sentence. Only the preset exemption is translated.
  const rtl = i18n.dir() === 'rtl';
  const text = (r: (typeof active)[number]) => {
    const value = formatNumber(r.rateBp / 100, { maximumFractionDigits: 2 });
    // a no-break space before % (visual audit T1, B21 / C09: "Exonéré (0 / %)" broke before the sign on a phone)
    const rate = rtl ? `\u2066${value}\u00a0%\u2069` : `${value}\u00a0%`;
    if (!r.label) return rate;
    const isPresetExempt = r.rateBp === 0 && (r.label === 'Exonéré' || r.label === 'Exonéré (0 %)');
    const label = isPresetExempt
      ? i18n.t('parametres.vatExempt', { ns: 'ventes' })
      : normalizeDigits(r.label).replace(/(\p{N}) (?=[%\u066A])/gu, '$1\u00a0');
    // Compare whole percentage tokens. The end of "20 %" or "10,0 %" is not a zero rate.
    const percentages = label.match(/[\p{N}.,\u066B\u066C+\u2212-]+(?=\s*[%\u066A])/gu);
    // Use LRI (\u2066) when a label has only digits/% (no letters) under RTL so "20 %" stays left-to-right.
    const isolate = rtl ? !!percentages : /\p{Script=Arabic}/u.test(label);
    const mark = rtl && isolate && !/\p{Letter}/u.test(label) ? '\u2066' : '\u2068';
    const name = isolate ? `${mark}${label}\u2069` : label;
    if (percentages?.some((token) => token.replace(/[.\u066B]/u, ',') === value)) return name;
    return `${name} (${rate})`;
  };
  // Atelier Bois FIN-05.4: a rate still active but gone since 2026 (7 %, 14 %...) says so
  return active
    .map((r) => (isRetiredRate(r.rateBp, null) ? i18n.t('parametres.retiredRate', { ns: 'ventes', rate: text(r) }) : text(r)))
    .join(rtl ? '، ' : ', ');
}
