// Three trade pages under /secteurs/ (French): ferronnerie / construction métallique, impression / enseignes / découpe,
// petite industrie agroalimentaire. Imported by secteurs/pages.mjs.
// Every feature written here was read in the app code first (web/src/apps/fabrication, inventaire, calculateur,
// poste, chantiers; contract/src/ops/production.ts, inventory.ts; db/seed/calc-templates). What does not exist is
// in the « Ce que Mosaid ne fait pas » block of each page. Prices: landing/tarifs.html.
const updated = '2026-12-08';

// One price block, same figures as tarifs.html. `fit` says why Pro is the plan for this trade.
const priceBlock = (fit) => `<p>${fit}</p>
<ul><li><strong>Basic, 299 DH HT par mois</strong> (2 990 DH HT par an) pour 1 à 2 utilisateurs. Ventes, achats, stock et 2 000 Crédits IA par mois.</li><li><strong>Pro, 799 DH HT par mois</strong> (7 990 DH HT par an) pour 3 à 8 utilisateurs. Fabrication, chantiers, négoce, chèques et LCN, paie et 5 500 Crédits IA par mois.</li><li><strong>Marchés, 1 600 DH HT par mois</strong> (16 000 DH HT par an). Utilisateurs illimités, appels d’offres, décomptes et 11 000 Crédits IA par mois.</li></ul>
<p>Deux mois offerts à l’année. TVA de 20 % en sus. Pour une activation mensuelle, contactez Mosaid. Le virement bancaire est disponible pour 6 ou 12 mois payés d’avance. <strong>Essai gratuit 7 jours (200 Crédits IA inclus, sans carte bancaire)</strong>. Voir la <a href="tarifs.html">page des tarifs</a>.</p>`;

