// Real app screenshots used by the French topic pages (landing/img/shots). Figures are demo data, said so in each alt text.
export const shot = {
  home: { src: 'img/shots/hero-fr.webp', width: 1600, height: 1000, alt: 'Écran d’accueil de Mosaid : sommes dues, trésorerie, ventes HT sur douze mois et prochaines dates des marchés publics (données fictives)' },
  tender: { src: 'img/shots/feat-marches-fr.webp', width: 720, height: 540, alt: 'Avis de marché public dans Mosaid avec son estimation, sa caution et le nombre de jours restants (données fictives)' },
  invoice: { src: 'img/shots/feat-tva-fr.webp', width: 720, height: 540, alt: 'Facture client numérotée dans Mosaid, avec le client et les lignes de facture (données fictives)' },
  stock: { src: 'img/shots/feat-stock-fr.webp', width: 720, height: 540, alt: 'Liste des articles en stock dans Mosaid : carreaux, ciment, robinetterie et plinthes (données fictives)' },
  site: { src: 'img/shots/feat-pointage-fr.webp', width: 585, height: 438, alt: 'Pointage de chantier sur téléphone : chaque ouvrier est marqué présent, en demi-journée ou absent (données fictives)' },
  // Full app screens, taken from the web app's screenshot tests (web/e2e/__screenshots__, company « Atelier Démo »).
  chantiers: { src: 'img/shots/app-chantiers-fr.webp', width: 1280, height: 631, alt: 'Liste des chantiers en cours dans Mosaid, avec l’avancement de chaque chantier et le bouton Demander du matériel (données fictives)' },
  portefeuille: { src: 'img/shots/app-portefeuille-fr.webp', width: 1280, height: 631, alt: 'Portefeuille de chèques et LCN dans Mosaid, classé en portefeuille, déposé et encaissé, avec les jours de retard (données fictives)' },
  commandes: { src: 'img/shots/app-commandes-fr.webp', width: 1280, height: 631, alt: 'Liste des bons de commande clients dans Mosaid, avec le total HT, le total TTC et le statut de facturation (données fictives)' },
  fabrication: { src: 'img/shots/app-fabrication-fr.webp', width: 1280, height: 631, alt: 'Liste des ordres de fabrication dans Mosaid, avec le produit, la quantité et le statut des composants (données fictives)' },
  facture: { src: 'img/shots/app-facture-fr.webp', width: 1280, height: 631, alt: 'Facture client comptabilisée dans Mosaid, payée en partie, avec le montant dû, la TVA et le téléchargement XML UBL 2.1 (données fictives)' },
};
export const fig = (name, caption) => ({ ...shot[name], caption });
