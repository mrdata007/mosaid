// Draft tools, stock / filing / partners (2026-12-04; pattern and rules of tools-draft.ts): each tool runs ONE
// existing create op that makes a draft (nothing posted, moved or sent) plus reads to describe it. Never mapped:
// receipts.post / ai_drafts.accept* / reject or any stepUp op (pinned by api/test/mcp-protocol.test.ts). A person
// decides in Mosaid: a receipt in Achats > Réceptions (Valider, PIN), the three ai_drafts kinds in
// « Propositions de Mosaid IA » (1310). Rights are the person's own: the database checks them per op.
// HR wall: proposer_classement_document never touches an RH / identity / HR-routed document (1310 app._ai_filing_walled),
// and the read tools never list them (0903 / 1137).
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from '@erp/contract';
import { ApiError } from '../errors.js';
import { field } from './format-fr.js';
import { DRAFT_ANNOTATIONS, runDraftTool, type OpCall, type ToolDeps, type ToolOut } from './run.js';

/** Draft tools and the ops each may run: one create op + reads. */
export const DRAFT_STOCK_TOOL_OPS = {
  creer_reception_brouillon: ['receipts.draft', 'receipts.get'],
  creer_transfert_brouillon: ['ai_drafts.transfer_create', 'ai_drafts.get'],
  proposer_classement_document: ['ai_drafts.filing_propose', 'ai_drafts.get'],
  creer_fiche_partenaire_brouillon: ['ai_drafts.partner_create', 'ai_drafts.get', 'customers.list', 'suppliers.list'],
} as const satisfies Record<string, readonly string[]>;

export const DRAFT_STOCK_WRITE_OPS = ['receipts.draft', 'ai_drafts.transfer_create', 'ai_drafts.filing_propose', 'ai_drafts.partner_create'] as const;

const PROPOSALS_PATH = '/a/inbox/propositions-ia';

const id = () => z.uuid();
const qty = () => z.number().finite().positive().max(99_999_999_999);
const note = () => z.string().trim().min(1).max(1000).optional().describe('Note pour la personne qui décidera (facultatif)');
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

const made = (previous: boolean, created: string) => (previous ? 'existe déjà (même demande, rien de nouveau créé)' : created);

function out(lines: string[], createdId: string, url: string, type: string, existed: boolean, extra: Record<string, unknown>): ToolOut {
  return { text: lines.join('\n'), structured: { type, id: createdId, url, dejaCree: existed, ...extra }, rows: 1, createdId };
}

interface DraftRead {
  status: string;
  transfer: { fromLocationName: string | null; toLocationName: string | null; lines: unknown[] } | null;
  partner: { partnerKind: string; name: string; ice: string | null; city: string | null } | null;
  filing: { documentName: string | null; folderName: string | null; tags: { name: string }[]; recordType: string | null } | null;
}