const FERRONNERIE = {
  file: 'secteurs/logiciel-gestion-atelier-ferronnerie-construction-metallique-maroc.html',
  lang: 'fr',
  updated,
  parent: 'secteurs/index.html',
  crumb: 'Ferronnerie et construction métallique',
  title: 'Logiciel gestion atelier ferronnerie Maroc | Mosaid',
  description: 'Logiciel de gestion pour atelier de ferronnerie et de construction métallique au Maroc : devis au poids, achats de profilés, ordres de fabrication, pose.',
  h1: 'Logiciel de gestion pour atelier de ferronnerie et de construction métallique',
  lead: 'Du devis au poids d’acier jusqu’à la pose sur chantier : chiffrez, achetez vos profilés et tôles, suivez chaque étape de fabrication et voyez ce que la commande coûte vraiment.',
  card: ['Ferronnerie et construction métallique', 'Devis au poids, achats de profilés, ordres de fabrication et pose.'],
  related: ['logiciel-gestion-production-atelier.html', 'secteurs/logiciel-gestion-ateliers-menuiserie-metallerie.html', 'secteurs/logiciel-gestion-atelier-impression-enseignes-maroc.html'],
  sections: [
    {
      id: 'metier',
      h2: 'Un atelier de ferronnerie, de la demande du client à la pose',
      toc: 'Le métier',
      body: `<p>Une ferronnerie ou un atelier de construction métallique vit de commandes sur mesure : portails, garde-corps, escaliers, mezzanines, charpentes. Chaque affaire suit le même chemin : chiffrer le poids d’acier, commander profilés et tôles, fabriquer en plusieurs étapes, parfois galvaniser ou peindre, puis poser chez le client. Les pertes se glissent partout : chute trop courte, devis sous-estimé, heures d’atelier jamais notées.</p>
<p>Mosaid relie ces étapes dans un navigateur, en dirhams. Le <a href="logiciel-gestion-production-atelier.html">module Fabrication</a> suit les ordres ; devis, achats, stock et factures sont communs à tous les métiers. Pour le bois ou l’aluminium, voyez plutôt les <a href="secteurs/logiciel-gestion-ateliers-menuiserie-metallerie.html">ateliers de menuiserie et de métallerie</a>.</p>`,
    },
    {
      id: 'devis',
      h2: 'Chiffrer un devis de construction métallique au poids',
      toc: 'Devis au poids',
      body: `<p>Le Calculateur de devis propose un modèle « Charpente métallique ». Pour un profilé, vous indiquez la longueur et le nombre de barres ; pour une tôle, la longueur, la largeur et le nombre. Mosaid lit la masse au mètre ou au mètre carré dans des tables de référence (profilés selon la norme EN 10365), ajoute par défaut 5 % de pertes sur les profilés et 10 % sur les tôles, et affiche le poids total d’acier.</p>
<p>À partir de ce poids, le modèle chiffre la boulonnerie (un pourcentage de l’acier), les heures d’atelier par tonne, la galvanisation au kilo, la peinture au mètre carré, le transport, le montage, la grue et vos frais généraux. Les prix sont les vôtres : vos tarifs, vos derniers achats ou le coût moyen de votre stock.</p>
<p>Vous fixez la marge. Sous votre marge minimum, le devis demande la confirmation du propriétaire. Le prix peut s’exprimer au kilo ou en forfait. Le calcul devient un devis du module Ventes, avec une annexe PDF pour le client sans vos coûts ni votre marge. Si le client modifie sa demande, vous créez une nouvelle version et comparez les deux.</p>`,
    },
    {
      id: 'achats-stock',
      h2: 'Acheter les profilés et les tôles, suivre le stock et les chutes',
      toc: 'Achats et stock',
      body: `<ul><li><strong>Achats :</strong> commandes fournisseurs, réceptions partielles, factures fournisseurs. Depuis un calcul accepté, Mosaid peut préparer des commandes en brouillon pour les matières qui manquent ; vous vérifiez fournisseur, prix et TVA avant de les enregistrer.</li><li><strong>Stock par emplacement :</strong> atelier, dépôt, chantier, avec transferts et inventaires par comptage.</li><li><strong>Stock minimum :</strong> l’écran Réassort liste les articles passés sous le minimum.</li><li><strong>Chutes inutilisables :</strong> la mise au rebut les sort du stock utilisable.</li></ul>`,
    },
    {
      id: 'fabrication',
      h2: 'Ordres de fabrication : étapes, matières et temps passé',
      toc: 'Fabrication',
      body: `<p>Fabrication est dans la formule Pro. Vous créez un produit fabriqué avec ses étapes (découpe, perçage, assemblage et soudure, finition) et une photo par étape. Un ordre de fabrication porte le produit, la quantité et, si vous le souhaitez, le projet. Depuis un calcul accepté, le Calculateur peut aussi préparer les ordres liés au projet pour les lignes marquées « Fabriqué ».</p>
<p>À l’atelier, sur un téléphone ou une tablette partagés, chacun touche son visage, ouvre son travail puis appuie sur Commencer, Pause ou Terminé pour chaque étape. Le bureau voit en direct qui travaille sur quelle étape. Quand le soudeur prend de la matière, il l’enregistre sous « Matière utilisée » (ou « Retourné au stock »). Le bureau la valide dans « Consommations à valider » et le stock se met à jour. S’il manque du stock, la ligne attend une vérification au lieu de fausser les chiffres.</p>
<p>La vue d’ensemble d’un ordre donne le temps par étape et par employé ; la valeur du temps n’est montrée qu’aux personnes autorisées à voir les coûts. À la clôture, la quantité produite entre en stock au coût des matières validées et du temps passé. Vous pouvez signaler une anomalie, annuler un ordre ouvert avec un motif, ou annuler une consommation validée : les quantités retournent en stock.</p>`,
    },
    {
      id: 'pose',
      h2: 'La pose sur chantier',
      toc: 'Pose',
      body: `<p>Dans la formule Pro, un chantier a son propre stock. Pour le fer, la menuiserie ou le carrelage, le matériel reste en stock au chantier jusqu’à ce que vous le marquiez « Utilisé », au lieu d’être compté comme consommé dès sa réception. Les équipes de pose pointent leurs journées depuis le navigateur du téléphone, sans application à installer.</p>`,
    },
    {
      id: 'exemple',
      h2: 'Exemple chiffré : un escalier métallique avec garde-corps',
      toc: 'Exemple chiffré',
      body: `<p><strong>Chiffres inventés</strong>, pour montrer la mécanique : ce ne sont ni vos prix ni des prix du marché.</p>
<table><thead><tr><th scope="col">Poste</th><th scope="col">Calcul</th><th scope="col">DH HT</th></tr></thead><tbody>
<tr><td>Profilés</td><td>120 m à 4,0 kg/m = 480 kg, plus 5 % de pertes = 504 kg</td><td></td></tr>
<tr><td>Tôle</td><td>40 kg, plus 10 % de pertes = 44 kg</td><td></td></tr>
<tr><td>Acier</td><td>548 kg à 10 DH/kg</td><td>5&nbsp;480,00</td></tr>
<tr><td>Boulonnerie</td><td>5 % de l’acier</td><td>274,00</td></tr>
<tr><td>Atelier</td><td>22 h à 120 DH/h</td><td>2&nbsp;640,00</td></tr>
<tr><td>Galvanisation, sous-traitée</td><td>548 kg à 3 DH/kg</td><td>1&nbsp;644,00</td></tr>
<tr><td>Transport</td><td>1 voyage</td><td>700,00</td></tr>
<tr><td>Montage</td><td>2 jours x 2 personnes x 8 h = 32 h à 90 DH/h</td><td>2&nbsp;880,00</td></tr>
<tr><td>Frais généraux</td><td>10 % de 13&nbsp;618,00</td><td>1&nbsp;361,80</td></tr>
<tr><th scope="row">Coût total</th><td></td><td><strong>14&nbsp;979,80</strong></td></tr>
</tbody></table>
<p>Vous voulez facturer 20&nbsp;000,00 DH HT : la marge est de 5&nbsp;020,20 DH, soit 25,1 % du prix de vente, et le prix revient à environ 36,50 DH le kilo d’acier posé. Si votre marge minimum est de 30 %, Mosaid le signale et demande au propriétaire de confirmer. Une fois la commande acceptée, vous comparez les heures réelles de l’ordre de fabrication aux 22 heures du devis.</p>`,
    },
    {
      id: 'limites',
      h2: 'Ce que Mosaid ne fait pas',
      toc: 'Ce que Mosaid ne fait pas',
      body: `<ul><li>Pas de dessin, de CAO ni de plans d’atelier, et pas de note de calcul de structure.</li><li>Pas d’optimisation de débit ni de calepinage de coupe : vous saisissez les longueurs, et les pertes sont un pourcentage.</li><li>Pas de nomenclature détaillée par produit : les matières d’un ordre sont celles que l’atelier enregistre et que le bureau valide.</li><li>Pas de comptage de pièces étape par étape : l’atelier indique le début et la fin de chaque étape.</li><li>Pas de planification des machines ni de la charge de l’atelier, pas de suivi des attestations de matière, pas d’étiquettes de fabrication.</li></ul>
<p class="doc__note">Les masses de référence servent à chiffrer. Pour un poids facturé, vérifiez avec votre fournisseur.</p>`,
    },
    {
      id: 'prix',
      h2: 'Quelle formule pour un atelier de ferronnerie ?',
      toc: 'Formule et prix',
      body: priceBlock('Pour des devis, des achats et du stock, la formule Basic suffit. Pour les ordres de fabrication et l’écran d’atelier, il faut la formule Pro, qui contient Fabrication.'),
    },
  ],
  faq: [
    ['Quelle formule faut-il pour suivre la fabrication d’un atelier de ferronnerie ?', 'La formule Pro, à 799 DH HT par mois, contient Fabrication et l’écran d’atelier. La formule Basic, à 299 DH HT par mois, couvre les devis, les achats, le stock et les factures, sans ordres de fabrication.'],
    ['Mosaid calcule-t-il le poids des profilés et des tôles ?', 'Oui, dans le modèle « Charpente métallique » du Calculateur de devis : il lit la masse au mètre ou au mètre carré dans des tables de référence, ajoute les pertes et donne le poids total d’acier. Vérifiez les poids facturés avec votre fournisseur.'],
    ['Peut-on suivre la pose sur le chantier du client ?', 'Oui, dans la formule Pro : un chantier a son stock, et le matériel y reste en stock jusqu’à ce que vous le marquiez utilisé. Les équipes pointent depuis le navigateur du téléphone.'],
    ['Peut-on reprendre nos clients et nos articles depuis Excel ?', 'Oui. Un import guidé depuis Excel, CSV ou Odoo reprend vos clients, vos articles et votre stock de départ, et vous voyez les erreurs ligne par ligne avant de valider. Il est gratuit.'],
  ],
};

