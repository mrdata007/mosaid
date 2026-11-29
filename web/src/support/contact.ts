import type { SupportContact } from '@erp/contract';

export const DEFAULT_SUPPORT_CONTACT: SupportContact = {
  email: 'contact@mosaid.ma',
  phone: null,
  whatsapp: null,
  hours: null,
};

export const ONBOARDING_PRICING_URL = 'https://mosaid.ma/tarifs.html';

function isNullableText(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

/** The public login screen reads the strict support shape before the signed-in schema bundle loads. */
export function parseSupportContact(value: unknown): SupportContact | null {
  if (typeof value !== 'object' || value === null) return null;
  const fields = value as Record<string, unknown>;
  if (
    Object.keys(fields).length !== Object.keys(DEFAULT_SUPPORT_CONTACT).length ||
    typeof fields.email !== 'string' ||
    !isNullableText(fields.phone) ||
    !isNullableText(fields.whatsapp) ||
    !isNullableText(fields.hours)
  ) return null;

  return {
    email: fields.email.trim() || DEFAULT_SUPPORT_CONTACT.email,
    phone: fields.phone?.trim() || null,
    whatsapp: fields.whatsapp?.trim() || null,
    hours: fields.hours?.trim() || null,
  };
}

export function mailtoHref(email: string | null | undefined): string | null {
  const trimmed = email?.trim() ?? '';
  return trimmed ? `mailto:${trimmed}` : null;
}

export function telHref(phone: string | null | undefined): string | null {
  const cleaned = (phone ?? '').replace(/[^\d+]/g, '');
  return /\d/.test(cleaned) ? `tel:${cleaned}` : null;
}

export function whatsappHref(whatsapp: string | null | undefined): string | null {
  const digits = (whatsapp ?? '').replace(/\D/g, '');
  return /^\d{8,15}$/.test(digits) ? `https://wa.me/${digits}` : null;
}
