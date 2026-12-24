// SEO plan 2026-12-17, step 6: make each French "logiciel ..." page worth ranking for a buying search.
// Added on top of fr.mjs and fr-money.mjs by enrichBuy(): one real app screen, the Mosaid Finance section (small "Beta" tag),
// the prices of tarifs.html, buyer questions and the "Créer mon compte" steps. Same rules as fr.mjs: only what a customer can
// use today (docs/seo/README.md); prices and trial wording exactly as on tarifs.html and inscription/; no customer, rating or
// figure invented; each page keeps one distinct search target (TARGET below, checked by buy.test.mjs).

import { fig } from './shots.mjs';
import { PRICE } from './fr-money.mjs';

// Mosaid Finance is in Beta: the name always carries the small "Beta" tag (no circumflex).
const FINANCE_NAME = '<bdi dir="ltr">Mosaid Finance</bdi> <small class="tag-beta">Beta</small>';

/** The Mosaid Finance section; `hook` is one sentence that ties it to the page's trade. Facts from mosaid-finance.html. */
const finance = (hook) => ({
  id: 'mosaid-finance', h2: `${FINANCE_NAME} : la trésorerie de la semaine`, toc: 'Mosaid Finance (Beta)',
  body: `<p>${hook} ${FINANCE_NAME} lit les pièces déjà saisies dans Mosaid et répond à une question simple : aurez-vous de quoi payer vendredi ?</p>
<ul><li><strong>Synthèse hebdomadaire</strong> : factures fournisseurs à payer cette semaine, factures clients impayées plus de 45 jours après leur échéance, et, si le portefeuille est activé, chèques et LCN à encaisser et LCN émises à décaisser ;</li><li><strong>Créances clients</strong> : le solde par client et par document, les jours de retard et un brouillon de relance que vous adaptez et envoyez vous-même ;</li><li><strong>Chèques et LCN</strong> : les effets en attente séparés de ceux dont le rejet a été enregistré ;</li><li><strong>Prévision de trésorerie sur 13 semaines</strong>, avec et sans les encaissements attendus.</li></ul>
<p>Les pages disponibles dépendent de la formule et des droits de chacun. Mosaid Finance est en version Beta : dans les entreprises où elle est activée, le propriétaire et les personnes qui disposent des droits financiers l’ouvrent. Détail des quatre vues : <a href="mosaid-finance.html">Mosaid Finance</a>.</p>`,
});

/** How to start: the sign-up form of inscription/ and the trial wording of tarifs.html. */
const steps = (first) => ({
  id: 'creer-compte', h2: 'Créer mon compte : démarrer l’essai gratuit', toc: 'Créer mon compte',
  body: `<ol><li><strong>Remplissez le formulaire</strong> « Créer mon compte » : nom de l’entreprise, ICE (15 chiffres), métier principal, ville, langue de l’application, puis nom du gérant, e-mail professionnel et téléphone.</li><li><strong>Confirmez votre adresse e-mail</strong> avec le lien reçu, choisissez votre mot de passe et votre code PIN.</li><li><strong>${first}</strong></li><li><strong>Décidez après l’essai</strong> : sans abonnement, le compte reste en lecture seule pendant trente jours avant verrouillage, et vos données sont conservées.</li></ol>
<p>Essai gratuit 7 jours (200 Crédits IA inclus, sans carte bancaire). Pour vous abonner, consultez les <a href="tarifs.html">tarifs</a>.</p>
<div class="doc__actions"><a class="btn btn--primary btn--lg" href="inscription/" data-cta="signup">Créer mon compte</a></div>`,
});

/** One real screen of the app, in its own short section. */
const screen = (id, h2, toc, text, shotName, caption) => ({ id, h2, toc, body: `<p>${text}</p>`, image: fig(shotName, caption) });

// The one search each page aims at: it must appear in the title (checked by buy.test.mjs).
export const TARGET = {
  'logiciel-erp-maroc.html': 'ERP Maroc',
  'logiciel-btp-suivi-chantier.html': 'ERP BTP Maroc',
  'comptabilite-facturation-maroc.html': 'Logiciel de facturation au Maroc',
  'logiciel-gestion-stock-achats.html': 'gestion de stock au Maroc',
  'logiciel-gestion-commerciale-negoce.html': 'gestion commerciale au Maroc',
  'logiciel-gestion-production-atelier.html': 'GPAO Maroc',
  'logiciel-marches-publics-maroc.html': 'marchés publics Maroc',
  'logiciel-paie-maroc.html': 'paie au Maroc',
  'logiciel-cheques-lcn-maroc.html': 'chèques et LCN au Maroc',
};

