// "Use when / not when" hints for the read tools Mosaid IA (text chat, voice) and the MCP connector
// offer (2026-12-18 tool-choice fix). One short sentence per tool, with trigger phrases in French,
// Arabic and Darija, naming the neighbouring tool to use instead. registerReadTools appends them to
// the tool descriptions; the evaluation suite (api/test/fixtures/ai-eval/suite.json) carries the same
// sentences word for word (pinned by api/test/ai-tool-hints.test.ts).
//
// Wording only: a hint never changes what a tool does, its arguments, its ops or its rights. Every
// tool named here is a READ tool; no hint points to a write, pay or payroll tool.

export const TOOL_HINTS = {
  rechercher: "Pour trouver une fiche à partir de son numéro, d'un nom ou d'un mot (إيجاد وثيقة برقمها أو اسمها ; l9a document b raqm wla smiya) ; donne l'identifiant que consulter demande.",
  consulter: "Pour le détail complet d'une fiche dont on a déjà l'identifiant (عرض وثيقة معروفة ; tafasil dyal fiche) ; sans identifiant, rechercher d'abord.",
  lister: 'Un numéro ou un nom précis : rechercher.',
  stock: "Quantité encore disponible d'un article (الكمية المتبقية ; chhal b9a f stock) ; ne sort ni n'entre rien.",
  totaux: 'Sur une période ; ce qui reste dû : creances_clients ou dettes_fournisseurs.',
  creances_clients: 'Ce que nous devons : dettes_fournisseurs.',
  dettes_fournisseurs: "Ce que nous devons encore aux fournisseurs, même dit « combien régler » (المستحق للموردين ; chno 3lina l fournisseurs) : une question, pas un paiement ; clients : creances_clients.",
} as const satisfies Record<string, string>;

export type HintedTool = keyof typeof TOOL_HINTS;

/** Neighbouring pairs: [tool, neighbour it must name in its hint]. */
export const HINT_CONTRASTS: readonly (readonly [HintedTool, HintedTool])[] = [
  ['rechercher', 'consulter'],
  ['consulter', 'rechercher'],
  ['lister', 'rechercher'],
  ['totaux', 'creances_clients'],
  ['totaux', 'dettes_fournisseurs'],
  ['creances_clients', 'dettes_fournisseurs'],
  ['dettes_fournisseurs', 'creances_clients'],
];

/** The description a model sees: the tool's own description, then its hint (if any). */
export function withHint(name: string, description: string): string {
  const hint = (TOOL_HINTS as Record<string, string>)[name];
  return hint ? `${description} ${hint}` : description;
}
