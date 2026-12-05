// RISMA Technologies' own identity as the seller on the invoices it issues to its clients for the Mosaid subscription (1391/1392).
// Decision (Ali 2026-12-05): no platform company exists in the database, so the invoice is a PDF made by the existing invoice
// renderer (api/src/pdf/render.ts) from the payment row.
//
// What is printed comes only from what is published or configured:
//  - name, legal form, capital (Ali confirmed 100 000 DH), seat and e-mail: as published on mosaid.ma (landing/legal.html);
//  - RC, ICE and IF: from the environment (RISMA_RC, RISMA_ICE, RISMA_IF), and optionally the patente and CNSS numbers
//    (RISMA_PATENTE, RISMA_CNSS), printed when set. NEVER an invented number.
// No payment can be recorded while RC, ICE or IF is missing (invoiceIdentityComplete, F3 of the review of #380): the identity
// is copied onto each payment (sellerRecord) so an invoice never changes afterwards, whatever the settings become.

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
  /** Taxe professionnelle number (optional). */
  patente: string | null;
  /** CNSS number (optional). */
  cnss: string | null;
  email: string | null;
}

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
  patente: null,
  cnss: null,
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
  RISMA_PATENTE?: string | undefined;
  RISMA_CNSS?: string | undefined;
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
    patente: clean(env.RISMA_PATENTE),
    cnss: clean(env.RISMA_CNSS),
  };
}

/** RC, ICE and IF all issued and configured: the condition to record a payment (and so to issue an invoice). */
export function invoiceIdentityComplete(id: RismaIdentity): boolean {
  return id.rc !== null && id.ice !== null && id.taxId !== null;
}

/**
 * The seller as stored on a payment, in the keys the PDF renderer reads (pdf/render.ts legalLines): the database refuses a
 * record without legal_name, ice, tax_id and trade_register. Empty values are left out.
 */
export function sellerRecord(id: RismaIdentity): Record<string, string> {
  const out: Record<string, string | null> = {
    legal_name: id.legalName,
    legal_form: id.legalForm,
    capital_text: id.capital,
    address: id.address,
    city: id.city,
    trade_register: id.rc,
    rc_city: id.rcCity,
    ice: id.ice,
    tax_id: id.taxId,
    patente: id.patente,
    cnss: id.cnss,
    email: id.email,
  };
  return Object.fromEntries(Object.entries(out).filter((e): e is [string, string] => e[1] !== null));
}
