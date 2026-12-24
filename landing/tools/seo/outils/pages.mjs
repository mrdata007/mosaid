// Free no-signup interactive calculators under /outils/ (French).
// Built by landing/tools/seo/build.mjs via template.mjs (uses ../outils.css and ../outils.js).
// The stamp duty calculator (SEO plan step 3) is in timbre-page.mjs.
import TIMBRE from './timbre-page.mjs';
const updated = '2026-12-09';
const extraCss = ['outils.css'];
const extraJs = ['words.js', 'outils.js'];
const EST = '<p class="calc__disclaimer">Estimation indicative, à vérifier avec votre comptable.</p>';
// One call to action right under each tool's result (static HTML, works without JavaScript).
const CTA = `<div class="calc__cta">
    <p class="calc__cta-q">Vous voulez automatiser ce calcul chaque mois pour toute votre entreprise ?</p>
    <a class="calc__cta-btn" href="https://mosaid.ma/inscription/">Testez Mosaid</a>
    <p class="calc__cta-note">Essai gratuit 7 jours (200 Crédits IA inclus, sans carte bancaire).</p>
  </div>`;

// One field of the free invoice generator form (outils/generateur-facture-gratuit.html). The ids are read by landing/outils-facture.js.
const fa = (id, label, { type = 'text', ph = '', full = false, req = false, mode = '', max = 120, area = false, hint = '' } = {}) =>
  `<div class="calc__field${full ? ' calc__field--full' : ''}"><label for="fa-${id}">${label}</label>${
    area
      ? `<textarea id="fa-${id}" data-f="${id}" rows="2" maxlength="${max}" autocomplete="off" placeholder="${ph}"${req ? ' data-req' : ''}></textarea>`
      : `<input id="fa-${id}" data-f="${id}" type="${type}" maxlength="${max}" autocomplete="off"${mode ? ` inputmode="${mode}"` : ''} placeholder="${ph}"${req ? ' data-req' : ''}>`
  }<span class="calc__hint inv-hint" id="fa-${id}-h">${hint}</span></div>`;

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
  ${CTA}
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
    modified: '2026-12-23',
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
        <option value="14">14 % (avant 2026)</option>
        <option value="10">10 %</option>
        <option value="7">7 % (avant 2026)</option>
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
  ${CTA}
  ${EST}
</div>`,
      },
      {
        id: 'explication',
        h2: 'Comment s’applique la retenue de garantie au Maroc (CCAG-T)',
        toc: 'Règles CCAG-T',
        body: `<p>Dans les marchés publics de travaux régis par le CCAG-T au Maroc, la retenue de garantie est prélevée au taux de <strong>10 % sur le montant de chaque décompte provisoire</strong>. Elle cesse de croître dès que le cumul des sommes retenues atteint <strong>7 % du montant initial du marché</strong> (augmenté le cas échéant des avenants).</p>
<p>Sur le dernier décompte qui franchit ce seuil, seul le reliquat nécessaire pour atteindre 7 % est prélevé. Les décomptes suivants sont ensuite réglés sans nouvelle retenue de garantie. L’entreprise peut également demander à remplacer la retenue de garantie par une caution bancaire personnelle et solidaire.</p>
<p>Pour suivre vos attachements, situations de travaux, décomptes et retenues de garantie sur chaque chantier, découvrez le <a href="logiciel-btp-suivi-chantier.html">logiciel BTP et suivi de chantier Mosaid</a>. Pour calculer la révision des prix sur vos décomptes, utilisez aussi notre <a href="guides/revision-prix-marches-btp-index-bat6.html">barème d’indexation et calculateur BAT6 / TR 2026</a>.</p>`,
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
    updated: '2026-12-20',
    modified: '2026-12-24',
    parent: 'outils/index.html',
    crumb: 'Simulateur salaire Maroc 2027',
    extraCss,
    extraJs,
    webApp: true,
    title: 'Calculateur salaire net brut Maroc 2026–2027 (IR) | Mosaid',
    description: 'Calculez le salaire net ou brut au Maroc en 2026 et 2027 (loi de finances 2027) : CNSS, AMO 2,26 %, barème IR 0 % à 37 %, ancienneté et coût employeur.',
    h1: 'Simulateur de salaire net / brut au Maroc 2027 (CNSS, AMO, IR et coût employeur)',
    lead: 'Utilisez ce simulateur de salaire net au Maroc 2026 et 2027 pour convertir un brut en net ou un net en brut et estimer le coût total employeur au Maroc : CNSS, AMO, frais professionnels, barème IR, ancienneté et charges de famille.',
    card: ['Simulateur salaire Maroc 2027', 'Calcul brut/net, CNSS, AMO, IR 2026 et 2027 et coût total employeur.'],
    related: ['logiciel-paie-maroc.html', 'guides/paie-marocaine-2026-cnss-amo-damancom.html', 'logiciel-erp-maroc.html'],
    sections: [
      {
        id: 'simulateur',
        h2: 'Simuler un bulletin de paie marocain',
        toc: 'Simulateur',
        body: `<div class="calc" id="calc-salaire">
  <div class="calc__tabs" role="group" aria-label="Sens de calcul">
    <button type="button" class="calc__tab" data-sal-mode="brut" aria-pressed="true">Brut → Net</button>
    <button type="button" class="calc__tab" data-sal-mode="net" aria-pressed="false">Net → Brut</button>
  </div>
  <div class="calc__grid">
    <div class="calc__field">
      <label for="sal-annee">Année de paie</label>
      <select id="sal-annee" autocomplete="off">
        <option value="2026">2026 (jusqu’au 31 décembre 2026)</option>
        <option value="2027">2027 (à partir du 1er janvier 2027)</option>
      </select>
    </div>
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
      <span class="calc__hint">Par personne et par an : 600 DH en 2026 (plafond 3 600 DH), 700 DH en 2027 (plafond 4 200 DH).</span>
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
  ${CTA}
  ${EST}
</div>`,
      },
      {
        id: 'bareme',
        h2: 'Barème IR 2027 et 2026, cotisations CNSS / AMO au Maroc',
        toc: 'Barèmes',
        body: `<p>Ce simulateur applique, selon l’année choisie, les paramètres de paie suivants. Les taux CNSS et AMO de 2026 sont repris pour 2027.</p>
