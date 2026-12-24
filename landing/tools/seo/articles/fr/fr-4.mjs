// Articles français 16 à 20 : stock, chantier, atelier, intelligence artificielle. Faits vérifiés le 2026-11-27.
const CGI = 'Code général des impôts, édition 2026 (articles 101, 145 et 211) — Direction Générale des Impôts — https://www.tax.gov.ma/wps/wcm/connect/08712531-1e81-4e28-a38b-2bd9edf8e09e/CGI+2026+FR.pdf?MOD=AJPERES — consulté le 2026-11-27';
const CCAGT = 'CCAG-Travaux, décret n° 2-14-394 du 13 mai 2016 — Trésorerie Générale du Royaume — https://www.tgr.gov.ma/wps/wcm/connect/48e2b53e-6fa9-4ee9-a6ae-bbde89b37b6f/2-14-394ccag.pdf?MOD=AJPERES — consulté le 2026-11-27';
const DECRET = 'Décret n° 2-22-431 du 8 mars 2023 relatif aux marchés publics (article 149) — Trésorerie Générale du Royaume — https://www.tgr.gov.ma/wps/wcm/connect/1f3081fc-2d01-41de-8339-9a2c7de0480f/DECRET+2-22-431+FR.pdf?MOD=AJPERES — consulté le 2026-11-27';
const CIRC = 'Note circulaire sur la loi n° 69-21 relative aux délais de paiement — ministère de l’Économie et des Finances, DGI — https://www.finances.gov.ma/Publication/depp/2023/note-circulaire734.pdf — consulté le 2026-11-27';
const LOI0908 = 'Loi n° 09-08 sur la protection des données à caractère personnel — Adala, ministère de la Justice — https://adala.justice.gov.ma/api/uploads/2024/04/30/Protection%20des%20personnes%20physiques-1714464099884.pdf — consulté le 2026-11-27';
const CNDP = 'Formalités : déclaration, autorisation et transfert — CNDP — https://www.cndp.ma/formalites/ — consulté le 2026-11-27';

