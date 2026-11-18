// "Nous contacter": a WhatsApp link to Mosaid, read from the build config (never in the repo; plan 4b owner
// question 6). VITE_CONTACT_WHATSAPP = the international number, digits only (e.g. 2126xxxxxxxx). Until it
// is set (or while it still holds the placeholder token of .env.example) the button is not drawn. The app
// sends nothing: the link opens WhatsApp, the person writes.
export const CONTACT_PLACEHOLDER = '__MOSAID_CONTACT_WHATSAPP__';

export function contactHref(raw: string | undefined = import.meta.env.VITE_CONTACT_WHATSAPP as string | undefined): string | null {
  const digits = (raw ?? '').replace(/[\s+]/g, '');
  return /^\d{8,15}$/.test(digits) ? `https://wa.me/${digits}` : null;
}
