// Automatic e-mails (design docs/superpowers/specs/2026-11-20-email-notifications-design.md).
//   0201: a customer's e-mail, language and opt-out.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, Ok } from './common.js';

export const MailLanguage = z.enum(['fr', 'ar']);

/** partners.edit. One call sets the three; optedOut true = no automatic e-mail to this customer. */
export const customersSetMail = defineOp({
  name: 'customers.set_mail',
  input: z.strictObject({ customerId: Id, email: z.string().trim().max(254).nullable(), language: MailLanguage, optedOut: z.boolean() }),
  output: Ok,
});

/** partners.view. */
export const customersGetMail = defineOp({
  name: 'customers.get_mail',
  input: z.strictObject({ customerId: Id }),
  output: z.strictObject({ email: z.string().nullable(), language: MailLanguage, optedOut: z.boolean() }),
});

export const MAIL_OPS = [customersSetMail, customersGetMail];
