// Free no-signup interactive calculators under /outils/ (French).
// Built by landing/tools/seo/build.mjs via template.mjs (uses ../outils.css and ../outils.js).
const updated = '2026-12-06';
const extraCss = ['outils.css'];
const extraJs = ['words.js', 'outils.js'];
const EST = '<p class="calc__disclaimer">Estimation indicative, à vérifier avec votre comptable.</p>';

const TOOLS = [
  {
    file: 'outils/simulateur-prix-reference-marches-publics.html',
    lang: 'fr',
    updated,
    parent: 'outils/index.html',
    crumb: 'Prix de référence',
    extraCss,
    extraJs,
    webApp: true,
    title: 'Simulateur prix de référence marchés publics Maroc | Mosaid',
    description: 'Simulez le prix de référence des marchés de travaux (décret 2-22-431), les seuils 20 % / 25 % et votre fenêtre gagnante sur les marchés publics au Maroc.',
    h1: 'Simulateur de prix de référence (décret 2-22-431) et fenêtre gagnante',
    lead: 'Ce calculateur de prix de référence pour les marchés publics au Maroc vous permet de saisir l’estimation du maître d’ouvrage et les offres attendues des concurrents afin d’écarter les offres excessives ou anormalement basses et situer votre offre.',
    card: ['Simulateur prix de référence', 'Décret 2-22-431, seuils 20 % / 25 % et fenêtre gagnante.'],
    related: ['logiciel-marches-publics-maroc.html', 'guide-marches-publics-maroc.html', 'outils/calculateur-retenue-garantie-btp.html'],
    sections: [
      {
        id: 'simulateur',
        h2: 'Calculer le prix de référence et classer les offres',
        toc: 'Simulateur',
        body: `<div class="calc" id="calc-prix-ref">
  <div class="calc__grid">
    <div class="calc__field">
      <label for="pr-type">Type de marché</label>
      <select id="pr-type">
        <option value="travaux">Travaux (seuil bas -20 % / haut +20 %)</option>
        <option value="fournitures">Fournitures ou services (seuil bas -25 % / haut +20 %, comparaison simple)</option>
      </select>
    </div>
    <div class="calc__field">
      <label for="pr-est">Estimation du maître d’ouvrage (DH TTC)</label>
      <input id="pr-est" type="text" inputmode="decimal" autocomplete="off" value="1200000">
    </div>
    <div class="calc__field">
      <label for="pr-mine">Votre offre envisagée (DH TTC, optionnel)</label>
      <input id="pr-mine" type="text" inputmode="decimal" autocomplete="off" value="1120000">
    </div>
    <div class="calc__field calc__field--full">
      <label for="pr-bids">Offres estimées des concurrents (une par ligne ou séparées par des virgules, en DH TTC)</label>
      <textarea id="pr-bids">1080000
1150000
1210000
920000
1490000</textarea>
      <span class="calc__hint">Les offres hors fourchette réglementaire sont écartées automatiquement avant le calcul de la moyenne M.</span>
    </div>
  </div>
  <div class="calc__results" id="pr-out" aria-live="polite"></div>
  ${EST}
</div>`,
      },
      {
        id: 'regles',
        h2: 'Formule du décret n° 2-22-431 (marchés de travaux)',
        toc: 'Formule réglementaire',
        body: `<p>Pour attribuer un marché public au Maroc selon le décret n° 2-22-431, la commission d’appel d’offres procède en trois étapes :</p>
<ol><li><strong>Écartement des offres hors seuils :</strong> toute offre supérieure de plus de <strong>20 %</strong> à l’estimation est écartée comme excessive. Toute offre inférieure de plus de <strong>20 %</strong> (marchés de travaux) ou de <strong>25 %</strong> (fournitures et services) est écartée comme anormalement basse.</li><li><strong>Calcul du prix de référence P :</strong> moyenne arithmétique entre l’estimation du maître d’ouvrage (E) et la moyenne des offres financièrement recevables (M), soit <strong>P = (E + M) / 2</strong>.</li><li><strong>Classement :</strong> l’offre retenue est la plus proche du prix de référence <strong>par le dessous</strong>. Si aucune offre recevable n’est inférieure ou égale à P, la commission retient l’offre la plus proche par le dessus.</li></ol>
<p class="doc__note">Ce calcul du prix de référence et ce classement ne sont appliqués par le simulateur qu’aux marchés de <strong>travaux</strong>. Pour les fournitures et les services, l’outil montre seulement la comparaison de chaque offre avec l’estimation (seuils -25 % / +20 %) : règle à vérifier selon le décret 2-22-431 et le règlement de consultation.</p>
<p>Pour préparer vos dossiers sur le portail marocain des marchés publics, suivre vos cautions, votre bordereau des prix et vos contrats après attribution, découvrez le <a href="logiciel-marches-publics-maroc.html">module Marchés publics de Mosaid</a>.</p>`,
      },
    ],
    faq: [
      ['Quelle est la différence entre les seuils de 20 % et 25 % ?', 'Le simulateur retient -20 % par rapport à l’estimation pour les marchés de travaux et -25 % pour les fournitures et services, avec un plafond d’offre excessive de +20 % dans les deux cas. Vérifiez ces seuils dans le décret 2-22-431.'],
      ['Comment fonctionne la fenêtre gagnante dans ce simulateur ?', 'Pour un marché de travaux, à partir de l’estimation et des offres recevables des concurrents saisis, le simulateur calcule la borne haute maximale qui reste inférieure ou égale au prix de référence recalculé avec votre propre offre, tout en restant au-dessus de l’offre concurrente immédiatement inférieure.'],
      ['Ce simulateur remplace-t-il l’étude de prix réelle ?', 'Non. Il s’agit d’une estimation indicative, à vérifier avec votre comptable. Il sert à tester des scénarios de positionnement. Avant de remettre une offre, vérifiez toujours votre déboursé sec et vos marges réelles sur chaque ligne du bordereau des prix.'],
    ],
  },
  {
    file: 'outils/calculateur-retenue-garantie-btp.html',
    lang: 'fr',
    updated,
    parent: 'outils/index.html',
    crumb: 'Retenue de garantie BTP',
    extraCss,
    extraJs,
    webApp: true,
    title: 'Calculateur retenue de garantie 7 % BTP et décompte | Mosaid',
    description: 'Calculez automatiquement la retenue de garantie (10 % par décompte, plafond 7 % CCAG-T) et le net à payer de chaque décompte provisoire BTP au Maroc.',
    h1: 'Calculateur de retenue de garantie (7 % CCAG-T) et net à payer par décompte',
    lead: 'Automatisez le calcul de la retenue de garantie 7 % BTP sur vos décomptes provisoires successifs au Maroc : prélèvement de 10 % par décompte, arrêt automatique au plafond CCAG-T et net à payer.',
    card: ['Retenue de garantie 7 % BTP', 'Suivi du plafond CCAG-T et net à payer par décompte provisoire.'],
    related: ['logiciel-btp-suivi-chantier.html', 'articles/caution-definitive-retenue-garantie.html', 'outils/simulateur-prix-reference-marches-publics.html'],
    sections: [
      {
        id: 'calculateur',
        h2: 'Simuler vos décomptes provisoires et le plafond de 7 %',
        toc: 'Calculateur',
        body: `<div class="calc" id="calc-rg">
  <div class="calc__grid">
    <div class="calc__field">
      <label for="rg-marche">Montant total du marché (DH TTC)</label>
      <input id="rg-marche" type="text" inputmode="decimal" autocomplete="off" value="1500000">
    </div>
    <div class="calc__field">
      <label for="rg-taux">Taux prélevé par décompte (%)</label>
      <input id="rg-taux" type="text" inputmode="decimal" autocomplete="off" value="10">
      <span class="calc__hint">10 % par défaut (article 64 du CCAG-T).</span>
    </div>
    <div class="calc__field">
      <label for="rg-plafond">Plafond global (% du marché)</label>
      <input id="rg-plafond" type="text" inputmode="decimal" autocomplete="off" value="7">
      <span class="calc__hint">7 % du montant initial du marché (CCAG-T).</span>
    </div>
    <div class="calc__field">
      <label for="rg-tva">Taux de TVA (%)</label>
      <select id="rg-tva">
        <option value="20">20 % (taux le plus courant)</option>
        <option value="14">14 %</option>
        <option value="10">10 %</option>
        <option value="7">7 %</option>
        <option value="0">0 % (sans TVA / exonéré)</option>
      </select>
    </div>
    <div class="calc__field calc__field--full">
      <label>Montants HT des décomptes provisoires successifs (DH)</label>
      <div class="calc__grid" id="rg-rows">
        <div class="calc__row-inline"><label class="sr-only" for="rg-r-1">Décompte 1 HT</label><input id="rg-r-1" type="text" inputmode="decimal" autocomplete="off" data-rg-row value="350000"><button type="button" class="calc__remove" aria-label="Supprimer ce décompte">×</button></div>
        <div class="calc__row-inline"><label class="sr-only" for="rg-r-2">Décompte 2 HT</label><input id="rg-r-2" type="text" inputmode="decimal" autocomplete="off" data-rg-row value="400000"><button type="button" class="calc__remove" aria-label="Supprimer ce décompte">×</button></div>
        <div class="calc__row-inline"><label class="sr-only" for="rg-r-3">Décompte 3 HT</label><input id="rg-r-3" type="text" inputmode="decimal" autocomplete="off" data-rg-row value="350000"><button type="button" class="calc__remove" aria-label="Supprimer ce décompte">×</button></div>
      </div>
      <div class="calc__actions"><button type="button" class="calc__btn" id="rg-add">+ Ajouter un décompte</button></div>
    </div>
  </div>
  <div class="calc__results" id="rg-out" aria-live="polite"></div>
  ${EST}
</div>`,
      },
      {
        id: 'explication',
        h2: 'Comment s’applique la retenue de garantie au Maroc (CCAG-T)',
        toc: 'Règles CCAG-T',
        body: `<p>Dans les marchés publics de travaux régis par le CCAG-T au Maroc, la retenue de garantie est prélevée au taux de <strong>10 % sur le montant de chaque décompte provisoire</strong>. Elle cesse de croître dès que le cumul des sommes retenues atteint <strong>7 % du montant initial du marché</strong> (augmenté le cas échéant des avenants).</p>
<p>Sur le dernier décompte qui franchit ce seuil, seul le reliquat nécessaire pour atteindre 7 % est prélevé. Les décomptes suivants sont ensuite réglés sans nouvelle retenue de garantie. L’entreprise peut également demander à remplacer la retenue de garantie par une caution bancaire personnelle et solidaire.</p>
<p>Pour suivre vos attachements, situations de travaux, décomptes et retenues de garantie sur chaque chantier, découvrez le <a href="logiciel-btp-suivi-chantier.html">logiciel BTP et suivi de chantier Mosaid</a>.</p>`,
      },
    ],
    faq: [
      ['Sur quelle base est calculée la retenue de garantie de 7 % ?', 'Selon le CCAG-T, la retenue est prélevée à raison de 10 % sur les décomptes provisoires jusqu’à atteindre le plafond de 7 % du montant TTC initial du marché (modifié par les éventuels avenants). Vérifiez toujours les clauses particulières de votre CPS.'],
      ['Quand la retenue de garantie est-elle restituée ?', 'La restitution intervient après la réception définitive des travaux (en général douze mois après la réception provisoire), sur présentation du procès-verbal de réception définitive et mainlevée du maître d’ouvrage.'],
      ['Mosaid suit-il les décomptes et retenues de garantie ?', 'Oui, dans la formule Marchés : chaque contrat suit les attachements, situations, décomptes, avances et retenues de garantie à partir des conditions que vous saisissez.'],
    ],
  },
  {
    file: 'outils/simulateur-salaire-net-brut-maroc.html',
    lang: 'fr',
    updated,
    parent: 'outils/index.html',
    crumb: 'Simulateur salaire Maroc 2026',
    extraCss,
    extraJs,
    webApp: true,
    title: 'Simulateur salaire net brut Maroc 2026 : CNSS, AMO, IR | Mosaid',
    description: 'Calculez le salaire net ou brut au Maroc en 2026 : CNSS plafonnée à 6 000 DH, AMO 2,26 %, barème IR 2026 (0 % à 37 %), ancienneté et coût employeur.',
    h1: 'Simulateur de salaire net / brut au Maroc 2026 (CNSS, AMO, IR et coût employeur)',
    lead: 'Utilisez ce simulateur de salaire net au Maroc 2026 pour convertir un brut en net ou un net en brut et estimer le coût total employeur au Maroc : CNSS, AMO, frais professionnels, barème IR, ancienneté et charges de famille.',
    card: ['Simulateur salaire Maroc 2026', 'Calcul brut/net, CNSS, AMO, IR 2026 et coût total employeur.'],
    related: ['logiciel-paie-maroc.html', 'logiciel-erp-maroc.html', 'outils/calculateur-amendes-loi-69-21.html'],
    sections: [
      {
        id: 'simulateur',
        h2: 'Simuler un bulletin de paie marocain 2026',
        toc: 'Simulateur',
        body: `<div class="calc" id="calc-salaire">
  <div class="calc__tabs" role="group" aria-label="Sens de calcul">
    <button type="button" class="calc__tab" data-sal-mode="brut" aria-pressed="true">Brut → Net</button>
    <button type="button" class="calc__tab" data-sal-mode="net" aria-pressed="false">Net → Brut</button>
  </div>
  <div class="calc__grid">
    <div class="calc__field">
      <label id="sal-montant-lbl" for="sal-montant">Salaire de base brut mensuel (DH)</label>
      <input id="sal-montant" type="text" inputmode="decimal" autocomplete="off" value="8000">
    </div>
    <div class="calc__field">
      <label for="sal-anc">Prime d’ancienneté</label>
      <select id="sal-anc">
        <option value="0">Moins de 2 ans (0 %)</option>
        <option value="5">2 à 5 ans (5 %)</option>
        <option value="10">5 à 12 ans (10 %)</option>
        <option value="15">12 à 20 ans (15 %)</option>
        <option value="20">20 à 25 ans (20 %)</option>
        <option value="25">Plus de 25 ans (25 %)</option>
      </select>
    </div>
    <div class="calc__field">
      <label for="sal-primes">Primes imposables (DH)</label>
      <input id="sal-primes" type="text" inputmode="decimal" autocomplete="off" value="0">
    </div>
    <div class="calc__field">
      <label for="sal-exo">Indemnités exonérées (transport, panier — DH)</label>
      <input id="sal-exo" type="text" inputmode="decimal" autocomplete="off" value="500">
    </div>
    <div class="calc__field">
      <label for="sal-pers">Personnes à charge (0 à 6)</label>
      <input id="sal-pers" type="text" inputmode="decimal" autocomplete="off" value="0">
      <span class="calc__hint">50 DH/mois par personne (600 DH/an, plafond 3 600 DH/an en 2026).</span>
    </div>
    <div class="calc__field">
      <label for="sal-cimr">CIMR (part salariale que vous saisissez, optionnel)</label>
      <select id="sal-cimr">
        <option value="0">Non affilié (0 %)</option>
        <option value="3">3 %</option>
        <option value="4.5">4,5 %</option>
        <option value="6">6 %</option>
      </select>
    </div>
  </div>
  <div class="calc__results" id="sal-out" aria-live="polite"></div>
  ${EST}
</div>`,
      },
      {
        id: 'bareme',
        h2: 'Barème IR 2026 et cotisations CNSS / AMO au Maroc',
        toc: 'Barème 2026',
        body: `<p>Ce simulateur applique les paramètres de paie en vigueur au Maroc en 2026 :</p>
<ul><li><strong>CNSS prestations (plafond 6 000 DH/mois) :</strong> 4,48 % part salariale (max 268,80 DH) et 8,98 % part patronale (max 538,80 DH).</li><li><strong>Charges patronales sans plafond :</strong> allocations familiales 6,40 %, taxe de formation professionnelle (TFP) 1,60 %.</li><li><strong>AMO :</strong> 2,26 % part salariale et 4,11 % part patronale (2,26 % + 1,85 % solidarité), sans plafond.</li><li><strong>Frais professionnels :</strong> 35 % si le salaire brut imposable annuel est inférieur ou égal à 78 000 DH, 25 % au-delà, dans la limite de 35 000 DH/an (2 916,67 DH/mois).</li><li><strong>Barème annuel de l’IR 2026 :</strong> 0 % jusqu’à 40 000 DH, 10 % jusqu’à 60 000 DH, 20 % jusqu’à 80 000 DH, 30 % jusqu’à 100 000 DH, 34 % jusqu’à 180 000 DH et 37 % au-delà.</li></ul>
<p class="doc__note">Simulation indicative. Les plafonds d’exonération de certaines indemnités (panier, transport, représentation) diffèrent parfois entre la CNSS et l’IR : validez toujours vos bulletins avec votre comptable.</p>
<p>Pour établir chaque mois vos bulletins de salaire, vos fichiers de virement SIMT 34, vos préparations Damancom e-BDS et votre état 9421, découvrez le <a href="logiciel-paie-maroc.html">logiciel de paie au Maroc Mosaid</a>.</p>`,
      },
    ],
    faq: [
      ['Quels sont les taux CNSS et AMO au Maroc en 2026 ?', 'Pour le salarié : 4,48 % de CNSS plafonnée à 6 000 DH/mois et 2,26 % d’AMO sans plafond. Pour l’employeur : 8,98 % de CNSS plafonnée à 6 000 DH, plus 6,40 % d’allocations familiales, 1,60 % de TFP et 4,11 % d’AMO sans plafond.'],
      ['Quelle est la tranche exonérée d’IR au Maroc en 2026 ?', 'En 2026, le revenu net imposable annuel est exonéré d’IR jusqu’à 40 000 DH (soit 3 333,33 DH par mois), avec un taux marginal maximal de 37 % au-delà de 180 000 DH par an.'],
      ['Comment fonctionne la déduction pour charges de famille ?', 'Chaque personne à charge (conjoint et enfants à charge, dans la limite de 6 personnes) ouvre droit à une réduction d’IR de 50 DH par mois (600 DH par an, soit 3 600 DH maximum par an).'],
    ],
  },
  {
    file: 'outils/calculateur-amendes-loi-69-21.html',
    lang: 'fr',
    updated,
    parent: 'outils/index.html',
    crumb: 'Amendes Loi 69-21',
    extraCss,
    extraJs,
    webApp: true,
    title: 'Calculateur amende loi 69-21 délais de paiement Maroc | Mosaid',
    description: 'Estimez l’amende de retard de paiement de la loi 69-21 au Maroc avec des hypothèses de taux modifiables (taux directeur Bank Al-Maghrib et majoration mensuelle).',
    h1: 'Calculateur d’amendes loi 69-21 (délais de paiement)',
    lead: 'Estimez l’amende de retard de paiement au Maroc en cas de facture fournisseur payée hors délai (loi 69-21), à partir de taux que vous pouvez modifier. Vérifiez le texte en vigueur avant toute décision.',
    card: ['Amendes loi 69-21', 'Estimation avec taux BAM et majoration mensuelle modifiables.'],
    related: ['comptabilite-facturation-maroc.html', 'articles/delais-paiement-relance-impayes.html', 'outils/convertisseur-montant-lettres-ice-tva.html'],
    sections: [
      {
        id: 'calculateur',
        h2: 'Estimer l’amende de retard de paiement (loi 69-21)',
        toc: 'Calculateur',
        body: `<div class="calc" id="calc-loi6921">
  <div class="calc__grid">
    <div class="calc__field">
      <label for="l69-ttc">Montant de la facture (DH TTC)</label>
      <input id="l69-ttc" type="text" inputmode="decimal" autocomplete="off" value="100000">
    </div>
    <div class="calc__field">
      <label for="l69-emit">Date d’émission de la facture</label>
      <input id="l69-emit" type="date" value="2026-08-01">
    </div>
    <div class="calc__field">
      <label for="l69-delai">Délai applicable (jours)</label>
      <select id="l69-delai">
        <option value="60">60 jours (délai légal par défaut)</option>
        <option value="90">90 jours (délai conventionnel)</option>
        <option value="120">120 jours (plafond conventionnel)</option>
      </select>
    </div>
    <div class="calc__field">
      <label for="l69-pay">Date de paiement (ou date d’arrêté)</label>
      <input id="l69-pay" type="date" value="2026-12-06">
    </div>
    <div class="calc__field">
      <label for="l69-bam">Taux directeur Bank Al-Maghrib (%) : hypothèse modifiable</label>
      <input id="l69-bam" type="text" inputmode="decimal" autocomplete="off" value="2.25">
      <span class="calc__hint">Hypothèse de départ appliquée au 1er mois de retard : saisissez le taux en vigueur (bkam.ma). Vérifiez le texte en vigueur.</span>
    </div>
    <div class="calc__field">
      <label for="l69-maj">Majoration par mois de retard supplémentaire (%) : hypothèse modifiable</label>
      <input id="l69-maj" type="text" inputmode="decimal" autocomplete="off" value="0.85">
      <span class="calc__hint">Hypothèse de départ, à vérifier dans la loi 69-21 en vigueur.</span>
    </div>
  </div>
  <div class="calc__results" id="l69-out" aria-live="polite"></div>
  ${EST}
</div>`,
      },
      {
        id: 'regles-69-21',
        h2: 'Hypothèses de calcul de la loi 69-21 (à vérifier)',
        toc: 'Hypothèses',
        body: `<p class="doc__note"><strong>Vérifiez le texte en vigueur</strong> (loi 69-21 au Bulletin officiel, notes de la DGI sur tax.gov.ma) : les points ci-dessous sont les hypothèses de départ du calculateur, pas une lecture juridique de la loi.</p>
<p>La <strong>loi n° 69-21</strong> encadre les délais de paiement entre entreprises au Maroc :</p>
<ul><li><strong>Délai (hypothèse) :</strong> 60 jours par défaut à compter de la date d’émission de la facture, ou 90 à 120 jours si un accord écrit le prévoit.</li><li><strong>Calcul (hypothèse) :</strong> pourcentage appliqué sur le <strong>montant TTC</strong> payé hors délai : taux directeur de Bank Al-Maghrib pour le 1er mois de retard, plus une majoration par mois supplémentaire (0,85 % au départ). Le calculateur compte chaque tranche de 30 jours entamée comme un mois, ce qui simplifie le calendrier de la loi.</li><li><strong>Déclaration :</strong> les modalités et les dates de déclaration ne sont pas calculées ici : consultez les notes de la DGI.</li></ul>
<p class="doc__note">Mosaid recense vos factures fournisseurs dépassant les délais de paiement pour les remettre à votre comptable, mais ne dépose pas la déclaration SIMPL à votre place. Consultez notre <a href="comptabilite-facturation-maroc.html">page Facturation et comptabilité</a>.</p>`,
      },
    ],
    faq: [
      ['Quelles entreprises sont concernées par la loi 69-21 ?', 'Le champ d’application (seuil de chiffre d’affaires, obligations de déclaration) doit être vérifié dans le texte en vigueur et dans les notes de la DGI sur tax.gov.ma. Ce calculateur ne les applique pas à votre place.'],
      ['Ce calcul est-il une base de déclaration ?', 'Non. C’est une estimation indicative à vérifier avec votre comptable et avec le texte en vigueur : les taux saisis sont des hypothèses modifiables.'],
      ['Comment le calculateur traite-t-il 10 jours de retard ?', 'Dans ce modèle, toute tranche de 30 jours de retard entamée compte pour un mois : 10 jours de retard appliquent le taux du 1er mois que vous avez saisi sur le montant TTC.'],
    ],
  },
  {
    file: 'outils/calculateur-devis-marge-btp-atelier.html',
    lang: 'fr',
    updated,
    parent: 'outils/index.html',
    crumb: 'Devis et marge BTP / atelier',
    extraCss,
    extraJs,
    webApp: true,
    title: 'Calculateur devis travaux BTP, atelier et marge nette | Mosaid',
    description: 'Calculez votre déboursé sec, vos chutes de matière, votre prix de revient, votre taux de marge, taux de marque et prix TTC (TVA 20 % / 10 %) au Maroc.',
    h1: 'Calculateur de devis BTP / atelier et marge nette (déboursé sec, chutes et TVA)',
    lead: 'Ce calculateur de devis travaux au Maroc vous aide à chiffrer un chantier ou une fabrication en intégrant vos matières premières, votre pourcentage de chutes, votre main-d’œuvre, vos frais généraux et la TVA (20 % ou 10 %).',
    card: ['Calculateur devis et marge', 'Déboursé sec, chutes, frais généraux, taux de marge et TVA.'],
    related: ['logiciel-gestion-production-atelier.html', 'logiciel-btp-suivi-chantier.html', 'articles/calcul-marge-commerciale.html'],
    sections: [
      {
        id: 'calculateur',
        h2: 'Chiffrer un devis et vérifier votre marge nette',
        toc: 'Calculateur',
        body: `<div class="calc" id="calc-devis">
  <div class="calc__grid">
    <div class="calc__field">
      <label for="dv-mat">Matières premières / fournitures (DH HT)</label>
      <input id="dv-mat" type="text" inputmode="decimal" autocomplete="off" value="45000">
    </div>
    <div class="calc__field">
      <label for="dv-chutes">Taux de chutes / pertes matière (%)</label>
      <input id="dv-chutes" type="text" inputmode="decimal" autocomplete="off" value="8">
    </div>
    <div class="calc__field">
      <label for="dv-heures">Main-d’œuvre (heures estimées)</label>
      <input id="dv-heures" type="text" inputmode="decimal" autocomplete="off" value="120">
    </div>
    <div class="calc__field">
      <label for="dv-tauxh">Coût horaire chargé (DH / heure)</label>
      <input id="dv-tauxh" type="text" inputmode="decimal" autocomplete="off" value="65">
    </div>
    <div class="calc__field">
      <label for="dv-fraisch">Frais de chantier / sous-traitance (DH HT)</label>
      <input id="dv-fraisch" type="text" inputmode="decimal" autocomplete="off" value="5000">
    </div>
    <div class="calc__field">
      <label for="dv-fg">Frais généraux (% du déboursé sec)</label>
      <input id="dv-fg" type="text" inputmode="decimal" autocomplete="off" value="12">
    </div>
    <div class="calc__field">
      <label for="dv-marge">Marge nette visée (% sur prix de revient)</label>
      <input id="dv-marge" type="text" inputmode="decimal" autocomplete="off" value="20">
    </div>
    <div class="calc__field">
      <label for="dv-tva">Taux de TVA Maroc</label>
      <select id="dv-tva">
        <option value="20">20 % (taux normal)</option>
        <option value="14">14 %</option>
        <option value="10">10 %</option>
        <option value="7">7 %</option>
        <option value="0">0 % (sans TVA / exonéré)</option>
      </select>
    </div>
  </div>
  <div class="calc__results" id="dv-out" aria-live="polite"></div>
  ${EST}
</div>`,
      },
      {
        id: 'methode',
        h2: 'Déboursé sec, taux de marge et taux de marque',
        toc: 'Méthode de calcul',
        body: `<p>En BTP comme en atelier (menuiserie aluminium ou bois, métallerie, mobilier), oublier les chutes de matière ou les frais généraux transforme vite un chantier en perte :</p>
<ul><li><strong>Déboursé sec :</strong> matières premières majorées des chutes + main-d’œuvre chargée + frais directs de chantier ou sous-traitance.</li><li><strong>Prix de revient complet :</strong> déboursé sec + quote-part de frais généraux (loyer, électricité, bureau, véhicule).</li><li><strong>Taux de marge vs taux de marque :</strong> le taux de marge rapporte le bénéfice au prix de revient (Bénéfice / Prix de revient), tandis que le taux de marque rapporte le bénéfice au prix de vente HT (Bénéfice / Prix de vente HT).</li></ul>
<p>Pour suivre vos ordres de fabrication, vos consommations réelles de matière et vos prix de revient dans un seul outil, découvrez le <a href="logiciel-gestion-production-atelier.html">logiciel de gestion de production et d’atelier Mosaid</a>.</p>`,
      },
    ],
    faq: [
      ['Quelle est la différence entre taux de marge et taux de marque ?', 'Le taux de marge divise votre bénéfice par votre prix de revient (ex. +20 % au-dessus du coût). Le taux de marque divise ce même bénéfice par le prix de vente HT (soit 16,67 % dans cet exemple).'],
      ['Pourquoi intégrer un pourcentage de chutes dans un devis ?', 'En menuiserie, métallerie, carrelage ou peinture, les découpes et pertes représentent couramment 5 % à 15 % de la matière achetée. Les intégrer dès le déboursé sec évite d’éroder votre marge nette.'],
      ['Quels taux de TVA utiliser pour un devis au Maroc ?', 'Les taux les plus courants sont 20 % (taux normal), 14 %, 10 % et 7 %, ainsi que l’absence de TVA pour les opérations exonérées. Le taux applicable dépend de l’opération : vérifiez-le dans le CGI ou avec votre comptable.'],
    ],
  },
  {
    file: 'outils/convertisseur-montant-lettres-ice-tva.html',
    lang: 'fr',
    updated,
    parent: 'outils/index.html',
    crumb: 'Montant en lettres, ICE et TVA',
    extraCss,
    extraJs,
    webApp: true,
    title: 'Montant en lettres (FR/AR), vérificateur ICE et TVA | Mosaid',
    description: 'Convertissez un montant en dirhams en toutes lettres (français et arabe), vérifiez la clé Modulo 97 d’un ICE marocain à 15 chiffres et calculez la TVA HT/TTC.',
    h1: 'Convertisseur montant en lettres (FR / AR), vérificateur ICE et calculateur TVA',
    lead: 'Trois outils quotidiens gratuits pour la facturation et les chèques : convertisseur de montant en lettres en dirhams (français et arabe), vérificateur d’ICE au Maroc (15 chiffres) et calculateur TVA HT ↔ TTC.',
    card: ['Montant en lettres, ICE & TVA', 'Conversion FR/AR pour chèques et factures, contrôle ICE 15 chiffres et TVA.'],
    related: ['comptabilite-facturation-maroc.html', 'logiciel-cheques-lcn-maroc.html', 'articles/mentions-facture-maroc.html'],
    sections: [
      {
        id: 'kit',
        h2: '1. Convertir un montant en dirhams en toutes lettres (français et arabe)',
        toc: 'Montant en lettres',
        body: `<div class="calc" id="calc-kit">
  <div class="calc__grid">
    <div class="calc__field calc__field--full">
      <label for="kit-amt">Montant en dirhams (DH)</label>
      <input id="kit-amt" type="text" inputmode="decimal" autocomplete="off" value="12450.75">
    </div>
  </div>
  <div class="calc__box">
    <div class="calc__box-head"><span class="calc__box-title">En français</span><button type="button" class="calc__btn" data-copy="kit-fr">Copier</button></div>
    <p id="kit-fr"></p>
  </div>
  <div class="calc__box calc__box--ar">
    <div class="calc__box-head"><span class="calc__box-title">بالعربية (Arabe)</span><button type="button" class="calc__btn" data-copy="kit-ar">Copier</button></div>
    <p id="kit-ar" lang="ar" dir="rtl"></p>
  </div>
  ${EST}

  <h3 id="verificateur-ice">2. Vérificateur d’ICE marocain (15 chiffres — clé Modulo 97)</h3>
  <div class="calc__grid">
    <div class="calc__field calc__field--full">
      <label for="kit-ice">Numéro ICE à vérifier</label>
      <input id="kit-ice" type="text" inputmode="numeric" maxlength="20" value="123456789000014" placeholder="Ex. 123456789000014 (numéro fictif)">
    </div>
  </div>
  <div id="kit-ice-out" aria-live="polite"></div>
  ${EST}

  <h3 id="calculateur-tva">3. Calculateur TVA Maroc (HT ↔ TTC)</h3>
  <div class="calc__grid">
    <div class="calc__field">
      <label for="kit-tva-mode">Sens de conversion</label>
      <select id="kit-tva-mode">
        <option value="ht">HT → TTC</option>
        <option value="ttc">TTC → HT</option>
      </select>
    </div>
    <div class="calc__field">
      <label for="kit-tva-amt">Montant (DH)</label>
      <input id="kit-tva-amt" type="text" inputmode="decimal" autocomplete="off" value="10000">
    </div>
    <div class="calc__field">
      <label for="kit-tva-rate">Taux de TVA</label>
      <select id="kit-tva-rate">
        <option value="20">20 % (taux normal)</option>
        <option value="14">14 %</option>
        <option value="10">10 %</option>
        <option value="7">7 %</option>
        <option value="0">0 % (sans TVA / exonéré)</option>
      </select>
    </div>
  </div>
  <div class="calc__results" id="kit-tva-out" aria-live="polite"></div>
  ${EST}
</div>`,
      },
      {
        id: 'automatiser',
        h2: 'Arrêter la saisie manuelle sur vos factures et vos chèques',
        toc: 'Automatiser',
        body: `<p>Un ICE mal saisi ou un montant mal recopié en lettres peut bloquer le règlement d’une facture ou entraîner le rejet d’un chèque. Pour vérifier l’existence officielle d’un ICE, consultez toujours le portail public <strong>ice.gov.ma</strong> : le contrôle Modulo 97 vérifie uniquement l’absence de faute de frappe.</p>
<p>Dans Mosaid, vos <a href="comptabilite-facturation-maroc.html">factures clients</a> impriment automatiquement votre ICE, votre IF, votre RC et la TVA, et le module <a href="logiciel-cheques-lcn-maroc.html">Chèques et LCN</a> imprime vos chèques sur vos formules bancaires avec le montant en lettres en français ou en arabe.</p>`,
      },
    ],
    faq: [
      ['Le vérificateur ICE confirme-t-il que l’entreprise existe ?', 'Non. Il vérifie que le numéro compte bien 15 chiffres et que les deux derniers chiffres correspondent à la clé de contrôle Modulo 97, ce qui détecte la majorité des fautes de frappe. Pour vérifier l’identité légale de l’entreprise, consultez ice.gov.ma.'],
      ['Comment est structuré un ICE au Maroc ?', 'Les 9 premiers chiffres identifient l’entreprise, les 4 suivants désignent l’établissement (0000 pour le siège social) et les 2 derniers forment la clé de contrôle Modulo 97.'],
      ['Peut-on imprimer un chèque avec le montant en lettres en arabe ou en français dans Mosaid ?', 'Oui. Le module Chèques et LCN (inclus dans les formules Pro et Marchés) génère un PDF à taille réelle calibré pour votre imprimante, avec le montant en chiffres et en toutes lettres en français ou en arabe.'],
    ],
  },
];

