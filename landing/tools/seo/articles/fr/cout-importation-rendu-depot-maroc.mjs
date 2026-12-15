export default [
  {
    slug: 'cout-importation-rendu-depot-maroc',
    title: 'Calculer le coût d’une importation rendue au dépôt',
    description: 'Pour une importation au Maroc, estimez les frais de dédouanement et le coût rendu au dépôt par référence. Exemple de répartition et de calcul en dirhams.',
    h1: 'Calcul des frais de dédouanement au Maroc et du coût rendu au dépôt',
    lead: 'Le prix du fournisseur donne le premier chiffre de votre importation. Pour décider à quel prix revendre, estimez aussi le transport, les frais du dossier et la livraison jusqu’à votre dépôt. Puis rapprochez cette estimation des montants documentés à l’arrivée.',
    crumb: 'Coût rendu d’une importation',
    card: ['Coût d’une importation rendue au dépôt', 'Réunir les frais du dossier et les répartir entre les articles reçus.'],
    keywords: [
      { k: 'calcul frais de dédouanement Maroc', intent: 'informationnel' },
      { k: 'coût rendu au dépôt', intent: 'informationnel' },
      { k: 'valeur en douane à l’importation', intent: 'informationnel' },
      { k: 'répartition des frais d’importation', intent: 'informationnel' },
      { k: 'logiciel de suivi des achats et du stock', intent: 'commercial' },
    ],
    sections: [
      {
        id: 'perimetre', h2: '1. Identifier ce que couvre le devis fournisseur', toc: 'Définir le coût',
        body: `<p>Partez du devis ou de la facture pro forma. Relevez la quantité, la devise, le prix net et le lieu de remise convenu. Demandez le détail des postes couverts par l’offre, à commencer par le transport, l’assurance, la manutention au départ et la livraison à l’arrivée. Si vous négociez deux offres, comparez-les jusqu’au même entrepôt et avec les mêmes quantités. Une offre s’arrêtant au port de départ et une offre incluant le fret couvrent des étapes différentes.</p>
<p>Ajoutez les devis des prestataires qui doivent encore intervenir, par exemple le transporteur intérieur et le transitaire. Indiquez la date de chaque offre et la quantité couverte. Si les montants sont dans plusieurs devises, conservez la devise et le taux de conversion retenu pour votre estimation en DH. À la réception des pièces définitives, rapprochez les montants convertis de votre estimation et expliquez les différences de change dans votre suivi.</p>
<p>Associez à votre estimation la référence de commande, la destination et les références fournisseur de chaque article. Vous pourrez ensuite rattacher les montants facturés à la bonne expédition si le fournisseur a préparé deux départs pour la même commande.</p>`,
      },
      {
        id: 'douane', h2: '2. Vérifier la valeur en douane à l’importation et les frais', toc: 'Dédouanement',
        body: `<p>Rassemblez la description du produit, sa composition, son origine, la valeur et les frais de transport. Le portail ADiL de l’Administration des douanes permet de consulter la nomenclature et les dispositions tarifaires par produit. Vérifiez avec la personne qui prépare la déclaration le classement, l’origine documentée et le régime qui s’applique à votre expédition. Gardez la date de la consultation et la pièce qui explique l’estimation.</p>
<p>Les articles 20 et 20 ter du Code des douanes encadrent la valeur en douane fondée sur le prix de transaction, sous conditions et avec les ajustements prévus par le texte. Présentez les montants du fournisseur, du transport et de l’assurance séparément dans votre dossier. Vous pourrez contrôler ce qui entre dans la valeur déclarée et ce qui relève des coûts intérieurs que vous suivez pour votre prix de revient. En cas d’incertitude, demandez à votre transitaire d’expliquer la base et le montant prévisionnel des droits avant de valider la commande.</p>
<p>Identifiez à part la TVA à l’importation et les montants que vous prévoyez de décaisser. Vérifiez avec votre comptable leur traitement dans le calcul du coût et dans le plan de trésorerie. Le prix de revente et le montant à provisionner au moment du dédouanement répondent chacun à un besoin de décision.</p>`,
      },
      {
        id: 'repartition', h2: '3. Choisir une base pour la répartition des frais d’importation', toc: 'Répartir les frais',
        body: `<p>Rattachez directement les montants identifiables à une référence, à partir du détail du fournisseur ou du transitaire. Pour un frais commun, choisissez une base que le responsable des achats pourra vérifier. Un fret facturé au poids peut être réparti à partir des poids. Une dépense qui dépend de la valeur assurée peut être répartie selon cette valeur. Documentez chaque choix au moment de préparer le tableau.</p>
<p>Vérifiez que le total réparti égale le montant de la pièce et que chaque article est exprimé dans l’unité à laquelle vous voulez suivre son coût. Un achat à la caisse et une revente à la pièce demandent une conversion avant le calcul unitaire. Si un produit est reçu sur plusieurs livraisons ayant des frais différents, suivez les frais de chacune. Préservez aussi la trace de votre estimation initiale pour expliquer un écart au moment de la réception.</p>`,
      },
      {
        id: 'calcul', h2: '4. Calculer le coût rendu au dépôt par unité', toc: 'Exemple en DH',
        body: `<p>Supposons un lot de 400 pièces identiques, avec un prix fournisseur de <strong>12 000 DH</strong> après conversion. Pour l’exemple, le fret et l’assurance ajoutent 2 400 DH. Le dossier comporte 960 DH de droits à intégrer, 640 DH de frais de transitaire et 400 DH de transport jusqu’au dépôt. Le total retenu est de <strong>16 400 DH</strong>, soit <strong>41 DH par pièce</strong>. Ces montants sont choisis pour l’exercice. La TVA est suivie à part dans cet exemple.</p>
<p>Si le transport intérieur est finalement facturé 600 DH, le total devient 16 600 DH et le coût unitaire passe à 41,50 DH. Reportez la différence de 200 DH à la pièce qui l’explique. Lorsque la réception est incomplète, rapprochez la quantité réellement livrée du solde attendu avant de réviser la base du prix de revente. Si la perte est définitive, validez avec votre comptable la façon de traiter l’écart.</p>`,
      },
      {
        id: 'rapprochement', h2: '5. Rapprocher l’estimation des pièces à l’arrivée', toc: 'Revue à la réception',
        body: `<p>Rassemblez la facture fournisseur, les justificatifs de dédouanement, les factures de transport et le document de réception au dépôt. Comparez poste par poste les montants, la référence d’expédition et les quantités. Un frais supplémentaire peut s’expliquer par un stockage plus long, une livraison fractionnée ou un ajustement de prix. Notez ce motif à côté du montant pour que la prochaine commande bénéficie du retour d’expérience.</p>
<p>Communiquez le coût confirmé aux personnes qui ajustent les prix et aux équipes qui suivent les paiements. Quand une facture de frais reste en attente, gardez son estimation visible avec un responsable et une date de revue. Vous pourrez actualiser la marge anticipée dès que la pièce définitive arrivera.</p>
<p>Si vous cherchez un logiciel de suivi des achats et du stock, Mosaid permet de retrouver commandes, réceptions et pièces fournisseurs pour préparer ce calcul. Consultez la <a href="logiciel-gestion-stock-achats.html">page Achats et stock</a> ou <a href="inscription/">créez votre compte</a> à partir d’un exemple de réception.</p>`,
      },
    ],
    faq: [
      ['Quelle base utiliser pour répartir un fret commun ?', 'Reprenez le critère sur lequel repose le coût et vérifiez qu’il donne une répartition explicable. Si le fret dépend du poids, les poids par référence constituent une base pratique.'],
      ['Comment estimer les droits avant l’achat ?', 'Relevez le produit, sa composition et son origine. Utilisez le tarif officiel ADiL pour préparer la vérification, puis confirmez le classement et le montant avec le déclarant.'],
    ],
    related: ['suivi-commandes-fournisseurs', 'fiche-stock-par-depot', 'calcul-marge-commerciale'],
    sources: [
      'Administration des douanes et impôts indirects, ADiL, nomenclature et tarif intégré — https://www.douane.gov.ma/adil/pdf/adil.pdf#page=2',
      'Administration des douanes et impôts indirects, Code des douanes et impôts indirects, articles 20 et 20 ter — https://www.finances.gov.ma/Publication/adii/2022/cdii2022-fr.pdf#page=20',
      'Administration des douanes et impôts indirects, circulaire n° 6702/210 relative aux dispositions douanières de la loi de finances pour 2026 — https://www.finances.gov.ma/Publication/adii/2025/circulaire_97273.pdf',
    ],
  },
];
