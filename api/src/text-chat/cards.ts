// Cards of the text chat: margins, future cash, VAT of the period.
//
// The database refuses these figures to every AI session (app._payroll_ai_channel: they can hold wages). So the model only
// picks WHICH card to open; the browser reads the figures with the person's own session and rights and draws them. Nothing here
// touches the database, and no figure goes to the model: not in the tool's answer, not in the next question's history
// (the browser sends the texts of the conversation only).
import { TEXT_CHAT_MAX_CARDS, z, type TextChatCard } from '@erp/contract';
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
