// 2026 Moroccan regulatory & business pillar guides under /guides/ (French).
// Honest scope rules per docs/seo/README.md; cross-linked to /outils/, /modeles/, and Mosaid modules.
import revisionPages from './revision-page.mjs';

const updated = '2026-12-06';
const extraCss = ['outils.css'];

const GUIDES = [
  {
    file: 'guides/facturation-electronique-maroc-2026-2027.html',
    lang: 'fr',
    updated,
    parent: 'guides/index.html',
    crumb: 'Facturation électronique 2026–2027',
    article: true,
    title: 'Facturation électronique Maroc 2026–2027 : guide DGI | Mosaid',
    description: 'Facturation électronique au Maroc en 2026–2027 : ce qui est obligatoire (article 145 CGI), ce qui attend les textes d’application et comment préparer votre PME.',
    modified: '2026-12-23',
    h1: 'Facturation électronique au Maroc (2026–2027) : ce qui est obligatoire et comment se préparer',
    lead: 'Entre rumeurs de dates limites et vrais articles du Code général des impôts, voici l’état clair de la facturation électronique au Maroc en 2026–2027 pour les TPE et PME.',
    card: ['Facturation électronique 2026–2027', 'Ce qui est obligatoire, ce qui attend le décret et comment préparer votre PME.'],
    related: ['comptabilite-facturation-maroc.html', 'modeles/modele-facture-devis-maroc-excel.html', 'outils/convertisseur-montant-lettres-ice-tva.html'],
    sections: [
      {
        id: 'obligatoire',
        h2: 'Ce qui est déjà obligatoire aujourd’hui (article 145 du CGI)',
        toc: 'Obligations actuelles',
        body: `<p>En 2026, toutes les entreprises soumises à l’IS ou à l’IR (régime RNR/RNS) doivent émettre des factures conformes à l’article 145 du Code général des impôts : numérotation chronologique continue sans trou, ICE à 15 chiffres du vendeur et de l’acheteur B2B, IF, RC, patente, taux de TVA 20 % ou 10 %, mode de règlement et archivage sur 10 ans.</p>
<p>De nombreuses dates de généralisation circulent en ligne autour de la facturation électronique Maroc 2026 obligatoire. En pratique, l’obligation de télétransmission structurée (format UBL / plateforme nationale DGI) dépend des décrets et calendriers officiels publiés au Bulletin officiel. La loi de finances 2027 a réécrit l’article 145-IX (en vigueur le 1er janvier 2027) : les entreprises concernées peuvent utiliser un système de facturation électronique, appliqué progressivement au-delà d’un chiffre d’affaires qu’un texte réglementaire doit encore fixer ; aucune date de démarrage n’est donnée. Ce critère ne vaut pas pour les fournisseurs de l’État et des organismes publics, qui peuvent émettre leurs factures par ce système, selon les textes sur les marchés publics. Le détail et les sources sont dans notre <a href="articles/facturation-electronique-maroc.html">article sur la facturation électronique</a>.</p>`,
      },
      {
        id: 'preparer',
        h2: 'Quatre actions concrètes pour préparer votre PME dès 2026',
        toc: 'Se préparer',
        body: `<ol><li><strong>Nettoyer les fiches clients et fournisseurs :</strong> contrôlez chaque ICE à 15 chiffres avec notre <a href="outils/convertisseur-montant-lettres-ice-tva.html">vérificateur d’ICE</a> et vérifiez l’identité sur ice.gov.ma.</li><li><strong>Quitter Word et Excel :</strong> un tableur ne verrouille ni la <a href="articles/numerotation-factures-maroc.html">numérotation continue des factures</a> ni la liaison entre avoirs et factures d’origine.</li><li><strong>Appliquer les taux de TVA 2026 :</strong> 20 %, 10 % et 0 %.</li><li><strong>Suivre les annonces officielles de la DGI</strong> avec votre expert-comptable.</li></ol>
<p class="doc__note">Transparence Mosaid : Mosaid assure une numérotation continue, imprime vos mentions légales (ICE, IF, RC, patente) et relie devis, BL, factures et avoirs, mais n’est pas connecté à ce jour à une plateforme de facturation électronique de la DGI.</p>`,
      },
    ],
    faq: [
      ['La facturation électronique DGI est-elle déjà obligatoire pour toutes les PME en 2026 ?', 'Non : l’obligation de facturation conforme (article 145 CGI, ICE, numérotation continue) est déjà en vigueur, mais le calendrier de télétransmission électronique structurée dépend des textes réglementaires publiés officiellement par la DGI.'],
      ['Un PDF envoyé par e-mail est-il une facture électronique structurée ?', 'Non. Un simple PDF est une facture dématérialisée ; une facture électronique structurée repose sur un format de données normé (type UBL 2.1) lisible automatiquement.'],
    ],
  },
  {
    file: 'guides/loi-69-21-delais-paiement-simpl-maroc.html',
    lang: 'fr',
    updated,
    parent: 'guides/index.html',
    crumb: 'Loi 69-21 et SIMPL',
    article: true,
    title: 'Loi 69-21 délais de paiement Maroc et déclaration SIMPL | Mosaid',
    modified: '2026-12-24',
    description: 'Guide 2026 de la loi 69-21 au Maroc : seuil de 2 MDH, déclaration trimestrielle SIMPL, calcul des amendes (BAM + 0,85 %/mois) et pièges à éviter.',
    h1: 'Loi 69-21 sur les délais de paiement : déclaration SIMPL (>2 MDH) et amendes',
    lead: 'Toutes les entreprises marocaines dépassant 2 millions de dirhams de chiffre d’affaires HT doivent déposer une déclaration trimestrielle sur SIMPL et acquitter les amendes de retard au Trésor.',
    card: ['Guide loi 69-21 & SIMPL', 'Délais 60/120 jours, déclaration trimestrielle SIMPL et calcul des amendes.'],
    related: ['outils/calculateur-amendes-loi-69-21.html', 'comptabilite-facturation-maroc.html', 'articles/delais-paiement-relance-impayes.html'],
    sections: [
      {
        id: 'perimetre',
        h2: 'Qui est concerné et quels délais respecter ?',
        toc: 'Périmètre et délais',
        body: `<p>La loi 69-21 délais de paiement Maroc impose deux plafonds : <strong>60 jours</strong> par défaut à compter de la date d’émission de la facture, ou <strong>120 jours maximum</strong> si un accord écrit préalable existe entre les parties.</p>
<p>Toute personne physique ou morale dépassant <strong>2 MDH de CA HT annuel</strong> est tenue de souscrire une déclaration trimestrielle sur SIMPL avant la fin du mois suivant chaque trimestre (30 avril, 31 juillet, 31 octobre, 31 janvier), y compris lorsqu’aucune facture n’est en retard.</p>`,
      },
      {
        id: 'amendes',
        h2: 'Calcul des amendes et pièges courants à éviter',
        toc: 'Amendes et pièges',
        body: `<ul><li><strong>Base de calcul :</strong> le montant TTC de chaque facture fournisseur payée ou échue hors délai.</li><li><strong>Taux :</strong> taux directeur de Bank Al-Maghrib pour le 1er mois de retard + 0,85 % par mois ou fraction de mois supplémentaire (tout mois commencé est dû en entier). Estimez votre exposition avec notre <a href="outils/calculateur-amendes-loi-69-21.html">calculateur d’amendes loi 69-21</a>.</li><li><strong>Piège n° 1 :</strong> oublier de déclarer un trimestre « néant » expose à une amende forfaitaire de 5 000 DH à 250 000 DH selon votre chiffre d’affaires.</li><li><strong>Piège n° 2 :</strong> une facture contestée non documentée par écrit reste comptabilisée comme échue.</li></ul>
<p class="doc__note">Mosaid dresse la liste de vos factures fournisseurs dépassant les délais pour votre comptable, mais ne dépose pas la déclaration SIMPL à votre place. Pour vos clients en retard, partez de nos <a href="modeles/modele-lettre-relance-impaye.html">modèles Word de lettre de relance</a>, et pour vos chèques ou LCN rejetés, consultez notre <a href="guides/gestion-lcn-cheques-maroc-incidents-bam.html">guide chèque et LCN</a>.</p>`,
      },
    ],
    faq: [
      ['Faut-il déclarer sur SIMPL même si toutes les factures ont été payées à temps ?', 'Oui. Les entreprises au-dessus de 2 MDH de CA HT doivent déposer la déclaration trimestrielle même à néant pour éviter l’amende forfaitaire de défaut de déclaration.'],
      ['Les factures d’un montant inférieur à 10 000 DH TTC sont-elles concernées ?', 'Les seuils d’exclusion transitoires ont évolué entre 2024 et 2026 : vérifiez le périmètre exact applicable à votre exercice avec votre expert-comptable ou commissaire aux comptes.'],
    ],
  },
  {
    file: 'guides/tva-maroc-2026-retenue-source-timbre.html',
    lang: 'fr',
    updated,
    parent: 'guides/index.html',
    crumb: 'TVA 2026, RAS et timbre',
    article: true,
    title: 'TVA Maroc 2026 (20 % / 10 %), RAS TVA et droit de timbre | Mosaid',
    description: 'Taux de TVA au Maroc en 2026 (fin du 7 % et 14 %), retenue à la source sur la TVA (RAS/TVA) et droit de timbre de 0,25 % sur les règlements en espèces.',
    h1: 'TVA au Maroc en 2026 (20 % et 10 %), retenue à la source et droit de timbre 0,25 %',
    lead: 'Tour d’horizon des règles de TVA applicables aux PME marocaines en 2026 : deux taux principaux (20 % et 10 %), attestation de régularité fiscale pour la retenue à la source et timbre sur espèces.',
    card: ['Guide TVA Maroc 2026', 'Taux 20 % et 10 %, retenue à la source TVA et droit de timbre 0,25 %.'],
    modified: '2026-12-23',
    related: ['outils/calculateur-droit-de-timbre-maroc.html', 'outils/convertisseur-montant-lettres-ice-tva.html', 'articles/retenue-source-prestations-services-maroc.html'],
    sections: [
      {
        id: 'taux-2026',
        h2: 'Les taux de TVA au Maroc en 2026 : convergence vers 20 % et 10 %',
        toc: 'Taux TVA 2026',
        body: `<p>La réforme progressive engagée par la loi de finances 2024 aboutit en 2026 à la généralisation de deux grands taux de TVA Maroc 2026 : le <strong>taux normal de 20 %</strong> et le <strong>taux réduit de 10 %</strong>, les anciens taux intermédiaires de 7 % et 14 % étant supprimés ou reclassés. Pour convertir rapidement un montant, utilisez notre <a href="outils/convertisseur-montant-lettres-ice-tva.html">calculateur TVA Maroc HT ↔ TTC</a>.</p>`,
      },
      {
        id: 'ras-timbre',
        h2: 'Retenue à la source sur la TVA (RAS/TVA) et droit de timbre 0,25 %',
        toc: 'RAS TVA et timbre',
        body: `<p><strong>Retenue à la source TVA 2026 (article 117 du CGI) :</strong> la règle dépend de ce qui est vendu et du client qui paie.</p>
<ul><li><strong>Biens d’équipement et travaux (117-IV) :</strong> un client assujetti à la TVA retient 100 % de la TVA si le fournisseur ne présente pas d’attestation de régularité fiscale valide, et rien s’il la présente. L’État, les collectivités territoriales et les organismes publics tenus d’appliquer la réglementation des marchés publics ne font pas cette retenue.</li><li><strong>Services de la liste fixée par voie réglementaire (117-V), payés par l’État, une collectivité territoriale, un établissement public, une entreprise publique ou l’une de ses filiales :</strong> 75 % de la TVA, avec ou sans attestation.</li><li><strong>Mêmes services, payés par une entreprise privée assujettie à la TVA à une personne physique :</strong> 75 % avec l’attestation, 100 % sans elle.</li><li><strong>Mêmes services, payés à une société :</strong> 75 % avec l’attestation et 100 % sans elle, mais seulement, depuis le 1er juillet 2026, si le client est une banque, un assureur ou une entreprise dont le chiffre d’affaires hors TVA du dernier exercice clos atteint 500 millions de DH (depuis cette date), 350 millions de DH (à partir du 1er janvier 2027) ou 200 millions de DH (à partir du 1er janvier 2028). Une PME privée sous ces seuils ne retient rien quand elle paie un service à une société.</li><li><strong>Petites prestations :</strong> les services jusqu’à 5 000 DH sont exclus, dans la limite de 50 000 DH par mois et par prestataire.</li></ul>
<p>L’attestation doit avoir été délivrée depuis moins de 6 mois, ou depuis moins de 90 jours si elle est délivrée à partir du 1er janvier 2027 (loi de finances 2027, n° 60-26, Bulletin officiel n° 7568 bis du 11 décembre 2026). Vérifiez votre cas avec votre comptable.</p>
<ul><li><strong>Droit de timbre espèces 0,25 % :</strong> les quittances de factures, tickets de caisse et reçus réglés en espèces supportent un droit de timbre proportionnel de 0,25 % (article 252-I-B du CGI 2026, lu le 17/12/2026). Ne sont pas soumis à ce droit les contribuables n’ayant pas la qualité de commerçant, les professionnels non soumis à la comptabilité du régime du résultat net réel, les stations de distribution de carburant au détail pour leurs ventes de produits pétroliers et les débitants de tabac vendant au détail. Pour calculer le montant facture par facture, utilisez notre <a href="outils/calculateur-droit-de-timbre-maroc.html">calculateur du droit de timbre 0,25 %</a> et son registre Excel (et la déductibilité fiscale des achats réglés en espèces reste plafonnée par le CGI).</li></ul>
<p class="doc__note">Mosaid affiche un résumé mensuel de TVA collectée et déductible par taux (20 %, 10 %, 0 %) pour votre comptable. Quand vous enregistrez un paiement, il propose la TVA à retenir et vous décidez. Il ne dépose pas vos déclarations sur SIMPL-TVA.</p>`,
      },
    ],
    faq: [
      ['Quels sont les taux de TVA en vigueur au Maroc en 2026 ?', 'Les deux taux principaux en 2026 sont 20 % (taux normal) et 10 % (taux réduit), en plus des opérations exonérées (0 %).'],
      ['Comment éviter la retenue à la source de 100 % sur la TVA ?', 'En présentant à votre client une attestation de régularité fiscale valide délivrée par la DGI : de moins de 6 mois, ou de moins de 90 jours si elle a été délivrée à partir du 1er janvier 2027. Pour les biens d’équipement et les travaux, il ne retient alors rien. Pour les services de la liste réglementaire, elle évite les 100 %, mais la retenue de 75 % reste due quand le client doit la faire.'],
    ],
  },
  {
    file: 'guides/marches-publics-tpme-offre-basse-enregistrement.html',
    lang: 'fr',
    updated,
    parent: 'guides/index.html',
    crumb: 'Marchés publics TPME 2026',
    article: true,
    title: 'Marchés réservés TPME 30 %, offre basse et 0,1 % | Mosaid',
    modified: '2026-12-24',
    description: 'Décret 2-22-431 au Maroc : quota de 30 % réservé aux TPME, seuil d’offre anormalement basse (-20 % / -25 %) et droit d’enregistrement des marchés publics.',
    h1: 'Marchés publics (décret 2-22-431) : marchés réservés TPME, offre basse et enregistrement',
    lead: 'Trois règles clés à maîtriser pour soumissionner efficacement en 2026 : le quota de 30 % réservé aux TPME, la règle de l’offre anormalement basse et les frais d’enregistrement du marché.',
    card: ['Marchés réservés TPME & 2-22-431', 'Quota 30 % TPME, offre anormalement basse et enregistrement à 0,1 %.'],
    related: ['logiciel-marches-publics-maroc.html', 'outils/simulateur-prix-reference-marches-publics.html', 'modeles/modele-bordereau-prix-bpde-checklist-marches-publics.html'],
    sections: [
      {
        id: 'quota-tpme',
        h2: 'Marchés réservés TPE PME Maroc : le quota de 30 %',
        toc: 'Quota TPME 30 %',
        body: `<p>L’article 148 du décret n° 2-22-431 prévoit que les maîtres d’ouvrage réservent <strong>30 % du montant prévisionnel</strong> de leurs marchés de l’exercice aux très petites, petites et moyennes entreprises (TPME), aux coopératives, aux unions de coopératives et aux auto-entrepreneurs installés au Maroc.</p>
<p>Sur le portail marchespublics.gov.ma, repérez la mention « marché réservé » dans l’avis d’appel d’offres et vérifiez dans le règlement de consultation les pièces justificatives exigées.</p>`,
      },
      {
        id: 'offre-basse',
        h2: 'Offre anormalement basse et droit d’enregistrement à 0,1 %',
        toc: 'Offre basse & 0,1 %',
        body: `<ul><li><strong>Offre anormalement basse :</strong> toute offre inférieure de plus de <strong>20 %</strong> à l’estimation (travaux) ou de plus de <strong>25 %</strong> (fournitures et services) est écartée d’office avant le calcul du prix de référence. Testez vos scénarios avec notre <a href="outils/simulateur-prix-reference-marches-publics.html">simulateur de prix de référence</a>.</li><li><strong>Enregistrement marché public 0,1 % :</strong> la loi de finances 2026 révise le régime d’enregistrement des actes et marchés publics (droit proportionnel de 0,1 % selon les dispositions fiscales applicables) : confirmez le montant exact auprès de votre comptable avant la signature du marché.</li></ul>
<p>Centralisez vos dossiers d’appel d’offres, cautions et décomptes dans le <a href="logiciel-marches-publics-maroc.html">logiciel marchés publics Mosaid</a>. Après l’attribution, appuyez-vous sur notre <a href="guides/revision-prix-marches-btp-index-bat6.html">barème d’indexation et calculateur de révision des prix 2026</a> et notre guide sur <a href="articles/avenant-marche-public-travaux.html">les avenants de marché public</a>.</p>`,
      },
    ],
    faq: [
      ['Comment savoir si mon entreprise est éligible aux marchés réservés TPME ?', 'L’éligibilité repose sur la définition réglementaire de la TPME au Maroc (seuils de chiffre d’affaires et d’effectif) ; vérifiez les justificatifs demandés dans le règlement de consultation.'],
      ['Une offre de travaux à -21 % sous l’estimation peut-elle être retenue ?', 'Non : sous le décret 2-22-431, toute offre de travaux inférieure de plus de 20 % à l’estimation du maître d’ouvrage est écartée comme anormalement basse.'],
    ],
  },
  // The price revision reference page (French and Arabic) lives in revision-page.mjs.
  ...revisionPages,
  {
    file: 'guides/gestion-lcn-cheques-maroc-incidents-bam.html',
    lang: 'fr',
    updated,
    modified: '2026-12-24',
    parent: 'guides/index.html',
    alternates: { ar: 'guides/ar-gestion-lcn-cheques-maroc-incidents-bam.html' },
    crumb: 'Guide LCN et chèques Maroc',
    article: true,
    title: 'Chèque et LCN Maroc 2026 : délais, rejet, recours | Mosaid',
    description: 'Chèque rejeté ou LCN impayée au Maroc (loi 71-24) : présentation 20 j / 5 j ouvrables, protêt, mise en demeure 30 j, prescription et incidents BAM.',
    h1: 'Chèque et LCN au Maroc : règles, rejet et recours du porteur',
    lead: 'Un chèque se présente dans les 20 jours de sa date ; une LCN, le jour de l’échéance ou l’un des cinq jours ouvrables suivants. En cas de rejet, gardez le justificatif de la banque, faites dresser le protêt de la LCN dans les cinq jours ouvrables et agissez avant la prescription. Voici les règles, l’aval, l’escompte et les recours.',
    card: ['Chèque et LCN : rejet et recours', 'Délais de présentation, protêt, mise en demeure, prescription, aval et escompte.'],
    related: ['articles/cheques-lcn-portefeuille.html', 'logiciel-cheques-lcn-maroc.html', 'modeles/modele-echeancier-cheques-lcn-excel.html'],
    sections: [
      {
        id: 'regles-lcn',
        h2: 'Les règles : chèque, LCN, aval et escompte',
        toc: 'Règles',
        body: `<p>Au Maroc, le chèque est un instrument de paiement payable à vue (il ne sert pas légalement d’instrument de crédit), tandis que la <strong>LCN Maroc (lettre de change normalisée)</strong> permet d’accorder un délai de paiement à une date d’échéance précise. Ce qu’est une LCN et comment la contrôler à la réception est expliqué dans notre article <a href="articles/cheques-lcn-portefeuille.html">LCN banque : définition, délais et impayés</a>.</p>
<ul><li><strong>Aval :</strong> garantie donnée par un tiers (ou une banque) qui s’engage solidairement au paiement de la LCN à l’échéance.</li><li><strong>Escompte :</strong> cession de la LCN à votre banque avant échéance pour obtenir de la trésorerie immédiate moyennant agios.</li><li><strong>Prorogation :</strong> report exceptionnel de l’échéance demandé par écrit avant la présentation en banque afin d’éviter un incident de paiement.</li></ul>`,
      },
      {
        id: 'rejet',
        h2: 'Chèque ou LCN rejeté : délais et recours du porteur',
        toc: 'Rejet et recours',
        body: `<p>Les délais ci-dessous viennent du code de commerce (loi n° 15-95), dans sa version modifiée par la loi n° 71-24 publiée au Bulletin officiel fin janvier 2026, d’après le texte consolidé de la Présidence du ministère public. Ils courent vite : notez-les dès la remise en banque.</p>
<table><thead><tr><th>Situation</th><th>Délai ou règle</th></tr></thead><tbody><tr><td>Chèque émis et payable au Maroc : présentation</td><td>20 jours à compter de la date portée</td></tr><tr><td>Chèque sans provision : avant les poursuites</td><td>Mise en demeure du tireur, qui dispose de 30 jours pour régulariser</td></tr><tr><td>Provision insuffisante</td><td>La banque tirée propose un paiement à hauteur de la somme disponible ; le porteur ne peut pas le refuser (article 273)</td></tr><tr><td>Porteur d’un chèque contre le tireur et les endosseurs</td><td>1 an après l’expiration du délai de présentation (article 295)</td></tr><tr><td>LCN à date fixe : présentation</td><td>Le jour de l’échéance ou l’un des cinq jours ouvrables suivants</td></tr><tr><td>LCN impayée : protêt faute de paiement</td><td>Dans les cinq jours ouvrables suivant le jour de paiement</td></tr><tr><td>Porteur d’une LCN contre les endosseurs et le tireur</td><td>1 an à compter du protêt ou, avec clause sans frais, de l’échéance</td></tr><tr><td>Action contre le tiré qui a accepté la LCN</td><td>3 ans à compter de l’échéance</td></tr></tbody></table>
<p>En pratique, le jour du rejet : conservez le justificatif remis par la banque, prévenez le commercial, demandez le protêt de la LCN sans attendre et envoyez une relance écrite. Un chèque ne peut faire l’objet d’une opposition qu’en cas de perte, de vol, d’utilisation frauduleuse, de falsification ou de redressement ou liquidation judiciaire du porteur : un litige commercial se règle à part. Pour un dossier ancien ou contesté, faites-vous conseiller par un avocat.</p>`,
      },
      {
        id: 'incidents',
        h2: 'Incidents de paiement Bank Al-Maghrib et suivi effets de commerce',
        toc: 'Incidents & suivi',
        body: `<p>Un chèque ou une LCN revenu impayé pour défaut ou insuffisance de provision entraîne une déclaration au Service central des incidents de paiement (SCIP) de Bank Al-Maghrib et peut conduire à une interdiction bancaire.</p>
<p>Un suivi effets de commerce rigoureux est donc vital. Commencez avec notre <a href="modeles/modele-echeancier-cheques-lcn-excel.html">modèle Excel d’échéancier chèques et LCN</a> et notre <a href="modeles/modele-bordereau-remise-cheques-excel.html">modèle Excel de bordereau de remise de chèques</a>, ou passez au <a href="logiciel-cheques-lcn-maroc.html">module Chèques et LCN de Mosaid</a> (portefeuille reçu/émis, remises, impayés et impression calibrée ; notez que l’escompte et l’endossement ne font pas partie de l’offre actuelle).</p>`,
      },
    ],
    faq: [
      ['Quelle est la principale différence entre un chèque et une LCN au Maroc ?', 'Le chèque est payable à vue dès sa présentation en banque, alors que la LCN comporte une date d’échéance future permettant un crédit fournisseur encadré.'],
      ['Que faire quand une LCN revient impayée ?', 'Conservez le justificatif de la banque et faites dresser le protêt dans les cinq jours ouvrables suivant le jour de paiement : sans protêt utile, vous pouvez perdre vos recours contre les endosseurs et le tireur.'],
      ['Comment éviter les rejets matériels sur les chèques et LCN émis ?', 'En veillant à la concordance exacte entre le montant en chiffres et en lettres (en français ou en arabe) et en utilisant une impression calibrée sur vos formules bancaires.'],
    ],
    sources: [
      'Loi n° 15-95 formant code de commerce — Trésorerie Générale du Royaume — https://www.tgr.gov.ma/wps/wcm/connect/a923fb5e-ae74-423e-b5d1-78be1d281d89/Dahir+1-96-83+code+de+commerce.pdf?MOD=AJPERES — consulté le 2026-11-27',
      'مدونة التجارة وفق آخر تعديلات القانون رقم 71.24 (code de commerce consolidé, version arabe, février 2026, art. 273, 295, 316) — Présidence du ministère public — https://www.pmp.ma/wp-content/uploads/2025/09/%D9%85%D8%AF%D9%88%D9%86%D8%A9-%D8%A7%D9%84%D8%AA%D8%AC%D8%A7%D8%B1%D8%A9-%D9%86%D8%B3%D8%AE%D8%A9-%D9%86%D9%87%D8%A7%D8%A6%D9%8A%D8%A9-2.pdf — consulté le 2026-11-27',
    ],
  },
  // Arabic twin of the cheque and LCN guide (SEO plan step 5): rules, rejection and recourse. The article
  // articles/ar-cheques-lcn-portefeuille.html answers the other search ("what is an LCN").
  {
    file: 'guides/ar-gestion-lcn-cheques-maroc-incidents-bam.html',
    lang: 'ar',
    updated: '2026-12-17',
    parent: 'ar-cheques-lcn.html',
    alternates: { fr: 'guides/gestion-lcn-cheques-maroc-incidents-bam.html' },
    crumb: 'رفض الشيك والكمبيالة',
    article: true,
    title: 'رفض الشيك أو الكمبيالة LCN بالمغرب: الآجال والرجوع | Mosaid',
    description: 'شيك مرفوض أو كمبيالة LCN غير مؤداة: التقديم خلال 20 يوماً أو 5 أيام عمل، والاحتجاج، وإعذار 30 يوماً (القانون 71.24)، وحق الحامل في الرجوع.',
    h1: 'الشيك والكمبيالة (LCN) بالمغرب: القواعد والرفض وحق الرجوع',
    lead: 'يُقدَّم الشيك للأداء داخل 20 يوماً من تاريخه، وتُقدَّم الكمبيالة (LCN) يوم استحقاقها أو في أحد أيام العمل الخمسة الموالية. فإذا رُفض الأداء، احتفظ بالوثيقة التي يسلمها لك البنك، واطلب إقامة احتجاج عدم الوفاء على الكمبيالة داخل أيام العمل الخمسة، وتحرّك قبل التقادم. إليك القواعد، والضمان الاحتياطي، والخصم، وطرق الرجوع.',
    card: ['رفض الشيك والكمبيالة: الآجال والرجوع', 'آجال التقديم، والاحتجاج، والإعذار، والتقادم، والضمان الاحتياطي والخصم.'],
    related: ['articles/ar-cheques-lcn-portefeuille.html', 'ar-cheques-lcn.html', 'articles/ar-delais-paiement-relance-impayes.html'],
    sections: [
      {
        id: 'qawaid',
        h2: 'القواعد: الشيك والكمبيالة والضمان الاحتياطي والخصم',
        toc: 'القواعد',
        body: `<p>في المغرب، الشيك أداة أداء تُستحق بمجرد الاطلاع، ولا يُعدّ قانوناً أداة ائتمان. أما <strong>الكمبيالة الموحدة (<bdi dir="ltr">LCN</bdi>)</strong>، أي <bdi dir="ltr" lang="fr">lettre de change normalisée</bdi>، فتمنح الزبون أجلاً للأداء إلى تاريخ استحقاق محدد. ما هي <bdi dir="ltr">LCN</bdi> وكيف تتحقق منها عند استلامها؟ الجواب في مقالنا <a href="articles/ar-cheques-lcn-portefeuille.html">LCN بالعربية: معنى الكمبيالة الموحدة وآجالها في البنك</a>.</p>
<ul><li><strong>الضمان الاحتياطي (<bdi dir="ltr" lang="fr">aval</bdi>):</strong> يلتزم به شخص من الغير أو بنك، فيضمن على وجه التضامن أداء الكمبيالة عند استحقاقها.</li><li><strong>الخصم (<bdi dir="ltr" lang="fr">escompte</bdi>):</strong> تنقل الكمبيالة إلى بنكك قبل استحقاقها فتحصل على السيولة فوراً، مقابل فوائد الخصم وعمولاته.</li><li><strong>تمديد الاستحقاق (<bdi dir="ltr" lang="fr">prorogation</bdi>):</strong> تأجيل استثنائي لتاريخ الاستحقاق يُطلب كتابةً قبل تقديم الكمبيالة إلى البنك، تفادياً لعارض أداء.</li></ul>`,
      },
      {
        id: 'rafd',
        h2: 'شيك أو كمبيالة مرفوضة: الآجال وحق الحامل في الرجوع',
        toc: 'الرفض والرجوع',
        body: `<p>الآجال التالية مأخوذة من مدونة التجارة (القانون رقم 15.95) كما عدّلها القانون رقم 71.24 المنشور في الجريدة الرسمية أواخر يناير 2026، حسب النص المحيَّن الذي نشرته رئاسة النيابة العامة. وهي آجال تمضي بسرعة، فدوّنها يوم الإيداع في البنك.</p>
<table><thead><tr><th>الوضعية</th><th>الأجل أو القاعدة</th></tr></thead><tbody><tr><td>شيك صادر ومستحق الأداء بالمغرب: التقديم</td><td><bdi dir="ltr">20</bdi> يوماً من التاريخ المبيَّن فيه</td></tr><tr><td>شيك بدون مؤونة: قبل المتابعة</td><td>إعذار الساحب، وله <bdi dir="ltr">30</bdi> يوماً لتسوية وضعيته</td></tr><tr><td>مؤونة غير كافية</td><td>يعرض البنك المسحوب عليه أداء المبلغ المتوفر، ولا يحق للحامل رفضه (المادة 273)</td></tr><tr><td>رجوع حامل الشيك على الساحب والمظهرين</td><td>سنة من انقضاء أجل التقديم (المادة 295)</td></tr><tr><td>كمبيالة مستحقة في تاريخ محدد: التقديم</td><td>يوم الاستحقاق أو أحد أيام العمل الخمسة الموالية</td></tr><tr><td>كمبيالة غير مؤداة: احتجاج عدم الوفاء</td><td>داخل أيام العمل الخمسة الموالية ليوم الأداء</td></tr><tr><td>رجوع حامل الكمبيالة على المظهرين والساحب</td><td>سنة من تاريخ الاحتجاج، أو من تاريخ الاستحقاق إذا تضمنت شرط الرجوع بدون مصاريف</td></tr><tr><td>دعوى ضد المسحوب عليه الذي قبل الكمبيالة</td><td><bdi dir="ltr">3</bdi> سنوات من تاريخ الاستحقاق</td></tr></tbody></table>
<p>عملياً، يوم الرفض: احتفظ بالوثيقة التي يسلمها البنك، وأخبر المكلف بالزبون، واطلب إقامة احتجاج عدم الوفاء على الكمبيالة دون انتظار، وأرسل تذكيراً كتابياً. ولا يُقبل التعرض على الشيك إلا في حالات الضياع أو السرقة أو الاستعمال التدليسي أو التزوير، أو التسوية أو التصفية القضائية للحامل؛ أما النزاع التجاري فيُعالَج بمعزل عن ذلك. وفي ملف قديم أو متنازع عليه، استشر محامياً.</p>`,
      },
      {
        id: 'awarid',
        h2: 'عوارض الأداء لدى بنك المغرب وتتبع الأوراق التجارية',
        toc: 'العوارض والتتبع',
        body: `<p>إذا رجع شيك أو كمبيالة دون أداء لانعدام المؤونة أو عدم كفايتها، يُصرَّح بذلك لدى المصلحة المركزية لعوارض الأداء التابعة لبنك المغرب، وقد يؤدي ذلك إلى المنع البنكي من إصدار الشيكات.</p>
<p>لذلك فالتتبع الدقيق للأوراق التجارية ضرورة لا ترف. ابدأ بـ<a href="modeles/modele-echeancier-cheques-lcn-excel.html">نموذج Excel لجدولة الشيكات والكمبيالات</a> (بالفرنسية)، أو انتقل إلى <a href="ar-cheques-lcn.html">وحدة الشيكات والكمبيالات في Mosaid</a>: محفظة واردة وصادرة، وجداول الإيداع، والسندات غير المؤداة، وطباعة مضبوطة على مطبوعات البنك. ولا يشمل العرض الحالي الخصم ولا التظهير.</p>`,
      },
    ],
    faq: [
      ['ما الفرق الأساسي بين الشيك والكمبيالة (LCN) بالمغرب؟', 'الشيك يُؤدّى بمجرد تقديمه إلى البنك، أما الكمبيالة فتحمل تاريخ استحقاق لاحقاً، فتسمح بأجل أداء منظَّم للزبون.'],
      ['ماذا أفعل إذا رجعت الكمبيالة دون أداء؟', 'احتفظ بالوثيقة التي يسلمها البنك، واطلب إقامة احتجاج عدم الوفاء داخل أيام العمل الخمسة الموالية ليوم الأداء: بدون احتجاج في وقته، قد تفقد حق الرجوع على المظهرين والساحب.'],
      ['كيف أتفادى رفض الشيكات والكمبيالات التي أصدرها لأسباب شكلية؟', 'بالتأكد من التطابق التام بين المبلغ بالأرقام والمبلغ بالحروف (بالعربية أو بالفرنسية)، وباستعمال طباعة مضبوطة على مطبوعات البنك.'],
    ],
    sources: [
      'مدونة التجارة، القانون رقم 15.95 (بالفرنسية) — الخزينة العامة للمملكة — https://www.tgr.gov.ma/wps/wcm/connect/a923fb5e-ae74-423e-b5d1-78be1d281d89/Dahir+1-96-83+code+de+commerce.pdf?MOD=AJPERES — اطلع عليه في 2026-11-27',
      'مدونة التجارة وفق آخر تعديلات القانون رقم 71.24 (فبراير 2026، المواد 273 و295 و316) — رئاسة النيابة العامة — https://www.pmp.ma/wp-content/uploads/2025/09/%D9%85%D8%AF%D9%88%D9%86%D8%A9-%D8%A7%D9%84%D8%AA%D8%AC%D8%A7%D8%B1%D8%A9-%D9%86%D8%B3%D8%AE%D8%A9-%D9%86%D9%87%D8%A7%D8%A6%D9%8A%D8%A9-2.pdf — اطلع عليه في 2026-11-27',
    ],
  },
  {
    file: 'guides/paie-marocaine-2026-cnss-amo-damancom.html',
    lang: 'fr',
    updated,
    parent: 'guides/index.html',
    crumb: 'Guide paie marocaine 2026',
    article: true,
    title: 'Paie marocaine 2026 : CNSS, AMO, ancienneté et Damancom | Mosaid',
    modified: '2026-12-23',
    description: 'Guide 2026 de la paie au Maroc : taux CNSS/AMO, barème IR 2026, prime d’ancienneté du Code du travail, solde de tout compte et télédéclaration Damancom.',
    h1: 'Paie marocaine 2026 : calcul CNSS/AMO, prime d’ancienneté et Damancom',
    lead: 'Tout ce qu’un gérant ou responsable RH de PME doit savoir en 2026 pour préparer des bulletins de paie conformes au Code du travail marocain et au portail Damancom.',
    card: ['Guide paie marocaine 2026', 'CNSS, AMO, IR 2026, prime d’ancienneté, STC et télédéclaration Damancom.'],
    related: ['logiciel-paie-maroc.html', 'outils/simulateur-salaire-net-brut-maroc.html', 'modeles/modele-feuille-pointage-ouvriers-excel.html'],
    sections: [
      {
        id: 'cotisations',
        h2: 'Cotisations CNSS, AMO, IR 2026 et prime d’ancienneté',
        toc: 'CNSS, AMO & IR 2026',
        body: `<p>En 2026, le calcul d’un bulletin de paie marocain repose sur des taux précis : CNSS plafonnée à 6 000 DH/mois (4,48 % salarié / 8,98 % employeur), AMO sans plafond (2,26 % salarié / 4,11 % employeur), allocations familiales (6,40 %) et TFP (1,60 %), puis barème progressif de l’IR 2026 de 0 % (jusqu’à 40 000 DH/an) à 37 %.</p>
<p><strong>Barème annuel de l’IR 2026 :</strong> 0 % jusqu’à 40 000 DH, 10 % jusqu’à 60 000 DH, 20 % jusqu’à 80 000 DH, 30 % jusqu’à 100 000 DH, 34 % jusqu’à 180 000 DH et 37 % au-delà.</p>
<p><strong>À partir du 1er janvier 2027 :</strong> la loi de finances 2027 (loi n° 60-26, Bulletin officiel n° 7568 bis du 11 décembre 2026, article 247-XXXXVII du CGI) porte la tranche exonérée à 60 000 DH par an. Barème 2027 : 0 % jusqu’à 60 000 DH, 10 % jusqu’à 80 000 DH, 20 % jusqu’à 100 000 DH, 34 % jusqu’à 180 000 DH et 37 % au-delà. Comparez les deux années avec notre <a href="outils/simulateur-salaire-net-brut-maroc.html">simulateur de salaire 2027</a>.</p>
<p>La <strong>prime d’ancienneté code du travail</strong> (article 350) est obligatoire : 5 % après 2 ans, 10 % après 5 ans, 15 % après 12 ans, 20 % après 20 ans et 25 % après 25 ans de service. Simulez vos bulletins en ligne avec notre <a href="outils/simulateur-salaire-net-brut-maroc.html">simulateur de salaire net / brut Maroc 2026</a>.</p>`,
      },
      {
        id: 'damancom',
        h2: 'Télédéclaration CNSS Damancom et solde de tout compte',
        toc: 'Damancom & STC',
        body: `<ul><li><strong>Déclaration CNSS Damancom :</strong> chaque mois, l’employeur télécharge le fichier préétabli sur Damancom, déclare les jours travaillés (maximum 26 jours/mois) et les salaires plafonnés/déplafonnés, puis dépose le fichier BDS et règle les cotisations avant le 10 du mois suivant.</li><li><strong>Solde de tout compte (STC) :</strong> en fin de contrat, le STC récapitule le salaire du dernier mois, l’indemnité de congés payés non pris et les éventuelles indemnités légales de licenciement ou préavis.</li></ul>
<p class="doc__note">Le <a href="logiciel-paie-maroc.html">module Paie de Mosaid</a> (Pro et Marchés) calcule vos bulletins, la prime d’ancienneté et prépare les fichiers BDS (Damancom) et état 9421 (Simpl-IR). Les soldes de tout compte et indemnités de fin de contrat ne sont pas encore couverts par le module actuel.</p>`,
      },
    ],
    faq: [
      ['Quelle est la date limite de déclaration CNSS sur Damancom ?', 'La déclaration mensuelle des salaires et le paiement des cotisations CNSS/AMO doivent être effectués au plus tard le 10 du mois suivant.'],
      ['Mosaid dépose-t-il automatiquement la déclaration sur Damancom ?', 'Non. Mosaid importe le préétabli Damancom, contrôle les écarts et génère votre fichier BDS prêt à être vérifié et déposé par vous ou votre comptable sur Damancom.'],
    ],
  },
  {
    file: 'guides/ccag-travaux-maroc.html',
    lang: 'fr',
    updated: '2026-12-27',
    published: '2026-12-27',
    modified: '2026-12-27',
    parent: 'guides/index.html',
    crumb: 'Guide CCAG-T Maroc',
    article: true,
    extraCss,
    title: 'CCAG-T Maroc : guide, version 2026 et PDF officiel | Mosaid',
    description: 'Guide du CCAG-Travaux au Maroc (décret 2-14-394) : version en vigueur en 2026, PDF officiel TGR, différence avec le CPS, articles clés et focus article 12.',
    h1: 'CCAG-T Maroc : le guide complet du CCAG-Travaux (version 2026, PDF et articles clés)',
    lead: 'Le CCAG-T (Cahier des clauses administratives générales applicables aux marchés de travaux) fixe les règles communes d’exécution des chantiers publics au Maroc : délais, garanties, ordres de service, avenants, décomptes, pénalités et réceptions. En 2026, la version en vigueur reste celle de 2016 (décret n° 2-14-394), maintenue à titre transitoire par le décret n° 2-22-431.',
    card: ['Guide CCAG-T Maroc', 'Version 2026, PDF officiel TGR, différence avec le CPS, articles clés et article 12 (avenants).'],
    related: ['guide-marches-publics-maroc.html', 'articles/ordre-de-service-marche-public-maroc.html', 'articles/ccag-emo-maroc.html'],
    sections: [
      {
        id: 'version-2026',
        h2: 'Quelle version du CCAG-T s’applique au Maroc en 2026 ?',
        toc: 'Version 2026 & PDF',
        body: `<p>En 2026, le <strong>CCAG travaux Maroc</strong> en vigueur est celui approuvé par le <strong>décret n° 2-14-394 du 13 mai 2016</strong>, publié au Bulletin officiel n° 6470 du 2 juin 2016. Le décret n° 2-22-431 du 8 mars 2023 relatif aux marchés publics maintient en effet, à son article 170, l’application transitoire des textes pris sous l’ancien décret jusqu’à leur abrogation ou remplacement.</p>
<p>Le <strong>CCAGT Maroc</strong> s’applique à tous les marchés de travaux dont le cahier des prescriptions spéciales (CPS) s’y réfère expressément. Pour un marché d’études ou de maîtrise d’œuvre, vérifiez plutôt notre article sur le <a href="articles/ccag-emo-maroc.html">CCAG-EMO au Maroc</a>.</p>
<p><strong>Télécharger le texte officiel (PDF) :</strong> <a href="https://www.tgr.gov.ma/wps/wcm/connect/48e2b53e-6fa9-4ee9-a6ae-bbde89b37b6f/2-14-394ccag.pdf?MOD=AJPERES" target="_blank" rel="noopener">PDF officiel du CCAG-Travaux (décret n° 2-14-394 — Trésorerie Générale du Royaume)</a>.</p>
<p>Pour le vocabulaire de base de la commande publique, commencez par notre <a href="guide-marches-publics-maroc.html">guide des marchés publics au Maroc</a>.</p>`,
      },
      {
        id: 'ccagt-vs-cps',
        h2: 'CCAG-T et CPS : quelle différence sur votre marché ?',
        toc: 'CCAG-T vs CPS',
        body: `<p>De nombreux entrepreneurs confondent le texte général et le contrat propre au chantier. Ce tableau clarifie la hiérarchie prévue par le CCAG-T :</p>
<div class="calc__table-wrap"><table class="calc__table"><thead><tr><th>Critère</th><th>CCAG-T (texte général)</th><th>CPS (cahier propre au marché)</th></tr></thead><tbody>
<tr><td>Nature</td><td>Décret réglementaire commun aux marchés de travaux</td><td>Pièce contractuelle rédigée pour un appel d’offres précis</td></tr>
<tr><td>Contenu</td><td>Règles générales : délais, garanties, OS, avenants, paiements, litiges</td><td>Objet, prix, délai exact, pénalités dérogatoires, spécifications techniques</td></tr>
<tr><td>Priorité</td><td>Vient après l’acte d’engagement, le CPS, le BPDE et les plans</td><td>Prévaut sur le CCAG-T pour les dérogations expressément listées</td></tr>
<tr><td>Dérogations</td><td>N’autorise que les dérogations prévues par ses propres articles</td><td>Doit indiquer explicitement les articles du CCAG-T auxquels il déroge</td></tr>
</tbody></table></div>`,
      },
      {
        id: 'articles-cles',
        h2: 'Tableau des articles les plus utiles du CCAG-Travaux sur chantier',
        toc: 'Articles clés',
        body: `<p>Ces articles concentrent l’essentiel des décisions et des risques financiers pendant l’exécution d’un chantier public (vérifiez toujours les dérogations éventuelles de votre CPS) :</p>
<div class="calc__table-wrap"><table class="calc__table"><thead><tr><th>Article</th><th>Sujet</th><th>Ce que cela veut dire sur le chantier</th></tr></thead><tbody>
<tr><td>Art. 1 et 2</td><td>Champ et dérogations</td><td>Le CCAG-T s’applique si le CPS s’y réfère ; les dérogations doivent être explicitement listées.</td></tr>
<tr><td>Art. 8</td><td>Délais</td><td>Les délais en jours sont calendaires et démarrent à l’ordre de service de commencement.</td></tr>
<tr><td>Art. 11</td><td>Ordres de service</td><td>Tout OS est écrit, daté, numéroté et signé. Réserves écrites sous 10 jours. Voir <a href="articles/ordre-de-service-marche-public-maroc.html">l’article sur l’ordre de service</a>.</td></tr>
<tr><td>Art. 12</td><td>Avenants</td><td>Contrat additif valable après approbation (voir section dédiée ci-dessous).</td></tr>
<tr><td>Art. 15</td><td>Cautionnement définitif</td><td>3 % du montant initial (sauf CPS contraire), constitué dans les 20 jours après notification d’approbation.</td></tr>
<tr><td>Art. 16 et 64</td><td>Retenue de garantie</td><td>1/10<sup>e</sup> par acompte, plafonnée à 7 % du montant initial (avenants compris) sauf CPS différent.</td></tr>
<tr><td>Art. 18 et 19</td><td>Saisie et restitution</td><td>Perte de garantie en cas de manquement ; libération à la réception définitive.</td></tr>
<tr><td>Art. 25</td><td>Assurances</td><td>Attestations d’assurance à fournir avant tout commencement des travaux.</td></tr>
<tr><td>Art. 40</td><td>Commencement</td><td>Le chantier démarre sur ordre de service écrit, pas sur parole.</td></tr>
<tr><td>Art. 43</td><td>Changements techniques</td><td>Aucun changement décidé seul par l’entreprise, sous peine de reconstruction ou refus de paiement.</td></tr>
<tr><td>Art. 48</td><td>Ajournement</td><td>Arrêt et reprise par OS. Au-delà de 12 mois cumulés, résiliation demandable. Voir <a href="articles/ajournement-resiliation-marche-public-travaux.html">ajournement et résiliation</a>.</td></tr>
<tr><td>Art. 54</td><td>Révision des prix</td><td>Application selon la formule du CPS et les index publiés chaque mois.</td></tr>
<tr><td>Art. 55</td><td>Travaux supplémentaires</td><td>Ouvrages imprévus et accessoires, sur OS, plafonnés à 10 % du marché initial, constatés par avenant.</td></tr>
<tr><td>Art. 57</td><td>Augmentation de la masse</td><td>Prévenir le MO 20 jours avant le seuil ; s’arrêter sans OS de poursuivre ; plafond cumulé de 10 %.</td></tr>
<tr><td>Art. 58 et 59</td><td>Diminution / variations</td><td>Indemnisation possible si diminution &gt; 25 % de la masse ou forte variation d’un poste.</td></tr>
<tr><td>Art. 61</td><td>Attachements</td><td>Relevé mensuel contradictoire ; 15 jours de contrôle, 30 jours d’accord. Voir <a href="articles/attachements-decomptes-travaux.html">attachements et décomptes</a>.</td></tr>
<tr><td>Art. 62 et 68</td><td>Décomptes</td><td>Décompte provisoire mensuel (copie sous 10 jours) ; mémoire sous 30 jours si réserves sur le décompte définitif.</td></tr>
<tr><td>Art. 65 et 66</td><td>Pénalités de retard</td><td>1/1000 par jour calendaire, plafond 8 % (sauf CPS contraire). Voir <a href="articles/penalites-retard-reception-travaux.html">pénalités et réceptions</a>.</td></tr>
<tr><td>Art. 73 à 76</td><td>Réceptions et garantie</td><td>Réception provisoire, délai de garantie de 12 mois par défaut, puis réception définitive.</td></tr>
<tr><td>Art. 79 à 83</td><td>Mesures coercitives et litiges</td><td>Mise en demeure (15 jours min.), résiliation aux torts, réclamations (art. 81), médiation/arbitrage/tribunal (art. 82–83).</td></tr>
</tbody></table></div>`,
      },
      {
        id: 'article-12',
        h2: 'Focus sur l’article 12 du CCAG-Travaux : les avenants',
        toc: 'Article 12 (avenants)',
        body: `<p>L’<strong>article 12 CCAG travaux</strong> définit l’avenant comme un contrat additif au marché initial constatant un accord des parties pour modifier ou compléter certaines clauses, sans changer l’objet ni le lieu d’exécution du contrat.</p>
<p>Il énumère les situations qui justifient un avenant, notamment : changement de maître d’ouvrage ou de raison sociale / domiciliation bancaire, cession du marché (article 27), modification des dimensions d’ouvrages (article 43), ajournement partiel (article 48), continuation par les héritiers (article 50), <strong>travaux supplémentaires (article 55)</strong>, changement de provenance de matériaux (article 56), délais liés à l’augmentation de la masse (article 57), diminution de plus de 25 % (article 58), et révision des marchés-cadre ou reconductibles.</p>
<p>Règle impérative : selon le paragraphe 2 de l’article 12, un avenant n’est valable et définitif qu’après <strong>approbation par l’autorité compétente</strong> et visa de contrôle préalable lorsqu’il est requis. Pour passer directement à la pratique, téléchargez notre <a href="modeles/modele-avenant-marche-public.html">modèle d’avenant Word prêt à remplir</a>.</p>`,
      },
      {
        id: 'exemple',
        h2: 'Exemple pratique en dirhams : appliquer le CCAG-T sur un marché',
        toc: 'Exemple en DH',
        body: `<p><strong>Exemple fictif à titre illustratif :</strong> pour un marché de travaux de <strong>2 500 000 DH TTC</strong> soumis au CCAG-T sans clause dérogatoire :</p>
<ul><li><strong>Cautionnement définitif (art. 15, 3 %) :</strong> 75 000 DH, à constituer sous 20 jours après notification de l’approbation.</li><li><strong>Plafond de retenue de garantie (art. 64, 7 %) :</strong> 175 000 DH (prélevée à 10 % sur chaque acompte jusqu’au plafond).</li><li><strong>Pénalité de retard (1/1000 par jour, plafond 8 %) :</strong> 2 500 DH par jour calendaire de retard, plafonnée à 200 000 DH.</li><li><strong>Plafond travaux supplémentaires (art. 55, 10 %) :</strong> 250 000 DH sur la même base TTC.</li></ul>
<p>Pour centraliser votre CPS, vos ordres de service, avenants, décomptes et pénalités en un seul endroit, découvrez le <a href="logiciel-marches-publics-maroc.html">logiciel marchés publics Mosaid</a>.</p>`,
      },
    ],
    faq: [
      ['Existe-t-il un nouveau CCAG-T Maroc en 2026 ?', 'Non : au 27 décembre 2026, le texte appliqué reste le CCAG-Travaux approuvé par le décret n° 2-14-394 du 13 mai 2016 (BO n° 6470), maintenu à titre transitoire par l’article 170 du décret n° 2-22-431.'],
      ['Où télécharger le PDF officiel du CCAGT Maroc ?', 'Sur le site de la Trésorerie Générale du Royaume (TGR) via le lien PDF officiel indiqué en haut de cette page.'],
      ['Le CPS peut-il contredire le CCAG-T ?', 'Seulement sur les articles pour lesquels le CCAG-T autorise expressément une dérogation, et le CPS doit citer ces articles. Toute autre dérogation est réputée nulle (article 2).'],
      ['Quelle est la différence entre CCAG-T et CCAG-EMO ?', 'Le CCAG-T régit les chantiers de travaux BTP. Le CCAG-EMO régit les marchés de services d’études, de maîtrise d’œuvre, de contrôle technique et d’essais de laboratoire.'],
      ['Que faire si le délai de garantie de 12 mois se termine ?', 'Demandez par écrit la réception définitive au moins 20 jours avant la fin de la garantie, levez les éventuelles réserves et récupérez la mainlevée de vos cautions après signature du procès-verbal.'],
    ],
    sources: [
      'Décret n° 2-14-394 du 13 mai 2016 approuvant le CCAG-Travaux (BO n° 6470 du 2 juin 2016) — Trésorerie Générale du Royaume — https://www.tgr.gov.ma/wps/wcm/connect/48e2b53e-6fa9-4ee9-a6ae-bbde89b37b6f/2-14-394ccag.pdf?MOD=AJPERES — consulté le 2026-12-27',
      'Décret n° 2-22-431 du 8 mars 2023 relatif aux marchés publics (article 170) — Trésorerie Générale du Royaume — https://www.tgr.gov.ma/wps/wcm/connect/1f3081fc-2d01-41de-8339-9a2c7de0480f/DECRET+2-22-431+FR.pdf?MOD=AJPERES — consulté le 2026-12-27',
    ],
  },
];

