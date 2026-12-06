import { column, type Column } from '../columns.js';
import { choice } from './labels.js';
import * as value from './values.js';

export const purchasing: Record<string, Column[]> = {
  'suppliers.list': [
    column('name', 'Nom', 'الاسم'),
    column('phone', 'Téléphone', 'الهاتف', 'code'),
    column('ice', 'ICE', 'التعريف الموحد للمقاولة (ICE)', 'code'),
    column('city', 'Ville', 'المدينة'),
    column('legalName', 'Raison sociale', 'الاسم القانوني'),
    column('id', 'Identifiant', 'المعرف', 'code', 'id'),
  ],
  'purchase_orders.list': [
    column('number', 'Numéro', 'الرقم', 'code', 'displayNumber'),
    column('supplier', 'Fournisseur', 'المورد', 'text', 'supplierName'),
    column('reference', 'Référence fournisseur', 'مرجع المورد', 'code', 'supplierRef'),
    column('buyer', 'Acheteur', 'المشتري', 'text', 'buyerName'),
    column('orderDate', 'Date de commande', 'تاريخ الطلب', 'date'),
    column('expectedDate', 'Date prévue', 'التاريخ المتوقع', 'date'),
    choice('activity', 'Activité', 'النشاط', 'activity', 'activityState'),
    column('ht', 'Montant HT', 'المبلغ دون الضريبة', 'money', 'htCentimes'),
    column('total', 'Total TTC', 'المجموع مع الضريبة', 'money', 'totalCentimes'),
    choice('status', 'Statut', 'الحالة', 'purchase'),
    choice('receiptStatus', 'Réception', 'الاستلام', 'receiptState'),
    choice('billingStatus', 'Facturation', 'الفوترة', 'billing'),
    column('id', 'Identifiant', 'المعرف', 'code', 'id'),
  ],
  'receipts.list': [
    column('number', 'Numéro', 'الرقم', 'code', 'displayNumber'),
    column('reference', 'Référence', 'المرجع', 'code', 'displayNumber'),
    column('supplier', 'Fournisseur', 'المورد', 'text', 'supplierName'),
    column('contact', 'Contact', 'جهة الاتصال', 'text', 'supplierName'),
    column('date', 'Date de réception', 'تاريخ الاستلام', 'date', 'receiptDate'),
    column('reference2', 'Référence fournisseur', 'مرجع المورد', 'code', 'supplierRef'),
    choice('status', 'Statut', 'الحالة', 'delivery'),
    column('id', 'Identifiant', 'المعرف', 'code', 'id'),
  ],
  // L3 (0592), same columns as the screen (web/src/apps/inventaire/retours-fournisseurs.tsx).
  'supplier_returns.list': [
    column('reference', 'Numéro', 'الرقم', 'code', value.number),
    column('supplier', 'Fournisseur', 'المورد', 'text', 'supplierName'),
    column('receipt', 'Réception', 'الاستلام', 'code', 'receiptDisplayNumber'),
    column('location', 'Emplacement', 'الموقع', 'text', 'locationName'),
    column('date', 'Date', 'التاريخ', 'date', 'returnDate'),
    choice('status', 'Statut', 'الحالة', 'delivery'),
    column('lines', 'Lignes', 'السطور', 'int', 'lineCount'),
    column('id', 'Identifiant', 'المعرف', 'code', 'id'),
  ],
};
