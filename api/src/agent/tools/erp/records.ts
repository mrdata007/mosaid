import { suppliersList, customersList, invoicesGet, quotesGet } from '@erp/contract';
import { ToolStop, type Command, type Lang, type Prepared, type ReadOp } from './shared.js';

type RecordCommand = Command<'createSupplier' | 'createCustomer' | 'acceptQuote' | 'cancelQuote' | 'cancelDraft'>;

export async function prepareRecord(read: ReadOp, lang: Lang, command: RecordCommand): Promise<Prepared> {
  const t = (fr: string, ar: string) => lang === 'ar' ? ar : fr;
  const draft = t('Brouillon', 'مسودة');
  const status = t('Statut', 'الحالة');
  const cancelled = t('Annulé', 'ملغى');
  const total = t('Total TTC', 'المجموع شامل الضريبة');

  if (command.kind === 'createSupplier') {
    const name = command.input.name.normalize('NFC');
    const matches = await read(suppliersList, { exactName: true, search: { field: 'name', text: name }, limit: 2 });
    if (matches.total) throw new ToolStop('supplier_exists');
    return {
      requiredPermission: 'partners.edit',
      payload: { name, legal: {} },
      preview: {
        title: t('Créer une fiche fournisseur', 'إنشاء بطاقة مورد'),
        summary: [name, t('Entreprise par défaut. La fiche sera en attente de vérification.',
          'شركة بشكل افتراضي. ستبقى البطاقة في انتظار التحقق.')],
        diff: [{ field: 'name', label: t('Nom', 'الاسم'), before: null, after: name }],
        amounts: [],
        records: [{ type: 'supplier', id: null, label: name, route: '/a/achats/fournisseurs', change: 'create' }],
        needsPin: false, reversible: false,
      },
    };
  }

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
  const accept = command.kind === 'acceptQuote';
  const quote = await read(quotesGet, accept ? { quoteId, withConfirmRevision: true } : { quoteId });
  if (!quote || quote.id !== quoteId) throw new ToolStop('not_found');
  if (accept && (quote.projectId || !quote.confirmRevision || !quote.lines.length)) throw new ToolStop('invalid_transition');
  if (accept && quote.lines.length > 39) throw new ToolStop('preview_too_large');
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
    payload: accept ? { quoteId: quote.id, expectedRevision: quote.confirmRevision } : { quoteId: quote.id, draftOnly: true },
    preview: {
      title: accept ? t('Confirmer le devis et créer la commande', 'تأكيد عرض السعر وإنشاء الطلب')
        : t('Annuler le brouillon de devis', 'إلغاء مسودة عرض السعر'),
      summary: [quote.customerName,
        ...(accept && quote.status === 'draft' ? [t('Le devis sera numéroté.', 'سيُمنح عرض السعر رقماً.')] : []),
        accept
        ? t('Le devis restera accepté même si la commande est annulée.', 'سيبقى عرض السعر مقبولاً حتى في حال إلغاء الطلب.')
        : t('Cette annulation est définitive.', 'هذا الإلغاء نهائي.')],
      diff: [{
        field: 'status', label: status, before: quote.status === 'draft' ? draft : t('Envoyé', 'مُرسل'),
        after: accept ? t('Accepté', 'مقبول') : cancelled,
      }, ...(accept ? quote.lines.map((line, index) => {
        const unit = quote.pricesIncludeVat ? t('TTC', 'شامل الضريبة') : t('HT', 'دون الضريبة');
        const after = line.description + ' × ' + Number(line.qty) + ' · ' + line.unitPriceCentimes + t(' centimes ', ' سنتيم ') + unit;
        if (after.length > 200) throw new ToolStop('preview_too_large');
        return {field:'line_' + (index + 1),label:t('Ligne ', 'البند ') + (index + 1),before:null,after};
      }) : [])],
      amounts: [{ label: total, centimes: quote.ttcCentimes, currency: 'MAD' }],
      records,
      needsPin: false, reversible: false,
    },
  };
}