export function registerDraftStockTools(server: McpServer, deps: ToolDeps): void {
  // ---- receipt (draft goods-in) ----------------------------------------------------------------
  server.registerTool(
    'creer_reception_brouillon',
    {
      title: 'Créer une réception brouillon',
      description:
        "Prépare une réception de marchandises BROUILLON (sans numéro, rien n'entre en stock). Le fournisseur, la commande, les articles et les unités se cherchent d'abord avec « rechercher ». " +
        "Quantités seulement, jamais de prix. Le magasin et la date se choisissent ensuite dans Mosaid ; une personne valide la réception avec le PIN.",
      inputSchema: z.strictObject({
        fournisseurId: id().optional().describe('Identifiant du fournisseur (facultatif)'),
        commandeId: id().optional().describe('Commande fournisseur reçue (facultatif)'),
        lignes: z
          .array(
            z.strictObject({
              articleId: id().describe("Identifiant de l'article"),
              uniteId: id().optional().describe("Identifiant de l'unité (sinon l'unité de base)"),
              quantite: qty().describe('Quantité reçue'),
              lot: z.string().trim().min(1).max(60).optional().describe('Numéro de lot (facultatif)'),
              peremption: z.iso.date().optional().describe('Date de péremption AAAA-MM-JJ (facultatif)'),
            }),
          )
          .min(1)
          .max(200),
        reference: reference(),
      }),
      annotations: DRAFT_ANNOTATIONS,
    },
    async (args, ctx) =>
      runDraftTool(deps, ctx.http?.authInfo, 'creer_reception_brouillon', DRAFT_STOCK_TOOL_OPS.creer_reception_brouillon, args, async ({ call, eventId, previousId }) => {
        // app.draft_receipt is idempotent on clientEventId itself: a repeat gets the first receipt back.
        const receiptId = ((await call('receipts.draft', {
          clientEventId: eventId,
          supplierId: args.fournisseurId ?? null,
          purchaseOrderId: args.commandeId ?? null,
          photoPath: null,
          lines: args.lignes.map((l) => ({
            itemId: l.articleId,
            unitId: l.uniteId ?? null,
            qty: l.quantite,
            batchNumber: l.lot ?? null,
            expiryDate: l.peremption ?? null,
          })),
        })) as { id: string }).id;
        const r = await readBack<{ status: string; supplierName: string | null; needsCheck: boolean; lines: unknown[] }>(call, 'receipts.get', { receiptId });
        const url = webLink(deps, `/a/achats/receptions/${receiptId}`);
        const lines = [
          `Réception brouillon ${made(previousId !== null, 'créée')}${r?.supplierName ? ` pour « ${field(r.supplierName)} »` : ''}.`,
          ...(r ? [`${r.lines.length} ligne(s).${r.needsCheck ? ' À vérifier dans Mosaid.' : ''}`] : []),
          "Rien n'est entré en stock : une personne choisit le magasin et valide la réception dans Mosaid, avec le PIN.",
          `Ouvrir dans Mosaid : ${url} (id : ${receiptId})`,
        ];
        return out(lines, receiptId, url, 'reception', previousId !== null, r ? { fournisseur: field(r.supplierName), statut: r.status, lignes: r.lines.length } : {});
      }),
  );

  // ---- transfer draft --------------------------------------------------------------------------
  server.registerTool(
    'creer_transfert_brouillon',
    {
      title: 'Créer un transfert de stock (brouillon)',
      description:
        "Prépare un transfert de stock BROUILLON entre deux magasins (rien ne bouge). Les magasins, les articles et les lots se cherchent d'abord avec « rechercher » / « stock ». " +
        "Quantités dans l'unité de base de l'article. Une personne valide le transfert dans Mosaid (Propositions de Mosaid IA), avec le PIN.",
      inputSchema: z.strictObject({
        depuisMagasinId: id().describe('Magasin de départ'),
        versMagasinId: id().describe("Magasin d'arrivée"),
        lignes: z
          .array(
            z.strictObject({
              articleId: id().describe("Identifiant de l'article"),
              lotId: id().optional().describe('Lot (articles suivis par lot)'),
              quantite: qty().describe("Quantité dans l'unité de base"),
            }),
          )
          .min(1)
          .max(200),
        note: note(),
        reference: reference(),
      }),
      annotations: DRAFT_ANNOTATIONS,
    },
    async (args, ctx) =>
      runDraftTool(deps, ctx.http?.authInfo, 'creer_transfert_brouillon', DRAFT_STOCK_TOOL_OPS.creer_transfert_brouillon, args, async ({ call, eventId, previousId }) => {
        const draftId = ((await call('ai_drafts.transfer_create', {
          clientEventId: eventId,
          fromLocationId: args.depuisMagasinId,
          toLocationId: args.versMagasinId,
          lines: args.lignes.map((l) => ({ itemId: l.articleId, batchId: l.lotId ?? null, qtyBase: l.quantite })),
          note: args.note ?? null,
        })) as { id: string }).id;
        const d = await readBack<DraftRead>(call, 'ai_drafts.get', { id: draftId });
        const url = webLink(deps, PROPOSALS_PATH);
        const t = d?.transfer;
        const lines = [
          `Transfert brouillon ${made(previousId !== null, 'créé')}${t ? ` de « ${field(t.fromLocationName)} » vers « ${field(t.toLocationName)} »` : ''}.`,
          ...(t ? [`${t.lines.length} ligne(s).`] : []),
          "Rien n'a bougé : une personne valide le transfert dans Mosaid (Propositions de Mosaid IA), avec le PIN.",
          `Ouvrir dans Mosaid : ${url} (id : ${draftId})`,
        ];
        return out(lines, draftId, url, 'transfert_brouillon', previousId !== null, t ? { depuis: field(t.fromLocationName), vers: field(t.toLocationName), statut: d?.status, lignes: t.lines.length } : {});
      }),
  );

  // ---- filing proposal -------------------------------------------------------------------------
  server.registerTool(
    'proposer_classement_document',
    {
      title: 'Proposer le classement d’un document',
      description:
        "Propose où classer un document existant des Documents : un dossier, des étiquettes et/ou une fiche liée (au moins un des trois). Le document, le dossier et les étiquettes se cherchent d'abord avec « rechercher » / « lister ». " +
        "Rien ne change tant qu'une personne n'accepte pas dans Mosaid (Propositions de Mosaid IA). Jamais pour les documents RH ni les pièces d'identité.",
      inputSchema: z.strictObject({
        documentId: id().describe('Identifiant du document'),
        dossierId: id().optional().describe('Dossier où le ranger (facultatif)'),
        etiquetteIds: z.array(id()).max(50).optional().describe('Étiquettes à ajouter (facultatif)'),
        lien: z
          .strictObject({
            type: z.enum(['quote', 'sales_order', 'delivery_note', 'invoice', 'customer', 'supplier', 'purchase_order', 'receipt', 'supplier_invoice', 'payment', 'expense', 'product', 'item', 'project', 'tender', 'opportunity']).describe('Type de fiche'),
            id: id().describe('Identifiant de la fiche'),
          })
          .optional()
          .describe('Fiche à laquelle lier le document (facultatif)'),
        note: note(),
        reference: reference(),
      }),
      annotations: DRAFT_ANNOTATIONS,
    },
    async (args, ctx) =>
      runDraftTool(deps, ctx.http?.authInfo, 'proposer_classement_document', DRAFT_STOCK_TOOL_OPS.proposer_classement_document, args, async ({ call, eventId, previousId }) => {
        const draftId = ((await call('ai_drafts.filing_propose', {
          clientEventId: eventId,
          documentId: args.documentId,
          folderId: args.dossierId ?? null,
          tagIds: args.etiquetteIds ?? [],
          link: args.lien ? { recordType: args.lien.type, recordId: args.lien.id } : null,
          note: args.note ?? null,
        })) as { id: string }).id;
        const d = await readBack<DraftRead>(call, 'ai_drafts.get', { id: draftId });
        const url = webLink(deps, PROPOSALS_PATH);
        const f = d?.filing;
        const what = f
          ? [
              ...(f.folderName ? [`dossier « ${field(f.folderName)} »`] : []),
              ...(f.tags.length > 0 ? [`étiquettes ${f.tags.map((x) => `« ${field(x.name)} »`).join(', ')}`] : []),
              ...(f.recordType ? ['lien vers une fiche'] : []),
            ].join(' ; ')
          : '';
        const lines = [
          `Proposition de classement ${made(previousId !== null, 'créée')}${f?.documentName ? ` pour « ${field(f.documentName)} »` : ''}.`,
          ...(what ? [`Proposé : ${what}.`] : []),
          "Rien n'a changé : une personne accepte ou refuse dans Mosaid (Propositions de Mosaid IA).",
          `Ouvrir dans Mosaid : ${url} (id : ${draftId})`,
        ];
        return out(lines, draftId, url, 'classement_document', previousId !== null, f ? { document: field(f.documentName), dossier: field(f.folderName), statut: d?.status } : {});
      }),
  );

  // ---- partner record draft --------------------------------------------------------------------
  server.registerTool(
    'creer_fiche_partenaire_brouillon',
    {
      title: 'Proposer une fiche client ou fournisseur',
      description:
        "Propose une nouvelle fiche client ou fournisseur (nom, ICE, ville…). Si une fiche du même type a déjà cet ICE, rien n'est créé et la fiche existante est indiquée. " +
        "La fiche n'existe qu'après acceptation par une personne dans Mosaid (Propositions de Mosaid IA) ; ses mentions légales sont ensuite vérifiées comme d'habitude.",
      inputSchema: z.strictObject({
        type: z.enum(['client', 'fournisseur']).describe('client ou fournisseur'),
        nom: z.string().trim().min(1).max(200).describe('Nom usuel'),
        raisonSociale: z.string().trim().min(1).max(200).optional().describe('Raison sociale (facultatif)'),
        ice: z.string().trim().min(1).max(30).optional().describe('ICE (15 chiffres)'),
        ville: z.string().trim().min(1).max(100).optional().describe('Ville'),
        adresse: z.string().trim().min(1).max(300).optional().describe('Adresse (facultatif)'),
        telephone: z.string().trim().min(1).max(30).optional().describe('Téléphone (facultatif)'),
        societe: z.boolean().optional().describe('true = une société, false = une personne'),
        note: note(),
        reference: reference(),
      }),
      annotations: DRAFT_ANNOTATIONS,
    },
    async (args, ctx) =>
      runDraftTool(deps, ctx.http?.authInfo, 'creer_fiche_partenaire_brouillon', DRAFT_STOCK_TOOL_OPS.creer_fiche_partenaire_brouillon, args, async ({ call, eventId, previousId }) => {
        const partnerKind = args.type === 'client' ? 'customer' : 'supplier';
        const ice = args.ice?.replace(/[\s.\-]/g, '');
        // The existing record, read with the person's own rights (a new call only: a repeat returns the first proposal).
        if (ice && previousId === null) {
          const listOp = partnerKind === 'customer' ? 'customers.list' : 'suppliers.list';
          const page = await readBack<{ rows: { id: string; name: string }[] }>(call, listOp, {
            filters: ['active', 'archived'],
            search: { field: 'ice', text: ice },
            limit: 1,
          });
          const hit = page?.rows[0];
          if (hit) {
            const path = partnerKind === 'customer' ? `/a/ventes/clients/${hit.id}` : `/a/achats/fournisseurs/${hit.id}`;
            throw new ApiError(409, 'duplicate_partner', `« ${field(hit.name)} » (id : ${hit.id}, ${webLink(deps, path)})`);
          }
        }
        const draftId = ((await call('ai_drafts.partner_create', {
          clientEventId: eventId,
          partnerKind,
          name: args.nom,
          legal: {
            ...(args.raisonSociale ? { legalName: args.raisonSociale } : {}),
            ...(ice ? { ice } : {}),
            ...(args.ville ? { city: args.ville } : {}),
            ...(args.adresse ? { address: args.adresse } : {}),
            ...(args.telephone ? { phone: args.telephone } : {}),
            ...(args.societe !== undefined ? { isCompany: args.societe } : {}),
          },
          note: args.note ?? null,
        })) as { id: string }).id;
        const d = await readBack<DraftRead>(call, 'ai_drafts.get', { id: draftId });
        const url = webLink(deps, PROPOSALS_PATH);
        const p = d?.partner;
        const kindFr = args.type === 'client' ? 'client' : 'fournisseur';
        const lines = [
          `Proposition de fiche ${kindFr} ${made(previousId !== null, 'créée')}${p ? ` : « ${field(p.name)} »${p.ice ? `, ICE ${p.ice}` : ''}${p.city ? `, ${field(p.city)}` : ''}` : ''}.`,
          "La fiche n'existe pas encore : une personne l'accepte ou la refuse dans Mosaid (Propositions de Mosaid IA).",
          `Ouvrir dans Mosaid : ${url} (id : ${draftId})`,
        ];
        return out(lines, draftId, url, `fiche_${kindFr}_brouillon`, previousId !== null, p ? { nom: field(p.name), ice: p.ice, ville: field(p.city), statut: d?.status } : {});
      }),
  );
}