const HUB = {
  file: 'guides/index.html',
  lang: 'fr',
  updated: '2026-12-27',
  crumb: 'Guides 2026 Maroc',
  extraCss,
  title: 'Guides réglementaires et gestion PME Maroc 2026 | Mosaid',
  description: '8 guides pratiques 2026 pour PME au Maroc : e-facture, loi 69-21, TVA 20 % / 10 %, marchés publics TPME, CCAG-T, index BAT6, LCN et paie CNSS.',
  h1: 'Guides réglementaires et gestion pour les PME au Maroc (2026)',
  lead: 'Huit dossiers de référence pour les gérants, comptables et conducteurs de travaux au Maroc : fiscalité 2026, délais de paiement, marchés publics, CCAG-T, trésorerie et paie.',
  card: ['Guides PME Maroc 2026', '8 guides complets : e-facture, loi 69-21, TVA 2026, marchés publics, CCAG-T, BAT6, LCN, paie.'],
  related: ['outils/index.html', 'modeles/index.html', 'articles/index.html'],
  sections: [
    {
      id: 'dossiers',
      h2: 'Nos 8 guides de référence 2026',
      toc: 'Guides 2026',
      body: `<p>Chaque guide sépare les règles en vigueur des idées reçues et renvoie vers les calculateurs et modèles Excel correspondants.</p>
<ul class="outils-grid">
  <li><a class="outils-card" href="guides/facturation-electronique-maroc-2026-2027.html"><span class="outils-card__tag">CGI &amp; DGI</span><strong>Facturation électronique au Maroc (2026–2027)</strong><span>Ce qui est obligatoire aujourd’hui, ce qui attend le décret et comment préparer votre PME.</span></a></li>
  <li><a class="outils-card" href="guides/loi-69-21-delais-paiement-simpl-maroc.html"><span class="outils-card__tag">Délais de paiement</span><strong>Loi 69-21 et déclaration trimestrielle SIMPL</strong><span>Seuil de 2 MDH, calcul des amendes BAM + 0,85 %/mois et pièges à éviter.</span></a></li>
  <li><a class="outils-card" href="guides/tva-maroc-2026-retenue-source-timbre.html"><span class="outils-card__tag">Fiscalité 2026</span><strong>TVA 2026 (20 % / 10 %), RAS TVA et timbre 0,25 %</strong><span>Fin du 7 % et 14 %, retenue à la source et paiement en espèces.</span></a></li>
  <li><a class="outils-card" href="guides/marches-publics-tpme-offre-basse-enregistrement.html"><span class="outils-card__tag">Décret 2-22-431</span><strong>Marchés réservés TPME (30 %) et offre basse</strong><span>Quota TPME, seuils 20 % / 25 % et enregistrement à 0,1 %.</span></a></li>
  <li><a class="outils-card" href="guides/ccag-travaux-maroc.html"><span class="outils-card__tag">BTP &amp; CCAG-T</span><strong>Guide CCAG-Travaux Maroc (2026 &amp; PDF)</strong><span>Version en vigueur, PDF officiel TGR, CCAG-T vs CPS, articles clés et article 12.</span></a></li>
  <li><a class="outils-card" href="guides/revision-prix-marches-btp-index-bat6.html"><span class="outils-card__tag">BTP &amp; Index</span><strong>Index de révision des prix 2026 (BAT6, TR, OA)</strong><span>Barème d’indexation officiel par mois, calculateur et modèle Excel.</span></a></li>
  <li><a class="outils-card" href="guides/gestion-lcn-cheques-maroc-incidents-bam.html"><span class="outils-card__tag">Trésorerie</span><strong>Chèque et LCN au Maroc : règles, rejet et recours</strong><span>Délais de présentation, protêt, recours, aval, escompte et incidents Bank Al-Maghrib.</span></a></li>
  <li><a class="outils-card" href="guides/paie-marocaine-2026-cnss-amo-damancom.html"><span class="outils-card__tag">Paie &amp; Social</span><strong>Paie marocaine 2026 : CNSS, AMO et Damancom</strong><span>Barème IR 2026, prime d’ancienneté, STC et fichier BDS.</span></a></li>
</ul>`,
    },
  ],
  faq: [
    ['Ces guides remplacent-ils l’avis d’un expert-comptable ?', 'Non. Ils donnent un repère clair sur les textes marocains en vigueur en 2026 ; pour une décision fiscale ou sociale propre à votre entreprise, validez toujours avec votre comptable.'],
  ],
};

export default [HUB, ...GUIDES];
