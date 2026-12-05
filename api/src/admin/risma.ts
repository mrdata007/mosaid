// RISMA Technologies' own identity as the seller on the invoices it issues to its clients for the Mosaid subscription (1391).
// Decision (Ali 2026-12-05, "say which you chose"): no platform company exists in the database, so the invoice is a PDF
// made by the existing invoice renderer (api/src/pdf/render.ts) from the payment row; the seller block comes from here.
//
// What is printed comes only from what is published or configured:
//  - name, legal form, capital, seat and e-mail: as published on mosaid.ma (landing/legal.html, 2026-12);
//  - RC, ICE and IF: from the environment (RISMA_RC, RISMA_ICE, RISMA_IF). While the registration is under way they are
//    empty and the invoice prints « en cours d'immatriculation ». NEVER a made-up number.
// invoiceIdentityComplete() tells the admin screen whether the identity is complete enough to send an invoice.
import type { PdfParty } from '../pdf/render.js';

export interface RismaIdentity {
  legalName: string;
  legalForm: string;
  capital: string | null;
  address: string | null;
  city: string | null;
  rc: string | null;
  rcCity: string | null;
  ice: string | null;
  taxId: string | null;
  email: string | null;
}

/** What a missing identifier prints. */
export const IDENTIFIER_PENDING = "en cours d'immatriculation";

/** The published identity (landing/legal.html) with the identifiers not issued yet. */
export const RISMA_DEFAULTS: Readonly<RismaIdentity> = Object.freeze({
  legalName: 'RISMA Technologies',
  legalForm: 'SASU',
  capital: '100 000 DH',
  address: 'Boulevard Moulouya, Résidence Sami Center n° 10, 5e étage, bureau n° 60, Lotissement Selouane, Oulfa',
  city: 'Casablanca',
  rc: null,
  rcCity: 'Casablanca',
  ice: null,
  taxId: null,
  email: 'contact@mosaid.ma',
});

const clean = (v: string | undefined): string | null => {
  const t = (v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return t === '' ? null : t.slice(0, 200);
};

/** Reads RISMA_* from the environment values (already a plain record). */
export function loadRismaIdentity(env: {
  RISMA_RC?: string | undefined;
  RISMA_RC_CITY?: string | undefined;
  RISMA_ICE?: string | undefined;
  RISMA_IF?: string | undefined;
  RISMA_ADDRESS?: string | undefined;
  RISMA_CITY?: string | undefined;
  RISMA_CAPITAL?: string | undefined;
}): RismaIdentity {
  return {
    ...RISMA_DEFAULTS,
    capital: clean(env.RISMA_CAPITAL) ?? RISMA_DEFAULTS.capital,
    address: clean(env.RISMA_ADDRESS) ?? RISMA_DEFAULTS.address,
    city: clean(env.RISMA_CITY) ?? RISMA_DEFAULTS.city,
    rc: clean(env.RISMA_RC),
    rcCity: clean(env.RISMA_RC_CITY) ?? RISMA_DEFAULTS.rcCity,
    ice: clean(env.RISMA_ICE),
    taxId: clean(env.RISMA_IF),
  };
}

/** RC, ICE and IF all issued and configured. */
export function invoiceIdentityComplete(id: RismaIdentity): boolean {
  return id.rc !== null && id.ice !== null && id.taxId !== null;
}

/** The seller block of the invoice. Missing identifiers print the pending sentence, in the order of the Moroccan invoice. */
export function rismaParty(id: RismaIdentity): PdfParty {
  const lines: string[] = [];
  lines.push([id.legalForm, id.capital ? `capital ${id.capital}` : null].filter(Boolean).join(' — '));
  const place = [id.address, id.city].filter(Boolean).join(', ');
  if (place) lines.push(place);
  lines.push(`ICE : ${id.ice ?? IDENTIFIER_PENDING}`);
  lines.push(`IF : ${id.taxId ?? IDENTIFIER_PENDING}`);
  lines.push(`RC : ${id.rc ? (id.rcCity && !id.rc.toLowerCase().includes(id.rcCity.toLowerCase()) ? `${id.rc} ${id.rcCity}` : id.rc) : IDENTIFIER_PENDING}`);
  if (id.email) lines.push(id.email);
  return { name: id.legalName, lines };
}
