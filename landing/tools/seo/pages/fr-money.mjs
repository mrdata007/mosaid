// Extra content for the five main sales pages (facturation, ERP, stock, BTP, gestion commerciale), added on top of the
// base objects in fr.mjs by enrichMoney(). Same rules as fr.mjs: only what a customer can use today
// (docs/seo/README.md, "What the pages may claim"); prices exactly as on tarifs.html; no customer, rating or statistic invented;
// worked examples are labelled as invented figures.

export const PRICE = (lead, formule) => ({
  id: 'prix', h2: 'Prix : ce que coûte Mosaid', toc: 'Prix',
  body: `<p>${lead}</p>
<table><thead><tr><th scope="col">Formule</th><th scope="col">Prix mensuel</th><th scope="col">Utilisateurs</th><th scope="col">Crédits IA par mois</th></tr></thead><tbody><tr><th scope="row">Basic</th><td>299 DH HT</td><td>1 à 2</td><td>2 000</td></tr><tr><th scope="row">Pro</th><td>799 DH HT</td><td>3 à 8</td><td>5 500</td></tr><tr><th scope="row">Marchés</th><td>1 600 DH HT</td><td>Illimités</td><td>11 000</td></tr></tbody></table>
<p>${formule} L’abonnement annuel inclut 2 mois offerts. Prix en DH HT, TVA 20 % en sus. Pour une activation mensuelle, contactez Mosaid. Le virement bancaire est disponible pour 6 ou 12 mois payés d’avance. L’essai de 7 jours inclut 200 Crédits IA, sans carte bancaire. Consultez les <a href="tarifs.html">tarifs et les recharges de Crédits IA</a>.</p>`,
});

const CLUSTER = {
  facturation: ['comptabilite-facturation-maroc.html', 'Facturation : devis, factures, avoirs, TVA du mois et règlements'],
  erp: ['logiciel-erp-maroc.html', 'ERP pour PME : la vue d’ensemble'],
  stock: ['logiciel-gestion-stock-achats.html', 'Stock et achats : dépôts, lots, inventaires, commandes'],
  btp: ['logiciel-btp-suivi-chantier.html', 'BTP : chantiers, pointage, matériaux et situations'],
  atelier: ['logiciel-gestion-production-atelier.html', 'Atelier et fabrication : ordres, poste d’atelier et coût de revient'],
  commercial: ['logiciel-gestion-commerciale-negoce.html', 'Gestion commerciale et négoce : tarifs, crédit client, chèques et LCN'],
};
const cluster = (self) => ({
  id: 'autres-pages', h2: 'Les autres pages métier de Mosaid', toc: 'Autres métiers',
  body: `<p>Les mêmes données alimentent tous les modules : une vente saisie une fois se retrouve dans le stock, chez le comptable et dans le suivi des impayés.</p>
<ul>${Object.entries(CLUSTER).filter(([k]) => k !== self).map(([, [f, t]]) => `<li><a href="${f}">${t}</a></li>`).join('')}<li><a href="tarifs.html">Tarifs des trois formules</a></li></ul>`,
});

