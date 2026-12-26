// Supplier mail is sent by an explicit HTTP route, never by confirming a purchase order.
import { z } from 'zod';
import { Expected, Id, Timestamp } from './common.js';
import { MailLanguage } from './mail.js';

export const PurchaseSendKind = z.enum(['rfq', 'purchase_order']);
export const PurchaseSendPrepareInput = z.strictObject({ kind: PurchaseSendKind, id: Id });
export const PurchaseSendPrepared = PurchaseSendPrepareInput.extend({
  displayNumber: z.string().nullable(),
  companyName: z.string(),
  companyEmail: z.string().nullable(),
  supplierId: Id,
  supplierName: z.string(),
  supplierEmail: z.string().nullable(),
  canSave: z.boolean(),
  lastSentAt: Timestamp.nullable(),
});
export const PurchaseSendInput = PurchaseSendPrepareInput.extend({
  clientEventId: Id,
  to: z.string().trim().max(254).regex(/^[^\s@,;<>"']+@[^\s@,;<>"']+\.[^\s@,;<>"']+$/),
  language: MailLanguage,
  message: z.string().trim().min(1).max(2000),
  saveToSupplier: z.boolean().default(false),
  /** 1608: a draft order as the person read it; changed since -> 409 draft_changed, nothing leaves. */
  ...Expected,
});
export const PurchaseSendOutput = z.strictObject({ outboxId: Id, recorded: z.boolean() });

type Kind = z.infer<typeof PurchaseSendKind>;
export function purchaseMailSubject(kind: Kind, language: 'fr' | 'ar', number: string | null, company: string): string {
  const title = kind === 'rfq'
    ? language === 'ar' ? 'طلب عرض سعر' : 'Demande de prix'
    : language === 'ar' ? 'أمر شراء' : 'Bon de commande';
  return [title, number].filter(Boolean).join(' ') + ' — ' + company.replace(/[\r\n]+/g, ' ');
}

export function purchasePdfName(kind: Kind, number: string | null): string {
  return kind === 'rfq' ? 'Demande-de-prix.pdf' : (number ?? 'Bon-de-commande').replace(/[^A-Za-z0-9_-]/g, '-') + '.pdf';
}
