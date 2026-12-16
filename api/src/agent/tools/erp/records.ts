import { customersList, invoicesGet, quotesGet } from '@erp/contract';
import { ToolStop, type Command, type Lang, type Prepared, type ReadOp } from './shared.js';

type RecordCommand = Command<'createCustomer' | 'acceptQuote' | 'cancelQuote' | 'cancelDraft'>;

export async function prepareRecord(read: ReadOp, lang: Lang, command: RecordCommand): Promise<Prepared> {
  const t = (fr: string, ar: string) => lang === 'ar' ? ar : fr;
  const draft = t('Brouillon', 'مسودة');
  const status = t('Statut', 'الحالة');
  const cancelled = t('Annulé', 'ملغى');
  const total = t('Total TTC', 'المجموع شامل الضريبة');

  if (command.kind === 'createCustomer') {
    const { name, isCompany } = command.input;
    const matches = await read(customersList, { search: { field: 'name', text: name }, limit: 2 });
    if (matches.total > 1) throw new ToolStop('ambiguous_customer');
    if (matches.total) throw new ToolStop('customer_exists');
    const diff: Prepared['preview']['diff'] = [{ field: 'name', label: t('Nom', 'الاسم'), before: null, after: name }];
    if (isCompany !== undefined) {
      diff.push({
        field: 'isCompany', label: t('Type de client', 'نوع الزبون'), before: null,
        after: isCompany ? t('Entreprise', 'شركة') : t('Particulier', 'فرد'),
      });
    }
    return {
      requiredPermission: 'partners.edit',
      payload: { name, legal: isCompany === undefined ? {} : { isCompany } },
      preview: {
        title: t('Créer une fiche client', 'إنشاء بطاقة زبون'),
        summary: isCompany === undefined ? [name, t('Type par défaut : entreprise', 'النوع الافتراضي: شركة')] : [name],
        diff,
        amounts: [],
        records: [{ type: 'customer', id: null, label: name, route: '/a/ventes/clients', change: 'create' }],
        needsPin: false, reversible: false,
      },
    };
  }

  if (command.kind === 'cancelDraft') {
    const { invoiceId } = command.input;
    const invoice = await read(invoicesGet, { invoiceId });
    if (!invoice || invoice.id !== invoiceId) throw new ToolStop('not_found');
    if (invoice.kind !== 'invoice' || invoice.status !== 'draft') throw new ToolStop('invalid_transition');
    return {
      requiredPermission: 'sales.manage',
      payload: { invoiceId: invoice.id },
      preview: {
        title: t('Annuler le brouillon de facture', 'إلغاء مسودة الفاتورة'),
        summary: [invoice.customerName, t('Cette annulation est définitive.', 'هذا الإلغاء نهائي.')],
        diff: [{ field: 'status', label: status, before: draft, after: cancelled }],
        amounts: [{ label: total, centimes: invoice.ttcCentimes, currency: 'MAD' }],
        records: [{
          type: 'invoice', id: invoice.id, label: t('Facture en brouillon', 'مسودة الفاتورة'),
          route: `/a/comptabilite/factures/${invoice.id}`, change: 'update',
        }],
        needsPin: false, reversible: false,
      },
    };
  }

  const { quoteId } = command.input;
  const quote = await read(quotesGet, { quoteId });
  if (!quote || quote.id !== quoteId) throw new ToolStop('not_found');
  const accept = command.kind === 'acceptQuote';
  if (quote.status !== 'draft' && !(accept && quote.status === 'sent')) throw new ToolStop('invalid_transition');
  const records: Prepared['preview']['records'] = [{
    type: 'quote', id: quote.id, label: quote.displayNumber ?? t('Devis en brouillon', 'مسودة عرض السعر'),
    route: `/a/ventes/devis/${quote.id}`, change: 'update',
  }];
  if (accept) {
    records.push({
      type: 'sales_order', id: null, label: t('Bon de commande', 'طلب شراء الزبون'),
      route: '/a/ventes/commandes', change: 'create',
    });
  }
  return {
    requiredPermission: 'sales.manage',
    // Enforce draft-only cancellation under the write lock if another tab numbered it after preparation.
    payload: accept ? { quoteId: quote.id } : { quoteId: quote.id, draftOnly: true },
    preview: {
      title: accept ? t('Confirmer le devis et créer la commande', 'تأكيد عرض السعر وإنشاء الطلب')
        : t('Annuler le brouillon de devis', 'إلغاء مسودة عرض السعر'),
      summary: [quote.customerName, accept
        ? t('Le devis restera accepté même si la commande est annulée.', 'سيبقى عرض السعر مقبولاً حتى في حال إلغاء الطلب.')
        : t('Cette annulation est définitive.', 'هذا الإلغاء نهائي.')],
      diff: [{
        field: 'status', label: status, before: quote.status === 'draft' ? draft : t('Envoyé', 'مُرسل'),
        after: accept ? t('Accepté', 'مقبول') : cancelled,
      }],
      amounts: [{ label: total, centimes: quote.ttcCentimes, currency: 'MAD' }],
      records,
      needsPin: false, reversible: false,
    },
  };
}