const HUB = {
  file: 'outils/index.html',
  lang: 'fr',
  updated,
  crumb: 'Outils gratuits',
  extraCss,
  title: 'Outils et calculateurs gratuits pour PME au Maroc | Mosaid',
  description: '6 calculateurs gratuits sans inscription pour les PME au Maroc : prix de référence 2-22-431, retenue de garantie 7 %, salaire 2026, loi 69-21, devis et ICE.',
  h1: 'Outils et calculateurs gratuits pour les PME au Maroc',
  lead: 'Six outils gratuits pour les PME au Maroc, sans inscription et sans suivi, conçus pour le quotidien des gérants, comptables et conducteurs de travaux.',
  card: ['Outils et calculateurs gratuits', '6 calculateurs Maroc : marchés publics, BTP, paie 2026, loi 69-21, devis et ICE.'],
  related: ['logiciel-erp-maroc.html', 'comptabilite-facturation-maroc.html', 'logiciel-marches-publics-maroc.html'],
  sections: [
    {
      id: 'liste',
      h2: 'Choisissez votre calculateur',
      toc: 'Calculateurs',
      body: `<p>Tous les calculs s’effectuent directement dans votre navigateur : aucune donnée saisie n’est envoyée ni stockée sur nos serveurs.</p>
<ul class="outils-grid">
  <li><a class="outils-card" href="outils/simulateur-prix-reference-marches-publics.html"><span class="outils-card__tag">Marchés publics</span><strong>Simulateur de prix de référence (décret 2-22-431)</strong><span>Calculez les seuils 20 % / 25 %, le prix de référence P et votre fenêtre gagnante.</span></a></li>
  <li><a class="outils-card" href="outils/calculateur-retenue-garantie-btp.html"><span class="outils-card__tag">BTP &amp; Chantiers</span><strong>Calculateur de retenue de garantie 7 % (CCAG-T)</strong><span>Suivez le prélèvement de 10 % par décompte, le plafond de 7 % et le net à payer.</span></a></li>
  <li><a class="outils-card" href="outils/simulateur-salaire-net-brut-maroc.html"><span class="outils-card__tag">Paie Maroc 2026</span><strong>Simulateur salaire net / brut, CNSS, AMO et IR 2026</strong><span>Conversion brut ↔ net, ancienneté, charges de famille et coût total employeur.</span></a></li>
  <li><a class="outils-card" href="outils/calculateur-amendes-loi-69-21.html"><span class="outils-card__tag">Facturation &amp; DGI</span><strong>Calculateur d’amendes loi 69-21 (délais de paiement)</strong><span>Estimez l’amende de retard avec des taux modifiables (hypothèses à vérifier).</span></a></li>
  <li><a class="outils-card" href="outils/calculateur-devis-marge-btp-atelier.html"><span class="outils-card__tag">Atelier &amp; BTP</span><strong>Calculateur de devis, chutes et marge nette</strong><span>Déboursé sec, chutes matière, frais généraux, taux de marge, taux de marque et TVA.</span></a></li>
  <li><a class="outils-card" href="outils/convertisseur-montant-lettres-ice-tva.html"><span class="outils-card__tag">Factures &amp; Chèques</span><strong>Montant en lettres (FR / AR), vérificateur ICE et TVA</strong><span>Conversion en dirhams français/arabe, contrôle ICE 15 chiffres Modulo 97 et TVA HT/TTC.</span></a></li>
</ul>`,
    },
    {
      id: 'pourquoi',
      h2: 'Des outils autonomes reliés à votre gestion quotidienne',
      toc: 'À propos',
      body: `<p>Ces calculateurs répondent aux questions ponctuelles des PME marocaines : vérifier un prix de référence avant un dépôt sur marchespublics.gov.ma, simuler un recrutement au barème IR 2026, contrôler une retenue de garantie ou relire un chèque en lettres.</p>
<p>Lorsque vous souhaitez réunir vos devis, vos factures, vos stocks, vos chantiers, votre paie, vos chèques et vos marchés publics au même endroit sans ressaisie, vous pouvez essayer <a href="logiciel-erp-maroc.html">Mosaid gratuitement pendant 30 jours</a>.</p>`,
    },
  ],
  faq: [
    ['Faut-il créer un compte pour utiliser ces calculateurs ?', 'Non. Les six calculateurs sont gratuits, ouverts sans inscription et sans carte bancaire.'],
    ['Les chiffres que je saisis sont-ils enregistrés par Mosaid ?', 'Non. Tous les calculs tournent localement dans votre navigateur ; aucune donnée saisie dans les simulateurs n’est envoyée à un serveur.'],
  ],
};

export default [HUB, ...TOOLS];
