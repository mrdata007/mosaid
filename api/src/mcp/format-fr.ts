// French output for the assistants (MCP plan §3.2 "Outputs"): DH amounts, JJ/MM/AAAA dates, free
// text cut at 300 characters per field, one answer cut at 40 000 characters. Text from records is
// data: it is quoted as it is, never read by the server to decide anything.

export const FIELD_MAX = 300;
export const ANSWER_MAX = 40_000;

/** One free-text field: control characters removed, cut at 300 characters. */
export function field(v: unknown): string {
  if (v === null || v === undefined) return '';
  const s = String(v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return s.length > FIELD_MAX ? `${s.slice(0, FIELD_MAX - 1)}…` : s;
}

/** 1240000 centimes -> "12 400,00 DH". */
export function dh(centimes: number): string {
  const neg = centimes < 0;
  const abs = Math.abs(Math.trunc(centimes));
  const whole = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const cents = String(abs % 100).padStart(2, '0');
  return `${neg ? '-' : ''}${whole},${cents} DH`;
}

/** '2026-11-18' or an ISO timestamp -> '18/11/2026'. */
export function date(v: string | null | undefined): string {
  if (!v) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
}

/** Cuts an answer at 40 000 characters with a pointer to the next page. */
export function capAnswer(text: string, nextPage?: number): string {
  if (text.length <= ANSWER_MAX) return text;
  const tail = nextPage ? `\n… (réponse coupée ; suite : page ${nextPage})` : '\n… (réponse coupée)';
  return text.slice(0, ANSWER_MAX - tail.length) + tail;
}

/** The plain French sentence for an error code (never an internal message). */
export function errorSentence(code: string): string {
  switch (code) {
    case 'forbidden_role':
    case 'not_member':
      return 'Votre rôle dans Mosaid ne permet pas de voir ces données.';
    case 'no_session':
      return "La connexion à Mosaid n'est plus valable. Reconnectez l'assistant depuis Mosaid.";
    case 'pin_required':
      return 'Cette action se fait dans Mosaid, avec le PIN.';
    case 'pack_off':
      return "Le pack construction (chantiers, pointage, marchés) est désactivé pour cette société. Le propriétaire peut le réactiver dans Mosaid, Paramètres généraux.";
    case 'plan_module_locked':
      return "Ce module n'est pas compris dans la formule de la société. Les données déjà saisies restent lisibles dans Mosaid ; pour écrire, le propriétaire peut changer de formule (contact@mosaid.ma).";
    case 'account_blocked':
      return "Le compte Mosaid de la société est bloqué. Seul le propriétaire peut le rouvrir dans Mosaid.";
    case 'account_read_only':
      return 'Le compte Mosaid de la société est en lecture seule.';
    case 'rate_limited':
      return 'Trop de demandes. Réessayez dans une minute.';
    case 'not_found':
      return 'Introuvable dans Mosaid.';
    case 'invalid_input':
      return 'Demande mal formée.';
    case 'audit_failed':
      return "Mosaid n'a pas pu enregistrer la demande dans son journal : rien n'est renvoyé. Réessayez plus tard.";
    default:
      return "Mosaid n'a pas pu répondre. Réessayez plus tard.";
  }
}

// ---- M2 read tools: values, labels -------------------------------------------------------------

/** 1234 basis points -> "12,34 %". */
export function pct(bp: number): string {
  return `${(bp / 100).toFixed(2).replace('.', ',').replace(/,00$/, '')} %`;
}

/** "12.500" (a database decimal) -> "12,5". */
export function qty(v: string | number): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return field(v);
  return String(Math.round(n * 1000) / 1000).replace('.', ',');
}

/** year 2026, number 12 -> "2026-0012" (projects, sites, runs, payments: as the web shows them). */
export function yearNumber(year: number | null | undefined, number: number | null | undefined): string {
  if (year === null || year === undefined || number === null || number === undefined) return '';
  return `${year}-${String(number).padStart(4, '0')}`;
}