const ENSEIGNES = {
  file: 'secteurs/logiciel-gestion-atelier-impression-enseignes-maroc.html',
  lang: 'fr',
  updated,
  parent: 'secteurs/index.html',
  crumb: 'Impression, enseignes et découpe',
  title: 'Logiciel gestion atelier impression enseignes Maroc | Mosaid',
  description: 'Logiciel de gestion pour atelier d’impression, d’enseignes et de découpe au Maroc : devis rapides, matières, ordres de fabrication, pose et factures.',
  h1: 'Logiciel de gestion pour ateliers d’impression, d’enseignes et de découpe',
  lead: 'Répondez vite au client avec un devis juste, suivez les matières et les étapes de chaque commande sur mesure, puis facturez et relancez sans ressaisie.',
  card: ['Impression, enseignes et découpe', 'Devis rapides, matières, ordres de fabrication, pose et facturation.'],
  related: ['logiciel-gestion-production-atelier.html', 'secteurs/logiciel-gestion-ateliers-menuiserie-metallerie.html', 'secteurs/logiciel-gestion-atelier-ferronnerie-construction-metallique-maroc.html'],
  sections: [
    {
      id: 'metier',
      h2: 'Un atelier d’impression et d’enseignes, commande après commande',
      toc: 'Le métier',
      body: `<p>Bâches, adhésifs, panneaux, lettres découpées, caissons lumineux, enseignes de façade, signalétique, découpe de plaques : un atelier d’impression et d’enseignes travaille presque toujours sur mesure, avec un client qui attend un prix dans la journée. Chaque commande passe par la même suite : un devis, l’achat ou la sortie des matières (vinyle, bâche, panneaux, LED), la fabrication en plusieurs étapes, puis la livraison ou la pose chez le client, la facture et l’encaissement.</p>
<p>Les marges se perdent à trois endroits : un devis fait de tête, des heures de machine et de finition jamais comptées, des chutes ou des impressions ratées que personne ne retrace. Mosaid ne dessine rien et ne pilote aucune machine, mais il relie le devis, le stock, l’atelier et la facture, en dirhams. Pour les autres ateliers, voyez la page <a href="secteurs/logiciel-gestion-ateliers-menuiserie-metallerie.html">menuiserie et métallerie</a> et le <a href="logiciel-gestion-production-atelier.html">module Fabrication</a>.</p>`,
    },
    {
      id: 'devis',
      h2: 'Faire un devis rapide pour une enseigne ou une impression',
      toc: 'Devis rapides',
      body: `<p>Le Calculateur de devis propose un modèle générique « Atelier / fabrication ». Vous indiquez combien de pièces le client commande ; le modèle compte les matières par pièce, les heures d’usinage et de finition par pièce, les heures de machine, la sous-traitance (par exemple l’électricité d’un caisson ou la pose), des charges indirectes et vos frais généraux. Vous pouvez aussi partir d’une page vide, le « Calcul libre », et écrire vos propres lignes.</p>
<p>Vos prix viennent de vos tarifs, de vos derniers achats ou du coût moyen du stock. Vous réglez la marge, un arrondi du prix (au dirham près ou autre), une remise client en pourcentage, et vous voyez tout de suite si la marge passe sous votre minimum. La fonction « Et si… » essaie une hausse de 10 % de la matière sans rien enregistrer. Le calcul devient un devis du module Ventes, avec une annexe PDF pour le client sans vos coûts. Si le client change la quantité ou la matière, vous créez une nouvelle version et comparez les deux.</p>
<p class="doc__note">Ce modèle est générique : ses lignes s’appellent matière, usinage et finition. Il ne contient pas de grille de prix au mètre carré.</p>`,
    },
    {
      id: 'matieres',
      h2: 'Les matières : achats, stock, chutes et rebut',
      toc: 'Matières et stock',
      body: `<ul><li><strong>Achats :</strong> commandes fournisseurs avec réceptions partielles, et factures fournisseurs saisies avec leur pièce jointe.</li><li><strong>Stock :</strong> vos articles par emplacement (atelier, dépôt), transferts, inventaires par comptage.</li><li><strong>Réassort :</strong> vous fixez un stock minimum sur chaque article ; l’écran Réassort liste ce qui passe sous le minimum.</li><li><strong>Rebut :</strong> une impression ratée, un panneau abîmé ou une chute inutilisable se met au rebut : la matière sort du stock utilisable.</li></ul>`,
    },
    {
      id: 'fabrication',
      h2: 'Suivre une commande dans l’atelier',
      toc: 'Fabrication',
      body: `<p>La formule Pro contient Fabrication. Vous créez un produit fabriqué (par exemple « enseigne caisson ») avec ses étapes, comme impression, découpe, assemblage, câblage et finition, chacune avec sa photo. Pour chaque commande, vous ouvrez un ordre de fabrication avec la quantité et, si vous le souhaitez, le projet. Sur le téléphone ou la tablette de l’atelier, chaque employé touche son visage, ouvre son travail et appuie sur Commencer, Pause ou Terminé. Le bureau voit en direct qui travaille sur quelle étape.</p>
<p>La matière prise dans le stock se déclare sous « Matière utilisée » ; le bureau la valide dans « Consommations à valider » et le stock se met à jour. À la fin, la vue d’ensemble donne le temps passé par étape et par employé : vous le comparez à ce que vous aviez prévu dans le devis. Pour une enseigne fabriquée sur mesure, le produit n’a souvent pas d’article en stock : la clôture fige alors simplement les temps, et rien n’entre en stock. Si le produit a un article en stock, la quantité produite y entre au coût des matières validées et du temps passé.</p>
<p>Vous pouvez signaler une anomalie sur un ordre, l’annuler avec un motif s’il est ouvert, ou annuler une consommation validée pour remettre les quantités en stock.</p>`,
    },
    {
      id: 'pose',
      h2: 'La pose chez le client et la facturation',
      toc: 'Pose et facture',
      body: `<p>Pour une pose sur site, la formule Pro ouvre un chantier avec son stock et le pointage des équipes depuis le téléphone. Une pose confiée à un sous-traitant se chiffre comme une ligne de sous-traitance dans le devis. Le devis accepté devient une commande puis une facture, avec le suivi des impayés et des relevés clients ; la formule Pro ajoute le portefeuille de chèques et de LCN.</p>`,
    },
    {
      id: 'exemple',
      h2: 'Exemple chiffré : dix enseignes caissons',
      toc: 'Exemple chiffré',
      body: `<p><strong>Chiffres inventés</strong>, pour montrer la mécanique : ce ne sont ni vos prix ni des prix du marché.</p>
<table><thead><tr><th scope="col">Poste</th><th scope="col">Calcul</th><th scope="col">DH HT</th></tr></thead><tbody>
<tr><td>Matières</td><td>10 pièces x 7 unités x 50 DH</td><td>3&nbsp;500,00</td></tr>
<tr><td>Usinage</td><td>10 x 1,5 h = 15 h à 100 DH/h</td><td>1&nbsp;500,00</td></tr>
<tr><td>Finition</td><td>10 x 2 h = 20 h à 80 DH/h</td><td>1&nbsp;600,00</td></tr>
<tr><td>Machine</td><td>6 h à 150 DH/h</td><td>900,00</td></tr>
<tr><td>Sous-traitance</td><td>électricité et pose, forfait</td><td>1&nbsp;200,00</td></tr>
<tr><td>Frais généraux</td><td>10 % de 8&nbsp;700,00</td><td>870,00</td></tr>
<tr><th scope="row">Coût total</th><td>957 DH par enseigne</td><td><strong>9&nbsp;570,00</strong></td></tr>
</tbody></table>
<p>Vous proposez 12&nbsp;000,00 DH HT, soit 1&nbsp;200,00 DH par enseigne : la marge est de 2&nbsp;430,00 DH, soit 20,25 % du prix de vente. Avec la fonction « Et si… », une hausse de 10 % de la matière montre aussitôt l’effet sur la marge, sans modifier le devis.</p>`,
    },
    {
      id: 'limites',
      h2: 'Ce que Mosaid ne fait pas',
      toc: 'Ce que Mosaid ne fait pas',
      body: `<ul><li>Pas de logiciel de PAO ni de préparation des fichiers d’impression ; pas de logiciel de découpe ni d’imbrication des pièces sur la plaque.</li><li>Aucune connexion aux traceurs, imprimantes ou machines de découpe, et aucune planification de leur charge.</li><li>Pas de grille de prix au mètre carré calculée automatiquement : vous réglez vos tarifs et vos lignes.</li><li>Pas de circuit de validation des épreuves par le client, ni de commande en ligne.</li><li>Pas de comptage de pièces étape par étape, pas de nomenclature détaillée par produit, pas d’étiquettes de fabrication : les matières d’un ordre sont celles que l’atelier enregistre et que le bureau valide.</li></ul>`,
    },
    {
      id: 'prix',
      h2: 'Quelle formule pour un atelier d’enseignes ?',
      toc: 'Formule et prix',
      body: priceBlock('Pour des devis, des achats, du stock et des factures, la formule Basic suffit. Pour suivre les étapes et les temps de chaque commande, il faut la formule Pro, qui contient Fabrication.'),
    },
  ],
  faq: [
    ['Quelle formule faut-il pour suivre les commandes d’un atelier d’enseignes ?', 'La formule Pro, à 799 DH HT par mois, contient Fabrication et l’écran d’atelier. La formule Basic, à 299 DH HT par mois, couvre les devis, les achats, le stock et les factures, sans ordres de fabrication.'],
    ['Mosaid calcule-t-il un prix au mètre carré ?', 'Non, pas de grille automatique. Le Calculateur de devis compte les matières, les heures, les machines, la sous-traitance et les frais généraux par pièce, et vous réglez la marge et l’arrondi. Vous pouvez aussi écrire vos propres lignes dans un calcul libre.'],
    ['Mosaid se connecte-t-il à nos machines d’impression ou de découpe ?', 'Non. Mosaid ne pilote aucune machine et ne remplace ni votre logiciel de PAO ni votre logiciel de découpe. Il gère le devis, le stock, les étapes d’atelier et la facture.'],
    ['Que se passe-t-il à la clôture si le produit est fabriqué sur mesure ?', 'Si le produit n’a pas d’article en stock, la clôture fige les temps et rien n’entre en stock. S’il en a un, la quantité produite entre en stock au coût des matières validées et du temps passé.'],
  ],
};

