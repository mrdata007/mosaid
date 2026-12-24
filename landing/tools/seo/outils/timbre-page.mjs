// Stamp duty calculator page (SEO plan step 3): outils/calculateur-droit-de-timbre-maroc.html. Calculator: landing/timbre.js
// (tests: timbre.test.mjs); Excel register: modeles/files/modele-droit-timbre-especes.xlsx (build-xlsx.mjs).
// Every legal statement quotes the Code général des impôts, édition 2026 (DGI PDF), read on 2026-12-17: articles 252-I-B
// (rate and who is outside it), 250-II-2° (payments by cheque or transfer), 179-II-2° (paid on declaration) and 254-II
// (monthly payment); article 167 (general rounding rule) is cited as to confirm for this duty. Review of PR #783 (2026-12-17).
import { SOURCES, CHECKED_ON, download } from '../modeles/documents.mjs';

const checked = CHECKED_ON.split('-').reverse().join('/');
const field = (id, label, value, hint) => `<div class="calc__field"><label for="${id}">${label}</label><input id="${id}" type="text" inputmode="decimal" autocomplete="off" value="${value}" aria-describedby="${id}-h"><span class="calc__hint" id="${id}-h">${hint}</span></div>`;

export default {
  file: 'outils/calculateur-droit-de-timbre-maroc.html',
  lang: 'fr',
  updated: CHECKED_ON,
  modified: '2026-12-24',
  parent: 'outils/index.html',
  crumb: 'Droit de timbre 0,25 %',
  extraCss: ['outils.css'],
  extraJs: ['words.js', 'timbre.js'],
  webApp: true,
  title: 'Taux droit de timbre Maroc 2026 (0,25 %) : calcul | Mosaid',
  description: 'Taux du droit de timbre au Maroc en 2026 : 0,25 % sur les factures payées en espèces (CGI art. 252-I-B). Calculateur gratuit, exemple et registre Excel.',
  h1: 'Calculateur du droit de timbre de 0,25 % sur les paiements en espèces (Maroc 2026)',
  lead: 'Saisissez le montant de la facture et la part payée en espèces : le calculateur donne le droit de timbre de 0,25 %. Puis les règles du Code général des impôts 2026, un exemple sur un mois et un registre Excel à télécharger.',
  card: ['Droit de timbre 0,25 % (espèces)', 'Calculateur et registre Excel mensuel des encaissements en espèces, CGI 2026.'],
  related: ['guides/tva-maroc-2026-retenue-source-timbre.html', 'modeles/modele-facture-devis-maroc-excel.html', 'articles/mentions-facture-maroc.html'],
  sections: [
    {
      id: 'calculateur',
      h2: 'Calculer le droit de timbre d’une facture payée en espèces',
      toc: 'Calculateur',
      body: `<div class="calc" id="calc-timbre" hidden>
<div class="calc__grid">
${field('tb-total', 'Montant TTC de la facture (DH)', '4 800', 'Le montant total de la facture ou du ticket.')}
${field('tb-cash', 'Part réglée en espèces (DH)', '', 'Laissez vide si toute la facture est payée en espèces.')}
</div>
<div class="calc__results" id="tb-out" aria-live="polite"></div>
<p class="calc__disclaimer">Montant calculé au centime, avant tout arrondi fiscal (voir l’article 167 plus bas). Estimation indicative : vérifiez votre situation avec votre comptable.</p>
</div>
<noscript><p class="doc__note">Le calculateur a besoin de JavaScript. Le calcul est simple : part réglée en espèces × 0,25 %. L’exemple ci-dessous le détaille, et le registre Excel le fait sans navigateur.</p></noscript>
<p>Le calcul tourne dans votre navigateur : rien de ce que vous saisissez n’est envoyé. Pour une facture payée en partie par chèque ou virement, ne saisissez dans le second champ que la part payée en espèces.</p>`,
    },
    {
      id: 'regles',
      h2: 'Ce que dit le Code général des impôts 2026',
      toc: 'Règles',
      body: `<p>Textes lus le ${checked} dans l’édition 2026 du Code général des impôts publiée par la Direction générale des impôts :</p>
<ul><li><strong>Le taux</strong> (article 252-I-B) : sont soumis au taux de 0,25 % les quittances pures et simples ou acquits donnés au pied des factures et mémoires, les tickets de caisse, les reçus ou décharges de sommes et tous titres qui emportent libération ou décharge, <strong>réglés en espèces</strong>.</li><li><strong>Qui n’est pas concerné</strong> (même article) : les contribuables qui n’ont pas la qualité de commerçant, les professionnels non soumis à l’obligation de tenir une comptabilité selon le régime du résultat net réel (articles 33 à 37 du CGI), les stations de distribution de carburant au détail pour leurs ventes de produits pétroliers, et les débitants de tabac vendant au détail.</li><li><strong>Les autres moyens de paiement</strong> (article 250-II-2°) : sont exonérées les quittances de sommes payées par chèque bancaire ou postal, par virement bancaire ou postal, par mandat postal ou par versement au compte courant postal d’un comptable public, à condition de mentionner la date de l’opération, les références du titre ou du mode de paiement et l’organisme bancaire ou postal. Cette exonération figure dans le paragraphe de l’article 250 intitulé « Actes et écrits relatifs à la comptabilité publique » : vérifiez avec votre comptable qu’elle couvre les quittances entre entreprises privées.</li><li><strong>Le paiement</strong> : ce droit est acquitté sur déclaration (article 179-II-2°) ; pour les entreprises qui paient les droits de timbre sur déclaration, les droits perçus au titre d’un mois sont versés au receveur de l’administration fiscale avant l’expiration du mois suivant (article 254-II).</li>
<li><strong>L’arrondi</strong> (article 167) : le CGI pose une règle générale : les sommes servant de base au calcul de l’impôt ou de la taxe sont arrondies à la dizaine de dirhams supérieure et le montant de chaque versement au dirham supérieur. Faites confirmer par votre comptable la façon dont elle s’applique à ce droit ; le calculateur et le registre donnent le montant calculé au centime, sans cet arrondi.</li></ul>
<p>Pour une vue d’ensemble de la TVA 2026, de la retenue à la source et de ce droit de timbre, lisez notre <a href="guides/tva-maroc-2026-retenue-source-timbre.html">guide TVA Maroc 2026</a> ; cette page-ci est l’outil de calcul. En cas de doute sur votre régime ou sur une opération, demandez à votre comptable ou au service des impôts.</p>`,
    },
    {
      id: 'exemple',
      h2: 'Exemple sur un mois, en dirhams',
      toc: 'Exemple',
      body: `<p>Un commerçant au régime du résultat net réel encaisse en novembre 2026 trois sommes en espèces (chiffres inventés) :</p>
<div class="calc__table-wrap"><table class="calc__table">
<thead><tr><th scope="col">Facture ou ticket</th><th scope="col" class="num">Montant TTC (DH)</th><th scope="col" class="num">Réglé en espèces (DH)</th><th scope="col" class="num">Droit de timbre (DH)</th></tr></thead>
<tbody>
<tr><th scope="row">FA-2026-0110, payée en espèces</th><td class="num">4 800,00</td><td class="num">4 800,00</td><td class="num">12,00</td></tr>
<tr><th scope="row">TK-2026-0458, ticket de caisse</th><td class="num">1 250,00</td><td class="num">1 250,00</td><td class="num">3,13</td></tr>
<tr><th scope="row">FA-2026-0121, 6 000 en espèces, le reste par virement</th><td class="num">18 000,00</td><td class="num">6 000,00</td><td class="num">15,00</td></tr>
<tr><th scope="row"><strong>Total de novembre</strong></th><td class="num"><strong>24 050,00</strong></td><td class="num"><strong>12 050,00</strong></td><td class="num"><strong>30,13</strong></td></tr>
</tbody>
</table></div>
<p>Le ticket donne 1 250,00 × 0,25 % = 3,125 DH, arrondi à 3,13 DH. Pour la facture FA-2026-0121, seuls les 6 000,00 DH payés en espèces comptent : la part payée par virement relève de l’exonération de l’article 250-II-2° si la quittance porte les mentions demandées. Le droit calculé pour novembre est de 30,13 DH, au centime ; les droits d’un mois se versent avant la fin du mois suivant (article 254-II). Le montant exact à déclarer, après l’arrondi éventuel de l’article 167, est à confirmer avec votre comptable.</p>`,
    },
    {
      id: 'registre',
      h2: 'Télécharger le registre Excel du droit de timbre',
      toc: 'Registre Excel',
      body: `${download('modele-droit-timbre-especes.xlsx', 'modele-droit-timbre-especes.xlsx', 'une ligne par encaissement en espèces : montant TTC, part en espèces, droit de timbre au taux de la cellule B3, totaux du mois et contrôle.')}
<p>Le registre reprend l’exemple ci-dessus. Ajoutez une ligne par facture ou ticket réglé en espèces ; le total du mois est le droit calculé au centime, avant l’arrondi éventuel de l’article 167 (à confirmer avec votre comptable). Le taux est dans une cellule modifiable : vérifiez-le chaque année dans la nouvelle édition du Code général des impôts.</p>`,
    },
    {
      id: 'mosaid',
      h2: 'Et dans Mosaid ?',
      toc: 'Dans Mosaid',
      body: `<p>Mosaid enregistre vos factures, leurs règlements et leur mode de paiement, et vos factures portent vos identifiants et une numérotation sans trou. Le calcul automatique du droit de timbre sur les règlements en espèces : <strong>Bientôt</strong>. En attendant, ce calculateur et le registre Excel font le calcul. Voir le <a href="comptabilite-facturation-maroc.html">logiciel de facturation au Maroc</a>.</p>`,
    },
  ],
  faq: [
    ['Le droit de timbre de 0,25 % s’applique-t-il à une facture payée par chèque ?', 'Non, si la quittance mentionne la date de l’opération, les références du chèque et la banque : l’article 250-II-2° du CGI exonère les quittances de sommes payées par chèque, virement ou mandat postal. Le 0,25 % vise les sommes réglées en espèces. Cette exonération figure dans le paragraphe de l’article 250 intitulé « Actes et écrits relatifs à la comptabilité publique » : vérifiez avec votre comptable qu’elle couvre les quittances entre entreprises privées.'],
    ['Quand faut-il verser le droit de timbre sur les paiements en espèces ?', 'Il est acquitté sur déclaration : les droits d’un mois sont versés avant la fin du mois suivant (articles 179-II-2° et 254-II du CGI 2026).'],
    ['Qui n’est pas soumis au droit de timbre de 0,25 % ?', 'Selon l’article 252-I-B, ne sont pas soumis à ce droit les contribuables n’ayant pas la qualité de commerçant, les professionnels non soumis à l’obligation de tenue de la comptabilité d’après le régime du résultat net réel prévu aux articles 33 à 37, les stations de distribution du carburant en détail pour leurs ventes de produits pétroliers et les débitants de tabac vendant en détail. Le classement de votre propre régime dans ces catégories est à confirmer avec votre comptable.'],
  ],
  sources: [
    SOURCES.cgi('article 252-I-B (droit de timbre de 0,25 % sur les paiements en espèces)', 492),
    SOURCES.cgi('article 250-II-2° (exonération des quittances payées par chèque, virement ou mandat)', 489),
    SOURCES.cgi('article 179-II-2° (droits de timbre acquittés sur déclaration)', 336),
    SOURCES.cgi('article 254-II (versement avant l’expiration du mois suivant)', 499),
    SOURCES.cgi('article 167 (arrondissement du montant de l’impôt)', 316),
  ],
  end: ['Suivez vos factures et règlements dans Mosaid', 'Factures numérotées sans trou, règlements et mode de paiement enregistrés, impayés suivis. Calcul automatique du droit de timbre : bientôt. Essai gratuit 7 jours (200 Crédits IA inclus, sans carte bancaire).'],
};