/** Enum values shown in French (statuses, kinds, methods); anything else is shown as it is. */
const WORDS: Record<string, string> = {
  draft: 'brouillon',
  sent: 'envoyé',
  accepted: 'accepté',
  refused: 'refusé',
  expired: 'expiré',
  cancelled: 'annulé',
  open: 'en cours',
  closed: 'clôturé',
  posted: 'validé',
  proposed: 'proposée',
  needs_check: 'à vérifier',
  confirmed: 'confirmée',
  rejected: 'rejetée',
  invoice: 'facture',
  credit_note: 'avoir',
  opening: "solde d'ouverture",
  not_paid: 'non payée',
  partial: 'partiel',
  in_payment: 'en paiement',
  credited: 'soldée par avoir',
  paid: 'payée',
  to_invoice: 'à facturer',
  fully_invoiced: 'facturée',
  nothing_to_invoice: 'rien à facturer',
  nothing: 'rien',
  full: 'complet',
  nothing_to_bill: 'rien à facturer',
  to_bill: 'à facturer',
  fully_billed: 'facturé',
  recorded: 'enregistré',
  deposited: 'remis en banque',
  cleared: 'encaissé',
  bounced: 'impayé',
  cash: 'espèces',
  cheque: 'chèque',
  transfer: 'virement',
  lcn: 'LCN',
  demande: 'demandée',
  commande: 'commandée',
  transfere: 'transférée',
  refuse: 'refusée',
  on_track: 'dans les temps',
  at_risk: 'à risque',
  off_track: 'en retard',
  on_hold: 'en pause',
  done: 'terminé',
  warehouse: 'dépôt',
  vehicle: 'véhicule',
  damaged: 'abîmé',
  site: 'chantier',
  repere: 'repéré',
  etude: "à l'étude",
  preparation: 'en préparation',
  depose: 'déposé',
  gagne: 'gagné',
  perdu: 'perdu',
  annule: 'annulé',
  a_constituer: 'à constituer',
  a_liberer: 'à libérer',
  mainlevee_demandee: 'mainlevée demandée',
  liberee: 'libérée',
  saisie: 'saisie',
  definitive: 'définitive',
  retenue: 'retenue de garantie',
  receipt: 'réception',
  delivery: 'livraison',
  issue_production: 'sortie fabrication',
  return_production: 'retour fabrication',
  production_output: 'entrée fabrication',
  transfer_out: 'transfert sortant',
  transfer_in: 'transfert entrant',
  adjustment: 'ajustement',
  to_damaged: 'vers abîmé',
  revaluation: 'réévaluation',
  reversal: 'annulation',
  customer_return: 'retour client',
  supplier_return: 'retour fournisseur',
  used: 'utilisé',
  returned: 'rendu',
  waiting: 'en attente',
  approved: 'approuvé',
  none: 'aucun',
  collected: 'TVA collectée',
  deductible: 'TVA déductible',
  supplier_invoice: 'facture fournisseur',
  supplier_credit_note: 'avoir fournisseur',
  expense: 'dépense',
};

/** An enum value or a boolean in French. */
export function word(v: unknown): string {
  if (typeof v === 'boolean') return v ? 'oui' : 'non';
  if (typeof v !== 'string') return field(v);
  return WORDS[v] ?? field(v);
}

