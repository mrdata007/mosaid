import { products } from './products.mjs';

// The catalogue supplies the translated module heading. These are invented records for that module.
const definitions = {};
function table(ids, columns, rows, layout = 'table') {
  for (const id of ids.split(' ')) definitions[id] = [layout, columns, rows];
}
const config = (ids, column, rows) => table(ids, ['Nom|الاسم', column], rows);
const report = (ids, rows) => table(ids, ['Rubrique|البند', 'Montant (DH)|المبلغ (درهم)'], rows, 'statement');
config('equipes config-equipes', 'Responsable|المسؤول', [
  ['Vente comptoir|بيع بالمحل', 'Nadia|نادية'],
  ['Grands comptes|الحسابات الكبرى', 'Lina|لينا'],
  ['Chantiers|الأوراش', 'Omar|عمر'],
]);
table(
  'analyse-produits',
  ['Produit|المنتج', 'Unités vendues|الوحدات المباعة'],
  [
    ['Panneau MDF|لوح MDF', '48'],
    ['Porte chêne|باب بلوط', '28'],
    ['Charnière|مفصل', '72'],
  ],
  'bars',
);
config('modes-expedition', 'Délai|الأجل', [
  ['Retrait au dépôt|استلام من المستودع', 'Jour même|اليوم نفسه'],
  ['Livraison locale|تسليم محلي', '24 h'],
  ['Transport chantier|النقل إلى الورش', '48 h'],
]);
config('etiquettes', 'Usage|الاستخدام', [
  ['Prioritaire|ذو أولوية', 'Suivi commercial|متابعة تجارية'],
  ['Chantier|ورش', 'Livraisons sur site|التسليم بالموقع'],
  ['Professionnel|مهني', 'Compte entreprise|حساب شركة'],
]);
config('attributs', 'Valeurs|القيم', [
  ['Essence|نوع الخشب', 'Chêne · Hêtre|بلوط · زان'],
  ['Finition|التشطيب', 'Mate · Satinée|مطفي · ساتاني'],
  ['Épaisseur|السُمك', '12 · 18 · 22 mm'],
]);
config('categories-produits', 'Famille|الفئة', [
  ['Panneaux|ألواح', 'Bois|خشب'],
  ['Charnières|مفصلات', 'Quincaillerie|لوازم'],
  ['Vernis|طلاء', 'Finitions|تشطيبات'],
]);
config('paiements-en-ligne fournisseurs-paiement modes-paiement', 'Canal|القناة', [
  ['Carte bancaire|بطاقة بنكية', 'Terminal|جهاز الدفع'],
  ['Virement|تحويل', 'Banque|البنك'],
  ['Paiement mobile|دفع بالهاتف', 'Portefeuille|المحفظة'],
]);
config('parametres', 'Choix|الاختيار', [
  ['Responsable|المسؤول', 'Nadia|نادية'],
  ['Validation|المصادقة', 'Par le responsable|بواسطة المسؤول'],
  ['Rappels|التذكيرات', 'Chaque semaine|كل أسبوع'],
]);
table(
  'montants-a-regler relances montants-fournisseurs',
  ['Tiers|الطرف', 'Échéance|تاريخ الاستحقاق', 'Solde|الرصيد'],
  [
    ['Atelier Atlas', '24/11/2026', '4 200 DH'],
    ['Menuiserie Salé|نجارة سلا', '27/11/2026', '2 850 DH'],
    ['Bois du Rif|أخشاب الريف', '30/11/2026', '1 640 DH'],
  ],
);
table(
  'produits produits-fournisseurs listes-prix',
  ['Article|الصنف', 'Unité|الوحدة', 'Prix|السعر'],
  [
    ['Panneau chêne|لوح بلوط', 'm²', '240 DH'],
    ['Profilé alu|قطاع ألمنيوم', 'm', '95 DH'],
    ['Charnière acier|مفصل فولاذي', 'U', '15 DH'],
  ],
);
definitions['notes-de-frais'] = products.notesDeFrais;
config('comptes-bancaires ajouter-banque banques', 'Banque|البنك', [
  ['Compte courant|الحساب الجاري', 'Agence Rabat|وكالة الرباط'],
  ['Compte chantier|حساب الورش', 'Agence Salé|وكالة سلا'],
]);
table(
  'pieces ecritures journal-ecritures rapport-journal grand-livre livre-tiers analytiques',
  ['Libellé|البيان', 'Débit|مدين', 'Crédit|دائن'],
  [
    ['Achat de bois|شراء الخشب', '2 400 DH', '—'],
    ['TVA récupérable|ضريبة قابلة للاسترداد', '480 DH', '—'],
    ['Fournisseur Atlas|مورد أطلس', '—', '2 880 DH'],
  ],
);
config('transferts modeles-distribution', 'Affectation|التوزيع', [
  ['Atelier|الورشة', '60 %'],
  ['Chantiers|الأوراش', '30 %'],
  ['Administration|الإدارة', '10 %'],
]);
report('immobilisations amortissement', [
  ['Scie à panneaux|منشار الألواح', '48 000'],
  ['Machine de perçage|آلة الثقب', '16 500'],
  ['Véhicule utilitaire|مركبة نفعية', '95 000'],
]);
config('verrouillage', 'Dernière clôture|آخر إقفال', [
  ['Ventes|المبيعات', '31/10/2026'],
  ['Achats|المشتريات', '31/10/2026'],
  ['Fiscalité|الضرائب', '30/09/2026'],
]);
report('bilan resume-general', [
  ['Immobilisations|الأصول الثابتة', '145 000'],
  ['Stocks|المخزون', '68 000'],
  ['Créances clients|ديون الزبناء', '42 000'],
]);
report('compte-resultat', [
  ['Chiffre d’affaires|رقم المعاملات', '168 000'],
  ['Charges|التكاليف', '112 000'],
  ['Résultat|النتيجة', '56 000'],
]);
report('flux-tresorerie', [
  ['Solde initial|الرصيد الأولي', '32 000'],
  ['Encaissements|المقبوضات', '72 000'],
  ['Décaissements|المدفوعات', '41 000'],
]);
report('balance-generale plan-comptable', [
  ['3421 · Clients|3421 · الزبناء', '42 000'],
  ['4411 · Fournisseurs|4411 · الموردون', '28 000'],
  ['5141 · Banque|5141 · البنك', '61 000'],
]);
report('analyse-factures', [
  ['Brouillon|مسودة', '6 400'],
  ['Comptabilisées|مسجّلة', '38 520'],
  ['En retard|متأخرة', '9 500'],
]);
report('charges-avance produits-avance', [
  ['Contrat annuel|عقد سنوي', '12 000'],
  ['Part du mois|حصة الشهر', '1 000'],
  ['Solde à répartir|الرصيد للتوزيع', '11 000'],
]);
report('rapports-analytiques', [
  ['Atelier|الورشة', '62 000'],
  ['Pose|التركيب', '31 200'],
  ['Transport|النقل', '8 500'],
]);
config('conditions-paiement niveaux-relance', 'Délai|الأجل', [
  ['À réception|عند الاستلام', '0 j|0 يوم'],
  ['Échéance courte|أجل قصير', '15 j|15 يوماً'],
  ['Échéance standard|أجل عادي', '30 j|30 يوماً'],
]);
config('incoterms', 'Livraison|التسليم', [
  ['EXW', 'Départ usine|باب المصنع'],
  ['FCA', 'Franco transporteur|التسليم للناقل'],
  ['DAP', 'Rendu au lieu|التسليم في المكان'],
]);
config('modeles-reconciliation', 'Critère|المعيار', [
  ['Virement client|تحويل زبون', 'Référence facture|مرجع الفاتورة'],
  ['Frais bancaires|رسوم بنكية', 'Libellé bancaire|بيان البنك'],
]);
config('synchronisation', 'Source|المصدر', [
  ['Compte courant|الحساب الجاري', 'Relevé bancaire|كشف بنكي'],
  ['Compte chantier|حساب الورش', 'Fichier de relevé|ملف كشف الحساب'],
]);
config('journaux groupes-journaux', 'Code|الرمز', [
  ['Ventes|المبيعات', 'VEN'],
  ['Achats|المشتريات', 'ACH'],
  ['Opérations diverses|عمليات مختلفة', 'OD'],
]);
config('devises', 'Code ISO|رمز ISO', [
  ['Dirham marocain|درهم مغربي', 'MAD'],
  ['Euro|يورو', 'EUR'],
  ['Dollar américain|دولار أمريكي', 'USD'],
]);
config('positions-fiscales unites-fiscales', 'Périmètre|النطاق', [
  ['Maroc|المغرب', 'Opérations locales|عمليات محلية'],
  ['Exportation|التصدير', 'Ventes hors Maroc|مبيعات خارج المغرب'],
]);
config('modeles-actif', 'Durée indicative|المدة التقديرية', [
  ['Outillage|أدوات', '5 ans|5 سنوات'],
  ['Machines|آلات', '10 ans|10 سنوات'],
]);
config('comptes-analytiques plans-analytiques', 'Centre|المركز', [
  ['Atelier Rabat|ورشة الرباط', 'Production|الإنتاج'],
  ['Chantier Salé|ورش سلا', 'Pose|التركيب'],
]);
table(
  'fabrications deconstruction',
  ['Ordre|الأمر', 'Article|المنتج', 'Quantité|الكمية'],
  [
    ['OF-042', 'Porte chêne|باب بلوط', '6'],
    ['OF-043', 'Cadre alu|إطار ألمنيوم', '12'],
    ['OF-044', 'Tiroir|درج', '8'],
  ],
);
table(
  'ajustements',
  ['Article|الصنف', 'Théorique|النظري', 'Compté|المعدود'],
  [
    ['Panneau MDF|لوح MDF', '45', '44'],
    ['Charnière|مفصل', '80', '82'],
    ['Poignée|مقبض', '32', '32'],
  ],
);
table(
  'vieillissement performance analyse',
  ['Catégorie|الفئة', 'Unités|الوحدات'],
  [
    ['Découpe|التقطيع', '38'],
    ['Assemblage|التجميع', '32'],
    ['Finition|التشطيب', '24'],
  ],
  'bars',
);
config('types-operations', 'Sens|الاتجاه', [
  ['Réception|استلام', 'Entrée|دخول'],
  ['Livraison|تسليم', 'Sortie|خروج'],
  ['Transfert|تحويل', 'Interne|داخلي'],
]);
config('strategies', 'Emplacement|الموقع', [
  ['Bois brut|خشب خام', 'A-01'],
  ['Quincaillerie|لوازم', 'B-03'],
  ['Produits finis|منتجات تامة', 'C-02'],
]);
config('conditionnements', 'Contenu|المحتوى', [
  ['Carton|صندوق', '12 U'],
  ['Palette|نقالة', '48 U'],
  ['Sachet|كيس', '6 U'],
]);
table(
  'regles-reassort',
  ['Article|الصنف', 'Min.', 'Max.'],
  [
    ['Vis|براغي', '100', '500'],
    ['Panneau MDF|لوح MDF', '20', '80'],
    ['Charnière|مفصل', '40', '160'],
  ],
);
table(
  'nomenclatures',
  ['Composant|المكوّن', 'Quantité|الكمية', 'Unité|الوحدة'],
  [
    ['Panneau|لوح', '2', 'm²'],
    ['Charnière|مفصل', '3', 'U'],
    ['Poignée|مقبض', '1', 'U'],
  ],
);
config('actions', 'Destination|الوجهة', [
  ['Classer la facture|تصنيف الفاتورة', 'Comptabilité|المحاسبة'],
  ['Archiver le devis|أرشفة عرض السعر', 'Ventes|المبيعات'],
]);
config('partages', 'Destinataire|المستلم', [
  ['Plan de pose|مخطط التركيب', 'Équipe chantier|فريق الورش'],
  ['Bon signé|السند الموقّع', 'Administration|الإدارة'],
]);
config('modeles', 'Format|الصيغة', [
  ['Suivi de chantier|متابعة الورش', 'Classeur|مصنف'],
  ['Comparatif fournisseurs|مقارنة الموردين', 'Classeur|مصنف'],
]);
config('types-activites plans-activite', 'Responsable|المسؤول', [
  ['Appel client|اتصال بالزبون', 'Ventes|المبيعات'],
  ['Contrôle|فحص', 'Atelier|الورشة'],
  ['Visite|زيارة', 'Chantier|الورش'],
]);
config('civilites', 'Abréviation|الاختصار', [
  ['Madame|السيدة', 'Mme'],
  ['Monsieur|السيد', 'M.'],
]);
config('secteurs', 'Code|الرمز', [
  ['Construction|البناء', 'BTP'],
  ['Menuiserie|النجارة', 'MEN'],
  ['Commerce|التجارة', 'COM'],
]);
config('pays groupes-pays etats', 'Code|الرمز', [
  ['Maroc|المغرب', 'MA'],
  ['France|فرنسا', 'FR'],
  ['Espagne|إسبانيا', 'ES'],
]);
config('departements config-departements organigramme', 'Responsable|المسؤول', [
  ['Atelier|الورشة', 'Omar|عمر'],
  ['Achats|المشتريات', 'Nadia|نادية'],
  ['Administration|الإدارة', 'Lina|لينا'],
]);
config('contrats types-emploi postes', 'Équipe|الفريق', [
  ['Menuisier|نجار', 'Atelier|الورشة'],
  ['Conducteur|سائق', 'Livraison|التسليم'],
  ['Cheffe de chantier|رئيسة ورش', 'Pose|التركيب'],
]);
config('lieux', 'Ville|المدينة', [
  ['Atelier principal|الورشة الرئيسية', 'Rabat|الرباط'],
  ['Dépôt central|المستودع المركزي', 'Salé|سلا'],
]);
config('raisons-depart', 'Type|النوع', [
  ['Fin de contrat|نهاية العقد', 'Fin de mission|نهاية المهمة'],
  ['Retraite|تقاعد', 'Départ définitif|مغادرة نهائية'],
]);
definitions.horaires = products.planning;
definitions.plans = [
  'checks',
  ['Étape|المرحلة', 'Équipe|الفريق'],
  [
    ['Remise du badge|تسليم البطاقة', 'Accueil|الاستقبال'],
    ['Consignes de sécurité|تعليمات السلامة', 'Atelier|الورشة'],
    ['Prise de poste|بدء العمل', 'Responsable|المسؤول'],
  ],
];
config('badges', 'Attribution|المنح', [
  ['Sécurité atelier|سلامة الورشة', 'Formation|تدريب'],
  ['Tutorat|مواكبة', 'Équipe|الفريق'],
]);
export const modules = definitions;

