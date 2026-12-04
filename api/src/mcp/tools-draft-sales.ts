// Sales draft tools (same rules as tools-draft.ts: scope mosaid.draft, company switch "Brouillons autorisés",
// one create op + its read, never send / post / record / confirm / any stepUp op; pinned by
// api/test/mcp-protocol.test.ts). Idempotent by `reference`: the same call returns the first draft (run.ts, 0160)
// and the op's own clientEventId replay is the second lock.
//   - creer_facture_brouillon: invoices.create = a DRAFT customer invoice (no number, no ledger entry, no stock
//     move; posting is invoices.post, PIN, done by a person in Mosaid).
//   - proposer_encaissement_client: payments.propose (1300) = a PROPOSED customer payment. Nothing reaches the
//     books until a person confirms it in Comptabilité › Paiements proposés (payments.confirm_proposal, PIN).
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from '@erp/contract';
import { date, dh, field } from './format-fr.js';
import { DRAFT_ANNOTATIONS, runDraftTool, type OpCall, type ToolDeps, type ToolOut } from './run.js';

/** Sales draft tools and the ops each may run: one write op + its read. */
export const DRAFT_SALES_TOOL_OPS = {
  creer_facture_brouillon: ['invoices.create', 'invoices.get'],
  proposer_encaissement_client: ['payments.propose', 'payments.proposal_get'],
} as const satisfies Record<string, readonly string[]>;

/** The write op of each sales draft tool. */
export const DRAFT_SALES_WRITE_OPS = ['invoices.create', 'payments.propose'] as const;

const id = () => z.uuid();
const day = () => z.iso.date();
const qty = () => z.number().finite().positive().max(99_999_999_999);
const centimes = () => z.number().int().min(0).max(1_000_000_000_000);
const rate = () => z.number().int().min(0).max(10000);
const reference = () =>
  z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe("Votre libellé pour ce brouillon (non écrit sur le document). Le même appel avec les mêmes valeurs renvoie le même brouillon ; pour un second brouillon identique, donnez une autre référence.");

function webLink(deps: ToolDeps, path: string): string {
  try {
    return `${new URL(deps.mcp.consentUrl).origin}${path}`;
  } catch {
    return path;
  }
}

async function readBack<T>(call: OpCall, name: string, input: unknown): Promise<T | null> {
  try {
    return (await call(name, input)) as T | null;
  } catch {
    return null;
  }
}

const METHOD_FR = { cash: 'espèces', cheque: 'chèque', transfer: 'virement', lcn: 'LCN' } as const;

