import { column, type Column } from '../columns.js';
import { choice } from './labels.js';
import * as value from './values.js';

export const accounting: Record<string, Column[]> = {
  'payments.list': [
    column('date', 'Date', 'التاريخ', 'date', 'paidOn'),
    column('number', 'Numéro', 'الرقم', 'code', value.number),
    choice('method', 'Mode de paiement', 'طريقة الأداء', 'method'),
    column('partner', 'Client', 'الزبون', 'text', 'partnerName'),
    column('instrument', 'N° de pièce', 'رقم السند', 'code', 'instrumentNumber'),
    column('amount', 'Montant', 'المبلغ', 'money', 'amountCentimes'),
    choice('status', 'Statut', 'الحالة', 'payment'),
    column('id', 'Identifiant', 'المعرف', 'code', 'id'),
  ],
  'bills.list': [
    column('number', 'Numéro', 'الرقم', 'code', value.number),
    // Facture / Avoir / Solde d'ouverture: the list mixes the three kinds unless a kind filter is set
    choice('kind', 'Type', 'النوع', 'docKind'),
    column('supplier', 'Fournisseur', 'المورد', 'text', 'supplierName'),
    column('invoiceDate', 'Date de facture', 'تاريخ الفاتورة', 'date'),
    column('dueDate', 'Échéance', 'تاريخ الاستحقاق', 'date'),
    column('reference', 'Référence fournisseur', 'مرجع المورد', 'code', 'supplierRef'),
    choice('file', 'Sans pièce', 'دون وثيقة', 'yesNo', 'withoutFile'),
    column('ht', 'Montant HT', 'المبلغ دون الضريبة', 'money', (r) =>
      r.kind === 'opening' || r.totalCentimes == null || r.vatCentimes == null
        ? null
        : (BigInt(String(r.totalCentimes)) - BigInt(String(r.vatCentimes))).toString(),
    ),
    column('vat', 'TVA', 'الضريبة على القيمة المضافة', 'money', 'vatCentimes'),
    column('total', 'Total TTC', 'المجموع مع الضريبة', 'money', 'totalCentimes'),
    column('open', 'Montant dû', 'المبلغ المستحق', 'money', 'openCentimes', ['supplier_payments.view']),
    choice('payment', 'Paiement', 'الأداء', 'paymentState', 'paymentState', ['supplier_payments.view']),
    choice('status', 'Statut', 'الحالة', 'bill'),
    column('id', 'Identifiant', 'المعرف', 'code', 'id'),
  ],
  'supplier_payments.list': [
    column('date', 'Date', 'التاريخ', 'date', 'paidOn'),
    column('number', 'Numéro', 'الرقم', 'code', value.number),
    choice('method', 'Mode de paiement', 'طريقة الأداء', 'method'),
    column('partner', 'Fournisseur', 'المورد', 'text', 'partnerName'),
    column('instrument', 'N° de pièce', 'رقم السند', 'code', 'instrumentNumber'),
    column('amount', 'Montant', 'المبلغ', 'money', 'amountCentimes'),
    choice('status', 'Statut', 'الحالة', 'payment'),
    column('id', 'Identifiant', 'المعرف', 'code', 'id'),
  ],
  'company.cost_basis_switch_lines': [
    column('lineNo', 'N°', 'الرقم', 'int', 'lineNo'),
    column('itemCode', 'Code article', 'رمز الصنف', 'code', 'itemCode'),
    column('itemName', 'Article', 'الصنف', 'text', 'itemName'),
    choice('basisKind', 'Base', 'الأساس', 'switchBasisKind', 'basisKind'),
    choice('movementType', 'Origine', 'المصدر', 'move', 'movementType'),
    column('receiptRef', 'Référence réception', 'مرجع الاستلام', 'code', 'receiptRef'),
    column('receiptDate', 'Date réception', 'تاريخ الاستلام', 'date', 'receiptDate'),
    column('qtyAttributed', 'Qté en stock attribuée', 'الكمية المنسوبة', 'qty', 'qtyAttributed'),
    column('qtyReceived', 'Qté reçue', 'الكمية المستلمة', 'qty', 'qtyReceived'),
    column('unitCode', 'Unité', 'الوحدة', 'text', 'unitCode'),
    column('attributedValue', 'Valeur attribuée TTC', 'القيمة المنسوبة مع الضريبة', 'money', 'attributedValueCentimes'),
    column('observedRate', 'Taux TVA (%)', 'نسبة الضريبة (%)', 'qty', (r) => (r.observedRateBp == null ? null : Number(r.observedRateBp) / 100)),
    column('movementValue', 'Valeur réception TTC', 'قيمة الاستلام مع الضريبة', 'money', 'movementValueCentimes'),
    column('movementVat', 'TVA réception', 'ضريبة الاستلام', 'money', 'movementVatCentimes'),
    column('vatRemoved', 'TVA retirée', 'الضريبة المخصومة', 'money', 'vatRemovedCentimes'),
    column('fiscalYear', 'Exercice', 'السنة المالية', 'int', 'fiscalYear'),
    column('account', 'Compte', 'الحساب', 'enum', (r, lang) => {
      if (r.basisKind === 'uncovered') return lang === 'fr' ? 'Non couvert (inchangé)' : 'غير مشمول (دون تغيير)';
      return r.isPriorYear
        ? lang === 'fr'
          ? '6588 (exercice antérieur)'
          : '6588 (سنة مالية سابقة)'
        : lang === 'fr'
          ? '6114 / 6124 (exercice en cours)'
          : '6114 / 6124 (السنة المالية الجارية)';
    }),
  ],
};
