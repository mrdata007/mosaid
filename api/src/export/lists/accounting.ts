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
};