const EXTRA = {
  'comptabilite-facturation-maroc.html': {
    title: 'Logiciel de facturation au Maroc pour PME | Mosaid',
    description: 'Logiciel de facturation au Maroc pour PME : devis, factures numérotées, avoirs, TVA du mois, règlements et impayés dès 299 DH HT par mois. Essai 7 jours.',
    h1: 'Logiciel de facturation au Maroc : du devis au règlement, pour les PME',
    lead: 'Émettez vos devis et factures en dirhams, suivez ce que chaque client vous doit et remettez à votre comptable des pièces complètes. Dès 299 DH HT par mois, essai gratuit de 7 jours.',
    after: {
      factures: [{
        id: 'exemple', h2: 'Exemple : un devis, deux livraisons, un paiement partiel', toc: 'Exemple',
        body: `<p>Voici le parcours d’une vente dans un atelier, avec des chiffres inventés pour l’exemple. Le devis est de 48 000 DH hors taxes, avec une TVA à 20 %.</p>
<ol><li><strong>Devis accepté</strong> : il devient une commande, sans ressaisie des lignes.</li><li><strong>Première livraison</strong> : un bon de livraison pour 30 000 DH HT de marchandise.</li><li><strong>Première facture</strong> : elle reprend ce qui a été livré, soit 30 000 DH HT, 6 000 DH de TVA et 36 000 DH TTC.</li><li><strong>Paiement partiel</strong> : le client remet un chèque de 20 000 DH ; la facture montre un reste dû de 16 000 DH.</li><li><strong>Seconde livraison et seconde facture</strong> : 18 000 DH HT, 3 600 DH de TVA, 21 600 DH TTC.</li></ol>
<p>Les deux factures s’additionnent à 57 600 DH TTC, le total du devis. Sur l’écran du client, vous voyez d’un coup d’œil ce qui est payé et ce qui reste dû. Les factures d’acompte sont aussi disponibles : depuis le bon de commande, vous facturez une avance, puis chaque facture suivante la déduit automatiquement.</p>`,
      }],
      impayes: [{
        id: 'choisir', h2: 'Comment choisir un logiciel de facturation au Maroc ?', toc: 'Bien choisir',
        body: `<p>Un système de facturation au Maroc se juge sur les gestes de tous les jours, pas sur la liste de fonctions. Avant de vous décider, faites le test avec vos propres clients et vos propres produits. Voici les points à vérifier.</p>
<table><thead><tr><th scope="col">Ce que vous testez</th><th scope="col">Ce que vous devez voir</th></tr></thead><tbody><tr><th scope="row">Numérotation</th><td>Des numéros qui se suivent sans trou, et un avoir lié à sa facture.</td></tr><tr><th scope="row">Vos identifiants</th><td>ICE, IF, RC et patente imprimés sur la facture sans les retaper.</td></tr><tr><th scope="row">TVA</th><td>Les taux courants (20 %, 10 %, 0 %) choisis ligne par ligne, avec un résumé du mois.</td></tr><tr><th scope="row">Règlements</th><td>Paiements partiels, chèques, LCN et virements imputés sur la bonne facture.</td></tr><tr><th scope="row">Impayés</th><td>Balance par ancienneté et relevé par client, sans calcul à la main.</td></tr><tr><th scope="row">Reprise</th><td>Vos clients et articles repris depuis Excel ou CSV, avec les factures encore ouvertes.</td></tr><tr><th scope="row">Prix complet</th><td>Abonnement, mise en route, formation et nombre d’accès, écrits noir sur blanc.</td></tr></tbody></table>
<p>Beaucoup de gérants cherchent les « mentions obligatoires d’une facture au Maroc ». Nous ne donnons pas de liste officielle ici : elle dépend de votre activité et de votre régime fiscal, et votre comptable la confirme. Demandez aussi ce que l’éditeur ne fait pas. Mosaid inclut la comptabilité CGNC dans les formules Pro et Marchés. Il n’est pas relié à la facturation électronique de la DGI.</p>`,
      }],
      comptabilite: [{
        id: 'demarrer', h2: 'Quitter Excel : démarrer en une journée', toc: 'Démarrer',
        body: `<p>La plupart des PME commencent avec un fichier Excel et une série de numéros tapés à la main. Le passage se fait par étapes courtes :</p>
<ol><li>importez vos clients et vos articles depuis Excel ou CSV, avec un contrôle des lignes avant validation ;</li><li>reprenez les factures encore ouvertes, pour que la balance par ancienneté soit juste dès le premier jour ;</li><li>renseignez vos identifiants (ICE, IF, RC, patente) et le premier numéro de facture à utiliser ;</li><li>émettez la prochaine facture dans Mosaid, puis rapprochez le relevé bancaire à la fin du mois.</li></ol>
<p>L’import guidé est inclus dans toutes les formules. Pour la méthode complète, lisez l’article <a href="articles/passer-excel-logiciel-facturation.html">Quitter Excel pour un logiciel de facturation</a>.</p>`,
      }],
    },
    before: { ressources: [PRICE('La facturation, les avoirs, les règlements et le résumé de TVA sont inclus dès la formule Basic. Les formules plus grandes ajoutent des métiers, pas de la facturation en plus.', 'Pour la facturation seule, la formule Basic à 299 DH HT par mois suffit.')] },
    append: [cluster('facturation')],
    faq: [
      ['Combien coûte un logiciel de facturation au Maroc avec Mosaid ?', 'Basic coûte 299 DH HT par mois pour 1 à 2 utilisateurs. Vous pouvez établir des devis, factures et avoirs et suivre les impayés. L’essai de 7 jours inclut 200 Crédits IA, sans carte bancaire.'],
      ['Mosaid ajoute-t-il la TVA automatiquement ?', 'Les documents de vente proposent les taux courants (20 %, 10 % et 0 %) et calculent les montants. Vous choisissez le taux de chaque ligne, puis un résumé donne la TVA du mois, collectée et déductible. La déclaration se fait sur le service en ligne de la DGI, par vous ou votre comptable.'],
      ['Peut-on facturer un acompte puis le solde ?', 'Oui. Depuis un bon de commande client, vous émettez une facture d’acompte, en pourcentage ou en montant TTC. Les factures suivantes du même bon de commande déduisent automatiquement l’acompte validé, jusqu’au solde. Vous pouvez aussi facturer livraison par livraison et enregistrer les paiements partiels sur la facture, qui montre le reste à payer.'],
      ['Puis-je reprendre mes clients et mes factures depuis Excel ?', 'Oui. Les clients, les articles et les factures encore ouvertes s’importent depuis Excel ou CSV, avec un contrôle avant validation.'],
    ],
  },

  'logiciel-erp-maroc.html': {
    title: 'ERP Maroc : logiciel ERP pour PME, dès 299 DH | Mosaid',
    description: 'ERP Maroc pour PME : ventes, achats, stock, chantiers, atelier et marchés publics dans un seul logiciel. Dès 299 DH HT par mois, essai gratuit 7 jours.',
    h1: 'ERP Maroc : le logiciel ERP qui réunit la gestion de votre PME',
    lead: 'Ventes, achats, stock, chantiers, atelier et marchés publics dans le même logiciel ERP, en dirhams, dès 299 DH HT par mois. Essai gratuit de 7 jours, sans carte bancaire.',
    after: {
      exemple: [{
        id: 'avant-apres', h2: 'ERP ou fichiers Excel : ce qui change au quotidien', toc: 'ERP ou Excel',
        body: `<p>Un fichier Excel convient tant qu’une seule personne le tient à jour. Les difficultés commencent quand le bureau, le dépôt et le chantier doivent s’accorder.</p>
<table><thead><tr><th scope="col">Question du gérant</th><th scope="col">Avec des fichiers séparés</th><th scope="col">Avec un ERP</th></tr></thead><tbody><tr><th scope="row">Qui me doit encore de l’argent ?</th><td>Recoupement de plusieurs tableaux.</td><td>Une liste des retards et une balance par ancienneté.</td></tr><tr><th scope="row">Cet article est-il en stock ?</th><td>Appel au magasinier.</td><td>Quantité par article et par dépôt à l’écran.</td></tr><tr><th scope="row">Que coûte ce chantier ?</th><td>Fin de mois, factures en main.</td><td>Achats, stock de chantier et journées pointées rattachés au chantier.</td></tr><tr><th scope="row">Qui a modifié ce prix ?</th><td>Personne ne sait.</td><td>Rôles, droits et code PIN sur les opérations sensibles.</td></tr></tbody></table>`,
      }],
      modules: [{
        id: 'par-metier', h2: 'Un ERP pour votre métier', toc: 'Par métier',
        body: `<p>Le même socle sert plusieurs métiers. Chacun a sa page détaillée :</p>
<ul><li><strong>Commerce, négoce, grossiste</strong> : <a href="logiciel-gestion-commerciale-negoce.html">gestion commerciale</a>, listes de prix, plafonds de crédit, <a href="logiciel-cheques-lcn-maroc.html">chèques et LCN</a> ;</li><li><strong>Distribution et dépôts</strong> : <a href="logiciel-gestion-stock-achats.html">gestion de stock et achats</a> ;</li><li><strong>BTP et travaux</strong> : <a href="logiciel-btp-suivi-chantier.html">suivi de chantier, pointage et situations</a> ;</li><li><strong>Services et ateliers</strong> : <a href="comptabilite-facturation-maroc.html">devis et facturation</a> et <a href="logiciel-gestion-production-atelier.html">production</a> ;</li><li><strong>Entreprises qui répondent aux appels d’offres</strong> : <a href="logiciel-marches-publics-maroc.html">marchés publics</a>.</li></ul>`,
      }],
      cloud: [{
        id: 'demarrage', h2: 'Mettre en route un ERP en PME : par où commencer', toc: 'Mise en route',
        body: `<p>Le piège d’un projet ERP est de vouloir tout démarrer le même jour. Une méthode plus sûre tient en trois temps.</p>
<ol><li><strong>Les données de base</strong> : importez clients, fournisseurs, articles et quantités de départ depuis Excel ou CSV (un export Odoo est accepté), avec un contrôle des lignes avant validation.</li><li><strong>Un flux complet</strong> : choisissez l’opération la plus fréquente, par exemple devis, livraison et facture, et faites-la de bout en bout avec vos vraies pièces.</li><li><strong>Les autres métiers</strong> : ajoutez ensuite le stock, les chantiers ou la fabrication, un module à la fois, quand l’équipe est à l’aise.</li></ol>
<p>L’essai de 7 jours inclut 200 Crédits IA, sans carte bancaire. Sans abonnement, vous conservez un accès en lecture seule pendant trente jours.</p>`,
      }],
    },
    append: [cluster('erp')],
    faq: [
      ['Quelle différence entre un ERP et un logiciel de gestion commerciale ?', 'Un logiciel de gestion commerciale couvre les devis, livraisons, factures et règlements. Un ERP y ajoute les achats, le stock et, selon l’activité, la fabrication, les chantiers ou la paie, dans la même base de données.'],
      ['Combien de temps faut-il pour démarrer ?', 'Cela dépend de la qualité de vos fichiers. L’import depuis Excel ou CSV est guidé et vérifié avant validation. L’essai de 7 jours permet de tester votre flux principal avec vos vraies données avant de payer.'],
      ['Peut-on reprendre ses données depuis Excel ou Odoo ?', 'Oui. Les clients, fournisseurs, articles, quantités et factures ouvertes s’importent depuis Excel ou CSV, y compris un export Odoo. L’import guidé est inclus dans toutes les formules.'],
      ['L’ERP remplace-t-il mon comptable ?', 'Non. Les formules Pro et Marchés incluent la comptabilité générale selon le CGNC. Votre comptable garde son rôle de conseil et de contrôle.'],
    ],
  },

  'logiciel-gestion-stock-achats.html': {
    title: 'Logiciel de gestion de stock au Maroc : dépôts | Mosaid',
    description: 'Logiciel de gestion de stock au Maroc : dépôts, transferts, lots, inventaires, stock minimum, commandes fournisseurs et réceptions. Dès 299 DH HT par mois.',
    h1: 'Logiciel de gestion de stock au Maroc : dépôts, inventaires et achats',
    lead: 'Sachez ce qui est disponible, dans quel dépôt, et ce qu’il faut commander avant la rupture. Stock et achats inclus dès 299 DH HT par mois, essai gratuit de 7 jours.',
    after: {
      stock: [{
        id: 'ecarts', h2: 'D’où viennent les écarts de stock dans une PME ?', toc: 'Écarts de stock',
        body: `<p>Dans une PME marocaine, le stock vit souvent dans un cahier de magasin ou un fichier Excel tenu par une seule personne. Les écarts viennent presque toujours des mêmes gestes :</p>
<ul><li>une sortie notée en retard, ou pas du tout, quand le magasinier est occupé ;</li><li>une livraison fournisseur reçue en partie mais saisie en totalité ;</li><li>un transfert entre deux dépôts enregistré d’un seul côté ;</li><li>un retour client remis en rayon sans écriture ;</li><li>un article créé deux fois sous deux noms.</li></ul>
<p>Un logiciel n’empêche pas la distraction, mais il laisse une trace de chaque mouvement : qui, quand, quel article, quel dépôt. Retrouver l’origine d’un écart prend alors quelques minutes au lieu d’une journée.</p>`,
      }],
      lots: [{
        id: 'minimum', h2: 'Stock minimum et réapprovisionnement : un exemple', toc: 'Stock minimum',
        body: `<p>Prenons un grossiste de matériaux, avec des chiffres inventés pour l’exemple. Le ciment est vendu en moyenne 120 sacs par semaine et le fournisseur livre en une semaine. Le gérant fixe un stock minimum de 200 sacs : de quoi tenir la semaine de livraison avec une marge.</p>
<ol><li>Les ventes de la semaine font passer le stock de 260 à 150 sacs.</li><li>L’article apparaît dans la liste des articles sous le minimum.</li><li>Depuis cette liste, une demande de prix est ouverte, déjà remplie avec l’article et le fournisseur.</li><li>La commande est passée, puis la réception, totale ou partielle, est comparée à ce qui était commandé.</li></ol>
<p>Le stock minimum se règle article par article. Plus un article se vend vite et plus le fournisseur est lent, plus le minimum doit être élevé : relisez-le chaque trimestre avec vos ventes réelles.</p>`,
      }],
      achats: [{
        id: 'inventaire', h2: 'Faire un inventaire sans bloquer la vente', toc: 'Inventaire',
        body: `<p>L’inventaire sert à rapprocher le stock réel du stock affiché. Une méthode simple, en cinq étapes :</p>
<ol><li>choisissez le dépôt et la zone à compter, par exemple une allée ou une famille d’articles ;</li><li>comptez physiquement, deux personnes si possible, une qui compte et une qui note ;</li><li>saisissez les quantités comptées sur une feuille de comptage dans Mosaid ;</li><li>comparez-les au stock affiché et cherchez l’origine des gros écarts avant de valider : mouvement oublié, erreur de saisie, vol ou casse ;</li><li>validez avec votre code PIN : la correction du stock est une opération sensible, réservée aux personnes autorisées.</li></ol>
<p>Comptez par zone et par jour plutôt que tout le magasin en une fois : le reste de l’équipe peut continuer à vendre et à recevoir.</p>`,
      }],
      demarrer: [{
        id: 'depots', h2: 'Plusieurs dépôts, un magasin et un chantier', toc: 'Plusieurs dépôts',
        body: `<p>Une entreprise a rarement un seul lieu de stockage : un dépôt principal, un magasin de vente, parfois un camion ou un chantier. Mosaid garde la quantité de chaque article par dépôt. Un transfert fait sortir la marchandise d’un dépôt et l’ajoute à l’autre, avec une trace des deux côtés. Pour les entreprises de travaux, le stock de chantier reste distinct du dépôt central (voir <a href="logiciel-btp-suivi-chantier.html">le logiciel BTP</a>).</p>
<p>Le stock est relié aux ventes : la livraison d’une commande client sort les articles du dépôt choisi et la facture reprend les mêmes lignes. Voir aussi <a href="logiciel-gestion-commerciale-negoce.html">la gestion commerciale pour le négoce</a>.</p>`,
      }],
    },
    late: [{
      id: 'limites', h2: 'Ce que Mosaid ne fait pas pour le stock', toc: 'Limites',
      body: `<p>Pour décider en connaissance de cause : la lecture des codes-barres par l’appareil photo du téléphone n’est pas proposée (une douchette suffit pour la saisie), le logiciel ne fonctionne pas hors ligne, et il ne se connecte pas à une balance ou à un terminal de scan portable. Le stock se consulte sur ordinateur ou dans le navigateur du téléphone, avec une connexion internet.</p>`,
    }],
    append: [
      PRICE('Le stock, les achats et les inventaires sont inclus dès la formule Basic. Vous ne payez pas de module de stock en plus de la facturation.', 'Pour un commerce ou un dépôt avec cinq utilisateurs au plus, la formule Basic à 299 DH HT par mois suffit ; la formule Pro (3 à 8 utilisateurs) ajoute la fabrication, les chantiers et le négoce.'),
      cluster('stock'),
    ],
    faq: [
      ['Peut-on gérer plusieurs dépôts ?', 'Oui. La quantité de chaque article est tenue par dépôt, et un transfert entre dépôts laisse une ligne des deux côtés.'],
      ['Comment faire un inventaire avec Mosaid ?', 'Vous comptez une zone ou un dépôt, saisissez les quantités sur une feuille de comptage et validez avec votre code PIN après avoir regardé les écarts.'],
      ['Comment importer mon stock actuel ?', 'Articles, fournisseurs et quantités de départ s’importent depuis un fichier Excel ou CSV, y compris un export Odoo, avec un contrôle des lignes avant validation. L’import guidé est inclus dans toutes les formules.'],
      ['Peut-on suivre les dates de péremption ?', 'Oui, pour les articles suivis par lot : le lot garde son numéro et sa date, et Mosaid propose de prélever d’abord les lots qui expirent en premier.'],
    ],
  },

  'logiciel-btp-suivi-chantier.html': {
    title: 'Logiciel BTP au Maroc : chantiers, pointage | Mosaid',
    description: 'Logiciel BTP au Maroc pour entreprises de travaux : pointage sur téléphone, matériaux, stock de chantier et situations. Dès 799 DH HT par mois.',
    h1: 'Logiciel BTP au Maroc : chantiers, pointage, matériaux et situations de travaux',
    lead: 'Reliez le terrain au bureau : qui était présent, quels matériaux sont arrivés et ce qui reste à facturer. Formule Pro à 799 DH HT par mois, essai gratuit de 7 jours.',
    after: {
      pointage: [{
        id: 'circuit', h2: 'Le circuit d’un chantier, du devis à la dernière situation', toc: 'Circuit d’un chantier',
        body: `<p>Une entreprise de BTP de dix à vingt personnes jongle avec plusieurs chantiers à la fois. Un logiciel de suivi de chantier au Maroc doit donc suivre le fil complet. Dans Mosaid, il ressemble à ceci :</p>
<ol><li><strong>Le devis ou le marché</strong> est accepté, puis le dossier du chantier est ouvert et découpé en lots.</li><li><strong>Les matériaux</strong> sont demandés depuis le terrain, commandés au fournisseur, reçus, puis transférés au stock de chantier.</li><li><strong>Chaque jour</strong>, le chef de chantier fait l’appel des ouvriers sur son téléphone ; le bureau valide la feuille.</li><li><strong>Chaque mois</strong>, les journées pointées alimentent la paie, et l’avancement alimente la situation de travaux.</li><li><strong>La facture</strong> reprend les montants de la situation, avec le suivi du règlement.</li></ol>
<p>Le gérant voit les achats, les journées et la facturation d’un même chantier sans refaire de tableau en fin de mois.</p>`,
      }],
      suivi: [{
        id: 'materiaux', h2: 'Matériaux : de la demande terrain à la réception', toc: 'Demande de matériaux',
        body: `<p>Sur un chantier, le retard vient souvent d’un matériau manquant que personne n’a demandé à temps. Dans Mosaid, le chef de chantier envoie une demande de matériaux depuis son téléphone. Le bureau la transforme en commande fournisseur, suit la réception, totale ou partielle, puis transfère les articles vers le stock du chantier.</p>
<p>Le stock de chantier est séparé du dépôt central : vous savez ce qui est sur place et ce qui est resté au dépôt. Si un chantier se termine avec des restes, un transfert les ramène au dépôt. Pour le détail des commandes et des inventaires, voir <a href="logiciel-gestion-stock-achats.html">la gestion de stock et des achats</a>.</p>`,
      }],
      situations: [{
        id: 'exemple-situation', h2: 'Exemple de situation de travaux (chiffres inventés)', toc: 'Exemple de situation',
        body: `<p>Un marché de 600 000 DH hors taxes pour une rénovation. À la fin du mois, le conducteur constate 40 % d’avancement. Le contrat prévoit une retenue de garantie de 10 % (taux inventé pour l’exemple : relisez toujours le vôtre).</p>
<table><thead><tr><th scope="col">Ligne</th><th scope="col">Montant HT</th></tr></thead><tbody><tr><th scope="row">Travaux exécutés (40 % de 600 000 DH)</th><td>240 000 DH</td></tr><tr><th scope="row">Retenue de garantie (10 %)</th><td>– 24 000 DH</td></tr><tr><th scope="row">Montant de la situation, avant déduction des paiements déjà faits</th><td>216 000 DH</td></tr></tbody></table>
<p>Pour les situations suivantes, on déduit ce qui a déjà été facturé : le client ne paie jamais deux fois la même part des travaux. Dans la formule Marchés, les contrats gèrent ces calculs, avec l’avance et la retenue que vous saisissez.</p>`,
      }],
    },
    late: [{
      id: 'limites-btp', h2: 'Ce que Mosaid ne fait pas pour le BTP', toc: 'Limites',
      body: `<p>Mosaid ne gère pas aujourd’hui les engins, le carburant ni les métrés, et il ne fait pas de reconnaissance faciale pour le pointage. Il n’y a pas d’application à installer : le suivi de chantier s’ouvre dans le navigateur du téléphone et demande une connexion internet, il ne fonctionne donc pas hors ligne. Prévoyez de saisir ou de valider le pointage là où vous captez le réseau.</p>`,
    }],
    append: [
      PRICE('Les devis et factures sont inclus dans toutes les formules ; le suivi des chantiers, le stock de chantier, le pointage et la paie sont dans la formule Pro.', 'Pour une entreprise de BTP, la formule Pro à 799 DH HT par mois (3 à 8 utilisateurs) convient ; la formule Marchés à 1 600 DH HT par mois y ajoute les appels d’offres, les contrats et les décomptes.'),
      cluster('btp'),
    ],
    faq: [
      ['Mosaid gère-t-il les situations de travaux et la retenue de garantie ?', 'Dans la formule Marchés, les contrats gèrent les attachements, les situations et décomptes, l’avance et la retenue de garantie, pour un client public comme pour un client privé. Les montants suivent les conditions que vous saisissez : relisez-les avec le contrat.'],
      ['Peut-on suivre plusieurs chantiers en même temps ?', 'Oui. Chaque chantier a son dossier, découpé en lots, avec ses demandes de matériaux, son stock de chantier et ses journées pointées.'],
      ['Le pointage des ouvriers marche-t-il sans internet ?', 'Non. Le pointage se fait dans le navigateur du téléphone, qui demande une connexion internet. Il n’y a pas de mode hors ligne.'],
      ['Combien d’utilisateurs peut-on créer ?', 'Basic convient à 1 ou 2 utilisateurs et Pro à 3 à 8 utilisateurs. Marchés permet un nombre illimité d’utilisateurs. Chaque personne n’accède qu’aux écrans prévus par son rôle.'],
    ],
  },

  'logiciel-gestion-commerciale-negoce.html': {
    title: 'Logiciel de gestion commerciale au Maroc pour PME | Mosaid',
    description: 'Logiciel de gestion commerciale au Maroc : devis, livraisons, factures, tarifs de gros, crédit client, chèques et LCN, CRM. Dès 299 DH HT par mois.',
    h1: 'Logiciel de gestion commerciale au Maroc : ventes, crédit client et négoce',
    lead: 'Du devis à l’encaissement : appliquez le bon tarif, contrôlez le crédit avant de livrer et suivez vos factures et règlements. Dès 299 DH HT par mois, essai gratuit de 7 jours.',
    after: {
      'tarifs-clients': [{
        id: 'circuit-vente', h2: 'Le circuit commercial, de la demande au règlement', toc: 'Circuit de vente',
        body: `<p>Une gestion commerciale tient dans une chaîne de pièces qui se transforment l’une en l’autre. Chaque étape reprend les lignes de la précédente, sans ressaisie :</p>
<ol><li><strong>Devis</strong> envoyé au client, avec le tarif qui lui correspond.</li><li><strong>Commande</strong>, qui passe par le contrôle du plafond de crédit.</li><li><strong>Bon de livraison</strong>, total ou partiel : la marchandise sort du stock.</li><li><strong>Facture</strong> numérotée, regroupant au besoin plusieurs livraisons.</li><li><strong>Règlement</strong> en espèces, chèque, LCN ou virement, imputé sur une ou plusieurs factures.</li><li><strong>Avoir</strong> en cas de retour ou d’erreur de prix, lié à la facture d’origine.</li></ol>
<p>À chaque instant, le gérant voit ce qui est devisé, livré, facturé et encaissé. Pour les détails de la facture, voir <a href="comptabilite-facturation-maroc.html">le logiciel de facturation</a>.</p>`,
      }],
      credit: [{
        id: 'exemple-credit', h2: 'Exemple : un client dépasse son plafond de crédit', toc: 'Exemple de crédit',
        body: `<p>Un grossiste fixe à un client un plafond de crédit de 50 000 DH (chiffres inventés pour l’exemple). Le client doit déjà 42 000 DH sur deux factures. Il passe une commande de 15 000 DH.</p>
<ul><li>Total prévu : 42 000 + 15 000 = 57 000 DH, soit 7 000 DH au-dessus du plafond.</li><li>La commande est bloquée et attend la décision d’une personne autorisée.</li><li>Le responsable regarde le relevé du client : il peut demander un règlement avant la livraison, accepter l’excédent ou refuser.</li></ul>
<p>La règle est la même pour tous les commerciaux : personne ne livre « à crédit » sans que la limite ait été vue. Elle protège la trésorerie sans demander de relire chaque commande.</p>`,
      }],
    },
    before: { ventes: [{
      id: 'comparer', h2: 'Comment choisir un logiciel de gestion commerciale ?', toc: 'Bien choisir',
      body: `<p>Pour un négoce ou une PME qui vend à crédit, quelques critères font la différence. Testez-les avec vos vraies listes de prix et vos vrais clients :</p>
<table><thead><tr><th scope="col">Critère</th><th scope="col">À vérifier</th></tr></thead><tbody><tr><th scope="row">Tarifs</th><td>Prix de gros, demi-gros et détail, prix par client, limite de remise.</td></tr><tr><th scope="row">Crédit</th><td>Plafond et retard maximum par client, avec blocage de la commande.</td></tr><tr><th scope="row">Effets</th><td>Portefeuille de chèques et de LCN, bordereau de remise, impayés.</td></tr><tr><th scope="row">Équipe</th><td>Des commerciaux qui ne voient que leurs clients.</td></tr><tr><th scope="row">Reprise</th><td>Clients, articles, factures ouvertes et règles de prix importés depuis Excel ou CSV.</td></tr><tr><th scope="row">Limites dites</th><td>L’éditeur annonce clairement ce qu’il ne fait pas.</td></tr></tbody></table>
<p>Mosaid, par exemple, ne se connecte pas à votre banque et ne calcule pas de tournées de livraison.</p>`,
    }] },
    append: [
      PRICE('La vente, les achats et le stock sont dans la formule Basic. Les fonctions de négoce (listes de prix, plafonds de remise et de crédit, commerciaux, chèques et LCN, retours) et le CRM sont dans la formule Pro.', 'Un petit commerce démarre à 299 DH HT par mois ; un grossiste avec des commerciaux prendra la formule Pro à 799 DH HT par mois.'),
      cluster('commercial'),
    ],
    faq: [
      ['Peut-on bloquer une commande quand un client dépasse son plafond de crédit ?', 'Oui. Vous fixez un plafond et un retard maximum par client. Au-delà, la commande attend la décision d’une personne autorisée.'],
      ['Les commerciaux voient-ils tous les clients ?', 'Non. Les commerciaux ne voient que leurs clients, selon les droits que vous leur donnez.'],
      ['Quelle formule pour un grossiste ?', 'La formule Pro, à 799 DH HT par mois pour 3 à 8 utilisateurs, contient les listes de prix, les plafonds de crédit, les chèques et LCN, les commerciaux, les retours et le CRM. La formule Basic suffit pour vendre, acheter et suivre le stock sans ces fonctions.'],
    ],
  },
  'logiciel-gestion-production-atelier.html': {
    title: 'Logiciel GPAO Maroc : gestion de production atelier',
    description: 'Logiciel de gestion de production pour atelier au Maroc : ordres de fabrication, poste d’atelier, stock et coût de revient en DH. Dès 799 DH HT par mois.',
    h1: 'Logiciel de gestion de production pour ateliers et petites usines au Maroc',
    lead: 'Lancez un ordre de fabrication, laissez l’atelier pointer ses étapes et ses matières sur un téléphone, puis lisez ce que la commande a vraiment coûté, en dirhams.',
    append: [
      PRICE('La fabrication et l’écran d’atelier sont dans la formule Pro et dans la formule Marchés. Ils ne sont pas dans la formule Basic, qui contient la facturation, les achats et le stock.', 'Un atelier qui veut les ordres de fabrication prend au moins la formule Pro, à 799 DH HT par mois.'),
      cluster('atelier'),
    ],
    faq: [],
  },

};

