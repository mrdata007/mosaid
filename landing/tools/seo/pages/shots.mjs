// Real app screenshots used by the French topic pages (landing/img/shots). Figures are demo data, said so in each alt text.
export const shot = {
  home: { src: 'img/shots/hero-fr.webp', width: 1600, height: 1000, alt: 'Écran d’accueil de Mosaid : sommes dues, trésorerie, ventes HT sur douze mois et prochaines dates des marchés publics (données fictives)' },
  tender: { src: 'img/shots/feat-marches-fr.webp', width: 720, height: 540, alt: 'Avis de marché public dans Mosaid avec son estimation, sa caution et le nombre de jours restants (données fictives)' },
  invoice: { src: 'img/shots/feat-tva-fr.webp', width: 720, height: 540, alt: 'Facture client numérotée dans Mosaid, avec le client et les lignes de facture (données fictives)' },
  stock: { src: 'img/shots/feat-stock-fr.webp', width: 720, height: 540, alt: 'Liste des articles en stock dans Mosaid : carreaux, ciment, robinetterie et plinthes (données fictives)' },
  site: { src: 'img/shots/feat-pointage-fr.webp', width: 585, height: 438, alt: 'Pointage de chantier sur téléphone : chaque ouvrier est marqué présent, en demi-journée ou absent (données fictives)' },
};
export const fig = (name, caption) => ({ ...shot[name], caption });