export default [
  {
    slug: 'inventaire-stock-minimum',
    title: 'Inventaire, stock minimum et lots : un stock juste',
    description: 'Tenir un stock juste : inventaire tournant et annuel, analyse des écarts, stock minimum, stock de sécurité, lots et dates de péremption.',
    h1: 'Inventaire, stock minimum et lots : tenir un stock juste',
    lead: 'Un stock faux coûte deux fois : on rachète ce qu’on possède déjà et l’on promet ce qu’on n’a plus. Trois habitudes le redressent : enregistrer, compter, seuiller.',
    crumb: 'Inventaire et stock',
    card: ['Inventaire et stock minimum', 'Comptages, écarts, seuils de commande avec un exemple, et suivi des lots.'],
    keywords: [
      { k: 'inventaire de stock', intent: 'informationnel' },
      { k: 'inventaire de stock exemple', intent: 'informationnel' },
      { k: 'stock minimum', intent: 'informationnel' },
      { k: 'stock minimum calcul', intent: 'informationnel' },
      { k: 'stock minimum et stock de sécurité', intent: 'informationnel' },
      { k: 'stock de sécurité', intent: 'informationnel' },
      { k: 'inventaire tournant', intent: 'informationnel' },
      { k: 'gestion des lots', intent: 'commercial' },
    ],
    sections: [
      {
        id: 'mouvements', h2: 'D’abord, aucun mouvement invisible', toc: 'Mouvements',
        body: `<p>Les écarts naissent presque toujours entre deux comptages : une sortie notée sur un papier perdu, un retour reposé en rayon, un transfert vers un chantier que personne n’a saisi, une unité confondue avec un carton.</p>
<p>Posez une règle : rien ne bouge sans une pièce. Réception, livraison, transfert, retour, casse et consommation ont chacun un responsable et sont enregistrés le jour même. Un code article unique et une unité unique par article évitent la moitié des confusions.</p>`,
      },
      {
        id: 'obligation', h2: 'L’inventaire de fin d’exercice', toc: 'Obligation',
        body: `<p>Le code général des impôts demande aux contribuables d’établir, à la fin de chaque exercice comptable, des inventaires détaillés, en quantités et en valeurs, des marchandises, produits, emballages et matières consommables achetés pour la revente ou l’exploitation. Les inventaires font partie des documents à conserver dix ans.</p>
<p>Les disparitions de marchandises peuvent aussi conduire à régulariser la TVA déduite, alors qu’une destruction accidentelle ou volontaire justifiée n’entraîne pas cette régularisation. Faites établir et signer un constat pour chaque casse ou destruction, et voyez son traitement avec votre comptable.</p>`,
      },
      {
        id: 'compter', h2: 'Organiser le comptage', toc: 'Compter',
        body: `<p>En plus du comptage annuel, l’<strong>inventaire tournant</strong> contrôle une partie des articles chaque semaine : les références chères ou très mouvementées souvent, les autres moins.</p>
<ol><li>Rangez et étiquetez la zone.</li><li>Arrêtez les mouvements, ou isolez-les.</li><li>Faites compter sans montrer la quantité théorique.</li><li>Recomptez les écarts avec une seconde personne.</li><li>Cherchez la cause avant de corriger : saisie, unité, emplacement, vol, casse.</li><li>Validez l’ajustement par une personne autorisée, avec un motif.</li></ol>
<h3>Inventaire de stock : exemple (inventé)</h3>
<table><thead><tr><th>Article</th><th>Théorique</th><th>Compté</th><th>Écart</th><th>Cause trouvée</th></tr></thead><tbody><tr><td>Ciment, sac</td><td>240</td><td>228</td><td>-12</td><td>Sortie chantier non saisie</td></tr><tr><td>Carreau 60x60, boîte</td><td>85</td><td>91</td><td>+6</td><td>Retour client non saisi</td></tr><tr><td>Mitigeur</td><td>32</td><td>32</td><td>0</td><td>Conforme</td></tr></tbody></table>
<p>Compensés en nombre, les deux premiers écarts donneraient une impression rassurante. Analysez-les ligne par ligne, en quantité et en valeur.</p>`,
      },
      {
        id: 'seuils', h2: 'Stock minimum et stock de sécurité', toc: 'Seuils',
        body: `<p>Les manuels n’emploient pas tous ces mots de la même façon. Voici une convention simple : le seuil de commande, souvent saisi comme stock minimum dans un logiciel, couvre la consommation pendant le délai de livraison, augmentée d’une réserve. Le stock de sécurité est cette réserve contre les imprévus.</p>
<h3>Stock minimum : calcul pas à pas</h3>
<p><strong>Exemple inventé</strong> : un article sort en moyenne à 12 unités par jour, au maximum 18 ; le fournisseur livre en 8 jours, parfois 12.</p>
<ul><li>consommation pendant le délai habituel : 12 × 8 = 96 ;</li><li>cas défavorable : 18 × 12 = 216 ;</li><li>réserve prudente : 216 − 96 = 120 ;</li><li>seuil de commande : 96 + 120 = 216 unités.</li></ul>
<p>Cette méthode est volontairement prudente. Si elle immobilise trop d’argent, réduisez la réserve en connaissance de cause, ou négociez un délai plus régulier. Revoyez les seuils à chaque changement de saison ou de fournisseur. La quantité à commander est une autre question : elle dépend du conditionnement, du prix, de la place et de la trésorerie.</p>`,
      },
      {
        id: 'lots', h2: 'Lots et dates de péremption', toc: 'Lots',
        body: `<p>La gestion des lots est utile dès qu’un produit périme, change de teinte d’une fabrication à l’autre ou doit pouvoir être retiré. Notez le numéro de lot et la date à la réception, rangez pour sortir d’abord ce qui expire en premier et isolez les produits dépassés. Une liste mensuelle des lots proches de l’échéance laisse le temps de les vendre ou de les retourner.</p>
<p>N’imposez pas de lot aux articles qui n’en ont pas besoin : chaque information demandée au magasinier doit servir à une décision.</p>`,
      },
      {
        id: 'mosaid', h2: 'Le stock dans Mosaid', toc: 'Mosaid',
        body: `<p>Mosaid gère les articles, les dépôts, les mouvements et transferts, les comptages, le stock minimum et la valorisation, ainsi que les lots et dates de péremption. Les codes-barres des articles se saisissent avec une douchette. Voir <a href="logiciel-gestion-stock-achats.html">le stock et les achats</a> ; avant l’import de départ, lisez <a href="articles/passer-excel-erp.html">préparer ses données</a>.</p>`,
      },
    ],
    faq: [
      ['À quelle fréquence compter ?', 'Au moins à la fin de chaque exercice. Ajoutez un comptage tournant selon le risque : par exemple chaque semaine pour les articles de forte valeur, chaque trimestre pour les autres. Augmentez la fréquence tant que les écarts persistent.'],
      ['Faut-il bloquer les ventes pendant l’inventaire ?', 'Pas forcément pour un comptage tournant : comptez une zone aux heures calmes et notez les mouvements intervenus. Pour l’inventaire général, un arrêt court donne un résultat plus fiable.'],
    ],
    related: ['passer-excel-erp', 'cout-de-revient-atelier', 'pointage-ouvriers-chantier'],
    sources: [CGI],
  },
  {
    slug: 'pointage-ouvriers-chantier',
    title: 'Pointage des ouvriers sur chantier : fiche et contrôles',
    description: 'Le pointage sur chantier : colonnes d’une feuille de présence, contrôles du bureau, erreurs courantes, main-d’œuvre locale et données.',
    h1: 'Le pointage des ouvriers sur chantier : la fiche, les contrôles et les erreurs courantes',
    lead: 'La feuille de présence nourrit le paiement des journées, le coût du chantier et la preuve en cas de désaccord. Elle doit donc se remplir sur place, le jour même.',
    crumb: 'Pointage de chantier',
    card: ['Pointage des ouvriers', 'La fiche à tenir, les contrôles à faire et les erreurs qui coûtent cher.'],
    keywords: [
      { k: 'pointage des ouvriers', intent: 'informationnel' },
      { k: 'feuille de pointage chantier', intent: 'informationnel' },
      { k: 'modèle feuille de pointage chantier', intent: 'transactionnel' },
      { k: 'carnet de pointage chantier', intent: 'informationnel' },
      { k: 'tableau de pointage des ouvriers', intent: 'informationnel' },
      { k: 'feuille de présence chantier', intent: 'informationnel' },
      { k: 'pointage journalier', intent: 'informationnel' },
    ],
    sections: [
      {
        id: 'fiche', h2: 'La feuille de pointage chantier', toc: 'La fiche',
        body: `<p>Pas besoin d’un document compliqué. Un modèle de feuille de pointage chantier tient en un en-tête (chantier, date, chef présent) et une ligne par personne.</p>
<table><thead><tr><th>Nom</th><th>Fonction</th><th>Employeur</th><th>Présence</th><th>Heures en plus</th><th>Tâche ou lot</th><th>Observation</th></tr></thead><tbody><tr><td>Ouvrier A</td><td>Maçon</td><td>Entreprise</td><td>1</td><td>2</td><td>Élévation bloc B</td><td></td></tr><tr><td>Ouvrier B</td><td>Aide</td><td>Entreprise</td><td>0,5</td><td>0</td><td>Approvisionnement</td><td>Parti à midi</td></tr><tr><td>Ouvrier C</td><td>Ferrailleur</td><td>Sous-traitant</td><td>0</td><td>0</td><td></td><td>Absence signalée</td></tr></tbody></table>
<p>Les exemples sont inventés. Convenez des codes avant de commencer : journée, demi-journée, absence, intempérie. Chaque case doit avoir un seul sens pour tout le monde.</p>`,
      },
      {
        id: 'rythme', h2: 'Un pointage journalier, avec deux regards', toc: 'Rythme',
        body: `<ol><li><strong>Le matin</strong>, le chef de chantier fait l’appel en voyant les personnes.</li><li><strong>En cours de journée</strong>, il note les arrivées, départs et changements de chantier.</li><li><strong>Le soir</strong>, il complète les tâches et signe.</li><li><strong>Au bureau</strong>, une autre personne contrôle et valide, puis les corrections laissent une trace.</li></ol>
<p>Un carnet de pointage chantier numéroté fonctionne si les pages remontent à temps. Le pointage journalier rempli de mémoire le vendredi ne prouve rien.</p>`,
      },
      {
        id: 'controles', h2: 'Les contrôles du bureau', toc: 'Contrôles',
        body: `<ul><li>une même personne n’apparaît pas sur deux chantiers pour la même journée ;</li><li>chaque nom correspond à une fiche connue, et tout nouveau journalier est identifié ;</li><li>les heures supplémentaires ont été demandées ou approuvées ;</li><li>le total des journées concorde avec les ressources prévues et l’avancement ;</li><li>la feuille d’un jour d’arrêt mentionne la cause.</li></ul>
<p>Le tableau de pointage des ouvriers par semaine fait ressortir les anomalies. <strong>Exemple inventé</strong> : 12 ouvriers sur 6 jours donnent au plus 72 journées. Si la feuille en totalise 76, il y a un doublon ou un nom en trop.</p>
<p>Le paiement, les majorations et les déclarations sociales obéissent au droit du travail : faites-les établir par la personne chargée de la paie. Le pointage lui fournit les faits. Pour démarrer sur tableur, téléchargez notre <a href="modeles/modele-feuille-pointage-ouvriers-excel.html">modèle Excel de feuille de pointage ouvriers</a> et testez le passage du brut au net avec le <a href="outils/simulateur-salaire-net-brut-maroc.html">simulateur de salaire net / brut Maroc</a>.</p>`,
      },
      {
        id: 'public', h2: 'Les points propres aux travaux publics', toc: 'Marchés publics',
        body: `<p>Dans un marché public, le CCAG-Travaux rappelle que l’entrepreneur et ses sous-traitants restent soumis aux lois sur le recrutement et le paiement des ouvriers, les droits sociaux, l’hygiène, la sécurité et la couverture des accidents du travail. Tout accident survenu sur le chantier est signalé par écrit au maître d’ouvrage et consigné dans le cahier du chantier.</p>
<p>Le décret des marchés publics impose en outre, pour les travaux et les services hors études, une clause de recours à la main-d’œuvre locale. Le CPS en fixe le taux, dans la limite de 20 % de l’effectif requis. Si votre marché le prévoit, ajoutez à la fiche de quoi justifier cette origine : commune, préfecture ou province, ou région selon la définition du texte.</p>`,
      },
      {
        id: 'donnees', h2: 'Photos et données personnelles', toc: 'Données',
        body: `<p>Un nom, une photo ou un numéro de carte d’identité sont des données à caractère personnel au sens de la loi 09-08, qui compte l’image parmi elles. Informez les ouvriers de l’usage prévu, ne collectez que le nécessaire, limitez l’accès, fixez une durée de conservation et accomplissez les formalités auprès de la CNDP. L’usage du numéro de carte d’identité figure parmi les cas soumis à autorisation selon la CNDP. Évitez les photos de feuilles qui circulent dans des groupes de messagerie.</p>`,
      },
      {
        id: 'erreurs', h2: 'Les erreurs courantes', toc: 'Erreurs',
        body: `<ul><li>pré-cocher « présent » pour toute l’équipe ;</li><li>mélanger sous-traitants et salariés sans le signaler ;</li><li>corriger au stylo sans nom ni date ;</li><li>perdre les feuilles entre le chantier et le bureau ;</li><li>compter les journées sans les rattacher à un lot, ce qui empêche de connaître le coût réel.</li></ul>`,
      },
      {
        id: 'mosaid', h2: 'L’appel sur téléphone avec Mosaid', toc: 'Mosaid',
        body: `<p>Dans Mosaid, formules Pro et Marchés, le chef fait l’appel sur son téléphone avec la photo de chaque ouvrier, signe avec son code PIN et le bureau valide ; l’outil compte les journées. Il ne fait pas de reconnaissance faciale et le pointage lui-même ne calcule pas la paie : la paie est un module à part, inclus dans les formules Pro et Marchés. Une connexion internet est nécessaire. Voir le <a href="logiciel-btp-suivi-chantier.html">suivi de chantier</a>.</p>`,
      },
    ],
    faq: [
      ['Une feuille de présence chantier signée par l’ouvrier est-elle nécessaire ?', 'La pratique dépend de votre organisation et de vos obligations sociales : demandez conseil. Une signature régulière réduit les désaccords, à condition d’être recueillie le jour même.'],
      ['Combien de temps garder les feuilles ?', 'La durée dépend de leur usage, paie, justificatif de coût ou litige. Fixez-la avec votre comptable et votre conseil, puis appliquez-la, car la loi 09-08 limite la conservation au nécessaire.'],
    ],
    related: ['situation-travaux-suivi-chantier', 'ia-pme-donnees-personnelles', 'cout-de-revient-atelier'],
    sources: [CCAGT, DECRET, LOI0908, CNDP],
  },
  {
    slug: 'situation-travaux-suivi-chantier',
    title: 'Situation de travaux : suivre l’avancement et facturer',
    description: 'La situation de travaux : définition, mesure de l’avancement, exemple chiffré, validation par le client, facture et suivi de chantier.',
    h1: 'La situation de travaux : suivre l’avancement et facturer',
    lead: 'Attendre la fin du chantier pour facturer revient à le financer seul. La situation périodique fait avancer la trésorerie au rythme des travaux, à condition d’être mesurée et acceptée.',
    crumb: 'Situation de travaux',
    card: ['Situation de travaux', 'Mesurer l’avancement, calculer la période, faire valider et facturer.'],
    keywords: [
      { k: 'situation de travaux définition', intent: 'informationnel' },
      { k: 'situation de travaux exemple', intent: 'informationnel' },
      { k: 'situation de travaux modèle', intent: 'transactionnel' },
      { k: 'situation de travaux facture', intent: 'informationnel' },
      { k: 'facture avancement de chantier', intent: 'informationnel' },
      { k: 'rapport d’avancement de chantier', intent: 'informationnel' },
      { k: 'tableau d’avancement de chantier', intent: 'informationnel' },
    ],
    sections: [
      {
        id: 'definition', h2: 'Situation de travaux : définition', toc: 'Définition',
        body: `<p>C’est un état périodique qui chiffre les travaux réalisés à une date, déduit ce qui a déjà été réclamé et en tire le montant de la période. En chantier privé, sa fréquence, sa forme, son délai de validation, l’avance et la retenue éventuelle sont ceux du contrat : écrivez-les avant de commencer.</p>
<p>En marché public, le vocabulaire et la procédure sont encadrés : l’entrepreneur établit des attachements, et le décompte provisoire est dressé par l’agent chargé du suivi. Voir <a href="articles/attachements-decomptes-travaux.html">attachements et décomptes</a>.</p>`,
      },
      {
        id: 'mesurer', h2: 'Mesurer sans se raconter d’histoires', toc: 'Mesurer',
        body: `<ul><li><strong>Quantités exécutées</strong> pour ce qui se métre : surfaces, volumes, longueurs, unités.</li><li><strong>Jalons</strong> pour les prestations forfaitaires : une part acquise quand une étape vérifiable est terminée.</li><li><strong>Pourcentage par lot</strong>, en dernier recours, avec une règle convenue.</li></ul>
<p>Les heures dépensées ne mesurent pas l’avancement : un lot peut avoir consommé 70 % de son budget et n’être réalisé qu’à moitié. Les matériaux livrés mais non posés se distinguent, et ne se facturent que si le contrat le permet.</p>`,
      },
      {
        id: 'exemple', h2: 'Situation de travaux : exemple', toc: 'Exemple',
        body: `<p>Données inventées, situation n° 2, montants hors taxes.</p>
<table><thead><tr><th>Lot</th><th>Marché</th><th>Avancement</th><th>Cumul</th><th>Déjà facturé</th><th>Période</th></tr></thead><tbody><tr><td>Gros œuvre</td><td>400 000</td><td>70 %</td><td>280 000</td><td>160 000</td><td>120 000</td></tr><tr><td>Menuiserie</td><td>150 000</td><td>20 %</td><td>30 000</td><td>0</td><td>30 000</td></tr><tr><td>Peinture</td><td>50 000</td><td>0 %</td><td>0</td><td>0</td><td>0</td></tr><tr><td>Total</td><td>600 000</td><td>51,7 %</td><td>310 000</td><td>160 000</td><td>150 000</td></tr></tbody></table>
<p>Avec une TVA supposée à 20 %, la période vaut 180 000 DH toutes taxes comprises. Si le contrat prévoit une retenue de 5 % sur ce montant, soit 9 000 DH, le règlement attendu est de 171 000 DH. Le traitement de la retenue et de la taxe sur la facture se confirme avec votre comptable.</p>
<h3>Situation de travaux : modèle à adapter</h3>
<p>Reprenez les colonnes de ce tableau et ajoutez le numéro, la période, les références du contrat, les travaux supplémentaires sur des lignes séparées et les signatures.</p>`,
      },
      {
        id: 'valider', h2: 'Faire valider, puis facturer', toc: 'Facturer',
        body: `<ol><li>Mesurez avec le représentant du client si possible.</li><li>Joignez métrés, photos datées et bons de livraison utiles.</li><li>Envoyez avec une preuve de date et relancez à l’échéance prévue.</li><li>Traitez séparément les points contestés pour ne pas bloquer le reste, si le contrat l’autorise.</li><li>Émettez la facture et suivez son règlement.</li></ol>
<p>De la situation de travaux à la facture, ne laissez pas filer le mois : pour l’application des délais de paiement, la circulaire sur la loi 69-21 indique que la facture doit être émise au plus tard le dernier jour du mois d’exécution des travaux, et qu’à défaut le délai court de la fin de ce mois. Chaque facture d’avancement de chantier porte les <a href="articles/mentions-facture-maroc.html">mentions habituelles</a> et une référence à la situation.</p>
<p>Faites accepter par écrit les travaux supplémentaires avant de les exécuter : une photo et une conversation prouvent mal un accord, et ne remplacent pas un avenant.</p>`,
      },
      {
        id: 'suivi', h2: 'Le rapport d’avancement de chantier', toc: 'Suivi',
        body: `<p>La facturation regarde le passé ; le pilotage regarde le reste à faire. Un rapport d’avancement de chantier d’une page, chaque semaine, répond à cinq points : prévu, réalisé, causes des écarts, décisions attendues et actions de la semaine suivante.</p>
<p>Dans le tableau d’avancement de chantier, placez côte à côte, par lot, l’avancement physique, le facturé, l’encaissé et les dépenses. <strong>Exemple inventé</strong> : un lot avancé à 70 %, facturé à 40 % et dépensé à 65 % signale surtout un retard de facturation. Un lot avancé à 40 % et dépensé à 65 % appelle une explication sur le chantier.</p>`,
      },
      {
        id: 'mosaid', h2: 'Relier le terrain au bureau', toc: 'Mosaid',
        body: `<p>Mosaid, à partir de la formule Pro, tient les chantiers, leurs lots, les demandes de matériaux et le stock de chantier. La formule Marchés ajoute les contrats, avec attachements, ordres de service, avenants et réceptions. Les factures et leurs règlements se suivent dans les ventes. Voir le <a href="logiciel-btp-suivi-chantier.html">logiciel de suivi de chantier</a>.</p>`,
      },
    ],
    faq: [
      ['Que faire si le client ne répond pas à la situation ?', 'Appliquez la clause de validation du contrat. S’il n’y en a pas, relancez par écrit avec les pièces et une date, puis demandez conseil avant de suspendre les travaux : une suspension mal fondée peut se retourner contre vous.'],
      ['Faut-il raisonner en cumul ou par période ?', 'En cumul, puis soustraire ce qui a déjà été facturé. Les erreurs des mois précédents se corrigent ainsi d’elles-mêmes dans la situation suivante, de façon visible.'],
    ],
    related: ['attachements-decomptes-travaux', 'pointage-ouvriers-chantier', 'delais-paiement-relance-impayes'],
    sources: [CCAGT, CIRC],
  },
  {
    slug: 'cout-de-revient-atelier',
    title: 'Calculer le coût de revient dans un atelier : exemple',
    description: 'Coût de revient en atelier : matières, pertes, heures, machines, charges indirectes et rebuts, avec un exemple complet et le prix de vente.',
    h1: 'Calculer le coût de revient dans un atelier, avec un exemple',
    lead: 'Un atelier peut être plein de commandes et perdre de l’argent sur la moitié d’entre elles. Le remède : compter chaque coût une fois, puis comparer le devis au réel.',
    crumb: 'Coût de revient',
    card: ['Coût de revient en atelier', 'La méthode, un exemple chiffré sur un lot de tables et le passage au prix de vente.'],
    keywords: [
      { k: 'calcul coût de revient d’un produit', intent: 'informationnel' },
      { k: 'calcul cout de revient unitaire', intent: 'informationnel' },
      { k: 'calcul coût de revient complet', intent: 'informationnel' },
      { k: 'calcul prix de revient menuiserie', intent: 'informationnel' },
      { k: 'coût de revient de fabrication', intent: 'informationnel' },
      { k: 'coût horaire d’atelier', intent: 'informationnel' },
      { k: 'taux de marge et taux de marque', intent: 'informationnel' },
    ],
    sections: [
      {
        id: 'composants', h2: 'Les quatre blocs à réunir', toc: 'Composants',
        body: `<ul><li><strong>Matières</strong> : quantités réellement consommées, chutes comprises, au prix d’achat rendu atelier.</li><li><strong>Main-d’œuvre directe</strong> : heures passées sur l’ouvrage, au coût horaire chargé et non au seul salaire net.</li><li><strong>Machines et sous-traitance</strong> : heures machine, consommables, opérations confiées à l’extérieur.</li><li><strong>Charges indirectes</strong> : loyer, énergie générale, encadrement, entretien, amortissements, assurances.</li></ul>
<p>La taxe sur la valeur ajoutée déductible ne se compte pas comme un coût. Raisonnez hors taxes et vérifiez les cas non déductibles avec votre comptable.</p>`,
      },
      {
        id: 'horaire', h2: 'Fixer un coût horaire d’atelier', toc: 'Coût horaire',
        body: `<p>Pour répartir les charges indirectes, une clé simple suffit au départ : les heures productives. Divisez les charges indirectes d’une période par les heures réellement affectées à des ouvrages, et non par les heures de présence.</p>
<p><strong>Exemple inventé</strong> : 24 000 DH de charges indirectes par mois et 800 heures productives donnent 30 DH par heure. Si l’atelier ne produit que 600 heures, le taux monte à 40 DH : les heures d’attente, de recherche et de reprise ont un prix.</p>`,
      },
      {
        id: 'exemple', h2: 'Exemple : un lot de dix tables', toc: 'Exemple',
        body: `<p>Voici le calcul du coût de revient d’un produit fabriqué en petite série, avec des montants fictifs hors taxes.</p>
<table><thead><tr><th>Poste</th><th>Calcul</th><th>Montant (DH)</th></tr></thead><tbody><tr><td>Bois</td><td>10 × 420</td><td>4 200</td></tr><tr><td>Pertes sur le bois</td><td>8 % de 4 200</td><td>336</td></tr><tr><td>Quincaillerie</td><td>10 × 60</td><td>600</td></tr><tr><td>Finition</td><td>pour le lot</td><td>450</td></tr><tr><td>Main-d’œuvre</td><td>38 h × 45</td><td>1 710</td></tr><tr><td>Machines</td><td>12 h × 40</td><td>480</td></tr><tr><td>Charges indirectes</td><td>38 h × 30</td><td>1 140</td></tr><tr><td><strong>Coût du lot</strong></td><td></td><td><strong>8 916</strong></td></tr></tbody></table>
<p>Le coût de revient de fabrication est de 891,60 DH par table si les dix sont bonnes. Si une table est rebutée sans valeur de récupération, les neuf restantes portent le total : environ 990,67 DH chacune, soit près de 100 DH de plus.</p>`,
      },
      {
        id: 'complet', h2: 'Du coût de fabrication au coût complet', toc: 'Coût complet',
        body: `<p>Le calcul du coût de revient complet ajoute ce qu’il faut pour livrer et vendre : emballage, transport, pose, commissions, part de l’administration non encore répartie. Ici, 40 DH de livraison par table portent le coût à 931,60 DH. Veillez à ne pas compter deux fois une charge déjà incluse dans le taux horaire.</p>
<p>Pour un calcul du coût de revient unitaire fiable sur des séries différentes, isolez les temps de réglage : une heure de préparation répartie sur deux pièces pèse bien plus que sur cinquante.</p>`,
      },
      {
        id: 'prix', h2: 'Passer au prix de vente', toc: 'Prix',
        body: `<p>Distinguez le taux de marge et le taux de marque. Appliquer 25 % au coût de 931,60 DH donne 1 164,50 DH, mais la marge ne représente alors que 20 % du prix de vente. Pour qu’elle en représente 25 %, divisez le coût par 0,75 : environ 1 242,13 DH.</p>
<p>Confrontez ensuite ce prix au marché. S’il est trop haut, agissez sur une cause identifiée, pertes, temps, achats ou conception, plutôt que de rogner la marge en silence.</p>`,
      },
      {
        id: 'reel', h2: 'Comparer le devis au réel', toc: 'Devis et réel',
        body: `<table><thead><tr><th>Élément</th><th>Prévu</th><th>Réel (inventé)</th><th>Question</th></tr></thead><tbody><tr><td>Bois avec pertes</td><td>4 536</td><td>5 050</td><td>Débit, qualité ou prix ?</td></tr><tr><td>Heures</td><td>38</td><td>46</td><td>Quelle étape a dérapé ?</td></tr></tbody></table>
<p>Relevez les matières sorties par ordre de fabrication et les temps le jour même. Un calcul du prix de revient en menuiserie, en métal ou en aluminium vaut ce que valent ces relevés. Revoyez le taux horaire chaque trimestre.</p>`,
      },
      {
        id: 'mosaid', h2: 'La fabrication dans Mosaid', toc: 'Mosaid',
        body: `<p>La formule Pro de Mosaid suit la fabrication : étapes, matières et coût de revient, avec un poste d’atelier à gros boutons et photos. Une étape se démarre puis se termine ; les pièces ne sont pas comptées étape par étape. Comparez le résultat à votre propre méthode, notamment pour les charges indirectes. Voir <a href="logiciel-gestion-production-atelier.html">la gestion de production</a>.</p>`,
      },
    ],
    faq: [
      ['Faut-il inclure le salaire du patron ?', 'Oui, s’il travaille à l’atelier ou à la gestion : son temps a un coût. Placez-le dans les heures directes pour la part passée sur les ouvrages et dans les charges indirectes pour le reste.'],
      ['Comment traiter les chutes réutilisables ?', 'Choisissez une règle et gardez-la : les chutes importantes et réellement réemployées reviennent en stock à une valeur prudente ; les petites restent à la charge de l’ouvrage qui les a produites.'],
    ],
    related: ['inventaire-stock-minimum', 'choisir-erp-pme', 'pointage-ouvriers-chantier'],
    sources: [],
  },
  {
    slug: 'ia-pme-donnees-personnelles',
    title: 'IA dans une PME : usages utiles et loi 09-08',
    description: 'IA en PME au Maroc : usages raisonnables, protection des données personnelles, formalités CNDP, transferts à l’étranger et règles internes.',
    h1: 'IA dans une PME : usages utiles et protection des données (loi 09-08)',
    lead: 'Un assistant en ligne fait gagner du temps sur un courrier ou un résumé. Il peut aussi emporter hors de l’entreprise des noms, des salaires ou des pièces d’identité. Les deux se gèrent ensemble.',
    crumb: 'IA et données',
    card: ['IA et données personnelles', 'Les usages à essayer, les règles de la loi 09-08 et une charte interne d’une page.'],
    keywords: [
      { k: 'IA PME maroc', intent: 'informationnel' },
      { k: 'automatisation IA pour PME', intent: 'commercial' },
      { k: 'loi 09-08 maroc', intent: 'informationnel' },
      { k: 'CNDP maroc loi 09 08', intent: 'informationnel' },
      { k: 'protection données personnelles maroc', intent: 'informationnel' },
      { k: 'intelligence artificielle comptabilité', intent: 'informationnel' },
    ],
    sections: [
      {
        id: 'usages', h2: 'Commencer par des usages vérifiables', toc: 'Usages',
        body: `<p>Un bon premier cas d’IA en PME au Maroc remplit trois conditions : la tâche revient souvent, une personne sait juger le résultat et une erreur se rattrape.</p>
<table><thead><tr><th>Usage</th><th>Contrôle humain</th><th>Données à risque</th></tr></thead><tbody><tr><td>Brouillon de courrier ou traduction</td><td>Relecture complète</td><td>Noms, montants</td></tr><tr><td>Résumé d’un document long</td><td>Retour au texte pour chaque point décisif</td><td>Clauses confidentielles</td></tr><tr><td>Lecture de factures</td><td>Vérification des montants et identifiants</td><td>Coordonnées bancaires</td></tr><tr><td>Classement de demandes clients</td><td>Contrôle par sondage</td><td>Contenu des messages</td></tr></tbody></table>
<p>L’intelligence artificielle en comptabilité peut proposer une saisie ou un classement ; elle ne porte ni la responsabilité des déclarations ni le jugement du comptable. Avant une automatisation IA pour PME, mesurez : sur trente documents, comptez le temps gagné et les erreurs, y compris celles qui paraissent plausibles.</p>`,
      },
      {
        id: 'loi', h2: 'Ce que couvre la loi 09-08 au Maroc', toc: 'La loi',
        body: `<p>Pour la protection des données personnelles au Maroc, ce texte vise toute information concernant une personne identifiée ou identifiable, son et image compris. Collecter, consulter, transmettre ou effacer sont des traitements. Envoyer la liste de vos salariés à un service d’IA en est un.</p>
<ul><li><strong>Finalité et mesure</strong> : des données collectées pour un but précis et légitime, pertinentes, non excessives, exactes, conservées pas plus que nécessaire.</li><li><strong>Consentement</strong> : il est la règle, avec des exceptions, notamment l’obligation légale, l’exécution d’un contrat ou un intérêt légitime sous conditions.</li><li><strong>Information et droits</strong> : les personnes sont informées et disposent de droits d’accès, de rectification et d’opposition.</li><li><strong>Décisions automatisées</strong> : une décision produisant des effets juridiques ne peut reposer sur le seul profilage automatique, sous réserve des cas prévus par le texte. Gardez un décideur humain pour une embauche ou un refus de crédit.</li></ul>`,
      },
      {
        id: 'formalites', h2: 'Les formalités auprès de la CNDP', toc: 'CNDP',
        body: `<p>Auprès de la CNDP au Maroc, la loi 09-08 fait de la déclaration préalable des traitements la règle de départ, hors exclusions et dispenses. Certains relèvent d’une autorisation, entre autres les données sensibles, comme la santé ou l’appartenance syndicale, les données contenant le numéro de carte d’identité, les infractions et certains changements de finalité.</p>
<p>La CNDP indique délivrer le récépissé de déclaration sous 24 heures, avec huit jours pour imposer au besoin le régime d’autorisation, et se prononcer sur une autorisation en deux mois, prorogeables une fois, à partir d’un dossier complet. Le défaut de déclaration ou d’autorisation exigée est passible d’une amende de 10 000 à 100 000 DH.</p>`,
      },
      {
        id: 'prestataire', h2: 'Prestataire et transfert à l’étranger', toc: 'Transferts',
        body: `<p>Un fournisseur qui traite des données pour vous est un sous-traitant. La loi demande de choisir un prestataire offrant des garanties de sécurité suffisantes, d’y veiller et de le lier par un contrat qui prévoit notamment qu’il agit sur votre seule instruction.</p>
<p>Beaucoup de services d’IA traitent les données hors du Maroc. Un transfert n’est admis que vers un État assurant une protection suffisante, ou dans les dérogations prévues : consentement exprès, nécessité liée à un contrat, accord international ou autorisation de la CNDP, parmi d’autres. Un transfert illicite est puni pénalement. Vérifiez avant de téléverser, pas après.</p>
<p>Posez par écrit ces questions : où sont les serveurs ? combien de temps les fichiers restent-ils ? servent-ils à entraîner un modèle ? qui peut les lire ? comment les supprimer ?</p>`,
      },
      {
        id: 'charte', h2: 'Une charte interne d’une page', toc: 'Charte',
        body: `<ol><li>Liste des outils autorisés et de leur responsable.</li><li>Interdiction d’y copier pièces d’identité, données de santé, paie, mots de passe ou coordonnées bancaires sans validation.</li><li>Anonymisation des noms quand l’identité n’apporte rien.</li><li>Comptes professionnels, jamais personnels.</li><li>Relecture obligatoire avant envoi, paiement ou écriture.</li><li>Signalement immédiat d’un envoi par erreur.</li></ol>
<p><strong>Exemple inventé</strong> : pour résumer une réclamation, on remplace le nom par « Client A » et on retire le téléphone avant de la soumettre. Le résumé reste aussi utile.</p>`,
      },
      {
        id: 'mosaid', h2: 'Où en est Mosaid sur l’IA', toc: 'Mosaid',
        body: `<p>La lecture automatique des factures par l’IA n’est pas activée aujourd’hui : la facture fournisseur se saisit à la main, avec sa photo ou son PDF joint, et la boîte de réception conserve les pièces envoyées. Un avis de l’IA sur un dossier d’appel d’offres existe en pilote, activé à la demande, dans la formule Marchés. L’assistant Mosaid IA, une fois activé dans Paramètres, répond aux questions du propriétaire et des administrateurs sur les chiffres de l’entreprise, à partir des données qu’ils ont le droit de voir ; ce qu’il prépare reste une proposition qu’une personne accepte, et la paie reste hors de sa portée. Les connecteurs Claude et ChatGPT sont prêts de notre côté : ils suivent les droits de la personne connectée et ne peuvent rien valider ni payer d’eux-mêmes ; l’option « Connecteurs IA autorisés » est désactivée par défaut et son activation par le propriétaire est en cours d’ouverture dans l’application. Avant d’activer un pilote, demandez où les documents sont traités. Voir <a href="ia-pour-les-entreprises.html">l’IA pour les entreprises</a>.</p>`,
      },
    ],
    faq: [
      ['Une petite entreprise est-elle concernée par la loi 09-08 ?', 'La loi vise les traitements automatisés et les fichiers manuels des personnes physiques ou morales établies au Maroc, sans exception générale liée à la taille. Les activités purement personnelles ou domestiques sont exclues.'],
      ['Peut-on utiliser un outil d’IA public avec des données anonymisées ?', 'Des données qui ne permettent plus d’identifier une personne, même indirectement, posent moins de risques au regard de la loi. Retirer le nom ne suffit pas toujours, et le secret des affaires reste à protéger.'],
    ],
    related: ['choisir-erp-pme', 'pointage-ouvriers-chantier', 'facturation-electronique-maroc'],
    sources: [LOI0908, CNDP],
  },
];
