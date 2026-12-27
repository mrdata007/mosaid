// W5-7 Customer portal i18n dictionary (FR + AR).
// Self-contained: ZERO dependency on internal Mosaid web namespaces.
// Ali's rules: view & download ONLY (no payment wording), neutral sign-in notice (zero CNDP / certification claims).

export type PortalLang = 'fr' | 'ar';

export interface PortalDict {
  title: string;
  subtitle: string;
  switchLang: string;
  unavailableTitle: string;
  unavailableBody: string;
  loading: string;
  retry: string;
  errorGeneric: string;
  signInTitle: string;
  signInLead: string;
  emailLabel: string;
  emailPlaceholder: string;
  sendCode: string;
  sending: string;
  codeSentHint: string;
  codeLabel: string;
  codePlaceholder: string;
  verifyCode: string;
  verifying: string;
  useAnotherEmail: string;
  invalidCode: string;
  invalidEmail: string;
  rateLimited: string;
  signInNotice: string;
  linkConfirmTitle: string;
  linkConfirmBody: string;
  linkContinue: string;
  linkBackToEmail: string;
  signOut: string;
  clientLabel: string;
  balanceLabel: string;
  balanceZero: string;
  balanceOverdue: string;
  balanceOpen: string;
  overdueLabel: string;
  tileInvoices: string;
  tileInvoicesSub: string;
  tileStatement: string;
  tileStatementSub: string;
  tileDocuments: string;
  tileDocumentsSub: string;
  navHome: string;
  navInvoices: string;
  navStatement: string;
  navDocuments: string;
  filterAll: string;
  filterOpen: string;
  filterOverdue: string;
  filterPaid: string;
  noInvoices: string;
  statusPaid: string;
  statusOpen: string;
  statusPartial: string;
  statusInPayment: string;
  statusOverdue: string;
  statusCredited: string;
  statusCreditNote: string;
  daysLate: string;
  dueDateLabel: string;
  issueDateLabel: string;
  totalTtcLabel: string;
  openAmountLabel: string;
  paidAmountLabel: string;
  htLabel: string;
  vatLabel: string;
  backToInvoices: string;
  downloadPdf: string;
  linesHeading: string;
  colDescription: string;
  colQty: string;
  colUnitPrice: string;
  colTotal: string;
  paymentsHeading: string;
  paymentMethodCash: string;
  paymentMethodCheque: string;
  paymentMethodLcn: string;
  paymentMethodTransfer: string;
  paymentMethodOther: string;
  paymentTermsLabel: string;
  correctsLabel: string;
  statementFrom: string;
  statementTo: string;
  statementRefresh: string;
  statementOpening: string;
  statementClosing: string;
  statementEmpty: string;
  colDate: string;
  colDocument: string;
  colDebit: string;
  colCredit: string;
  colBalance: string;
  stmtKindInvoice: string;
  stmtKindOpening: string;
  stmtKindCreditNote: string;
  stmtKindPayment: string;
  stmtKindRas: string;
  stmtKindBounced: string;
  stmtKindCancelled: string;
  stmtKindRasReversed: string;
  stmtKindRefund: string;
  stmtKindRefundCancelled: string;
  documentsTitle: string;
  documentsEmpty: string;
  downloadDocument: string;
  sharedOn: string;
  readOnlyFooter: string;
  currencyUnit: string;
}

