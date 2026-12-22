// Import targets T1 "Clients" and "Fournisseurs" (plan 2026-11-19 §3 T1; 0197 legal ids): the columns
// as the web and the API see them. The line rules live in api/src/imports/targets/partners.ts.
// ICE / IF / RC / Patente / ville du RC: the header synonyms are legal-ids.ts's (ONE list, French and
// Arabic), plus the usual "No ..." / "N ..." spellings (normHeader keeps "n°" as the word "n").
import { LEGAL_ID_HEADER_SYNONYMS, type LegalIdKind } from '../legal-ids.js';
import { withArabic } from './ar-texts.js';
import type { ImportFieldDef, ImportTargetMeta } from './fields.js';

/** The short names a legal-id header is built on ("No IF", "N IF", "Num. IF"…). */
const LEGAL_SHORT: Readonly<Record<LegalIdKind, readonly string[]>> = {
  ice: ['ICE'],
  taxId: ['IF', 'Identifiant fiscal'],
  tradeRegister: ['RC', 'Registre de commerce'],
  professionalTax: ['Patente', 'TP', 'Taxe professionnelle'],
};

/**
 * Odoo 18 spellings (res.partner). `company_registry` (« Company ID ») holds the ICE of a Moroccan firm (l10n_ma:
 * 15 digits) or an RC; `vat` holds the IF. The importer routes each value by its digit count (partners.ts).
 */
const EXPORT_ALIASES: Partial<Record<LegalIdKind, readonly string[]>> = {
  taxId: ['vat', 'Tax ID', 'Numéro de TVA', 'N° TVA', 'Numéro TVA', 'Identifiant TVA'],
  tradeRegister: ['company_registry', 'Company Registry', 'Company ID', 'ID de société', "ID d'entreprise", 'ID entreprise'],
};

function legalAliases(kind: LegalIdKind): string[] {
  const out = new Set<string>([...LEGAL_ID_HEADER_SYNONYMS[kind], ...(EXPORT_ALIASES[kind] ?? [])]);
  for (const s of LEGAL_SHORT[kind]) for (const p of ['No', 'N', 'Nº', 'Num.', 'Numero', 'N°']) out.add(`${p} ${s}`);
  return [...out];
}

const EMAIL_FIELD: ImportFieldDef = {
  key: 'email',
  labelFr: 'E-mail',
  labelAr: 'البريد الإلكتروني',
  aliases: ['Email', 'Mail', 'Adresse e-mail', 'Adresse email', 'Adresse mail', 'Adresse électronique', 'Courriel'],
  kind: 'text',
  // a reserved name (RFC 2606): the template's example line, imported by mistake, can never reach anybody
  example: 'contact@example.com',
  help: "Une seule adresse, gardée dans l'onglet E-mails du client. L'import n'active aucun envoi automatique. Si les e-mails automatiques sont déjà activés, ces clients les recevront.",
};

