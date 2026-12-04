// Draft tools (MCP plan §3.2 "Draft tools", M3): readOnlyHint false, scope mosaid.draft, company
// switch "Brouillons autorisés". Each tool runs ONE existing create op (a draft: no number, nothing
// sent, posted or paid) and the matching read op to describe what was made. Never mapped: send,
// confirm, accept, cancel, post, record, update, any stepUp op (pinned by api/test/mcp-protocol.test.ts).
// Inputs take ids (the assistant finds them with « rechercher »). `reference` is the assistant's own
// label: it is not written on the document, it only tells two wanted drafts apart (the same call with
// the same arguments returns the first draft: see run.ts and 0160).
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from '@erp/contract';
import { date, dh, field } from './format-fr.js';
import { DRAFT_ANNOTATIONS, runDraftTool, type OpCall, type ToolDeps, type ToolOut } from './run.js';
import { DRAFT_STOCK_TOOL_OPS, DRAFT_STOCK_WRITE_OPS, registerDraftStockTools } from './tools-draft-stock.js';
import { DRAFT_SALES_TOOL_OPS, DRAFT_SALES_WRITE_OPS, registerDraftSalesTools } from './tools-draft-sales.js';

/** Draft tools and the ops each may run: one create op + its read. */
export const DRAFT_TOOL_OPS = {
  creer_devis_brouillon: ['quotes.create', 'quotes.get'],
  creer_demande_de_prix_brouillon: ['purchase_orders.create', 'purchase_orders.get'],
  proposer_facture_fournisseur: ['bills.propose', 'bills.get'],
  creer_demande_chantier: ['site_requests.draft', 'site_requests.get'],
  ...DRAFT_SALES_TOOL_OPS,
  ...DRAFT_STOCK_TOOL_OPS,
} as const satisfies Record<string, readonly string[]>;

/** The write op of each draft tool (the meta test: the write ops of the map are exactly these). */
export const DRAFT_WRITE_OPS = ['quotes.create', 'purchase_orders.create', 'bills.propose', 'site_requests.draft', ...DRAFT_SALES_WRITE_OPS, ...DRAFT_STOCK_WRITE_OPS] as const;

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

/** The web app's address of a record (origin of the consent page). */
function webLink(deps: ToolDeps, path: string): string {
  try {
    return `${new URL(deps.mcp.consentUrl).origin}${path}`;
  } catch {
    return path;
  }
}

/** The read after a create: a role without the read code still gets a plain answer (no amounts). */
async function readBack<T>(call: OpCall, name: string, input: unknown): Promise<T | null> {
  try {
    return (await call(name, input)) as T | null;
  } catch {
    return null;
  }
}

const again = (previous: boolean) => (previous ? 'existe déjà (même demande, rien de nouveau créé)' : 'créé');

