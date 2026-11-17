// Expected columns per entity. Each field lists the headers Odoo's Export gives it: the French
// label (normal export) and the technical name ("import-compatible" export). Headers are matched
// after folding: accents dropped, lower case, punctuation as spaces. Keep MAPPING.md in step.

export type Entity = 'customers' | 'suppliers' | 'products' | 'customer_invoices' | 'supplier_bills';

export const ENTITIES: readonly Entity[] = ['customers', 'suppliers', 'products', 'customer_invoices', 'supplier_bills'];

export interface FieldSpec {
  key: string;
  aliases: readonly string[];
  required?: boolean;
}

/** accents off, lower case, anything but letters / digits / '/' becomes one space. */
export function normHeader(h: string): string {
  return h
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9/]+/g, ' ')
    .trim();
}

const PARTNER_FIELDS: readonly FieldSpec[] = [
  { key: 'odoo_id', aliases: ['id', 'ID externe', 'External ID'] },
  { key: 'name', aliases: ['Nom', 'Nom affiché', 'Nom complet', 'name', 'display_name', 'complete_name'], required: true },
  { key: 'is_company', aliases: ['Est une société', 'Est une entreprise', 'is_company'] },
  { key: 'company_type', aliases: ['Type de société', "Type d'entreprise", 'Type de partenaire', 'company_type'] },
  { key: 'ice', aliases: ['ICE', 'N° ICE', 'Numéro ICE', 'Identifiant commun de l entreprise', 'l10n_ma_ice', 'x_ice', 'x_studio_ice'] },
  { key: 'vat', aliases: ['N° TVA', 'Numéro de TVA', 'NIF', "N° d'identification fiscale", "Numéro d'identification fiscale", 'Identifiant fiscal', 'TVA', 'vat'] },
  { key: 'company_registry', aliases: ['Registre de commerce', 'Numéro de registre', 'ID entreprise', 'company_registry'] },
  { key: 'street', aliases: ['Rue', 'Adresse', 'street'] },
  { key: 'street2', aliases: ['Rue 2', 'Rue2', 'Complément d adresse', 'street2'] },
  { key: 'zip', aliases: ['Code postal', 'C.P.', 'zip'] },
  { key: 'city', aliases: ['Ville', 'city'] },
  { key: 'country', aliases: ['Pays', 'country_id', 'country_id/id'] },
  { key: 'phone', aliases: ['Téléphone', 'Tél.', 'phone'] },
  { key: 'mobile', aliases: ['Mobile', 'Portable', 'mobile'] },
  { key: 'email', aliases: ['Courriel', 'E-mail', 'Email', 'Adresse e-mail', 'email'] },
];

const PRODUCT_FIELDS: readonly FieldSpec[] = [
  { key: 'odoo_id', aliases: ['id', 'ID externe', 'External ID'] },
  { key: 'code', aliases: ['Référence interne', 'Référence', 'Code', 'default_code'] },
  { key: 'name', aliases: ['Nom', 'Nom du produit', 'Produit', 'name'], required: true },
  { key: 'uom', aliases: ['Unité de mesure', 'Unité', 'UdM', 'uom_id', 'uom_id/id', 'uom_name'] },
  { key: 'sale_price', aliases: ['Prix de vente', 'list_price', 'lst_price'] },
  { key: 'cost', aliases: ['Coût', 'Cout', "Prix d'achat", 'standard_price'] },
  { key: 'category', aliases: ['Catégorie de produit', 'Catégorie', 'categ_id', 'categ_id/id'] },
  { key: 'type', aliases: ['Type de produit', "Type d'article", 'Type', 'detailed_type', 'type'] },
  { key: 'active', aliases: ['Actif', 'active'] },
];

const MOVE_FIELDS: readonly FieldSpec[] = [
  { key: 'odoo_id', aliases: ['id', 'ID externe', 'External ID'] },
  { key: 'number', aliases: ['Numéro', 'Nom', 'Référence de la pièce', 'name'], required: true },
  { key: 'date', aliases: ['Date de facturation', 'Date de la facture', 'Date de facture', 'invoice_date'], required: true },
  { key: 'due_date', aliases: ["Date d'échéance", 'Échéance', 'invoice_date_due'] },
  { key: 'partner_ref', aliases: ['partner_id/id', 'Partenaire/ID externe'] },
  { key: 'partner', aliases: ['Partenaire', 'Client', 'Fournisseur', 'partner_id', 'invoice_partner_display_name'], required: true },
  { key: 'supplier_ref', aliases: ['Référence de la facture', 'Référence fournisseur', 'Référence', 'ref'] },
  { key: 'total', aliases: ['Total', 'Total TTC', 'Montant total', 'amount_total'] },
  { key: 'total_signed', aliases: ['Total signé', 'amount_total_signed', 'amount_total_in_currency_signed'] },
  { key: 'residual', aliases: ['Montant dû', 'Montant du', 'Reste à payer', 'amount_residual'] },
  { key: 'residual_signed', aliases: ['Montant dû signé', 'amount_residual_signed'] },
  { key: 'state', aliases: ['Statut', 'État', 'state'] },
  { key: 'payment_state', aliases: ['État du paiement', 'Statut du paiement', 'payment_state'] },
  { key: 'move_type', aliases: ['Type', 'move_type'] },
  { key: 'currency', aliases: ['Devise', 'currency_id', 'currency_id/id'] },
];

export const FIELDS: Record<Entity, readonly FieldSpec[]> = {
  customers: PARTNER_FIELDS,
  suppliers: PARTNER_FIELDS,
  products: PRODUCT_FIELDS,
  customer_invoices: MOVE_FIELDS,
  supplier_bills: MOVE_FIELDS,
};

export interface ColumnMap {
  index: Record<string, number>;
  /** Required keys with no column. */
  missing: string[];
  /** Headers used by no field (reported, never an error). */
  unused: string[];
}

/** First header matching any alias of a field wins; a header serves one field only. */
export function resolveColumns(headers: readonly string[], fields: readonly FieldSpec[]): ColumnMap {
  const normed = headers.map(normHeader);
  const taken = new Set<number>();
  const index: Record<string, number> = {};
  for (const f of fields) {
    for (const alias of f.aliases) {
      const a = normHeader(alias);
      const i = normed.findIndex((h, j) => h === a && !taken.has(j));
      if (i >= 0) {
        index[f.key] = i;
        taken.add(i);
        break;
      }
    }
  }
  // Odoo's import-compatible export names a many2one column both "partner_id" (name) and
  // "partner_id/id" (external id); a normal export may hold just the name. Nothing else to do.
  const missing = fields.filter((f) => f.required && index[f.key] === undefined).map((f) => f.key);
  const unused = headers.filter((_, j) => !taken.has(j) && headers[j] !== '');
  return { index, missing, unused };
}
