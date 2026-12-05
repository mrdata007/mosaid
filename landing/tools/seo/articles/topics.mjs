// The articles of the site: one topic = one French article (articles/<slug>.html) and one Arabic article
// (articles/ar-<slug>.html). Texts are in articles/fr/*.mjs and articles/ar/*.mjs.
export const GROUPS = {
  marches: { fr: 'Marchés publics', ar: 'الصفقات العمومية' },
  gestion: { fr: 'ERP et gestion', ar: 'تسيير المقاولة' },
  factures: { fr: 'Factures, TVA et paiements', ar: 'الفواتير والضريبة والأداءات' },
  terrain: { fr: 'Stock, chantier et atelier', ar: 'المخزون والأوراش والورشة' },
  ia: { fr: 'Intelligence artificielle', ar: 'الذكاء الاصطناعي' },
};

// [slug, group, solution page (French), solution page (Arabic), working subject, optional publication date]
export const TOPICS = [
  ['repondre-appel-offres-maroc', 'marches', 'logiciel-marches-publics-maroc.html', 'ar-safaqat-oumoumia.html', 'Comment répondre à un appel d’offres au Maroc, étape par étape'],
  ['cautionnement-provisoire', 'marches', 'logiciel-marches-publics-maroc.html', 'ar-safaqat-oumoumia.html', 'Le cautionnement provisoire : à quoi il sert, comment le constituer et le récupérer'],
  ['caution-definitive-retenue-garantie', 'marches', 'logiciel-marches-publics-maroc.html', 'ar-safaqat-oumoumia.html', 'Cautionnement définitif et retenue de garantie : différences, mainlevée et restitution'],
  ['lire-cps-reglement-consultation', 'marches', 'logiciel-marches-publics-maroc.html', 'ar-safaqat-oumoumia.html', 'Lire un dossier d’appel d’offres : CPS et règlement de consultation'],
  ['bordereau-prix-offre-financiere', 'marches', 'logiciel-marches-publics-maroc.html', 'ar-safaqat-oumoumia.html', 'Bordereau des prix et détail estimatif : préparer son offre financière'],
  ['attachements-decomptes-travaux', 'marches', 'logiciel-marches-publics-maroc.html', 'ar-safaqat-oumoumia.html', 'Attachements et décomptes dans un marché de travaux'],
  ['bon-de-commande-public', 'marches', 'logiciel-marches-publics-maroc.html', 'ar-safaqat-oumoumia.html', 'Le bon de commande public et sa différence avec le marché'],
  ['penalites-retard-reception-travaux', 'marches', 'logiciel-btp-suivi-chantier.html', 'ar-safaqat-oumoumia.html', 'Pénalités de retard et réception des travaux, provisoire puis définitive'],
  ['choisir-erp-pme', 'gestion', 'logiciel-erp-maroc.html', 'ar-erp.html', 'Choisir un ERP pour une PME marocaine : la méthode et les questions à poser'],
  ['passer-excel-erp', 'gestion', 'logiciel-erp-maroc.html', 'ar-erp.html', 'Passer d’Excel à un ERP : préparer ses données et éviter les pièges'],
  ['mentions-facture-maroc', 'factures', 'comptabilite-facturation-maroc.html', 'ar-mouhasaba-fawtara.html', 'Les mentions d’une facture au Maroc : ICE, identifiant fiscal et le reste'],
  ['tva-maroc-preparer-declaration', 'factures', 'comptabilite-facturation-maroc.html', 'ar-mouhasaba-fawtara.html', 'TVA au Maroc : préparer les pièces avant la déclaration'],
  ['facturation-electronique-maroc', 'factures', 'comptabilite-facturation-maroc.html', 'ar-mouhasaba-fawtara.html', 'Facturation électronique au Maroc : ce qui est officiel et comment se préparer'],
  ['delais-paiement-relance-impayes', 'factures', 'comptabilite-facturation-maroc.html', 'ar-mouhasaba-fawtara.html', 'Délais de paiement et relance des impayés'],
  ['cheques-lcn-portefeuille', 'factures', 'logiciel-gestion-commerciale-negoce.html', 'ar-mouhasaba-fawtara.html', 'Chèques et lettres de change (LCN) : suivre son portefeuille d’effets'],
  ['inventaire-stock-minimum', 'terrain', 'logiciel-gestion-stock-achats.html', 'ar-mouhasaba-fawtara.html', 'Inventaire, stock minimum et lots : tenir un stock juste'],
  ['pointage-ouvriers-chantier', 'terrain', 'logiciel-btp-suivi-chantier.html', 'ar-erp.html', 'Le pointage des ouvriers sur chantier : la fiche, les contrôles et les erreurs courantes'],
  ['situation-travaux-suivi-chantier', 'terrain', 'logiciel-btp-suivi-chantier.html', 'ar-safaqat-oumoumia.html', 'La situation de travaux : suivre l’avancement et facturer'],
  ['cout-de-revient-atelier', 'terrain', 'logiciel-gestion-production-atelier.html', 'ar-erp.html', 'Calculer le coût de revient dans un atelier, avec un exemple'],
  ['ia-pme-donnees-personnelles', 'ia', 'ia-pour-les-entreprises.html', 'ar-erp.html', 'IA dans une PME : usages utiles et protection des données (loi 09-08)'],
  ['devis-travaux-maroc', 'terrain', 'logiciel-btp-suivi-chantier.html', 'ar-awrach-btp.html', 'Devis de travaux privés', '2026-12-05'],
  ['calcul-marge-commerciale', 'gestion', 'logiciel-gestion-commerciale-negoce.html', 'ar-mabiate-tijara.html', 'Marge commerciale et remises', '2026-12-05'],
  ['plan-tresorerie-pme', 'factures', 'comptabilite-facturation-maroc.html', 'ar-mouhasaba-fawtara.html', 'Plan de trésorerie prévisionnel', '2026-12-05'],
  ['fiche-stock-par-depot', 'terrain', 'logiciel-gestion-stock-achats.html', 'ar-moushtarayat-makhzoun.html', 'Fiche de stock par dépôt et transferts', '2026-12-05'],
  ['suivi-commandes-fournisseurs', 'terrain', 'logiciel-gestion-stock-achats.html', 'ar-moushtarayat-makhzoun.html', 'Suivi des commandes fournisseurs', '2026-12-05'],
  ['cloture-caisse-journaliere', 'factures', 'comptabilite-facturation-maroc.html', 'ar-mouhasaba-fawtara.html', 'Clôture de caisse au comptoir', '2026-12-05'],
  ['prix-transport-marchandises', 'gestion', 'logiciel-gestion-commerciale-negoce.html', 'ar-mabiate-tijara.html', 'Prix du transport routier de marchandises', '2026-12-05'],
  ['bon-livraison-client', 'gestion', 'logiciel-gestion-commerciale-negoce.html', 'ar-mabiate-tijara.html', 'Bon de livraison et livraisons partielles', '2026-12-05'],
  ['facture-avoir-retour-client', 'factures', 'comptabilite-facturation-maroc.html', 'ar-mouhasaba-fawtara.html', 'Facture d’avoir après un retour client', '2026-12-05'],
  ['avenant-marche-public-travaux', 'marches', 'logiciel-marches-publics-maroc.html', 'ar-safaqat-oumoumia.html', 'Avenant d’un marché de travaux publics', '2026-12-05'],
];