const BUY = {
  'logiciel-erp-maroc.html': {
    before: { prix: [finance('Un ERP sert aussi à savoir où en est l’argent.')] },
    end: [steps('Commencez par vos données de base')],
    faq: [],
  },

  'logiciel-btp-suivi-chantier.html': {
    title: 'ERP BTP Maroc : logiciel de chantier et pointage | Mosaid',
    description: 'ERP BTP au Maroc : chantiers, pointage des ouvriers sur téléphone, matériaux, stock de chantier et situations de travaux. Dès 799 DH HT par mois.',
    h1: 'ERP et logiciel BTP au Maroc : chantiers, pointage, matériaux et situations de travaux',
    after: { pointage: [screen('ecran-chantiers', 'L’écran des chantiers dans Mosaid', 'Écran des chantiers', 'Chaque chantier en cours a sa carte : son avancement, sa ville, son équipe, sa date et les demandes de matériaux en attente. Le bouton « Demander du matériel » ouvre la demande depuis la carte.', 'chantiers', 'Les chantiers en cours d’une entreprise de démonstration (Données fictives).')] },
    before: { prix: [finance('Sur un chantier, les situations sont payées tard et les fournisseurs n’attendent pas.')] },
    end: [steps('Ouvrez votre premier chantier')],
    faq: [],
  },

  'comptabilite-facturation-maroc.html': {
    after: { exemple: [screen('ecran-facture', 'Une facture dans Mosaid, payée en partie', 'Écran d’une facture', 'Une facture comptabilisée montre le montant dû, l’échéance, le total hors taxes, la TVA et ce qui a déjà été payé. Depuis la même page, vous l’envoyez par e-mail, téléchargez son XML (UBL 2.1) ou créez un avoir.', 'facture', 'Une facture client payée en partie (Données fictives).')] },
    before: { prix: [finance('Une facture émise n’est pas encore de l’argent en banque.')] },
    end: [steps('Émettez votre prochaine facture')],
    faq: [],
  },

  'logiciel-gestion-stock-achats.html': {
    description: 'Logiciel de gestion de stock au Maroc : dépôts, transferts, lots, inventaires, stock minimum, commandes et réceptions fournisseurs. Dès 299 DH HT/mois.',
    before: { prix: [finance('Le stock immobilise de l’argent, et chaque commande fournisseur arrive un jour à échéance.')] },
    end: [steps('Importez vos articles et vos quantités de départ')],
    faq: [],
  },

  'logiciel-gestion-commerciale-negoce.html': {
    after: { 'circuit-vente': [screen('ecran-commandes', 'Les bons de commande dans Mosaid', 'Écran des commandes', 'La liste des bons de commande donne pour chaque commande le client, la date, le total et le statut de facturation, avec le total hors taxes et TTC de la sélection en haut de l’écran.', 'commandes', 'Les bons de commande clients d’une entreprise de démonstration (Données fictives).')] },
    before: { prix: [finance('Vendre à crédit, c’est aussi suivre ce qui reste à encaisser.')] },
    end: [steps('Faites votre premier devis')],
    faq: [],
  },

  'logiciel-gestion-production-atelier.html': {
    after: { ordres: [screen('ecran-ordres', 'Les ordres de fabrication dans Mosaid', 'Écran des ordres', 'La liste des ordres de fabrication montre la référence, la date de début, le produit, la quantité, l’état des composants et le statut de chaque ordre. Les consommations à valider et l’atelier en direct sont à un clic.', 'fabrication', 'Les ordres de fabrication d’un atelier de démonstration (Données fictives).')] },
    before: { prix: [finance('Un atelier avance les matières avant d’être payé.')] },
    end: [steps('Lancez votre premier ordre de fabrication')],
    faq: [],
  },

  'logiciel-marches-publics-maroc.html': {
    title: 'Logiciel marchés publics Maroc : appels d’offres | Mosaid',
    end: [
      PRICE('Les dossiers d’appel d’offres, les cautions, le bordereau des prix, les contrats et les décomptes sont dans la formule Marchés.', 'Pour répondre aux appels d’offres, prenez la formule Marchés à 1 600 DH HT par mois.'),
      finance('Entre le décompte et le paiement d’un marché public, il faut tenir la trésorerie.'),
      steps('Ouvrez le dossier de votre prochain appel d’offres'),
    ],
    faq: [
      ['Mosaid suit-il les cautions jusqu’à la mainlevée ?', 'Oui. Le registre des cautions indique pour chaque garantie le marché, le montant, la banque et son état : en cours, libérée ou saisie. Mosaid suit vos cautions ; il n’émet aucune garantie bancaire.'],
      ['Peut-on importer le bordereau des prix depuis Excel ?', 'Oui. Vous saisissez le bordereau des prix ou vous l’importez depuis Excel, vous complétez vos prix unitaires, puis vous sortez le document en PDF.'],
      ['Mosaid fait-il la veille des appels d’offres sur le portail ?', 'Non. La veille automatique du portail ne fait pas partie de l’offre aujourd’hui. Vous ajoutez les avis qui vous intéressent ; les recommandations sur ces avis sont en pilote, activées à la demande.'],
    ],
  },

  'logiciel-paie-maroc.html': {
    after: { calcul: [screen('ecran-pointage', 'Du pointage sur téléphone à la paie', 'Pointage et paie', 'Pour les salariés payés à la journée, le chef de chantier fait l’appel sur son téléphone : chaque ouvrier est marqué présent, en demi-journée ou absent. Une fois la feuille validée par le bureau, les jours validés servent au calcul du bulletin.', 'site', 'L’appel du jour depuis un téléphone (Données fictives).')] },
    end: [
      PRICE('La paie est dans les formules Pro et Marchés. Elle n’est pas incluse dans la formule Basic.', 'Pour faire la paie, prenez au moins la formule Pro à 799 DH HT par mois.'),
      finance('Les salaires sont souvent la plus grosse sortie du mois.'),
      steps('Importez vos salariés'),
    ],
    faq: [
      ['Peut-on payer des ouvriers à la journée ou à l’heure ?', 'Oui. Le module Paie couvre les salariés payés au mois, à la journée ou à l’heure. Le travail à la tâche et le régime agricole SMAG ne sont pas couverts.'],
      ['Peut-on reprendre ses salariés depuis Excel ?', 'Oui. Les salariés s’importent depuis Excel ou CSV, avec un contrôle des lignes avant validation. L’import guidé est inclus dans toutes les formules.'],
      ['Que ne couvre pas le module Paie aujourd’hui ?', 'Le compteur automatique de solde de congés, les indemnités de fin de contrat et soldes de tout compte, les indemnités journalières maladie, maternité et accident du travail, les contrats spéciaux (ANAPEC, stagiaires, CFC) et le régime agricole SMAG.'],
    ],
  },

  'logiciel-cheques-lcn-maroc.html': {
    after: { portefeuille: [screen('ecran-portefeuille', 'Le portefeuille de chèques et LCN dans Mosaid', 'Écran du portefeuille', 'Le portefeuille classe les titres par état : en portefeuille, déposé, encaissé. Chaque carte montre le client, le numéro du chèque ou de la LCN, l’échéance, le montant et les jours de retard ; les totaux en portefeuille et impayés sont en haut.', 'portefeuille', 'Le portefeuille de chèques et LCN d’une entreprise de démonstration (Données fictives).')] },
    end: [
      PRICE('Le portefeuille de chèques et LCN est dans les formules Pro et Marchés.', 'Pour suivre vos chèques et LCN, prenez au moins la formule Pro à 799 DH HT par mois.'),
      finance('Un chèque déposé peut encore être rejeté : la trésorerie doit le savoir.'),
      steps('Enregistrez les chèques et LCN que vous avez en main'),
    ],
    faq: [
      ['Comment suivre une LCN impayée ?', 'Vous enregistrez la date de l’avis et le motif de rejet. Le titre passe en impayé et le solde du client ou du fournisseur reflète aussitôt la réalité.'],
      ['Mosaid se connecte-t-il à ma banque pour les remises ?', 'Non. Le suivi bancaire repose sur l’import de votre relevé CSV ou Excel. Le rapprochement retrouve les titres par leur numéro pour marquer les encaissements et repérer un rejet.'],
      ['Peut-on escompter ou endosser une LCN dans Mosaid ?', 'Non. L’escompte de LCN, l’endossement d’un effet reçu vers un fournisseur et les virements internationaux ne font pas partie de l’offre actuelle.'],
    ],
  },
};