const insertAfter = (sections, id, extra) => {
  const at = sections.findIndex((s) => s.id === id);
  if (at < 0) throw new Error(`fr-money: section ${id} not found`);
  return [...sections.slice(0, at + 1), ...extra, ...sections.slice(at + 1)];
};
const insertBefore = (sections, id, extra) => {
  const at = sections.findIndex((s) => s.id === id);
  if (at < 0) throw new Error(`fr-money: section ${id} not found`);
  return [...sections.slice(0, at), ...extra, ...sections.slice(at)];
};

/** Adds the extra sections, questions and the sharper title to the five base pages. */
export function enrichMoney(pages) {
  const seen = new Set();
  const out = pages.map((page) => {
    const x = EXTRA[page.file];
    if (!x) return page;
    seen.add(page.file);
    let sections = page.sections;
    for (const [id, extra] of Object.entries(x.after ?? {})) sections = insertAfter(sections, id, extra);
    for (const [id, extra] of Object.entries(x.before ?? {})) sections = insertBefore(sections, id, extra);
    sections = [...sections, ...(x.late ?? []), ...(x.append ?? [])];
    return {
      ...page, title: x.title, description: x.description, h1: x.h1, lead: x.lead,
      updated: '2026-12-07', sections, faq: [...page.faq, ...x.faq],
    };
  });
  for (const file of Object.keys(EXTRA)) if (!seen.has(file)) throw new Error(`fr-money: page ${file} not found`);
  return out;
}