/** French labels of the record keys shown in the text (a key without a label is in structuredContent only). */
const LABELS: Record<string, string> = {
  legalName: 'Raison sociale',
  ice: 'ICE',
  taxId: 'IF',
  tradeRegister: 'RC',
  tradeRegisterCity: 'Ville du RC',
  professionalTax: 'Patente',
  address: 'Adresse',
  city: 'Ville',
  region: 'Région',
  phone: 'Téléphone',
  paymentTermsDays: 'Délai de paiement (jours)',
  active: 'Actif',
  unitCode: 'Unité',
  qtyBase: 'Quantité',
  usableQtyBase: 'Quantité utilisable',
  minQtyBase: 'Minimum',
  belowMin: 'Sous le minimum',
  valueCentimes: 'Valeur',
  unitCostCentimes: 'Coût unitaire',
  salePriceCentimes: 'Prix de vente',
  saleVatRateBp: 'TVA vente',
  qtySold: 'Quantité vendue',
  status: 'Statut',
  kind: 'Type',
  customerName: 'Client',
  supplierName: 'Fournisseur',
  supplierRef: 'Réf. fournisseur',
  partnerName: 'Tiers',
  quoteDate: 'Date du devis',
  validUntil: "Valable jusqu'au",
  orderDate: 'Date de commande',
  expectedDate: 'Livraison prévue',
  invoiceDate: 'Date de facture',
  dueDate: 'Échéance',
  deliveryDate: 'Date de livraison',
  receiptDate: 'Date de réception',
  paidOn: 'Payé le',
  htCentimes: 'Total HT',
  vatCentimes: 'TVA',
  ttcCentimes: 'Total TTC',
  totalCentimes: 'Total TTC',
  openCentimes: 'Reste dû',
  creditCentimes: 'Crédit',
  amountCentimes: 'Montant',
  allocatedCentimes: 'Montant affecté',
  refundedCentimes: 'Montant remboursé au client',
  costCentimes: 'Coût',
  marginCentimes: 'Marge',
  paymentState: 'Paiement',
  overdueDays: 'Jours de retard',
  invoiceStatus: 'Facturation',
  toInvoiceHtCentimes: 'Reste à facturer HT',
  receiptStatus: 'Réception',
  billingStatus: 'Facturation fournisseur',
  buyerName: 'Acheteur',
  note: 'Note',
  method: 'Mode',
  instrumentNumber: 'N° de pièce',
  bankName: 'Banque',
  bank: 'Banque',
  projectName: 'Projet',
  productName: 'Produit',
  quantity: 'Quantité prévue',
  outputQty: 'Quantité produite',
  isAbnormal: 'Anomalie',
  abnormalReason: "Motif de l'anomalie",
  outputValueCentimes: 'Valeur produite',
  labourCentimes: "Main-d'œuvre",
  projectStatus: 'Statut du projet',
  siteMode: 'Mode de stock',
  siteChiefName: 'Chef de chantier',
  myRole: 'Mon rôle',
  plannedStart: 'Début prévu',
  plannedEnd: 'Fin prévue',
  progressBp: 'Avancement',
  physicalBp: 'Avancement physique',
  financialBp: 'Avancement financier',
  plannedAmountCentimes: 'Montant prévu',
  openRequests: 'Demandes ouvertes',
  architect: 'Architecte',
  clientContact: 'Contact client',
  neededOn: 'Pour le',
  askedByName: 'Demandé par',
  decisionNote: 'Décision',
  folderName: 'Dossier',
  docType: 'Type de pièce',
  issuedOn: 'Émis le',
  expiresOn: 'Expire le',
  health: 'Santé',
  managerName: 'Responsable',
  description: 'Description',
  openTaskCount: 'Tâches ouvertes',
  reference: 'Référence',
  object: 'Objet',
  nature: 'Nature',
  stage: 'Étape',
  estimateCentimes: 'Estimation',
  cautionCentimes: 'Caution provisoire',
  submissionDeadline: 'Date limite de dépôt',
  bidTtcCentimes: 'Offre TTC',
  responsibleName: 'Responsable',
  tenderReference: "Appel d'offres",
  expectedReleaseOn: 'Libération prévue',
  releasedOn: 'Libérée le',
  locationName: 'Emplacement',
  itemName: 'Article',
  batchNumber: 'Lot',
  expiryDate: 'Péremption',
  occurredAt: 'Date',
  reason: 'Motif',
  fromLocationName: 'De',
  toLocationName: 'Vers',
  qty: 'Quantité',
  unitPriceCentimes: 'Prix unitaire',
  unitPriceHtCentimes: 'Prix unitaire HT',
  lineTotalCentimes: 'Total ligne',
  vatRateBp: 'TVA',
  text: 'Texte',
  displayName: 'Nom',
  role: 'Rôle',
  no: 'N°',
  position: 'N°',
  direction: 'Sens',
  qtyOrdered: 'Commandé',
  receivedQty: 'Reçu',
  billedQty: 'Facturé',
  orderedQty: 'Commandé',
  deliveredQty: 'Livré',
  invoicedQty: 'Facturé',
  allocations: 'Affectations',
};

export function labelOf(key: string): string | undefined {
  return LABELS[key];
}

/** One value as French text, by its key: *Centimes -> DH, *Bp -> %, dates -> JJ/MM/AAAA, enums -> words. */
export function valueOf(key: string, v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number' && key.endsWith('Centimes')) return dh(v);
  if (typeof v === 'number' && key.endsWith('Bp')) return pct(v);
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) return date(v);
  if (typeof v === 'string' && /(qty|Qty|quantity|QtyBase)$/.test(key) && /^-?\d+(\.\d+)?$/.test(v)) return qty(v);
  return word(v);
}