<ul><li><strong>CNSS prestations (plafond 6 000 DH/mois) :</strong> 4,48 % part salariale (max 268,80 DH) et 8,98 % part patronale (max 538,80 DH).</li><li><strong>Charges patronales sans plafond :</strong> allocations familiales 6,40 %, taxe de formation professionnelle (TFP) 1,60 %.</li><li><strong>AMO :</strong> 2,26 % part salariale et 4,11 % part patronale (2,26 % + 1,85 % solidarité), sans plafond.</li><li><strong>Frais professionnels 2027 :</strong> 45 %, dans la limite de 35 000 DH/an (2 916,67 DH/mois).</li><li><strong>Frais professionnels 2026 :</strong> 35 % si le salaire brut imposable annuel est inférieur ou égal à 78 000 DH, 25 % au-delà, dans la même limite.</li><li><strong>Barème annuel de l’IR 2027 (loi de finances 2027) :</strong> 0 % jusqu’à 60 000 DH, 10 % jusqu’à 80 000 DH, 20 % jusqu’à 100 000 DH, 34 % jusqu’à 180 000 DH et 37 % au-delà.</li><li><strong>Barème annuel de l’IR 2026 :</strong> 0 % jusqu’à 40 000 DH, 10 % jusqu’à 60 000 DH, 20 % jusqu’à 80 000 DH, 30 % jusqu’à 100 000 DH, 34 % jusqu’à 180 000 DH et 37 % au-delà.</li></ul>
<p class="doc__note">Simulation indicative. Les plafonds d’exonération de certaines indemnités (panier, transport, représentation) diffèrent parfois entre la CNSS et l’IR : validez toujours vos bulletins avec votre comptable.</p>
<p>Pour établir chaque mois vos bulletins de salaire, vos fichiers de virement SIMT 34, vos préparations Damancom e-BDS et votre état 9421, découvrez le <a href="logiciel-paie-maroc.html">logiciel de paie au Maroc Mosaid</a>.</p>`,
      },
    ],
    faq: [
      ['Quels sont les taux CNSS et AMO au Maroc ?', 'Pour le salarié : 4,48 % de CNSS plafonnée à 6 000 DH/mois et 2,26 % d’AMO sans plafond. Pour l’employeur : 8,98 % de CNSS plafonnée à 6 000 DH, plus 6,40 % d’allocations familiales, 1,60 % de TFP et 4,11 % d’AMO sans plafond.'],
      ['Quelle est la tranche exonérée d’IR au Maroc en 2027 ?', 'En 2027, le revenu net imposable annuel est exonéré d’IR jusqu’à 60 000 DH (soit 5 000 DH par mois), contre 40 000 DH en 2026, avec un taux marginal maximal de 37 % au-delà de 180 000 DH par an.'],
      ['Comment fonctionne la déduction pour charges de famille ?', 'Chaque personne à charge (conjoint et enfants à charge, dans la limite de 6 personnes) ouvre droit à une réduction d’IR de 700 DH par an en 2027 (4 200 DH maximum), contre 600 DH par an en 2026 (3 600 DH maximum).'],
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
  ${CTA}
  ${EST}
</div>`,
      },
      {
        id: 'regles-69-21',
        h2: 'Hypothèses de calcul de la loi 69-21 (à vérifier)',
        toc: 'Hypothèses',
        body: `<p class="doc__note"><strong>Vérifiez le texte en vigueur</strong> (loi 69-21 au Bulletin officiel, notes de la DGI sur tax.gov.ma) : les points ci-dessous sont les hypothèses de départ du calculateur, pas une lecture juridique de la loi.</p>
<p>La <strong>loi n° 69-21</strong> encadre les délais de paiement entre entreprises au Maroc :</p>
<ul><li><strong>Délai (hypothèse) :</strong> 60 jours par défaut à compter de la date d’émission de la facture, ou 90 à 120 jours si un accord écrit le prévoit.</li><li><strong>Calcul (hypothèse) :</strong> pourcentage appliqué sur le <strong>montant TTC</strong> payé hors délai : taux directeur de Bank Al-Maghrib pour le 1er mois de retard, plus une majoration par mois supplémentaire (0,85 % au départ). Le calculateur compte chaque tranche de trente jours entamée comme un mois, ce qui simplifie le calendrier de la loi.</li><li><strong>Déclaration :</strong> les modalités et les dates de déclaration ne sont pas calculées ici : consultez les notes de la DGI.</li></ul>
<p class="doc__note">Mosaid recense vos factures fournisseurs dépassant les délais de paiement pour les remettre à votre comptable, mais ne dépose pas la déclaration SIMPL à votre place. Consultez notre <a href="guides/loi-69-21-delais-paiement-simpl-maroc.html">guide loi 69-21 et déclaration SIMPL</a> et notre <a href="comptabilite-facturation-maroc.html">page Facturation et comptabilité</a>.</p>`,
      },
    ],
    faq: [
      ['Quelles entreprises sont concernées par la loi 69-21 ?', 'Le champ d’application (seuil de chiffre d’affaires, obligations de déclaration) doit être vérifié dans le texte en vigueur et dans les notes de la DGI sur tax.gov.ma. Ce calculateur ne les applique pas à votre place.'],
      ['Ce calcul est-il une base de déclaration ?', 'Non. C’est une estimation indicative à vérifier avec votre comptable et avec le texte en vigueur : les taux saisis sont des hypothèses modifiables.'],
      ['Comment le calculateur traite-t-il 10 jours de retard ?', 'Dans ce modèle, toute tranche de trente jours de retard entamée compte pour un mois : 10 jours de retard appliquent le taux du 1er mois que vous avez saisi sur le montant TTC.'],
    ],
  },
  {
    file: 'outils/calculateur-devis-marge-btp-atelier.html',
    lang: 'fr',
    updated,
    modified: '2026-12-23',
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
        <option value="14">14 % (avant 2026)</option>
        <option value="10">10 %</option>
        <option value="7">7 % (avant 2026)</option>
        <option value="0">0 % (sans TVA / exonéré)</option>
      </select>
    </div>
  </div>
  <div class="calc__results" id="dv-out" aria-live="polite"></div>
  ${CTA}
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
      ['Quels taux de TVA utiliser pour un devis au Maroc ?', 'Depuis le 1er janvier 2026, les taux sont 20 % (taux normal) et 10 %, ainsi que l’absence de TVA pour les opérations exonérées. Le calculateur garde 14 % et 7 % au choix pour les factures datées d’avant 2026. Le taux applicable dépend de l’opération : vérifiez-le dans le CGI ou avec votre comptable.'],
    ],
  },
  {
    file: 'outils/convertisseur-montant-lettres-ice-tva.html',
    lang: 'fr',
    updated,
    modified: '2026-12-23',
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
        <option value="14">14 % (avant 2026)</option>
        <option value="10">10 %</option>
        <option value="7">7 % (avant 2026)</option>
        <option value="0">0 % (sans TVA / exonéré)</option>
      </select>
    </div>
  </div>
  <div class="calc__results" id="kit-tva-out" aria-live="polite"></div>
  ${CTA}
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
  {
    file: 'outils/calculateur-prix-de-revient-atelier.html',
    lang: 'fr',
    updated,
    modified: '2026-12-23',
    parent: 'outils/index.html',
    crumb: 'Prix de revient atelier',
    extraCss,
    extraJs: ['words.js', 'cost.js', 'outils.js'],
    webApp: true,
    title: 'Calculateur prix de revient atelier (coût de revient) | Mosaid',
    description: 'Calculez le prix de revient d’un lot : matières avec chutes, main-d’œuvre, machine, frais généraux, prix de vente selon la marge visée et prix TTC. Gratuit.',
    h1: 'Calculateur de prix de revient d’atelier (coût de revient par lot et par unité)',
    lead: 'Saisissez les matières, la main-d’œuvre, la machine, les frais généraux, la sous-traitance et l’emballage d’un lot : l’outil donne le coût total HT, le coût par unité, le prix de vente pour la marge visée et le prix TTC. Gratuit, sans inscription, tout se calcule dans votre navigateur.',
    card: ['Prix de revient atelier', 'Coût de revient par lot et par unité, prix de vente selon la marge visée, prix TTC.'],
    related: ['logiciel-gestion-production-atelier.html', 'outils/calculateur-devis-marge-btp-atelier.html', 'articles/calcul-marge-commerciale.html'],
    sections: [
      {
        id: 'calculateur',
        h2: 'Calculer le coût de revient d’un lot et le prix de vente',
        toc: 'Calculateur',
        body: `<div class="calc" id="calc-pr">
  <p class="calc__hint">Les valeurs affichées au départ sont un exemple aux chiffres inventés : remplacez-les par les vôtres. Montants en dirhams hors taxes, virgule ou point acceptés.</p>
  <noscript><p class="calc__status calc__status--warn"><strong>JavaScript est nécessaire</strong> pour que le calcul s’affiche.</p></noscript>
  <fieldset class="calc__set">
    <legend>Le lot</legend>
    <div class="calc__grid">
      <div class="calc__field">
        <label for="pr2-qty">Quantité produite (unités)</label>
        <input id="pr2-qty" type="text" inputmode="decimal" autocomplete="off" value="12">
        <span class="calc__hint">Le coût par unité est le coût total divisé par cette quantité.</span>
      </div>
    </div>
  </fieldset>
  <fieldset class="calc__set">
    <legend>Matières premières</legend>
    <div id="pr2-mats"></div>
    <div class="calc__actions"><button type="button" class="calc__btn" id="pr2-add">+ Ajouter une matière</button></div>
    <span class="calc__hint">Chute : pourcentage de matière achetée en plus de la quantité utile (8 % de chute sur 24 unités = 25,92 unités payées).</span>
  </fieldset>
  <fieldset class="calc__set">
    <legend>Main-d’œuvre, machine et autres coûts</legend>
    <div class="calc__grid">
      <div class="calc__field">
        <label for="pr2-lmode">Main-d’œuvre comptée en</label>
        <select id="pr2-lmode"><option value="heures">Heures</option><option value="jours" selected>Jours</option></select>
      </div>
      <div class="calc__field">
        <label for="pr2-lqty" id="pr2-lqty-l">Nombre de jours pour le lot</label>
        <input id="pr2-lqty" type="text" inputmode="decimal" autocomplete="off" value="2">
      </div>
      <div class="calc__field">
        <label for="pr2-lrate" id="pr2-lrate-l">Coût par jour chargé (DH)</label>
        <input id="pr2-lrate" type="text" inputmode="decimal" autocomplete="off" value="480">
      </div>
      <div class="calc__field">
        <label for="pr2-machine">Machine et énergie pour le lot (DH)</label>
        <input id="pr2-machine" type="text" inputmode="decimal" autocomplete="off" value="150">
      </div>
      <div class="calc__field">
        <label for="pr2-sub">Sous-traitance (DH)</label>
        <input id="pr2-sub" type="text" inputmode="decimal" autocomplete="off" value="300">
      </div>
      <div class="calc__field">
        <label for="pr2-pack">Emballage et transport (DH)</label>
        <input id="pr2-pack" type="text" inputmode="decimal" autocomplete="off" value="120">
      </div>
      <div class="calc__field">
        <label for="pr2-omode">Frais généraux saisis en</label>
        <select id="pr2-omode"><option value="pct" selected>Pourcentage des coûts directs</option><option value="fixed">Montant fixe (DH)</option></select>
      </div>
      <div class="calc__field">
        <label for="pr2-oval" id="pr2-oval-l">Frais généraux (% des coûts directs)</label>
        <input id="pr2-oval" type="text" inputmode="decimal" autocomplete="off" value="12">
        <span class="calc__hint">Coûts directs : matières, main-d’œuvre, machine, sous-traitance, emballage.</span>
      </div>
    </div>
  </fieldset>
  <fieldset class="calc__set">
    <legend>Prix de vente</legend>
    <div class="calc__grid">
      <div class="calc__field">
        <label for="pr2-mmode">Le pourcentage visé est un</label>
        <select id="pr2-mmode"><option value="margin" selected>Taux de marge sur le prix de vente</option><option value="markup">Taux de majoration sur le coût de revient</option></select>
        <span class="calc__hint">Sur le prix de vente : 25 % veut dire que 25 % du prix HT est votre bénéfice. Sur le coût : 25 % veut dire coût × 1,25.</span>
      </div>
      <div class="calc__field">
        <label for="pr2-m">Pourcentage visé (%)</label>
        <input id="pr2-m" type="text" inputmode="decimal" autocomplete="off" value="25">
      </div>
      <div class="calc__field">
        <label for="pr2-tva">Taux de TVA appliqué au prix</label>
        <select id="pr2-tva">
          <option value="20" selected>20 %</option>
          <option value="14">14 % (avant 2026)</option>
          <option value="10">10 %</option>
          <option value="7">7 % (avant 2026)</option>
          <option value="0">0 %</option>
        </select>
        <span class="calc__hint">Vous choisissez le taux : l’outil ne dit pas lequel s’applique à votre produit.</span>
      </div>
    </div>
  </fieldset>
  <div class="calc__results" id="pr2-out" aria-live="polite"></div>
  ${CTA}
  ${EST}
</div>`,
      },
      {
        id: 'methode',
        h2: 'Comment calculer un prix de revient en atelier',
        toc: 'Méthode',
        body: `<p>Le prix de revient (ou coût de revient) est ce que coûte une fabrication avant tout bénéfice. Le calculateur le construit en cinq étapes, que vous pouvez aussi refaire dans une fiche de coût de revient sur Excel.</p>
<ol><li><strong>Les matières avec leurs chutes.</strong> Pour chaque matière, multipliez la quantité utile par le prix d’achat hors taxes, puis ajoutez le pourcentage de chute. Une plaque découpée ou un profilé coupé laisse des déchets que vous avez pourtant payés.</li><li><strong>La main-d’œuvre.</strong> Nombre d’heures (ou de jours) du lot multiplié par le coût horaire (ou journalier) chargé : salaire, charges sociales et part de congés, pas seulement le salaire net.</li><li><strong>La machine et l’énergie, la sous-traitance, l’emballage et le transport.</strong> Ce sont des coûts directs du lot : ajoutez-les tels quels.</li><li><strong>Les frais généraux.</strong> Loyer, électricité du local, véhicule, bureau : répartissez-les sur vos fabrications, soit par un pourcentage des coûts directs, soit par un montant fixe par lot.</li><li><strong>Le total, puis le coût par unité.</strong> Le coût total du lot divisé par la quantité produite donne votre coût de revient unitaire. Si la quantité est zéro, l’outil n’affiche pas de coût par unité.</li></ol>
<h3>Marge sur le prix de vente ou majoration sur le coût</h3>
<p>Deux manières de lire un même pourcentage donnent deux prix différents. Un <strong>taux de marge sur le prix de vente</strong> (appelé aussi taux de marque) divise le bénéfice par le prix de vente HT : prix = coût ÷ (1 − taux). Un <strong>taux de majoration sur le coût</strong> (le « taux de marge » au sens commercial courant) divise le bénéfice par le coût de revient : prix = coût × (1 + taux). Avec un coût de 200 DH et 20 %, le premier donne 250 DH et le second 240 DH. L’outil montre les deux prix côte à côte, ainsi que l’autre taux équivalent pour le prix retenu, afin d’éviter de confondre une marge de 25 % et un coefficient de 1,25.</p>
<p>La TVA s’ajoute en dernier sur le prix hors taxes, au taux que vous choisissez. Toutes les lignes sont arrondies au centime.</p>
<h3>Les oublis qui faussent un prix de revient</h3>
<p>Trois oublis reviennent souvent dans les ateliers. Le premier est la chute : acheter 24 profilés pour en utiliser 24 n’arrive jamais. Le deuxième est le coût horaire : un salaire net divisé par les heures sous-estime ce que coûte vraiment une personne, car les charges sociales et les jours non travaillés pèsent aussi. Le troisième est le petit coût de fin de chaîne : le transport, l’emballage ou un passage chez un sous-traitant, que l’on retrouve seulement au moment de la facture. Relisez votre dernier lot terminé avec ces trois questions, puis comparez le coût calculé au coût réellement dépensé : l’écart indique quel poste corriger.</p>`,
      },
      {
        id: 'exemple',
        h2: 'Exemple chiffré : un lot de 12 portes d’atelier (chiffres inventés)',
        toc: 'Exemple',
        body: `<p class="doc__note">Chiffres inventés pour l’exemple. Ils ne décrivent aucun client réel ni aucun prix du marché.</p>
<div class="calc__table-wrap"><table class="calc__table">
<thead><tr><th>Poste</th><th class="num">Montant (DH HT)</th></tr></thead>
<tbody>
<tr><td>Profilés : 24 × 85 DH, chute 8 %</td><td class="num">2 203,20</td></tr>
<tr><td>Quincaillerie : 30 × 14 DH, chute 5 %</td><td class="num">441,00</td></tr>
<tr><td>Main-d’œuvre : 2 jours × 480 DH</td><td class="num">960,00</td></tr>
<tr><td>Machine et énergie</td><td class="num">150,00</td></tr>
<tr><td>Sous-traitance (laquage)</td><td class="num">300,00</td></tr>
<tr><td>Emballage et transport</td><td class="num">120,00</td></tr>
<tr><td>Coûts directs</td><td class="num">4 174,20</td></tr>
<tr><td>Frais généraux 12 % des coûts directs</td><td class="num">500,90</td></tr>
<tr><td><strong>Coût total du lot</strong></td><td class="num"><strong>4 675,10</strong></td></tr>
<tr><td><strong>Coût par unité (12 portes)</strong></td><td class="num"><strong>389,59</strong></td></tr>
<tr><td>Prix de vente HT, marge de 25 % sur le prix</td><td class="num">6 233,47</td></tr>
<tr><td>Prix de vente HT, majoration de 25 % sur le coût</td><td class="num">5 843,88</td></tr>
<tr><td>TVA 20 % sur 6 233,47</td><td class="num">1 246,69</td></tr>
<tr><td><strong>Prix TTC du lot (marge de 25 %)</strong></td><td class="num"><strong>7 480,16</strong></td></tr>
</tbody></table></div>
<p>Le même 25 % donne donc 6 233,47 DH ou 5 843,88 DH selon qu’on le lit sur le prix ou sur le coût. Dans le premier cas, la porte coûte 389,59 DH et se vend 519,46 DH HT. Un prix de revient juste ne dit rien sur le marché : comparez-le ensuite aux prix de vos concurrents.</p>
<p>Ce calcul porte sur un lot. Pour suivre les consommations réelles de matière et le temps passé fabrication par fabrication, découvrez le <a href="logiciel-gestion-production-atelier.html">logiciel de gestion de production d’atelier Mosaid</a> ; vous pouvez <a href="logiciel-erp-maroc.html">l’essayer gratuitement pendant 7 jours</a>. Pour chiffrer un devis de chantier, voir aussi le <a href="outils/calculateur-devis-marge-btp-atelier.html">calculateur de devis BTP et atelier</a>.</p>`,
      },
    ],
    faq: [
      ['Quelle est la différence entre prix de revient et prix de vente ?', 'Le prix de revient est ce que coûte la fabrication (matières, main-d’œuvre, machine, frais généraux). Le prix de vente ajoute votre bénéfice, puis la TVA pour obtenir le prix TTC.'],
      ['Comment intégrer les chutes de matière dans le coût de revient ?', 'Pour chaque matière, ajoutez au coût de la quantité utile le pourcentage de matière perdue à la découpe. Dans l’outil, une chute de 8 % sur une matière à 1 000 DH donne 1 080 DH.'],
      ['Taux de marge ou taux de majoration : lequel saisir ?', 'Les deux sont proposés. Le taux de marge sur le prix de vente rapporte le bénéfice au prix HT ; la majoration rapporte le bénéfice au coût de revient. Pour un même pourcentage, le prix obtenu est plus élevé avec la marge sur le prix. L’outil affiche les deux résultats.'],
      ['Comment répartir les frais généraux sur un lot ?', 'Deux options sont disponibles : un pourcentage des coûts directs (méthode simple) ou un montant fixe par lot. Le bon pourcentage se déduit de vos dépenses annuelles de structure divisées par vos coûts directs annuels : demandez conseil à votre comptable.'],
      ['Quel taux de TVA choisir ?', 'Depuis le 1er janvier 2026, les taux sont 20 % (taux normal) et 10 %, et 0 % pour une vente sans TVA ou exonérée. Le calculateur garde 14 % et 7 % au choix pour les factures datées d’avant 2026, et applique le taux que vous sélectionnez. Il ne détermine pas le taux de votre produit : vérifiez-le dans le CGI ou avec votre comptable.'],
      ['Mes chiffres sont-ils enregistrés ?', 'Non. Le calcul se fait dans votre navigateur ; aucune valeur saisie n’est envoyée à un serveur ni conservée.'],
    ],
  },
  {
    file: 'outils/calculateur-tva-marge.html',
    lang: 'fr',
    updated,
    modified: '2026-12-23',
    parent: 'outils/index.html',
    crumb: 'TVA et marge commerciale',
    extraCss,
    extraJs: ['words.js', 'margin.js', 'outils.js'],
    webApp: true,
    title: 'Calculateur TVA et marge commerciale (HT, TTC) | Mosaid',
    description: 'Passez du HT au TTC avec les taux de TVA du Maroc (20, 14, 10, 7, 0 %), puis calculez prix de vente, marge en DH, taux de marge, taux de marque et coefficient.',
    h1: 'Calculateur TVA et marge commerciale : HT, TTC, taux de marque et coefficient',
    lead: 'Deux calculs gratuits pour fixer vos prix : convertir un montant HT en TTC (ou l’inverse) avec les cinq taux de TVA en vigueur au Maroc, puis trouver votre prix de vente à partir du prix d’achat et d’une marge visée, ou mesurer la marge d’un prix déjà fixé.',
    card: ['Calculateur TVA et marge', 'HT ↔ TTC, prix de vente, marge en DH, taux de marge, taux de marque et coefficient.'],
    related: ['articles/calcul-marge-commerciale.html', 'outils/calculateur-devis-marge-btp-atelier.html', 'outils/calculateur-prix-de-revient-atelier.html'],
    sections: [
      {
        id: 'tva',
        h2: '1. Convertir un montant HT en TTC (ou TTC en HT)',
        toc: 'HT ↔ TTC',
        body: `<div class="calc" id="calc-tva">
  <div class="calc__grid">
    <div class="calc__field">
      <label for="tv-mode">Sens de conversion</label>
      <select id="tv-mode">
        <option value="ht">HT → TTC</option>
        <option value="ttc">TTC → HT</option>
      </select>
    </div>
    <div class="calc__field">
      <label for="tv-amt">Montant (DH)</label>
      <input id="tv-amt" type="text" inputmode="decimal" autocomplete="off" value="1000">
    </div>
    <div class="calc__field">
      <label for="tv-rate">Taux de TVA</label>
      <select id="tv-rate">
        <option value="20">20 % (taux normal)</option>
        <option value="14">14 % (avant 2026)</option>
        <option value="10">10 %</option>
        <option value="7">7 % (avant 2026)</option>
        <option value="0">0 % (sans TVA / exonéré)</option>
      </select>
    </div>
  </div>
  <div class="calc__results" id="tv-out" aria-live="polite"></div>
  ${EST}
</div>`,
      },
      {
        id: 'marge',
        h2: '2. Calculer un prix de vente et une marge à partir du prix d’achat',
        toc: 'Prix de vente et marge',
        body: `<div class="calc" id="calc-tm">
  <div class="calc__grid">
    <div class="calc__field calc__field--full">
      <label for="tm-mode">Que voulez-vous calculer ?</label>
      <select id="tm-mode">
        <option value="margin">Mon prix de vente, avec un taux de marge visé (sur le prix d’achat)</option>
        <option value="markup">Mon prix de vente, avec un taux de marque visé (sur le prix de vente)</option>
        <option value="coef">Mon prix de vente, avec un coefficient visé</option>
        <option value="prices">Ma marge, avec un prix de vente déjà fixé</option>
      </select>
    </div>
    <div class="calc__field">
      <label for="tm-cost">Prix d’achat HT (DH)</label>
      <input id="tm-cost" type="text" inputmode="decimal" autocomplete="off" value="80">
    </div>
    <div class="calc__field" id="tm-value-field">
      <label for="tm-value" id="tm-value-label">Taux de marge visé (%)</label>
      <input id="tm-value" type="text" inputmode="decimal" autocomplete="off" value="25">
      <span class="calc__hint" id="tm-value-hint">Marge divisée par le prix d’achat. 25 % sur 80 DH donne 100 DH HT.</span>
    </div>
    <div class="calc__field" id="tm-price-field" hidden>
      <label for="tm-price">Prix de vente HT (DH)</label>
      <input id="tm-price" type="text" inputmode="decimal" autocomplete="off" value="100">
    </div>
    <div class="calc__field">
      <label for="tm-vat">Taux de TVA</label>
      <select id="tm-vat">
        <option value="20">20 % (taux normal)</option>
        <option value="14">14 % (avant 2026)</option>
        <option value="10">10 %</option>
        <option value="7">7 % (avant 2026)</option>
        <option value="0">0 % (sans TVA / exonéré)</option>
      </select>
    </div>
  </div>
  <div class="calc__results" id="tm-out" aria-live="polite"></div>
  ${CTA}
  ${EST}
</div>`,
      },
      {
        id: 'formules',
        h2: 'Taux de marge, taux de marque, coefficient : les trois formules',
        toc: 'Formules',
        body: `<p>Avec le même prix d’achat et le même prix de vente, on peut annoncer trois pourcentages ou nombres différents. Tous partent de la <strong>marge en dirhams</strong> : prix de vente HT moins prix d’achat HT.</p>
<ul>
<li><strong>Taux de marge</strong> = marge ÷ prix d’achat HT. Prix de vente HT = prix d’achat × (1 + taux de marge).</li>
<li><strong>Taux de marque</strong> = marge ÷ prix de vente HT. Prix de vente HT = prix d’achat ÷ (1 − taux de marque). Il reste toujours inférieur à 100 %.</li>
<li><strong>Coefficient</strong> = prix de vente HT ÷ prix d’achat HT. Prix de vente HT = prix d’achat × coefficient.</li>
</ul>
<div class="calc__table-wrap"><table class="calc__table">
<thead><tr><th>Exemple, achat à 80 DH HT</th><th class="num">Valeur</th></tr></thead>
<tbody>
<tr><td>Prix de vente HT</td><td class="num">100,00 DH</td></tr>
<tr><td>Marge en DH</td><td class="num">20,00 DH</td></tr>
<tr><td>Taux de marge (20 ÷ 80)</td><td class="num">25,00 %</td></tr>
<tr><td>Taux de marque (20 ÷ 100)</td><td class="num">20,00 %</td></tr>
<tr><td>Coefficient (100 ÷ 80)</td><td class="num">1,25</td></tr>
<tr><td>Prix TTC à 20 %</td><td class="num">120,00 DH</td></tr>
</tbody></table></div>
<p>Pour fixer le prix, partez de ce que vous voulez garder et vérifiez toujours quel pourcentage est annoncé : 25 % de marge et 25 % de marque ne donnent pas le même prix. L’article <a href="articles/calcul-marge-commerciale.html">Calcul de la marge commerciale</a> détaille la différence et l’effet d’une remise. Pour un devis de chantier ou d’atelier, utilisez le <a href="outils/calculateur-devis-marge-btp-atelier.html">calculateur de devis</a>.</p>
<p>La marge calculée ici ne tient pas compte de vos frais généraux, de vos remises ni de vos retours : c’est une marge sur achat, pas votre bénéfice.</p>`,
      },
    ],
    faq: [
      ['Quels sont les taux de TVA proposés dans ce calculateur ?', '20 % (taux normal), 10 %, et 0 % pour une vente sans TVA ou exonérée. Les taux de 14 % et 7 % ont pris fin le 1er janvier 2026 : ils restent au choix pour les factures datées d’avant 2026. Le calculateur applique le taux que vous choisissez. Il ne détermine pas le taux de votre produit : vérifiez-le dans le CGI ou avec votre comptable.'],
      ['Quelle différence entre taux de marge et taux de marque ?', 'Le taux de marge rapporte la marge au prix d’achat ; le taux de marque la rapporte au prix de vente HT. Sur un achat à 80 DH vendu 100 DH HT, la marge est de 20 DH : 25 % en taux de marge, 20 % en taux de marque. Le coefficient, ici 1,25, est le prix de vente divisé par le prix d’achat.'],
      ['Comment passer d’un prix TTC à un prix HT ?', 'Divisez le TTC par 1 plus le taux de TVA : 120 DH TTC à 20 % donnent 100 DH HT. Choisissez « TTC → HT » dans le premier calculateur. Le résultat est arrondi au centime, et le HT plus la TVA donne toujours exactement le TTC.'],
    ],
  },
  {
    file: 'outils/generateur-facture-gratuit.html',
    lang: 'fr',
    updated: '2026-12-09',
    parent: 'outils/index.html',
    crumb: 'Générateur de facture',
    extraCss: ['outils.css', 'outils-facture.css'],
    extraJs: ['words.js', 'invoice.js', 'outils-facture.js'],
    webApp: true,
    title: 'Générateur de facture gratuit (Maroc) | Mosaid',
    description: 'Créez une facture avec ICE, IF, RC, TVA par taux et montant en lettres, puis imprimez-la ou enregistrez-la en PDF. Gratuit, sans compte, dans votre navigateur.',
    h1: 'Générateur de facture gratuit (Maroc)',
    lead: 'Remplissez votre facture avec les mentions habituelles (ICE, IF, RC…), ajoutez vos lignes avec leur TVA, puis imprimez-la ou enregistrez-la en PDF. Gratuit, sans compte : tout se fait dans votre navigateur et rien n’est envoyé.',
    card: ['Générateur de facture gratuit', 'Facture avec ICE, IF, RC, TVA par taux et montant en lettres, à imprimer ou à enregistrer en PDF.'],
    related: ['comptabilite-facturation-maroc.html', 'articles/mentions-facture-maroc.html', 'outils/convertisseur-montant-lettres-ice-tva.html'],
    sections: [
      {
        id: 'generateur',
        h2: 'Remplir et imprimer votre facture',
        toc: 'Générateur',
        body: `<div class="calc inv" id="calc-facture">
  <div class="inv__form">
    <p class="calc__hint">Tout se passe dans votre navigateur : rien n’est envoyé, aucun cookie n’est ajouté par cet outil et il ne contacte aucun autre site. Votre brouillon reste sur cet appareil, vous pouvez l’effacer à tout moment.</p>
    <noscript><p class="calc__status calc__status--warn"><strong>JavaScript est nécessaire</strong> pour que le générateur fonctionne.</p></noscript>

    <fieldset class="calc__set">
      <legend>Vendeur (vous)</legend>
      <div class="calc__grid">
        ${fa('s-name', 'Raison sociale ou nom', { req: true, full: true, ph: 'Ex. Société Exemple SARL' })}
        ${fa('s-addr', 'Adresse', { area: true, full: true, max: 240, ph: 'Rue, ville' })}
        ${fa('s-ice', 'ICE (15 chiffres)', { mode: 'numeric', max: 24, ph: '15 chiffres', hint: 'Identifiant commun de l’entreprise.' })}
        ${fa('s-if', 'Identifiant fiscal (IF)', { mode: 'numeric', max: 20 })}
        ${fa('s-rc', 'Registre du commerce (RC)', { max: 30, ph: 'Numéro' })}
        ${fa('s-rcville', 'Ville du RC', { max: 40, ph: 'Ex. Casablanca' })}
        ${fa('s-tp', 'Taxe professionnelle (patente)', { max: 30 })}
        ${fa('s-cnss', 'CNSS', { max: 30 })}
        ${fa('s-tel', 'Téléphone (facultatif)', { type: 'tel', max: 30 })}
        ${fa('s-mail', 'E-mail (facultatif)', { type: 'email', max: 80 })}
        <div class="calc__field calc__field--full">
          <label for="fa-logo">Logo (facultatif)</label>
          <input id="fa-logo" type="file" accept="image/png,image/jpeg,image/webp">
          <span class="calc__hint" id="fa-logo-h">Lu dans votre navigateur depuis votre disque, jamais envoyé. PNG, JPEG ou WebP, 2 Mo au maximum.</span>
          <div class="calc__actions inv__logo-actions"><button type="button" class="calc__btn" id="fa-logo-clear" hidden>Retirer le logo</button></div>
        </div>
      </div>
    </fieldset>

    <fieldset class="calc__set">
      <legend>Client</legend>
      <div class="calc__grid">
        ${fa('c-name', 'Nom ou raison sociale', { req: true, full: true })}
        ${fa('c-addr', 'Adresse', { area: true, full: true, max: 240 })}
        ${fa('c-ice', 'ICE du client (15 chiffres)', { mode: 'numeric', max: 24, ph: '15 chiffres', hint: 'Demandez-le au client, sur un document officiel.' })}
      </div>
    </fieldset>

    <fieldset class="calc__set">
      <legend>La facture</legend>
      <div class="calc__grid">
        ${fa('i-num', 'Numéro de facture', { req: true, max: 30, ph: 'Ex. FA-2026-0001', hint: 'Une série continue, sans trou.' })}
        ${fa('i-date', 'Date', { type: 'date', req: true, max: 10 })}
        ${fa('i-due', 'Échéance (facultatif)', { type: 'date', max: 10 })}
        <div class="calc__field">
          <label for="fa-i-pay">Mode de règlement</label>
          <select id="fa-i-pay" data-f="i-pay">
            <option value="">Non précisé</option>
            <option value="Virement bancaire">Virement bancaire</option>
            <option value="Chèque">Chèque</option>
            <option value="Espèces">Espèces</option>
            <option value="LCN (lettre de change normalisée)">LCN (lettre de change normalisée)</option>
          </select>
          <span class="calc__hint inv-hint" id="fa-i-pay-h"></span>
        </div>
        ${fa('i-rib', 'RIB du vendeur (facultatif)', { full: true, mode: 'numeric', max: 40, ph: '24 chiffres', hint: 'Affiché sous le mode de règlement.' })}
      </div>
    </fieldset>

    <fieldset class="calc__set">
      <legend>Lignes de la facture</legend>
      <div id="fa-lines"></div>
      <div class="calc__actions"><button type="button" class="calc__btn" id="fa-add">+ Ajouter une ligne</button></div>
      <p class="calc__hint">Montants en dirhams hors taxes, virgule ou point acceptés. Vous choisissez le taux de TVA de chaque ligne : l’outil ne dit pas lequel s’applique à votre produit ou service.</p>
    </fieldset>

    <fieldset class="calc__set">
      <legend>Note et options</legend>
      <div class="calc__grid">
        ${fa('i-note', 'Note sous la facture (facultatif)', { area: true, full: true, max: 400, ph: 'Conditions de paiement, mention d’exonération… à vérifier avec votre comptable', hint: '' })}
        <div class="calc__field calc__field--full"><label class="inv__check"><input type="checkbox" id="fa-ar" data-f="ar"> Ajouter aussi le montant en lettres en arabe</label></div>
      </div>
    </fieldset>

    <div class="calc__actions">
      <button type="button" class="calc__btn calc__btn--primary" id="fa-print">Imprimer / Enregistrer en PDF</button>
      <button type="button" class="calc__btn" id="fa-clear">Effacer</button>
    </div>
    <p class="inv__status" id="fa-status" role="status" aria-live="polite"></p>
  </div>

  <h3 class="inv__prev-h">Aperçu de la facture</h3>
  <div class="inv-sheet" id="fa-sheet" role="region" aria-label="Aperçu de la facture"></div>

  <aside class="inv-cta" aria-label="Mosaid">
    <p class="inv-cta__q">Vous voulez automatiser ce calcul chaque mois pour toute votre entreprise ?</p>
    <a class="btn btn--primary btn--lg" href="https://mosaid.ma/inscription/">Testez Mosaid</a>
    <p class="inv-cta__note">Essai gratuit 7 jours (200 Crédits IA inclus, sans carte bancaire).</p>
  </aside>
  ${EST}
</div>`,
      },
      {
        id: 'mentions',
        h2: 'Ce que contient la facture générée',
        toc: 'Contenu',
        body: `<p>La facture porte les informations qu’une facture de vente au Maroc affiche en général : l’identité du vendeur avec son ICE, son identifiant fiscal (IF), son registre du commerce (RC) avec la ville et sa taxe professionnelle ; le nom, l’adresse et l’ICE du client ; le numéro et la date ; chaque ligne avec sa quantité, son prix hors taxes et sa TVA ; le total hors taxes, la TVA par taux et le total toutes taxes comprises ; le montant en lettres ; le mode de règlement.</p>
<p>L’ICE doit compter 15 chiffres : l’outil vérifie leur nombre et la clé de contrôle, ce qui repère une faute de frappe. Il ne vérifie pas que l’entreprise existe : pour cela, consultez le portail public ice.gov.ma. Il ne choisit pas le taux de TVA, ne tient pas votre série de numéros et ne transmet rien à l’administration.</p>
<p>La liste détaillée, ligne par ligne, est dans l’article <a href="articles/mentions-facture-maroc.html">les mentions d’une facture au Maroc</a>. Faites relire votre modèle par votre comptable avant de l’envoyer à vos clients : les mentions dépendent de votre statut et de l’opération.</p>`,
      },
      {
        id: 'confidentialite',
        h2: 'Vos données restent sur votre appareil',
        toc: 'Confidentialité',
        body: `<p>Cette page calcule et affiche la facture dans votre navigateur. Ni les montants, ni les noms, ni les numéros saisis ne sont envoyés à Mosaid ou à un autre site. Le logo choisi sur votre disque est lu sur place, puis réduit pour l’aperçu.</p>
<p>Pour que vous retrouviez votre brouillon à la prochaine visite, la page le garde dans le stockage local de ce navigateur, sur cet appareil seulement (pas de cookie). Le bouton « Effacer » supprime ce brouillon. Sur un ordinateur partagé, cliquez dessus avant de partir.</p>
<p>Pour enregistrer un PDF, cliquez sur « Imprimer / Enregistrer en PDF », puis choisissez « Enregistrer au format PDF » comme imprimante. Seule la facture est imprimée, pas le reste de la page.</p>`,
      },
      {
        id: 'automatiser',
        h2: 'Quand une facture saisie à la main ne suffit plus',
        toc: 'Aller plus loin',
        body: `<p>Un modèle rempli à chaque vente reste un travail répété : ressaisir le client, recopier les prix, tenir la <a href="articles/numerotation-factures-maroc.html">numérotation continue des factures</a> à la main. Quand vos factures se comptent par dizaines, Mosaid garde vos fiches clients, vos devis, vos bons de livraison et vos factures au même endroit, avec une numérotation continue : voir la page <a href="comptabilite-facturation-maroc.html">comptabilité et facturation au Maroc</a>.</p>`,
      },
    ],
    faq: [
      ['Faut-il créer un compte pour faire une facture ?', 'Non. Le générateur est gratuit, sans inscription et sans carte bancaire : vous remplissez les champs, puis vous imprimez ou vous enregistrez la facture en PDF.'],
      ['Mes informations sont-elles envoyées quelque part ?', 'Non. Tout se calcule dans votre navigateur. Le brouillon est gardé dans le stockage local de cet appareil, et le bouton « Effacer » le supprime.'],
      ['Comment obtenir la facture en PDF ?', 'Cliquez sur « Imprimer / Enregistrer en PDF », puis choisissez « Enregistrer au format PDF » à la place de l’imprimante. Seule la facture, au format A4, est imprimée.'],
    ],
  },
];

