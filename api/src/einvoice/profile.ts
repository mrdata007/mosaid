/**
 * Moroccan / DGI e-invoice UBL 2.1 profile constants.
 *
 * Everything specific to Morocco or the DGI (Direction Générale des Impôts) lives
 * in this single file so that when the DGI publishes its official e-invoicing decree
 * and technical specification, only this file needs to be updated.
 *
 * IMPORTANT: No DGI e-invoicing decree or technical specification is published yet
 * (DECISIONS.md 2026-11-20). Every value below is marked `[Verify: DGI]`.
 * Unknown official identifiers use explicit `PLACEHOLDER` constants rather than
 * invented official codes.
 */

export const DGI_PROFILE = {
  /** UBL syntax version (OASIS UBL 2.1 Standard, 4 November 2013). [Verify: DGI] */
  ublVersionId: '2.1',

  /**
   * UBL CustomizationID (CIUS / national profile URN).
   * [Verify: DGI] Placeholder until the DGI publishes its official URN.
   */
  customizationId: 'urn:ma:dgi:einvoice:placeholder:v0',

  /**
   * UBL ProfileID (business process profile URN).
   * [Verify: DGI] Placeholder until the DGI publishes its official profile ID.
   */
  profileId: 'urn:ma:dgi:profile:placeholder:v0',

  /**
   * Document type codes (UNCL1001).
   * 380 = Commercial invoice, 381 = Credit note.
   * [Verify: DGI] Confirm whether DGI restricts or extends UNCL1001 codes.
   */
  documentTypeCodes: {
    invoice: '380',
    creditNote: '381',
  },

  /**
   * Default document currency (ISO 4217). Mosaid invoices are MAD only (0029).
   * [Verify: DGI] Confirm whether foreign-currency export invoices will be allowed.
   */
  defaultCurrencyCode: 'MAD',

  /**
   * Default country code (ISO 3166-1 alpha-2) for postal addresses when not stored.
   * [Verify: DGI] Confirm handling of foreign export buyers once country_code is stored.
   */
  defaultCountryCode: 'MA',

  /**
   * Fallback UN/ECE Recommendation 20 unit code when `units.ubl_code` is NULL.
   * C62 = "one" (unit/piece).
   * [Verify: DGI] Confirm accepted UN/ECE Rec 20 / Rec 21 subset.
   */
  defaultUnitCode: 'C62',

  /**
   * Tax scheme identifier (UN/ECE 5153).
   * [Verify: DGI] Confirm whether DGI uses "VAT" or a national tax scheme code.
   */
  taxSchemeId: 'VAT',

  /**
   * VAT category codes (UNCL5305).
   * S = Standard rate (rate > 0), E = Exempt from tax (rate = 0 with exemption note),
   * Z = Zero rated goods (rate = 0 without exemption note), O = Outside scope of VAT (explicit issued treatment).
   * [Verify: DGI] Confirm Moroccan CGI art. 91/92/94 exemption category & reason codes.
   */
  taxCategories: {
    standard: 'S',
    exempt: 'E',
    zeroRated: 'Z',
    outOfScope: 'O',
  },

  /**
   * Moroccan party identifier schemeIDs and placement in `cac:Party`.
   *
   * Placement convention (provisional, [Verify: DGI]):
   * - ICE (15 digits) -> `cac:PartyIdentification/cbc:ID[@schemeID]`
   * - TP / Patente    -> `cac:PartyIdentification/cbc:ID[@schemeID]`
   * - CNSS            -> `cac:PartyIdentification/cbc:ID[@schemeID]`
   * - IF (tax_id)     -> `cac:PartyTaxScheme/cbc:CompanyID` (with `cac:TaxScheme/cbc:ID`)
   * - RC              -> `cac:PartyLegalEntity/cbc:CompanyID[@schemeID]`
   *
   * [Verify: DGI] Replace all `MA:*:PLACEHOLDER` schemeIDs with official ICD / DGI scheme IDs.
   */
  partyIdSchemes: {
    /** Identifiant Commun de l'Entreprise (15 digits). [Verify: DGI] */
    ice: 'MA:ICE:PLACEHOLDER',
    /** Taxe Professionnelle (Patente). [Verify: DGI] */
    professionalTax: 'MA:TP:PLACEHOLDER',
    /** Numéro d'affiliation CNSS. [Verify: DGI] */
    cnss: 'MA:CNSS:PLACEHOLDER',
    /** Registre de Commerce (RC). [Verify: DGI] */
    tradeRegister: 'MA:RC:PLACEHOLDER',
  },
} as const;