const at = (sections, id, file) => {
  const i = sections.findIndex((s) => s.id === id);
  if (i < 0) throw new Error(`fr-buy: section ${id} not found in ${file}`);
  return i;
};

/** Adds the screen, Mosaid Finance, prices, questions and sign-up steps to the nine French "logiciel" pages. */
export function enrichBuy(pages) {
  const seen = new Set();
  const out = pages.map((page) => {
    const x = BUY[page.file];
    if (!x) return page;
    seen.add(page.file);
    let sections = page.sections;
    for (const [id, extra] of Object.entries(x.after ?? {})) {
      const i = at(sections, id, page.file);
      sections = [...sections.slice(0, i + 1), ...extra, ...sections.slice(i + 1)];
    }
    for (const [id, extra] of Object.entries(x.before ?? {})) {
      const i = at(sections, id, page.file);
      sections = [...sections.slice(0, i), ...extra, ...sections.slice(i)];
    }
    // The steps go before the list of other trades when the page has one, else at the end.
    const tail = sections.findIndex((s) => s.id === 'autres-pages');
    sections = tail < 0 ? [...sections, ...(x.end ?? [])] : [...sections.slice(0, tail), ...(x.end ?? []), ...sections.slice(tail)];
    return {
      ...page,
      title: x.title ?? page.title, description: x.description ?? page.description, h1: x.h1 ?? page.h1,
      modified: page.modified && page.modified > '2026-12-17' ? page.modified : '2026-12-17', sections, faq: [...page.faq, ...x.faq],
    };
  });
  for (const file of Object.keys(BUY)) if (!seen.has(file)) throw new Error(`fr-buy: page ${file} not found`);
  return out;
}
