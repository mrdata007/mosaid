// Cheques and LCN lists (GCE gap row 39): the portfolio (instruments.list), the bank deposit slips
// (bank_deposits.list) and the issued cheques / LCN follow-up (issued.list). Amounts are integer
// centimes written as dirhams by the export; nothing here is computed.
import { issuedFollowStatus } from '@erp/contract';
import { column, type Column, type ExportRow } from '../columns.js';
import { choice } from './labels.js';

const issuedStatus = (r: ExportRow) =>
  issuedFollowStatus(r as unknown as Parameters<typeof issuedFollowStatus>[0]);

export const instruments: Record<string, Column[]> = {
  'instruments.list': [
    column('dueDate', "Date d'encaissement convenue", 'تاريخ التحصيل المتفق عليه', 'date', 'dueDate'),
    choice('direction', 'Sens', 'الاتجاه', 'direction'),
    choice('method', 'Type', 'النوع', 'instrumentKind'),
    column('instrument', 'Numéro', 'الرقم', 'code', 'instrumentNumber'),
    column('partner', 'Client / Fournisseur', 'الزبون / المورّد', 'text', 'partnerName'),
    column('bank', 'Banque', 'البنك', 'text', 'bankName'),
    column('drawer', 'Tireur', 'الساحب', 'text', 'drawerName'),
    column('paidOn', 'Reçu / émis le', 'تاريخ الاستلام / الإصدار', 'date', 'paidOn'),
    column('depositedOn', 'Remise du', 'تاريخ الإيداع', 'date', 'depositedOn'),
    column('slip', 'Remise', 'الإيداع البنكي', 'code', 'bankDepositNumber'),
    column('daysLate', 'Jours de retard', 'أيام التأخير', 'int', 'daysLate'),
    column('amount', 'Montant', 'المبلغ', 'money', 'amountCentimes'),
    choice('status', 'Statut', 'الحالة', 'portfolioStatus', (r) => (r.status === 'cleared' && r.direction === 'out' ? 'paidOut' : r.status)),
    column('id', 'Identifiant', 'المعرف', 'code', 'paymentId'),
  ],
  'bank_deposits.list': [
    column('number', 'Numéro de remise', 'رقم الإيداع', 'code', 'displayNumber'),
    column('depositedOn', 'Date de remise', 'تاريخ الإيداع', 'date', 'depositedOn'),
    column('bank', 'Banque', 'البنك', 'text', 'bankName'),
    column('account', 'Compte', 'الحساب', 'code', 'bankAccount'),
    column('lines', 'Nombre de pièces', 'عدد الأوراق', 'int', 'lineCount'),
    column('total', 'Montant total', 'المبلغ الإجمالي', 'money', 'totalCentimes'),
    choice('status', 'Statut', 'الحالة', 'slipStatus'),
    column('id', 'Identifiant', 'المعرف', 'code', 'id'),
  ],
  'issued.list': [
    choice('kind', 'Type', 'النوع', 'instrumentKind'),
    column('number', 'Numéro', 'الرقم', 'code', 'leafNumber'),
    column('payee', 'Bénéficiaire', 'المستفيد', 'text', 'payeeName'),
    column('issueDate', "Date d'émission", 'تاريخ الإصدار', 'date', 'issueDate'),
    column('dueDate', 'Échéance', 'تاريخ الاستحقاق', 'date', 'dueDate'),
    column('outcomeOn', 'Date de résultat', 'تاريخ النتيجة', 'date', 'outcomeOn'),
    column('bankDebitDate', 'Date de débit bancaire', 'تاريخ الخصم البنكي', 'date', 'bankDebitDate'),
    column('amount', 'Montant', 'المبلغ', 'money', 'amountCentimes'),
    choice('status', 'Statut', 'الحالة', 'issuedStatus', (r) => issuedStatus(r)),
    column('id', 'Identifiant', 'المعرف', 'code', 'id'),
  ],
};
