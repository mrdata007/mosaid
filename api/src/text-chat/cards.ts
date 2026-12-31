// Cards of the text chat: margins, future cash, VAT of the period, and a report put together from one sentence.
//
// The database refuses these figures to every AI session (app._payroll_ai_channel: they can hold wages). So the model only
// picks WHICH card to open; the browser reads the figures with the person's own session and rights and draws them. Nothing here
// touches the database, and no figure goes to the model: not in the tool's answer, not in the next question's history
// (the browser sends the texts of the conversation only).
import { REPORTS, reportHasPeriod, ReportSpec, TEXT_CHAT_MAX_CARDS, z, type ReportGroup, type ReportSubject, type TextChatCard } from '@erp/contract';
import { toGeminiSchema } from '../voice-chat/tools.js';
import type { FunctionDeclaration } from '../voice-chat/live.js';
import type { TextLanguage } from './prompt.js';

const SCOPES = { chantier: 'site', marche: 'contract', produit: 'product' } as const;
type Subject = keyof typeof SCOPES;

/** Chantiers and Marchés are the construction pack's (0175): with the pack off, only products have a margin. */
const subjects = (constructionPack: boolean): [Subject, ...Subject[]] => (constructionPack ? ['chantier', 'marche', 'produit'] : ['produit']);

const marginArgs = (constructionPack: boolean) =>
  z.strictObject({
    sur: z.enum(subjects(constructionPack)).describe('Ce dont on veut la marge'),
    nom: z.string().trim().max(100).optional().describe("Le nom propre seul, sans le mot chantier, marché ou produit (ex. « Villa Anfa »). Vide si la personne n'en donne pas : la carte propose la liste."),
  });
const noArgs = z.strictObject({});

const REPORT_WORDS = {
  ventes: 'sales', commandes: 'orders', devis: 'quotes', bons_de_commande: 'purchase_orders', factures_fournisseurs: 'bills', depenses: 'expenses',
  impayes_clients: 'unpaid_customers', impayes_fournisseurs: 'unpaid_suppliers',
} as const satisfies Record<string, ReportSubject>;
const GROUP_WORDS = { client: 'customer', fournisseur: 'supplier', categorie: 'category', vendeur: 'salesperson', mois: 'month' } as const satisfies Record<string, ReportGroup>;
const keys = <T extends object>(o: T) => Object.keys(o) as [keyof T & string, ...(keyof T & string)[]];
const reportArgs = z.strictObject({
  sujet: z.enum(keys(REPORT_WORDS)).describe('Ce que compte le rapport. ventes = factures clients émises'),
  par: z.enum(keys(GROUP_WORDS)).optional().describe("Une ligne par... categorie : dépenses seulement ; vendeur : commandes seulement. Vide si la personne ne le dit pas."),
  du: z.iso.date().optional().describe("Premier jour, AAAA-MM-JJ. Vide si la personne ne donne pas de début. Jamais pour les impayés."),
  au: z.iso.date().optional().describe("Dernier jour, AAAA-MM-JJ. Vide si la personne ne donne pas de fin. Jamais pour les impayés."),
  nom: z.string().trim().max(100).optional().describe("Un seul client ou fournisseur : son nom propre seul. Vide pour tous."),
});
/** The report a call asks for: a grouping that does not fit the subject becomes its usual one; null when it is not a report. */
function reportOf(args: unknown): ReportSpec | null {
  const a = reportArgs.safeParse(args ?? {});
  if (!a.success) return null;
  const subject = REPORT_WORDS[a.data.sujet];
  const groups: readonly ReportGroup[] = REPORTS[subject];
  const by = a.data.par && groups.includes(GROUP_WORDS[a.data.par]) ? GROUP_WORDS[a.data.par] : groups[0]!;
  const dated = reportHasPeriod(subject);
  const spec = ReportSpec.safeParse({ subject, by, from: (dated && a.data.du) || null, to: (dated && a.data.au) || null, name: a.data.nom ?? '' });
  return spec.success ? spec.data : null;
}

const TOOLS = {
  afficher_marge: {
    description: "Affiche la marge (ventes facturées, coûts, marge) d'un chantier, d'un marché ou d'un produit, depuis le début. Les chiffres vont à l'écran, pas à toi.",
    args: marginArgs,
  },
  afficher_tresorerie_a_venir: {
    description: "Affiche la trésorerie des 13 prochaines semaines : solde de départ, soldes prévus, premier jour sous zéro. Pour l'argent en caisse ou en banque aujourd'hui, utilise les autres outils.",
    args: () => noArgs,
  },
  afficher_tva: {
    description: 'Affiche la TVA de la période à déclarer : collectée, déductible, écart et date de la déclaration.',
    args: () => noArgs,
  },
  afficher_rapport: {
    description: "Compose un rapport : ventes, commandes, devis, achats, dépenses ou impayés, une ligne par client, fournisseur, catégorie, vendeur ou mois, sur la période demandée, avec Excel et PDF à télécharger. Pour toute demande de rapport, de tableau, de répartition ou de fichier Excel ou PDF.",
    args: () => reportArgs,
  },
} as const;

export function cardDeclarations(constructionPack: boolean): FunctionDeclaration[] {
  return Object.entries(TOOLS).map(([name, t]) => ({
    name,
    description: t.description,
    parameters: toGeminiSchema(z.toJSONSchema(t.args(constructionPack), { io: 'input' })),
  }));
}

/** The card a call asks for; null when the name is not a card's or the arguments are not valid (then it is an unknown tool). */
export function cardOf(name: string, args: unknown, constructionPack: boolean): TextChatCard | null {
  if (name === 'afficher_marge') {
    const a = marginArgs(constructionPack).safeParse(args ?? {});
    return a.success ? { kind: 'margins', scope: SCOPES[a.data.sur], search: a.data.nom ?? '' } : null;
  }
  if (name === 'afficher_tresorerie_a_venir') return { kind: 'cash' };
  if (name === 'afficher_tva') return { kind: 'vat' };
  if (name === 'afficher_rapport') {
    const spec = reportOf(args);
    return spec && { kind: 'report', spec };
  }
  return null;
}

/** Adds a card once, up to the limit of one answer. */
export function addCard(cards: TextChatCard[], card: TextChatCard): void {
  if (cards.length < TEXT_CHAT_MAX_CARDS && !cards.some((c) => JSON.stringify(c) === JSON.stringify(card))) cards.push(card);
}

/** All the model hears back. */
export const CARD_SHOWN = "La carte est affichée sous ta réponse. Tu ne vois pas ses chiffres : annonce-la en une phrase courte, sans montant ni avis.";
export const CARDS_INTRO: Record<TextLanguage, string> = {
  fr: 'Voici les chiffres, lus à l’instant dans Mosaid.',
  ar: 'إليك الأرقام كما هي الآن في Mosaid.',
};