const AGRO = {
  file: 'secteurs/logiciel-gestion-production-agroalimentaire-pme-maroc.html',
  lang: 'fr',
  updated,
  parent: 'secteurs/index.html',
  crumb: 'Petite industrie agroalimentaire',
  title: 'Logiciel production agroalimentaire PME Maroc | Mosaid',
  description: 'Logiciel de production agroalimentaire pour PME au Maroc : lots, dates de péremption, matières premières, ordres de fabrication et prix de revient.',
  h1: 'Logiciel de gestion de production agroalimentaire pour PME au Maroc',
  lead: 'Suivez vos matières premières par lot et par date de péremption, sortez le lot qui expire en premier, fabriquez par ordres de fabrication et connaissez le coût de chaque lot produit.',
  card: ['Petite industrie agroalimentaire', 'Lots, dates de péremption, matières premières, fabrication et prix de revient.'],
  related: ['logiciel-gestion-production-atelier.html', 'secteurs/logiciel-negoce-distribution-multi-depots-maroc.html', 'logiciel-gestion-stock-achats.html'],
  sections: [
    {
      id: 'metier',
      h2: 'Une petite unité agroalimentaire, du sac de matière au carton livré',
      toc: 'Le métier',
      body: `<p>Conserverie, biscuiterie, confiserie, huilerie, épices, boissons : une petite unité agroalimentaire reçoit des matières premières avec leur lot et leur date limite, fabrique par séries, conditionne, puis livre ses clients en sortant les produits les plus anciens d’abord. Les soucis sont connus : une matière périmée découverte trop tard, un lot dont on ne retrouve plus le coût, un fichier Excel qui ne correspond plus au magasin.</p>
<p>Mosaid suit chaque lot de la réception à la livraison, avec sa date de péremption, et relie stock, fabrication, vente et facture en dirhams. Pour les étapes d’atelier, voyez le <a href="logiciel-gestion-production-atelier.html">module Fabrication</a> ; pour le gros alimentaire, la page <a href="secteurs/logiciel-negoce-distribution-multi-depots-maroc.html">négoce et distribution multi-dépôts</a>.</p>`,
    },
    {
      id: 'lots',
      h2: 'Lots et dates de péremption des matières premières',
      toc: 'Lots et dates',
      body: `<ul><li><strong>Article suivi par lot :</strong> vous activez le suivi par lot sur la fiche de l’article. Faites-le avant la première réception : tant que l’article a du stock, Mosaid refuse de changer ce réglage.</li><li><strong>À la réception :</strong> vous saisissez, ligne par ligne, le lot et la date de péremption (jj/mm/aaaa). Un article suivi par lot reçu sans numéro de lot est refusé. Un lot déjà périmé est signalé avant d’entrer en stock, et sera marqué « Expiré » dans l’écran Lots.</li><li><strong>Un lot, une date :</strong> un même numéro de lot ne peut pas porter deux dates ; Mosaid le refuse.</li><li><strong>L’écran Lots :</strong> chaque lot avec son emplacement, sa quantité et sa date, et deux filtres, « Expirés » et « Expirent sous 30 jours ».</li><li><strong>Inventaire :</strong> le comptage se fait lot par lot, et un lot trouvé sur l’étagère s’ajoute. Un lot périmé se met au rebut.</li></ul>`,
    },
    {
      id: 'fefo',
      h2: 'Sortir d’abord le lot qui expire en premier',
      toc: 'Premier expiré, premier sorti',
      body: `<p>Quand une matière sort pour une fabrication, Mosaid propose le lot qui expire en premier, la méthode appelée FEFO, et ne propose jamais un lot périmé. Si la quantité dépasse un lot, la ligne est répartie sur plusieurs lots. Le bureau peut choisir un autre lot en validant. S’il ne reste que des lots périmés, la ligne attend une vérification.</p>
<p>Pour une livraison à un client, ou un transfert entre emplacements, Mosaid prend de la même façon, sans lot choisi, le lot valable qui expire en premier.</p>`,
    },
    {
      id: 'fabrication',
      h2: 'Fabriquer par ordres de fabrication et créer le lot du produit fini',
      toc: 'Fabrication',
      body: `<p>Fabrication est dans la formule Pro. Pour chaque produit fabriqué, vous décrivez les étapes (préparation, cuisson, conditionnement), chacune avec sa photo. Un ordre de fabrication porte le produit et la quantité. À l’atelier, sur un téléphone partagé, chacun touche son visage et appuie sur Commencer, Pause ou Terminé. La matière prise au magasin se déclare sous « Matière utilisée » ; le bureau valide dans « Consommations à valider », choisit au besoin le lot, et le stock se met à jour.</p>
<p>À la clôture, vous indiquez la quantité produite et, si l’article fini est suivi par lot, son numéro de lot, créé s’il n’existe pas encore, avec une date de péremption facultative. Un article fini suivi par lot ne se clôture pas sans numéro de lot. La production entre en stock au coût des matières validées et du temps passé. Si rien n’est enregistré sur l’ordre, Mosaid refuse de valoriser la production à 0 DH : vous saisissez d’abord les consommations, ou vous indiquez le coût total.</p>
<p>Vous pouvez signaler une anomalie, annuler un ordre ouvert avec un motif, ou annuler une consommation validée : les quantités retournent en stock.</p>`,
    },
    {
      id: 'cout',
      h2: 'Connaître le prix de revient et vendre',
      toc: 'Prix de revient et ventes',
      body: `<p>Le coût d’un lot produit vient des matières réellement validées et du temps passé ; la valeur du temps n’est visible que par les personnes autorisées à voir les coûts. Avant de produire, le Calculateur de devis propose le modèle générique « Atelier / fabrication » (matières par pièce, heures, machines, sous-traitance, frais généraux), dont les lignes s’appellent usinage et finition.</p>
<p>La vente suit le circuit habituel : devis, commandes, factures, avoirs, encaissements, relevés clients et impayés. La formule Pro ajoute les listes de prix, les plafonds de remise et de crédit, les commerciaux, les retours et le portefeuille de chèques et de LCN. Un stock minimum par article alimente l’écran Réassort.</p>`,
    },
    {
      id: 'exemple',
      h2: 'Exemple chiffré : 400 pots de confiture',
      toc: 'Exemple chiffré',
      body: `<p><strong>Chiffres inventés</strong>, pour montrer la mécanique : ce ne sont ni vos prix ni des prix du marché.</p>
<p>Le magasin contient deux lots de sucre : le lot A expire le 15/03/2027 (80 kg en stock) et le lot B le 10/09/2027 (200 kg). La fabrication consomme 120 kg : Mosaid propose 80 kg du lot A et 40 kg du lot B.</p>
<table><thead><tr><th scope="col">Poste</th><th scope="col">Calcul</th><th scope="col">DH HT</th></tr></thead><tbody>
<tr><td>Sucre</td><td>120 kg à 8 DH/kg</td><td>960,00</td></tr>
<tr><td>Fruits</td><td>160 kg à 15 DH/kg</td><td>2&nbsp;400,00</td></tr>
<tr><td>Pots et couvercles</td><td>400 x 2,50 DH</td><td>1&nbsp;000,00</td></tr>
<tr><td>Temps passé</td><td>12 h à 60 DH/h</td><td>720,00</td></tr>
<tr><th scope="row">Coût de l’ordre</th><td>12,70 DH par pot</td><td><strong>5&nbsp;080,00</strong></td></tr>
</tbody></table>
<p>À la clôture, vous indiquez 400 pots, le lot C-2612 et une péremption au 10/12/2027. Les 400 pots entrent en stock au coût de 12,70 DH le pot. Le client reçoit ensuite, par défaut, le lot qui expire en premier.</p>`,
    },
    {
      id: 'limites',
      h2: 'Ce que Mosaid ne fait pas',
      toc: 'Ce que Mosaid ne fait pas',
      body: `<ul><li>Mosaid n’est pas un outil de sécurité sanitaire : il ne gère ni plan HACCP, ni contrôles qualité, ni dossiers auprès des autorités sanitaires, ni relevés de température.</li><li>Pas de rapport de rappel de lot : les lots, leurs dates et leurs mouvements sont enregistrés, mais aucun rapport ne relie un lot de matière aux clients livrés.</li><li>Pas de recette ni de rendement calculé : les matières d’un ordre sont celles que l’atelier enregistre et que le bureau valide.</li><li>Une seule date par lot, la date de péremption : pas de distinction entre date limite et durabilité minimale.</li><li>Pas de connexion aux balances ni aux machines, pas de planification, pas de comptage de pièces étape par étape, pas d’étiquettes de lot.</li></ul>`,
    },
    {
      id: 'prix',
      h2: 'Quelle formule pour une unité agroalimentaire ?',
      toc: 'Formule et prix',
      body: priceBlock('Les lots, les dates de péremption, le stock par emplacement et la sortie du lot qui expire en premier sont déjà dans la formule Basic. Les ordres de fabrication, l’écran d’atelier et la création du lot du produit fini demandent la formule Pro, qui est celle qui contient Fabrication.'),
    },
  ],
  faq: [
    ['Mosaid gère-t-il les lots et les dates de péremption ?', 'Oui. Un article suivi par lot reçoit un numéro de lot et une date de péremption à la réception, et l’écran Lots montre les lots expirés et ceux qui expirent sous 30 jours. Ces fonctions sont dans toutes les formules.'],
    ['Quelle formule faut-il pour fabriquer par ordres de fabrication ?', 'La formule Pro, à 799 DH HT par mois, contient Fabrication et l’écran d’atelier. La formule Basic, à 299 DH HT par mois, couvre le stock par lot, les achats, les ventes et les factures, sans ordres de fabrication.'],
    ['Mosaid propose-t-il le lot qui expire en premier ?', 'Oui. À la sortie d’une matière pour une fabrication, ou d’un produit pour une livraison, Mosaid propose le lot valable qui expire en premier et ne propose jamais un lot périmé. Vous pouvez choisir un autre lot.'],
    ['Mosaid remplace-t-il un outil de sécurité sanitaire ?', 'Non. Mosaid ne gère ni plan HACCP, ni contrôles qualité, ni dossiers auprès des autorités sanitaires. Il gère le stock par lot, la fabrication, la vente et la facture.'],
  ],
};

export default [FERRONNERIE, ENSEIGNES, AGRO];