export function registerDraftSalesTools(server: McpServer, deps: ToolDeps): void {
  // ---- customer invoice (draft) ----------------------------------------------------------------
  server.registerTool(
    'creer_facture_brouillon',
    {
      title: 'Créer une facture client (brouillon)',
      description:
        "Prépare une facture client BROUILLON (sans numéro, rien n'est envoyé ni comptabilisé, aucun mouvement de stock). Le client, les articles et les unités se cherchent d'abord avec « rechercher ». " +
        'Prix unitaires en centimes, HT ou TTC selon le réglage de la société (voir « mosaid_contexte ») ; taux de TVA en points de base (2000 = 20 %). ' +
        'La facture est validée (numérotée) ensuite dans Mosaid par une personne, avec le PIN.',
      inputSchema: z.strictObject({
        clientId: id().describe('Identifiant du client'),
        lignes: z
          .array(
            z.strictObject({
              articleId: id().optional().describe("Identifiant de l'article (ou une description)"),
              description: z.string().trim().min(1).max(300).optional().describe('Libellé de la ligne'),
              uniteId: id().optional().describe("Identifiant de l'unité"),
              quantite: qty().describe('Quantité'),
              prixUnitaireCentimes: centimes().describe('Prix unitaire en centimes (1250 = 12,50 DH)'),
              tauxTvaBp: rate().describe('Taux de TVA en points de base (2000 = 20 %)'),
            }),
          )
          .min(1)
          .max(200),
        dateFacture: day().optional().describe('Date de la facture AAAA-MM-JJ (facultatif)'),
        dateEcheance: day().optional().describe("Date d'échéance AAAA-MM-JJ (facultatif)"),
        reference: reference(),
      }),
      annotations: DRAFT_ANNOTATIONS,
    },
    async (args, ctx) =>
      runDraftTool(deps, ctx.http?.authInfo, 'creer_facture_brouillon', DRAFT_SALES_TOOL_OPS.creer_facture_brouillon, args, async ({ call, eventId, previousId }) => {
        // The op's own replay (0074: same event + same content -> the same draft) runs even on a repeat: it re-checks the rights.
        const invoiceId = ((await call('invoices.create', {
          clientEventId: eventId,
          customerId: args.clientId,
          lines: args.lignes.map((l) => ({
            ...(l.articleId ? { itemId: l.articleId } : {}),
            ...(l.description ? { description: l.description } : {}),
            ...(l.uniteId ? { unitId: l.uniteId } : {}),
            qty: l.quantite,
            unitPriceCentimes: l.prixUnitaireCentimes,
            vatRateBp: l.tauxTvaBp,
          })),
          invoiceDate: args.dateFacture ?? null,
          dueDate: args.dateEcheance ?? null,
        })) as { id: string }).id;
        const inv = await readBack<{ customerName: string; status: string; htCentimes: number; ttcCentimes: number; lines: unknown[] }>(call, 'invoices.get', { invoiceId });
        const url = webLink(deps, `/a/comptabilite/factures/${invoiceId}`);
        const existed = previousId !== null;
        const lines = [
          `Facture client brouillon ${existed ? 'existe déjà (même demande, rien de nouveau créé)' : 'créée'}${inv ? ` pour « ${field(inv.customerName)} »` : ''}.`,
          ...(inv ? [`${inv.lines.length} ligne(s) ; total ${dh(inv.ttcCentimes)} TTC (${dh(inv.htCentimes)} HT).`] : []),
          "Pas encore de numéro ni d'écriture comptable : elle est validée par une personne dans Mosaid, avec le PIN.",
          `Ouvrir dans Mosaid : ${url} (id : ${invoiceId})`,
        ];
        return out(lines, invoiceId, url, 'facture_client', existed, inv ? { client: field(inv.customerName), statut: inv.status, totalTtcCentimes: inv.ttcCentimes, totalHtCentimes: inv.htCentimes } : {});
      }),
  );

  // ---- proposed customer payment ---------------------------------------------------------------
  server.registerTool(
    'proposer_encaissement_client',
    {
      title: 'Proposer un encaissement client',
      description:
        "Propose un paiement reçu d'un client (montant, date, moyen) et, si on le sait, les factures validées qu'il règle. Rien n'est enregistré : " +
        'une personne le vérifie et le confirme dans Mosaid (Comptabilité › Paiements proposés) avec le PIN, ou le rejette. ' +
        "Montants en centimes. Chèque et LCN : le numéro est obligatoire ; LCN : la date d'échéance aussi. Le client et les factures se cherchent avec « rechercher ».",
      inputSchema: z.strictObject({
        clientId: id().describe('Identifiant du client'),
        montantCentimes: z.number().int().min(1).max(1_000_000_000_000).describe('Montant reçu en centimes'),
        date: day().describe('Date du paiement AAAA-MM-JJ (pas dans le futur)'),
        moyen: z.enum(['especes', 'cheque', 'virement', 'lcn']).describe('Moyen de paiement'),
        numero: z.string().trim().min(1).max(60).optional().describe('Numéro du chèque ou de la LCN'),
        banque: z.string().trim().min(1).max(100).optional().describe('Banque du chèque / de la LCN (facultatif)'),
        tireur: z.string().trim().min(1).max(100).optional().describe('Tireur (facultatif)'),
        echeance: day().optional().describe("Date d'échéance de la LCN AAAA-MM-JJ"),
        factures: z
          .array(z.strictObject({ factureId: id().describe('Identifiant de la facture validée'), montantCentimes: z.number().int().min(1).max(1_000_000_000_000) }))
          .max(100)
          .default([])
          .describe('Factures réglées par ce paiement (facultatif ; le reste reste une avance)'),
        note: z.string().trim().min(1).max(500).optional().describe('Note pour la personne qui confirmera (facultatif)'),
        reference: reference(),
      }),
      annotations: DRAFT_ANNOTATIONS,
    },
    async (args, ctx) =>
      runDraftTool(deps, ctx.http?.authInfo, 'proposer_encaissement_client', DRAFT_SALES_TOOL_OPS.proposer_encaissement_client, args, async ({ call, eventId, previousId }) => {
        const method = ({ especes: 'cash', cheque: 'cheque', virement: 'transfer', lcn: 'lcn' } as const)[args.moyen];
        const proposalId = ((await call('payments.propose', {
          clientEventId: eventId,
          customerId: args.clientId,
          method,
          amountCentimes: args.montantCentimes,
          paidOn: args.date,
          instrument: {
            ...(args.numero ? { instrumentNumber: args.numero } : {}),
            ...(args.banque ? { bankName: args.banque } : {}),
            ...(args.tireur ? { drawerName: args.tireur } : {}),
            ...(args.echeance ? { dueDate: args.echeance } : {}),
          },
          allocations: (args.factures ?? []).map((f) => ({ documentId: f.factureId, amountCentimes: f.montantCentimes })),
          note: args.note ?? null,
        })) as { id: string }).id;
        const p = await readBack<{ customerName: string | null; status: string; amountCentimes: number; paidOn: string; method: keyof typeof METHOD_FR; allocations: { displayNumber: string | null; amountCentimes: number }[] }>(
          call,
          'payments.proposal_get',
          { proposalId },
        );
        const url = webLink(deps, '/a/comptabilite/paiements-proposes');
        const existed = previousId !== null;
        const lines = [
          `Encaissement client proposé${existed ? ' : existe déjà (même demande, rien de nouveau créé)' : ''}${p?.customerName ? ` — « ${field(p.customerName)} »` : ''}.`,
          ...(p
            ? [
                `${dh(p.amountCentimes)} par ${METHOD_FR[p.method] ?? p.method} le ${date(p.paidOn)}.${p.allocations.length ? ` À affecter : ${p.allocations.map((a) => `${field(a.displayNumber ?? '?')} (${dh(a.amountCentimes)})`).join(', ')}.` : ''}`,
              ]
            : []),
          "Rien n'est enregistré : une personne le confirme (avec le PIN) ou le rejette dans Mosaid, Comptabilité › Paiements proposés.",
          `Ouvrir dans Mosaid : ${url} (id : ${proposalId})`,
        ];
        return out(lines, proposalId, url, 'encaissement_propose', existed, p ? { client: field(p.customerName), statut: p.status, montantCentimes: p.amountCentimes } : {});
      }),
  );
}

function out(lines: string[], createdId: string, url: string, type: string, existed: boolean, extra: Record<string, unknown>): ToolOut {
  return { text: lines.join('\n'), structured: { type, id: createdId, url, dejaCree: existed, ...extra }, rows: 1, createdId };
}