export const PORTAL_DICT: Record<PortalLang, PortalDict> = {
  fr: {
    title: 'Espace client',
    subtitle: 'Consultation et téléchargement de vos documents',
    switchLang: 'العربية',
    unavailableTitle: 'Indisponible',
    unavailableBody: 'Cet espace client est momentanément indisponible. Contactez votre fournisseur pour plus d’informations.',
    loading: 'Chargement…',
    retry: 'Réessayer',
    errorGeneric: 'Une erreur est survenue. Veuillez réessayer.',
    signInTitle: 'Accéder à votre espace client',
    signInLead: 'Saisissez votre adresse e-mail pour recevoir un code de connexion à 6 chiffres.',
    emailLabel: 'Adresse e-mail',
    emailPlaceholder: 'nom@entreprise.ma',
    sendCode: 'Recevoir mon code par e-mail',
    sending: 'Envoi…',
    codeSentHint: 'Si cette adresse est autorisée, un code à 6 chiffres vient d’être envoyé par e-mail (valable 10 minutes).',
    codeLabel: 'Code à 6 chiffres',
    codePlaceholder: '000000',
    verifyCode: 'Se connecter',
    verifying: 'Vérification…',
    useAnotherEmail: 'Changer d’adresse e-mail',
    invalidCode: 'Code invalide ou expiré. Vérifiez le code ou demandez-en un nouveau.',
    invalidEmail: 'Veuillez saisir une adresse e-mail valide.',
    rateLimited: 'Trop de tentatives. Veuillez patienter quelques minutes.',
    signInNotice: 'Votre adresse e-mail est utilisée uniquement pour vérifier votre accès à cet espace de consultation sécurisé.',
    linkConfirmTitle: 'Confirmer votre connexion',
    linkConfirmBody: 'Cliquez sur « Continuer » pour ouvrir votre espace client avec ce lien à usage unique.',
    linkContinue: 'Continuer',
    linkBackToEmail: 'Se connecter avec un code par e-mail',
    signOut: 'Déconnexion',
    clientLabel: 'Client',
    balanceLabel: 'Montant dû',
    balanceZero: 'Tout est réglé',
    balanceOverdue: 'Facture(s) en retard',
    balanceOpen: 'Solde en cours',
    overdueLabel: 'Dont en retard',
    tileInvoices: 'Factures',
    tileInvoicesSub: 'Consulter et télécharger vos factures PDF',
    tileStatement: 'Relevé',
    tileStatementSub: 'Historique complet de votre compte',
    tileDocuments: 'Documents',
    tileDocumentsSub: 'Documents partagés avec vous',
    navHome: 'Accueil',
    navInvoices: 'Factures',
    navStatement: 'Relevé',
    navDocuments: 'Documents',
    filterAll: 'Toutes',
    filterOpen: 'À payer',
    filterOverdue: 'En retard',
    filterPaid: 'Payées',
    noInvoices: 'Aucune facture à afficher.',
    statusPaid: 'Payée',
    statusOpen: 'À payer',
    statusPartial: 'Partielle',
    statusInPayment: 'En paiement',
    statusOverdue: 'En retard',
    statusCredited: 'Annulée par avoir',
    statusCreditNote: 'Avoir',
    daysLate: 'j de retard',
    dueDateLabel: 'Échéance',
    issueDateLabel: 'Date',
    totalTtcLabel: 'Total TTC',
    openAmountLabel: 'Montant dû',
    paidAmountLabel: 'Déjà réglé',
    htLabel: 'Total HT',
    vatLabel: 'TVA',
    backToInvoices: 'Retour aux factures',
    downloadPdf: 'Télécharger le PDF',
    linesHeading: 'Détail des lignes',
    colDescription: 'Désignation',
    colQty: 'Qté',
    colUnitPrice: 'P.U. HT',
    colTotal: 'Total HT',
    paymentsHeading: 'Règlements enregistrés',
    paymentMethodCash: 'Espèces',
    paymentMethodCheque: 'Chèque',
    paymentMethodLcn: 'LCN',
    paymentMethodTransfer: 'Virement',
    paymentMethodOther: 'Règlement',
    paymentTermsLabel: 'Conditions de paiement',
    correctsLabel: 'Corrige la facture',
    statementFrom: 'Du',
    statementTo: 'Au',
    statementRefresh: 'Actualiser',
    statementOpening: 'Solde d’ouverture',
    statementClosing: 'Solde de clôture',
    statementEmpty: 'Aucun mouvement sur cette période.',
    colDate: 'Date',
    colDocument: 'Opération',
    colDebit: 'Débit',
    colCredit: 'Crédit',
    colBalance: 'Solde',
    stmtKindInvoice: 'Facture',
    stmtKindOpening: "Solde d'ouverture",
    stmtKindCreditNote: 'Avoir',
    stmtKindPayment: 'Règlement',
    stmtKindRas: 'Retenue à la source',
    stmtKindBounced: 'Règlement impayé',
    stmtKindCancelled: 'Règlement annulé',
    stmtKindRasReversed: 'Retenue annulée',
    stmtKindRefund: 'Remboursement',
    stmtKindRefundCancelled: 'Remboursement annulé',
    documentsTitle: 'Documents partagés',
    documentsEmpty: 'Aucun document partagé pour le moment.',
    downloadDocument: 'Télécharger',
    sharedOn: 'Partagé le',
    readOnlyFooter: 'Espace client en lecture et téléchargement uniquement.',
    currencyUnit: 'DH',
  },
  ar: {
    title: 'فضاء الزبون',
    subtitle: 'الاطلاع على وثائقكم وتنزيلها',
    switchLang: 'Français',
    unavailableTitle: 'غير متاح',
    unavailableBody: 'فضاء الزبون هذا غير متاح حالياً. يُرجى التواصل مع المورّد لمزيد من المعلومات.',
    loading: 'جارٍ التحميل…',
    retry: 'إعادة المحاولة',
    errorGeneric: 'حدث خطأ. يُرجى المحاولة مجدداً.',
    signInTitle: 'الدخول إلى فضاء الزبون',
    signInLead: 'أدخلوا عنوان بريدكم الإلكتروني لاستلام رمز دخول مكوّن من 6 أرقام.',
    emailLabel: 'البريد الإلكتروني',
    emailPlaceholder: 'nom@entreprise.ma',
    sendCode: 'استلام الرمز عبر البريد الإلكتروني',
    sending: 'جارٍ الإرسال…',
    codeSentHint: 'إذا كان هذا العنوان مسجلاً، فقد أُرسل رمز من 6 أرقام إلى بريدكم الإلكتروني (صالح لمدة 10 دقائق).',
    codeLabel: 'رمز التحقق (6 أرقام)',
    codePlaceholder: '000000',
    verifyCode: 'دخول',
    verifying: 'جارٍ التحقق…',
    useAnotherEmail: 'تغيير البريد الإلكتروني',
    invalidCode: 'الرمز غير صحيح أو منتهي الصلاحية. تحققوا من الرمز أو اطلبوا رمزاً جديداً.',
    invalidEmail: 'يُرجى إدخال عنوان بريد إلكتروني صحيح.',
    rateLimited: 'محاولات كثيرة جداً. يُرجى الانتظار بضع دقائق.',
    signInNotice: 'يُستخدم عنوان بريدكم الإلكتروني فقط للتحقق من ولوجكم إلى فضاء الاطلاع هذا.',
    linkConfirmTitle: 'تأكيد الدخول',
    linkConfirmBody: 'انقروا على «متابعة» لفتح فضاء الزبون باستخدام هذا الرابط المؤقت.',
    linkContinue: 'متابعة',
    linkBackToEmail: 'الدخول برمز عبر البريد الإلكتروني',
    signOut: 'تسجيل الخروج',
    clientLabel: 'الزبون',
    balanceLabel: 'المبلغ المستحق',
    balanceZero: 'تم الأداء بالكامل',
    balanceOverdue: 'فواتير متأخرة',
    balanceOpen: 'رصيد مستحق',
    overdueLabel: 'منها متأخرة',
    tileInvoices: 'الفواتير',
    tileInvoicesSub: 'الاطلاع على فواتيركم وتنزيلها بصيغة PDF',
    tileStatement: 'كشف الحساب',
    tileStatementSub: 'سجل كامل لعمليات حسابكم',
    tileDocuments: 'الوثائق',
    tileDocumentsSub: 'الوثائق المشتركة معكم',
    navHome: 'الرئيسية',
    navInvoices: 'الفواتير',
    navStatement: 'كشف الحساب',
    navDocuments: 'الوثائق',
    filterAll: 'الكل',
    filterOpen: 'للأداء',
    filterOverdue: 'متأخرة',
    filterPaid: 'مؤداة',
    noInvoices: 'لا توجد فواتير للعرض.',
    statusPaid: 'مؤداة',
    statusOpen: 'للأداء',
    statusPartial: 'جزئية',
    statusInPayment: 'قيد التحصيل',
    statusOverdue: 'متأخرة',
    statusCredited: 'ملغاة بإشعار دائن',
    statusCreditNote: 'إشعار دائن',
    daysLate: 'يوم تأخير',
    dueDateLabel: 'تاريخ الاستحقاق',
    issueDateLabel: 'التاريخ',
    totalTtcLabel: 'المجموع مع الضريبة',
    openAmountLabel: 'المبلغ المستحق',
    paidAmountLabel: 'المؤدى',
    htLabel: 'المجموع بدون ضريبة',
    vatLabel: 'الضريبة (TVA)',
    backToInvoices: 'العودة إلى الفواتير',
    downloadPdf: 'تنزيل ملف PDF',
    linesHeading: 'تفاصيل السطور',
    colDescription: 'البيان',
    colQty: 'الكمية',
    colUnitPrice: 'ثمن الوحدة',
    colTotal: 'المجموع',
    paymentsHeading: 'الأداءات المسجلة',
    paymentMethodCash: 'نقداً',
    paymentMethodCheque: 'شيك',
    paymentMethodLcn: 'كمبيالة',
    paymentMethodTransfer: 'تحويل بنكي',
    paymentMethodOther: 'أداء',
    paymentTermsLabel: 'شروط الأداء',
    correctsLabel: 'يصحح الفاتورة',
    statementFrom: 'من',
    statementTo: 'إلى',
    statementRefresh: 'تحديث',
    statementOpening: 'الرصيد الافتتاحي',
    statementClosing: 'الرصيد الختامي',
    statementEmpty: 'لا توجد حركات خلال هذه الفترة.',
    colDate: 'التاريخ',
    colDocument: 'العملية',
    colDebit: 'مدين',
    colCredit: 'دائن',
    colBalance: 'الرصيد',
    stmtKindInvoice: 'فاتورة',
    stmtKindOpening: 'رصيد افتتاحي',
    stmtKindCreditNote: 'إشعار دائن',
    stmtKindPayment: 'أداء',
    stmtKindRas: 'اقتطاع من المنبع',
    stmtKindBounced: 'أداء غير مؤدى',
    stmtKindCancelled: 'أداء ملغى',
    stmtKindRasReversed: 'إلغاء اقتطاع',
    stmtKindRefund: 'مبلغ مردود إليكم',
    stmtKindRefundCancelled: 'إلغاء ردّ المبلغ',
    documentsTitle: 'الوثائق المشتركة',
    documentsEmpty: 'لا توجد وثائق مشتركة حالياً.',
    downloadDocument: 'تنزيل',
    sharedOn: 'مُشارَكة بتاريخ',
    readOnlyFooter: 'فضاء الزبون مخصص للاطلاع والتنزيل فقط.',
    currencyUnit: 'DH',
  },
};

export function formatAmount(centimes: number, lang: PortalLang): string {
  const neg = centimes < 0;
  const abs = Math.abs(Math.round(centimes));
  const units = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0');
  const cents = String(abs % 100).padStart(2, '0');
  const unit = PORTAL_DICT[lang].currencyUnit;
  return `${neg ? '-' : ''}${units},${cents}\u00a0${unit}`;
}

export function formatIsoDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const [y, m, d] = iso.slice(0, 10).split('-');
  if (!y || !m || !d) return iso;
  return `${d}/${m}/${y}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