function partnerFields(who: 'client' | 'fournisseur'): ImportFieldDef[] {
  // "Raison sociale" last (BUG-6): alone in the file it is the Nom; next to a Nom / Client column it stays the Raison sociale
  const nameAliases =
    who === 'client'
      ? ['Client', 'Nom du client', 'Nom client', 'Clients', 'Customer', 'Name', 'Nom complet', 'الزبون', 'اسم الزبون', 'العميل', 'اسم العميل', 'الاسم', 'Raison sociale']
      : ['Fournisseur', 'Nom du fournisseur', 'Nom fournisseur', 'Fournisseurs', 'Supplier', 'Vendor', 'Name', 'Nom complet', 'المورد', 'اسم المورد', 'الاسم', 'Raison sociale'];
  return [
    { key: 'name', labelFr: 'Nom', labelAr: 'الاسم', aliases: nameAliases, required: true, kind: 'text', example: who === 'client' ? 'Atlas Négoce' : 'Sud Matériaux', help: '120 caractères au plus.' },
    {
      key: 'legalName',
      labelFr: 'Raison sociale',
      labelAr: 'الاسم التجاري',
      aliases: ['Dénomination', 'Dénomination sociale', 'Nom légal', 'Legal name', 'التسمية'],
      kind: 'text',
      example: who === 'client' ? 'ATLAS NEGOCE SARL' : 'SUD MATERIAUX SARL',
      help: 'Vide : le Nom, pour une société.',
    },
    {
      key: 'isCompany',
      labelFr: 'Type',
      labelAr: 'النوع',
      aliases: ['Société / Particulier', 'Societe ou particulier', 'Personne morale', 'Est une société', 'Société'],
      kind: 'choice',
      example: 'Société',
      help: 'Société ou Particulier (oui / non). Vide : Société.',
    },
    { key: 'ice', labelFr: 'ICE', labelAr: 'التعريف الموحد للمقاولة (ICE)', aliases: legalAliases('ice'), kind: 'ice', example: '001234567000089', help: '15 chiffres.' },
    { key: 'taxId', labelFr: 'IF', labelAr: 'التعريف الضريبي (IF)', aliases: legalAliases('taxId'), kind: 'code', example: '12345678', help: 'Identifiant fiscal : chiffres uniquement.' },
    { key: 'tradeRegister', labelFr: 'N° RC', labelAr: 'السجل التجاري (RC)', aliases: legalAliases('tradeRegister'), kind: 'code', example: '123456', help: 'Registre de commerce : chiffres uniquement.' },
    { key: 'tradeRegisterCity', labelFr: 'Ville du RC', labelAr: 'مدينة السجل التجاري', aliases: [...LEGAL_ID_HEADER_SYNONYMS.tradeRegisterCity], kind: 'text', example: 'Casablanca', help: 'Ville du tribunal du RC.' },
    { key: 'professionalTax', labelFr: 'Patente', labelAr: 'الرسم المهني (TP)', aliases: legalAliases('professionalTax'), kind: 'code', example: '34567890', help: 'Patente / TP : chiffres uniquement.' },
    { key: 'address', labelFr: 'Adresse', labelAr: 'العنوان', aliases: ['Adresse 1', 'Rue', 'Address'], kind: 'text', example: '12 rue de Fès', help: 'Adresse, Adresse 2 et Code postal sont réunis.' },
    { key: 'address2', labelFr: 'Adresse 2', labelAr: 'تكملة العنوان', aliases: ['Complément d’adresse', "Complément d'adresse", 'Address 2'], kind: 'text', example: 'Quartier industriel' },
    { key: 'postalCode', labelFr: 'Code postal', labelAr: 'الرمز البريدي', aliases: ['CP', 'Code postale', 'Zip'], kind: 'code', example: '20250' },
    { key: 'city', labelFr: 'Ville', labelAr: 'المدينة', aliases: ['City', 'Localité'], kind: 'text', example: 'Casablanca' },
    // Odoo country_id: only read to decide whether a 15-digit vat is an ICE (Morocco or blank); never stored
    { key: 'country', labelFr: 'Pays', labelAr: 'البلد', aliases: ['country_id', 'Country', 'country_code', 'الدولة'], kind: 'text', example: 'Maroc' },
    {
      key: 'phone',
      labelFr: 'Téléphone',
      labelAr: 'الهاتف',
      aliases: ['Tél', 'Tel', 'Tél.', 'Telephone', 'GSM', 'Mobile', 'Portable', 'Phone', 'رقم الهاتف'],
      kind: 'phone',
      example: '0612345678',
      help: 'Un nombre de 9 chiffres retrouve son 0.',
    },
    // 2026-12-22: the address of the customer's « E-mails » tab (customers.set_mail). Suppliers have no op that keeps
    // one from a file (theirs is saved when a purchase document is sent): their e-mail column stays "non importée".
    ...(who === 'client' ? [EMAIL_FIELD] : []),
    {
      key: 'paymentTermsDays',
      labelFr: 'Délai de paiement (jours)',
      labelAr: 'أجل الأداء',
      aliases: ['Délai de paiement', 'Délai paiement', 'Conditions de paiement (jours)', 'Échéance (jours)', 'Jours de paiement'],
      kind: 'integer',
      example: '60',
      help: '0 à 3650 jours.',
    },
  ];
}

export const CUSTOMERS_IMPORT_META: ImportTargetMeta = withArabic({
  key: 'customers',
  labelFr: 'Clients',
  pack: false,
  maxRows: 5000,
  partial: true,
  needs: ['partners.edit'],
  fields: partnerFields('client'),
});

export const SUPPLIERS_IMPORT_META: ImportTargetMeta = withArabic({
  key: 'suppliers',
  labelFr: 'Fournisseurs',
  pack: false,
  maxRows: 5000,
  partial: true,
  needs: ['partners.edit'],
  fields: partnerFields('fournisseur'),
});
