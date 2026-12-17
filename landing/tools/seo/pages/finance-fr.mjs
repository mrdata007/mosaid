export const pitch = {
  title: 'Votre directeur financier, dans votre poche.',
  lead: 'Lundi matin, aurez-vous de quoi payer vendredi ? Repérez la facture qui change la donne et prenez 13 semaines d’avance.',
  proofs: ['Les pièces derrière chaque montant de la synthèse', 'Des relances à adapter et à envoyer vous-même', 'Deux scénarios, avec et sans encaissements'],
  cta: 'Créer mon compte',
  more: 'Explorer les 4 vues',
};

export default {
  file: 'mosaid-finance.html',
  lang: 'fr',
  alternates: { ar: 'ar-mosaid-finance.html' },
  updated: '2026-12-16',
  crumb: 'Mosaid Finance',
  title: 'Mosaid Finance | Gestion de trésorerie des PME au Maroc',
  description: 'Suivez les créances clients, chèques et LCN de votre PME au Maroc. Comparez vos prévisions de trésorerie sur 13 semaines avec et sans encaissements.',
  h1: pitch.title,
  lead: pitch.lead,
  card: ['Mosaid Finance', 'Des factures à relancer à la prévision de trésorerie sur 13 semaines.'],
  sections: [
    {
      id: 'semaine', h2: 'Synthèse hebdomadaire', toc: 'Cette semaine',
      body: `<p>Votre fournisseur attend son règlement vendredi. Un client vous a promis de payer jeudi. Par où commencer ?</p>
<p>Ouvrez le montant des <strong>factures fournisseurs à payer</strong>. Vous retrouvez, pour chaque facture qui arrive à échéance du lundi au dimanche, la référence, la date et le solde à régler. Côté clients, la synthèse signale les factures qui restent impayées plus de 45 jours après leur échéance.</p>
<p>Si le portefeuille est activé, deux autres montants complètent la semaine. L’un regroupe les chèques et les lettres de change normalisées (LCN) à encaisser. L’autre concerne les LCN émises à décaisser. Ouvrez chaque montant pour vérifier les pièces qui le composent.</p>`,
    },
    {
      id: 'creances', h2: 'Créances clients', toc: 'Clients à relancer',
      body: `<p>Avant d’appeler votre client, vérifiez ce qu’il vous doit encore. La page détaille le solde par client et par document. Si une facture a déjà été réglée en partie, vous pouvez ainsi parler du <strong>reste à encaisser</strong> dès le début de l’appel.</p>
<p>Consultez le nombre de jours de retard, le dernier contact enregistré et la date de paiement promise, si elle a été renseignée. Pour une relance écrite, adaptez le brouillon à votre échange précédent.</p>`,
    },
    {
      id: 'effets', h2: 'Chèques et LCN', toc: 'Chèques et LCN',
      body: `<p>Le client vous a remis un chèque. Pouvez-vous compter sur cette somme pour vendredi ? Vérifiez d’abord si le chèque figure encore parmi les effets en attente. <strong>Un chèque déposé peut encore être rejeté.</strong></p>
<p>La page distingue les chèques et LCN clients en attente de ceux dont le rejet a été enregistré. En cas de rejet, revenez aux créances du client pour vérifier le solde des factures concernées avant de reprendre contact.</p>`,
    },
    {
      id: 'tresorerie', h2: 'Prévision de trésorerie (13 semaines)', toc: 'Prévision sur 13 semaines',
      body: `<p>Et si le règlement de jeudi tardait ? Comparez la prévision <strong>avec et sans les encaissements attendus</strong>. Le second scénario écarte tous ces encaissements, y compris ceux des autres clients.</p>
<p>Le solde du dimanche peut masquer un manque de trésorerie le vendredi. Quand les données permettent de calculer les soldes, Mosaid indique pour chaque scénario le premier jour où votre trésorerie risque de passer sous zéro en fin de journée. Ouvrez cette date pour retrouver les mouvements prévus.</p>
<p>Cette estimation repose sur les flux datés auxquels vous avez accès. Les retards et les pièces sans échéance restent à part.</p>`,
    },
  ],
  faq: [
    ['Qui peut utiliser Mosaid Finance ?', 'Dans les entreprises où la version Beta est activée, le propriétaire et les personnes qui disposent des droits financiers requis peuvent ouvrir l’application. Les pages disponibles dépendent de la formule et des droits de chacun.'],
    ['D’où viennent les montants affichés ?', 'Mosaid les calcule à partir des pièces que vous avez saisies. Si un règlement manque, vérifiez la facture et les paiements enregistrés, puis actualisez la synthèse.'],
    ['Mes clients reçoivent-ils automatiquement une relance ?', 'Pas par Mosaid Finance : il prépare seulement des brouillons et n’envoie rien lui-même. Si vous avez le droit de relancer le client, vous pouvez modifier le texte proposé, le copier ou ouvrir WhatsApp, puis l’envoyer vous-même. Des relances automatiques par e-mail n’existent que si le gérant active ce mode dans les paramètres.'],
    ['Pourquoi la prévision affiche-t-elle des mouvements sans solde ?', 'Si le solde bancaire manque ou date de plus de 7 jours, seuls les flux connus sont affichés. Un accès limité à certaines données peut aussi empêcher le calcul du solde global.'],
    ['Puis-je utiliser Mosaid Finance en arabe sans activer Mosaid IA ?', 'Oui. Les pages sont disponibles en français et en arabe, même lorsque Mosaid IA est désactivée.'],
  ],
  related: ['comptabilite-facturation-maroc.html', 'logiciel-gestion-commerciale-negoce.html'],
};
