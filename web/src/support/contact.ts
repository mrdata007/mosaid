import type { SupportContact } from '@erp/contract';

export const DEFAULT_SUPPORT_CONTACT: SupportContact = {
  email: 'contact@mosaid.ma',
  phone: null,
  whatsapp: null,
  hours: null,
};

export const ONBOARDING_PRICING_URL = 'https://mosaid.ma/tarifs.html';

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