config('etats', 'Pays|البلد', [
  ['Rabat-Salé-Kénitra|الرباط سلا القنيطرة', 'Maroc|المغرب'],
  ['Casablanca-Settat|الدار البيضاء سطات', 'Maroc|المغرب'],
]);
config('groupes-pays', 'Pays du groupe|بلدان المجموعة', [
  ['Maghreb|المغرب العربي', 'Maroc · Tunisie|المغرب · تونس'],
  ['Europe|أوروبا', 'France · Espagne|فرنسا · إسبانيا'],
]);
table(
  'vieillissement',
  ['Ancienneté|المدة', 'Unités en stock|الوحدات بالمخزون'],
  [
    ['0–30 j|0–30 يوماً', '56'],
    ['31–60 j|31–60 يوماً', '28'],
    ['60+ j|أكثر من 60 يوماً', '12'],
  ],
  'bars',
);
config('niveaux-relance', 'Après échéance|بعد الاستحقاق', [
  ['Premier rappel|التذكير الأول', '7 j|7 أيام'],
  ['Deuxième rappel|التذكير الثاني', '15 j|15 يوماً'],
]);
config('groupes-journaux', 'Journaux|اليوميات', [
  ['Trésorerie|الخزينة', 'Banque · Caisse|البنك · الصندوق'],
  ['Commercial|التجارة', 'Ventes · Achats|المبيعات · المشتريات'],
]);
config('banques', 'Agence|الوكالة', [
  ['Banque A|البنك أ', 'Rabat|الرباط'],
  ['Banque B|البنك ب', 'Salé|سلا'],
]);
config('unites-fiscales', 'Société|الشركة', [
  ['Groupe Atlas|مجموعة أطلس', 'Atelier Atlas'],
  ['Groupe Rif|مجموعة الريف', 'Bois du Rif'],
]);