export function registerDraftTools(server: McpServer, deps: ToolDeps): void {
  // ---- quote -----------------------------------------------------------------------------------
  server.registerTool(
    'creer_devis_brouillon',
    {
      title: 'Créer un devis brouillon',
      description:
        "Prépare un devis BROUILLON pour un client (sans numéro, rien n'est envoyé). Le client, les articles et les unités se cherchent d'abord avec « rechercher ». " +
        'Prix unitaires en centimes, HT ou TTC selon le réglage de la société (voir « mosaid_contexte ») ; taux de TVA en points de base (2000 = 20 %). ' +
        "L'envoi se fait ensuite dans Mosaid par une personne.",
      inputSchema: z.strictObject({
        clientId: id().describe('Identifiant du client'),
        lignes: z
          .array(
            z.strictObject({
              articleId: id().optional().describe("Identifiant de l'article (ou une description)"),
              description: z.string().trim().min(1).max(300).optional().describe('Libellé de la ligne'),
              uniteId: id().optional().describe("Identifiant de l'unité"),
              quantite: qty().describe('Quantité'),
              prixUnitaireCentimes: centimes().optional().describe('Prix unitaire convenu en centimes (1250 = 12,50 DH). Omis pour appliquer le tarif de l’article.'),
              tauxTvaBp: rate().describe('Taux de TVA en points de base (2000 = 20 %)'),
            }),
          )
          .min(1)
          .max(200),
        projetId: id().optional().describe('Projet lié (facultatif)'),
        valableJusquau: day().optional().describe('Date de fin de validité AAAA-MM-JJ (facultatif)'),
        reference: reference(),
      }),
      annotations: DRAFT_ANNOTATIONS,
    },
    async (args, ctx) =>
      runDraftTool(deps, ctx.http?.authInfo, 'creer_devis_brouillon', DRAFT_TOOL_OPS.creer_devis_brouillon, args, async ({ call, eventId, previousId }) => {
        const quoteId =
          previousId ??
          ((await call('quotes.create', {
            customerId: args.clientId,
            lines: args.lignes.map((l) => ({
              ...(l.articleId ? { itemId: l.articleId } : {}),
              ...(l.description ? { description: l.description } : {}),
              ...(l.uniteId ? { unitId: l.uniteId } : {}),
              qty: l.quantite,
              // Preserve the payload of explicit prices for retries across an upgrade. The writer records them as manual.
              ...(l.prixUnitaireCentimes === undefined ? { priceSource: 'catalog' } : { unitPriceCentimes: l.prixUnitaireCentimes }),
              vatRateBp: l.tauxTvaBp,
            })),
            projectId: args.projetId ?? null,
            validUntil: args.valableJusquau ?? null,
            // 0223: a retry after a crash gets the same quote back (no second draft).
            clientEventId: eventId,
          })) as { id: string }).id;
        const q = await readBack<{ customerName: string; status: string; htCentimes: number; ttcCentimes: number; validUntil: string | null; lines: unknown[] }>(
          call,
          'quotes.get',
          { quoteId },
        );
        const url = webLink(deps, `/a/ventes/devis/${quoteId}`);
        const lines = [
          `Devis brouillon ${again(previousId !== null)}${q ? ` pour « ${field(q.customerName)} »` : ''}.`,
          ...(q ? [`${q.lines.length} ligne(s) ; total ${dh(q.ttcCentimes)} TTC (${dh(q.htCentimes)} HT).${q.validUntil ? ` Valable jusqu'au ${date(q.validUntil)}.` : ''}`] : []),
          "Pas encore de numéro : il est numéroté quand une personne l'envoie depuis Mosaid.",
          `Ouvrir dans Mosaid : ${url} (id : ${quoteId})`,
        ];
        return draftOut(lines, quoteId, url, 'devis', previousId !== null, q ? { client: field(q.customerName), statut: q.status, totalTtcCentimes: q.ttcCentimes, totalHtCentimes: q.htCentimes } : {});
      }),
  );

  // ---- request for quotation (draft purchase order) --------------------------------------------
  server.registerTool(
    'creer_demande_de_prix_brouillon',
    {
      title: 'Créer une demande de prix (brouillon)',
      description:
        "Prépare une demande de prix fournisseur BROUILLON (bon de commande sans numéro, rien n'est envoyé). Le fournisseur, les articles et les unités se cherchent d'abord avec « rechercher ». " +
        'Prix unitaires en centimes ; taux de TVA en points de base (2000 = 20 %). La commande est confirmée et envoyée ensuite dans Mosaid par une personne.',
      inputSchema: z.strictObject({
        fournisseurId: id().describe('Identifiant du fournisseur'),
        lignes: z
          .array(
            z.strictObject({
              articleId: id().describe("Identifiant de l'article"),
              uniteId: id().describe("Identifiant de l'unité"),
              quantite: qty().describe('Quantité'),
              prixUnitaireCentimes: centimes().describe('Prix unitaire en centimes'),
              tauxTvaBp: rate().describe('Taux de TVA en points de base (2000 = 20 %)'),
            }),
          )
          .min(1)
          .max(200),
        dateLivraisonPrevue: day().optional().describe('Date de livraison prévue AAAA-MM-JJ (facultatif)'),
        referenceFournisseur: z.string().trim().min(1).max(100).optional().describe('Référence du fournisseur (facultatif, écrite sur la commande)'),
        reference: reference(),
      }),
      annotations: DRAFT_ANNOTATIONS,
    },
    async (args, ctx) =>
      runDraftTool(
        deps,
        ctx.http?.authInfo,
        'creer_demande_de_prix_brouillon',
        DRAFT_TOOL_OPS.creer_demande_de_prix_brouillon,
        args,
        async ({ call, eventId, previousId }) => {
          // The op's own replay (same event, same content -> the first id) runs even on a repeat: it re-checks the rights.
          const poId = ((await call('purchase_orders.create', {
            clientEventId: eventId,
            supplierId: args.fournisseurId,
            lines: args.lignes.map((l) => ({ itemId: l.articleId, unitId: l.uniteId, qty: l.quantite, unitPriceCentimes: l.prixUnitaireCentimes, vatRateBp: l.tauxTvaBp })),
            expectedDate: args.dateLivraisonPrevue ?? null,
            supplierRef: args.referenceFournisseur ?? null,
          })) as { id: string }).id;
          const po = await readBack<{ supplierName: string; status: string; totalCentimes: number; htCentimes: number; expectedDate: string | null; lines: unknown[] }>(
            call,
            'purchase_orders.get',
            { purchaseOrderId: poId },
          );
          const url = webLink(deps, `/a/achats/demandes/${poId}`);
          const lines = [
            `Demande de prix brouillon ${again(previousId !== null)}${po ? ` pour « ${field(po.supplierName)} »` : ''}.`,
            ...(po ? [`${po.lines.length} ligne(s) ; total ${dh(po.totalCentimes)} TTC (${dh(po.htCentimes)} HT).${po.expectedDate ? ` Livraison prévue le ${date(po.expectedDate)}.` : ''}`] : []),
            "Pas encore de numéro : il est numéroté quand une personne l'envoie depuis Mosaid.",
            `Ouvrir dans Mosaid : ${url} (id : ${poId})`,
          ];
          return draftOut(lines, poId, url, 'demande_de_prix', previousId !== null, po ? { fournisseur: field(po.supplierName), statut: po.status, totalTtcCentimes: po.totalCentimes, totalHtCentimes: po.htCentimes } : {});
        },
      ),
  );

  // ---- vendor bill proposal --------------------------------------------------------------------
  server.registerTool(
    'proposer_facture_fournisseur',
    {
      title: 'Proposer une facture fournisseur',
      description:
        "Propose une facture (ou un avoir) fournisseur « sans pièce » à partir de ce que la personne a sous les yeux (la pièce se joint ensuite dans Mosaid). " +
        "Montants en centimes, tels qu'imprimés sur la facture. commandeId = facturer les quantités reçues d'une commande (sans lignes). " +
        'La facture reste une proposition : une personne la vérifie et la confirme dans Mosaid avec le PIN.',
      inputSchema: z.strictObject({
        fournisseurId: id().describe('Identifiant du fournisseur'),
        type: z.enum(['facture', 'avoir']).default('facture').describe('facture ou avoir'),
        commandeId: id().optional().describe('Commande fournisseur à facturer (lignes faites par Mosaid ; facture seulement)'),
        referenceFournisseur: z.string().trim().min(1).max(100).optional().describe('Numéro de la facture chez le fournisseur'),
        dateFacture: day().optional().describe('Date de la facture AAAA-MM-JJ'),
        dateEcheance: day().optional().describe("Date d'échéance AAAA-MM-JJ"),
        totalTtcCentimes: centimes().optional().describe('Total TTC imprimé, en centimes'),
        tvaCentimes: centimes().optional().describe('TVA imprimée, en centimes'),
        lignes: z
          .array(
            z.strictObject({
              articleId: id().optional(),
              description: z.string().trim().min(1).max(300).optional(),
              uniteId: id().optional(),
              quantite: qty().optional(),
              montantTtcCentimes: centimes().optional().describe('Montant TTC de la ligne, en centimes'),
              tvaCentimes: centimes().optional(),
              tauxTvaBp: rate().optional(),
            }),
          )
          .max(200)
          .default([]),
        reference: reference(),
      }),
      annotations: DRAFT_ANNOTATIONS,
    },
    async (args, ctx) =>
      runDraftTool(deps, ctx.http?.authInfo, 'proposer_facture_fournisseur', DRAFT_TOOL_OPS.proposer_facture_fournisseur, args, async ({ call, eventId, previousId }) => {
        const billId = ((await call('bills.propose', {
          clientEventId: eventId,
          ...(args.commandeId ? { purchaseOrderId: args.commandeId } : {}),
          // v1: never a file through the assistant (security review: no Drive folder check on files ids).
          fileId: null,
          kind: args.type === 'avoir' ? 'credit_note' : 'invoice',
          header: {
            supplierId: args.fournisseurId,
            supplierRef: args.referenceFournisseur ?? null,
            invoiceDate: args.dateFacture ?? null,
            dueDate: args.dateEcheance ?? null,
            totalCentimes: args.totalTtcCentimes ?? null,
            vatCentimes: args.tvaCentimes ?? null,
            correctsId: null,
          },
          lines: (args.lignes ?? []).map((l) => ({
            ...(l.articleId ? { itemId: l.articleId } : {}),
            ...(l.description ? { description: l.description } : {}),
            ...(l.uniteId ? { unitId: l.uniteId } : {}),
            ...(l.quantite !== undefined ? { qty: l.quantite } : {}),
            ...(l.montantTtcCentimes !== undefined ? { lineTotalCentimes: l.montantTtcCentimes } : {}),
            ...(l.tvaCentimes !== undefined ? { vatCentimes: l.tvaCentimes } : {}),
            ...(l.tauxTvaBp !== undefined ? { vatRateBp: l.tauxTvaBp } : {}),
          })),
        })) as { id: string }).id;
        const b = await readBack<{ supplierName: string | null; status: string; kind: string; totalCentimes: number | null; withoutFile: boolean; checkReason: string | null }>(
          call,
          'bills.get',
          { billId },
        );
        const what = args.type === 'avoir' ? 'Avoir fournisseur proposé' : 'Facture fournisseur proposée';
        const url = webLink(deps, `/a/comptabilite/factures-fournisseurs/${billId}`);
        const lines = [
          `${what}${previousId !== null ? ' : existe déjà (même demande, rien de nouveau créé)' : ''}${b?.supplierName ? ` — « ${field(b.supplierName)} »` : ''}.`,
          ...(b
            ? [
                `${b.totalCentimes !== null ? `Total ${dh(b.totalCentimes)} TTC.` : 'Total à compléter.'}${b.withoutFile ? ' Sans pièce jointe.' : ''}${b.status === 'needs_check' ? ' À vérifier dans Mosaid.' : ''}`,
              ]
            : []),
          "Pas encore de numéro et rien de comptabilisé : une personne la vérifie et la confirme dans Mosaid, avec le PIN.",
          `Ouvrir dans Mosaid : ${url} (id : ${billId})`,
        ];
        return draftOut(lines, billId, url, args.type === 'avoir' ? 'avoir_fournisseur' : 'facture_fournisseur', previousId !== null, b ? { fournisseur: field(b.supplierName), statut: b.status, totalTtcCentimes: b.totalCentimes, sansPiece: b.withoutFile } : {});
      }),
  );

  // ---- site request ----------------------------------------------------------------------------
  server.registerTool(
    'creer_demande_chantier',
    {
      title: 'Créer une demande de chantier',
      description:
        "Crée une demande de matériel pour un chantier (la personne doit être membre du chantier). Le chantier et les articles se cherchent d'abord avec « rechercher ». " +
        "Chaque ligne a un article ou un texte. Commander ou transférer se décide ensuite dans Mosaid.",
      inputSchema: z.strictObject({
        chantierId: id().describe('Identifiant du chantier'),
        lignes: z
          .array(
            z.strictObject({
              articleId: id().optional().describe("Identifiant de l'article (ou un texte)"),
              texte: z.string().trim().max(300).optional().describe('Ce qui est demandé, en clair'),
              quantite: qty().describe('Quantité'),
              uniteId: id().optional().describe("Identifiant de l'unité"),
            }),
          )
          .min(1)
          .max(100),
        pourLe: day().optional().describe('Pour quand AAAA-MM-JJ (facultatif)'),
        note: z.string().trim().max(1000).optional().describe('Note (facultatif)'),
        reference: reference(),
      }),
      annotations: DRAFT_ANNOTATIONS,
    },
    async (args, ctx) =>
      runDraftTool(deps, ctx.http?.authInfo, 'creer_demande_chantier', DRAFT_TOOL_OPS.creer_demande_chantier, args, async ({ call, eventId, previousId }) => {
        const requestId = ((await call('site_requests.draft', {
          clientEventId: eventId,
          projectId: args.chantierId,
          neededOn: args.pourLe ?? null,
          note: args.note ?? '',
          lines: args.lignes.map((l) => ({ itemId: l.articleId ?? null, text: l.texte ?? '', photoPath: null, qty: l.quantite, unitId: l.uniteId ?? null })),
        })) as { id: string }).id;
        const r = await readBack<{ displayNumber: string; projectName: string; status: string; lineCount: number; neededOn: string | null }>(call, 'site_requests.get', { requestId });
        const url = webLink(deps, `/a/chantiers/demandes/${requestId}`);
        const lines = [
          `Demande de chantier ${previousId !== null ? 'existe déjà (même demande, rien de nouveau créé)' : 'créée'}${r ? ` : ${field(r.displayNumber)} pour « ${field(r.projectName)} »` : ''}.`,
          ...(r ? [`${r.lineCount} ligne(s).${r.neededOn ? ` Pour le ${date(r.neededOn)}.` : ''}`] : []),
          'Commander ou transférer le matériel se décide dans Mosaid.',
          `Ouvrir dans Mosaid : ${url} (id : ${requestId})`,
        ];
        return draftOut(lines, requestId, url, 'demande_chantier', previousId !== null, r ? { numero: r.displayNumber, chantier: field(r.projectName), statut: r.status, lignes: r.lineCount } : {});
      }),
  );
  registerDraftSalesTools(server, deps);
  registerDraftStockTools(server, deps);
}

function draftOut(lines: string[], createdId: string, url: string, type: string, existed: boolean, extra: Record<string, unknown>): ToolOut {
  return { text: lines.join('\n'), structured: { type, id: createdId, url, dejaCree: existed, ...extra }, rows: 1, createdId };
}