const HUB = {
  file: 'outils/index.html',
  lang: 'fr',
  updated: '2026-12-17',
  modified: '2026-12-24',
  crumb: 'Outils gratuits',
  extraCss,
  title: 'Outils et calculateurs gratuits pour PME au Maroc | Mosaid',
  description: 'Outils gratuits pour PME au Maroc : facture, prix de référence, révision BAT6, retenue de garantie, salaire 2026–2027, loi 69-21, droit de timbre, TVA.',
  h1: 'Outils et calculateurs gratuits pour les PME au Maroc',
  lead: 'Onze outils gratuits pour les PME au Maroc, sans inscription et sans suivi, conçus pour le quotidien des gérants, comptables et conducteurs de travaux.',
  card: ['Outils et calculateurs gratuits', '11 outils Maroc : facture, marchés publics, révision BAT6, BTP, paie 2026–2027, loi 69-21, timbre, devis, coût, TVA et marge.'],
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
  <li><a class="outils-card" href="outils/simulateur-salaire-net-brut-maroc.html"><span class="outils-card__tag">Paie Maroc 2026–2027</span><strong>Simulateur salaire net / brut, CNSS, AMO et IR 2026–2027</strong><span>Conversion brut ↔ net, barèmes IR 2026 et loi de finances 2027, ancienneté et coût total employeur.</span></a></li>
  <li><a class="outils-card" href="guides/revision-prix-marches-btp-index-bat6.html"><span class="outils-card__tag">BTP &amp; Index 2026</span><strong>Calculateur de révision des prix et barème d’indexation BAT6 / TR</strong><span>Index globaux officiels du ministère de l’Équipement, calculateur P = P0 × (k + a × I/I0) et modèle Excel.</span></a></li>
  <li><a class="outils-card" href="outils/calculateur-amendes-loi-69-21.html"><span class="outils-card__tag">Facturation &amp; DGI</span><strong>Calculateur d’amendes loi 69-21 (délais de paiement)</strong><span>Estimez l’amende de retard avec des taux modifiables (hypothèses à vérifier).</span></a></li>
  <li><a class="outils-card" href="outils/calculateur-devis-marge-btp-atelier.html"><span class="outils-card__tag">Atelier &amp; BTP</span><strong>Calculateur de devis, chutes et marge nette</strong><span>Déboursé sec, chutes matière, frais généraux, taux de marge, taux de marque et TVA.</span></a></li>
  <li><a class="outils-card" href="outils/calculateur-prix-de-revient-atelier.html"><span class="outils-card__tag">Atelier &amp; fabrication</span><strong>Calculateur de prix de revient d’atelier</strong><span>Coût de revient par lot et par unité, prix de vente selon la marge visée, prix TTC.</span></a></li>
  <li><a class="outils-card" href="outils/convertisseur-montant-lettres-ice-tva.html"><span class="outils-card__tag">Factures &amp; Chèques</span><strong>Montant en lettres (FR / AR), vérificateur ICE et TVA</strong><span>Conversion en dirhams français/arabe, contrôle ICE 15 chiffres Modulo 97 et TVA HT/TTC.</span></a></li>
  <li><a class="outils-card" href="outils/calculateur-tva-marge.html"><span class="outils-card__tag">Prix &amp; marges</span><strong>Calculateur TVA et marge commerciale</strong><span>HT ↔ TTC aux cinq taux de TVA, prix de vente, marge en DH, taux de marge, taux de marque et coefficient.</span></a></li>
  <li><a class="outils-card" href="outils/calculateur-droit-de-timbre-maroc.html"><span class="outils-card__tag">Fiscalité 2026</span><strong>Calculateur du droit de timbre 0,25 % (espèces)</strong><span>Droit de timbre sur les factures réglées en espèces (CGI 2026, article 252-I-B) et registre Excel mensuel.</span></a></li>
  <li><a class="outils-card" href="outils/generateur-facture-gratuit.html"><span class="outils-card__tag">Facturation</span><strong>Générateur de facture gratuit (Maroc)</strong><span>Facture avec ICE, IF, RC, TVA par taux et montant en lettres, à imprimer ou à enregistrer en PDF.</span></a></li>
</ul>`,
    },
    {
      id: 'pourquoi',
      h2: 'Des outils autonomes reliés à votre gestion quotidienne',
      toc: 'À propos',
      body: `<p>Ces calculateurs répondent aux questions ponctuelles des PME marocaines : vérifier un prix de référence avant un dépôt sur marchespublics.gov.ma, simuler un recrutement au barème IR 2026 ou 2027, contrôler une retenue de garantie ou relire un chèque en lettres.</p>
<p>Lorsque vous souhaitez réunir vos devis, vos factures, vos stocks, vos chantiers, votre paie, vos chèques et vos marchés publics au même endroit sans ressaisie, vous pouvez essayer <a href="logiciel-erp-maroc.html">Mosaid gratuitement pendant 7 jours</a>.</p>`,
    },
  ],
  faq: [
    ['Faut-il créer un compte pour utiliser ces outils ?', 'Non. Les onze outils sont gratuits, ouverts sans inscription et sans carte bancaire.'],
    ['Les chiffres que je saisis sont-ils enregistrés par Mosaid ?', 'Non. Tous les calculs tournent localement dans votre navigateur ; aucune donnée saisie dans les simulateurs n’est envoyée à un serveur.'],
  ],
};

export default [HUB, ...TOOLS, TIMBRE];
