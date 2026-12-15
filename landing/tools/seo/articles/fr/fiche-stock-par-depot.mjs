export default [
  {
    slug: 'fiche-stock-par-depot',
    title: 'Gestion de stock multi-magasins et fiche par dépôt',
    description: 'Créez une fiche de stock par dépôt, suivez les transferts et repérez les quantités disponibles ou en transit. Exemple pour deux dépôts marocains.',
    h1: 'Gestion de stock multi-magasins avec une fiche par dépôt',
    lead: 'Une même référence peut être disponible au dépôt central, réservée en magasin et attendue au chantier. Une fiche de stock par dépôt permet de localiser les unités et de vérifier qui les a remises ou reçues.',
    crumb: 'Stock par dépôt',
    card: ['Stock par dépôt', 'Suivre une référence entre plusieurs dépôts, de la sortie à la réception.'],
    keywords: [
      { k: 'gestion de stock multi magasin', intent: 'commercial' },
      { k: 'fiche de stock par dépôt', intent: 'informationnel' },
      { k: 'transfert entre dépôts', intent: 'informationnel' },
      { k: 'stock en transit', intent: 'informationnel' },
      { k: 'quantité disponible par dépôt', intent: 'informationnel' },
    ],
    sections: [
      {
        id: 'fiche', h2: '1. Ouvrir une fiche pour le couple article et dépôt', toc: 'Fiche par dépôt',
        body: `<p>Gardez un code unique pour l’article dans toute l’entreprise et un code stable pour chaque dépôt. Nommez aussi les zones de réception et les emplacements de réserve si plusieurs personnes rangent les mêmes marchandises. Ainsi, un carton transféré du dépôt central au magasin garde la même référence. Seuls son emplacement et la quantité associée changent dans votre suivi.</p>
<p>Indiquez l’unité de stock à côté du code. Si la réception se fait en cartons et la vente à la pièce, écrivez la conversion et choisissez l’unité utilisée sur la fiche. Ajoutez une ligne datée pour chaque mouvement avec le type, la pièce de référence, la quantité entrante ou sortante et le solde après opération. Quand un article est suivi par lot, notez aussi le lot déplacé.</p>
<p>Pour le démarrage, reprenez les quantités constatées par dépôt à une heure fixée, puis ajoutez les mouvements intervenus depuis. Archivez le fichier de départ avec la date de bascule et l’identité des personnes qui ont validé les soldes.</p>`,
      },
      {
        id: 'disponible', h2: '2. Lire la quantité disponible par dépôt', toc: 'Disponibilité',
        body: `<p>Relevez la quantité présente et les réservations déjà faites pour des commandes. Pour savoir ce que vous pouvez promettre aujourd’hui, retranchez les unités réservées et celles mises de côté pour contrôle. Recensez aussi les quantités attendues, avec leur date prévue et leur provenance. Ce dernier renseignement vous aide à préparer une promesse future et à signaler au vendeur qu’un enlèvement immédiat serait prématuré.</p>
<p>Convenez d’une règle simple pour les réservations. Associez chacune à la commande, au dépôt de préparation et à la quantité. Quand la commande est annulée ou change de dépôt, retirez ou déplacez la réservation. Vérifiez chaque semaine les réservations anciennes pour comprendre pourquoi de la marchandise encore en rayon reste indisponible à la vente.</p>`,
      },
      {
        id: 'transfert', h2: '3. Enregistrer un transfert entre dépôts', toc: 'Transferts',
        body: `<ol>
<li>Créez une référence unique de transfert et indiquez le dépôt de départ, la destination, les articles, les quantités et la date attendue.</li>
<li>Au départ, confirmez ce qui a été chargé. Identifiez les unités en transit dans votre suivi pour qu’elles restent traçables pendant le trajet.</li>
<li>À l’arrivée, faites compter par le destinataire les unités réellement reçues. Il confirme la quantité, l’emplacement de rangement et les éventuelles réserves.</li>
<li>Si la quantité reçue diffère, gardez un reliquat visible, recherchez la pièce de départ et documentez la décision avant de clore le transfert.</li>
</ol>
<p>Utilisez la référence du transfert des deux côtés. Si deux collègues saisissent des mouvements indépendamment, la référence les aide à repérer une réception déjà enregistrée et à éviter une deuxième entrée. Faites aussi circuler le nom du contact à prévenir en cas de retard.</p>`,
      },
      {
        id: 'exemple', h2: '4. Suivre le stock en transit sur un exemple', toc: 'Exemple en DH',
        body: `<p>Prenons une référence valorisée, pour l’exemple, à <strong>50 DH par unité</strong>. Le dépôt de Casablanca en a 80 et celui de Settat en a 24. Casablanca expédie 20 unités pour un montant suivi de 1 000 DH. Après le départ, Casablanca en a 60, Settat en a 24 et 20 sont en transit. Le total suivi reste de 104 unités, soit 5 200 DH à cette base de valeur.</p>
<p>Settat en compte 18 le jour de la réception. Il passe à 42 unités présentes. Les 2 autres restent à expliquer, pour 100 DH de valeur suivie, jusqu’au pointage du second colis. Si Settat a déjà réservé 8 unités pour un client, il peut en promettre 34 immédiatement. À l’arrivée du second colis, le dépôt confirme les 2 dernières unités et clôt le transfert. La quantité de Settat monte à 44.</p>
<p>Dans cet exemple, le déplacement change la localisation des marchandises. Si les 2 unités n’arrivaient jamais, il faudrait documenter le résultat de la recherche et décider avec le responsable comment constater l’écart.</p>`,
      },
      {
        id: 'controle', h2: '5. Contrôler les écarts par dépôt', toc: 'Contrôle',
        body: `<p>Commencez par les transferts ouverts. Comparez dates, unités, quantités et dépôts sur les deux pièces avant de corriger une fiche. Un écart peut venir d’un carton compté en pièces, d’une réception saisie le lendemain ou d’un colis rangé dans la zone d’arrivée. Notez la cause et le numéro du document auquel vous rattachez la correction. Le modèle reste utile même lorsque plusieurs dépôts se partagent le comptage.</p>
<p>Contrôlez aussi les annulations qui surviennent après le chargement. Identifiez si le colis revient au dépôt de départ ou continue jusqu’à la destination. Faites confirmer son arrivée par le responsable du lieu qui le reçoit, puis relancez la préparation de la commande à partir du stock effectivement disponible.</p>
<p>Pour faire le point chaque semaine, relevez les transferts en attente de réception, les réservations arrivées à échéance et les articles dont le stock disponible est négatif. Attribuez chaque écart à une personne et demandez-lui de renseigner la décision prise. Lorsque vous devez contrôler aussi les quantités physiques, retrouvez la <a href="articles/inventaire-stock-minimum.html">méthode de comptage et de suivi du stock minimum</a>.</p>
<p>Avec Mosaid, vous pouvez consulter les quantités par article et par dépôt et retrouver les mouvements. Voyez la <a href="logiciel-gestion-stock-achats.html">page achats et stock</a> ou <a href="inscription/">créez votre compte</a> pour suivre un article de son départ à sa réception.</p>`,
      },
    ],
    faq: [
      ['Quand faut-il rendre disponible le stock reçu ?', 'Une fois les unités comptées et leur rangement confirmé, retirez les quantités déjà réservées ou bloquées pour obtenir le disponible du dépôt.'],
      ['Comment démarrer avec un seul dépôt et des chantiers ?', 'Identifiez les lieux où des quantités restent entre deux opérations et définissez qui confirme les sorties et les arrivées. Créez une fiche par lieu que vous souhaitez gérer séparément.'],
    ],
    related: ['inventaire-stock-minimum', 'passer-excel-erp', 'situation-travaux-suivi-chantier'],
    sources: ['OFPPT, formation Gestion des stocks et des approvisionnements, analyse et valorisation des mouvements de stock — https://www.ofppt.ma/fr/formations-inter-entreprises/gestion-des-stocks-et-des-approvisionnements'],
  },
];
