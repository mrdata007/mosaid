// A form screen is data too (plan W11): a FormDef says which fields, lines, buttons, steps and totals a
// record has; FormView draws them with the generic widgets. Nothing here computes a total or a number.
import type { Status } from '../../mosaid/Shape';
import type { BadgeTone } from '../list/types';
import type { ComponentType, ReactNode } from 'react';
import type { ApiClient } from '../../api/client';
import type { RefreshScope } from '../../api/query';
import type { FailureCode } from '../../api/errors';
import type { Transport } from '../../api/transport';
import type { PermissionCode, PermissionNeeds } from '../../apps/permissions';
import type { RecordKind } from '../../apps/record-links';
import type { LabelKey } from '../../apps/registry';
import type { ChatterRecord } from '../chatter/Chatter';
import type { ChatterWords } from '../chatter/Thread';
import type { ScanHit } from '../scan/resolve';

export type FieldWidget = 'phone' | 'char' | 'text' | 'many2one' | 'date' | 'money' | 'selection' | 'boolean' | 'tags' | 'file';

export interface Option {
  baseUnitId?: string;
  value: string;
  label: string;
}

/** Where a many2one looks for its choices (typing filters them on the server or in a small list). */
export interface Many2OneSource {
  /** `labelNamed` (FW2): the create choice once a name is typed, e.g. "Créer « {{name}} »" (the typed text as `name`). */
  create?: { permission: PermissionCode; label: LabelKey; help: LabelKey; labelNamed?: LabelKey };
  /** `open`: the list is shown (a source asking the server may wait until then); absent = treat as open. */
  useOptions: (text: string, onCreated: (option: Option) => void, open?: boolean) => {
    options: Option[];
    loading: boolean;
    /** Said in the list instead of "Aucun résultat" when there is no choice yet (e.g. type 2 characters first). */
    hint?: string | null;
    openCreate?: (name: string) => void;
    dialog?: ReactNode;
  };
}

export interface FieldDef<D, R> {
  id: string;
  labelKey: LabelKey;
  widget: FieldWidget;
  get: (draft: D, rec: R | null) => unknown;
  set?: (draft: D, value: unknown) => D;
  required?: boolean;
  readOnly?: (rec: R | null) => boolean;
  placeholderKey?: LabelKey;
  /** Accepted MIME types for a file input. */
  accept?: string;
  /** selection / tags (the draft lets the choices depend on what is typed: e.g. the batches of the chosen item) */
  useOptions?: (draft: D) => Option[];
  /** many2one */
  source?: Many2OneSource;
  /**
   * many2one: what its value opens (audit L1), a record kind of the central map (apps/record-links.ts) or the path
   * itself. Drawn as a link (read-only) or an arrow after the picker (editable), only when the person may open it.
   */
  opens?: RecordKind | ((value: Option, rec: R | null) => string | null);
  /** Drawn to match the reference, inert, replica build only (the database has no such field yet). */
  stub?: boolean;
  /**
   * Hook: the field's explanation (e.g. the customer's address and ICE, catalogue V-03). Since 2026-12-17 it opens from
   * an "i" after the label (views/info/InfoHint); it stays written under the field while the field is invalid.
   */
  useHint?: (draft: D, rec: R | null) => string | null;
  /**
   * The hint stays written under the field instead of behind the "i": for a hint that is a warning or that people must
   * read without asking, or the record's own data (e.g. the customer's address and ICE). Set field by field.
   */
  hintAlways?: boolean;
  /**
   * When true (or returning true for the draft), a non-empty `useHint` replaces the generic `invalidNumber` message so
   * the field's own clear explanation is drawn once as the alert while `validate` keeps the real field name.
   */
  ownErrorText?: boolean | ((draft: D, rec: R | null) => boolean);
  /** char: the on-screen keyboard (an ICE is digits only: inputMode 'numeric') and the longest value typed (FW4). */
  inputMode?: 'numeric' | 'decimal' | 'tel' | 'email';
  maxLength?: number;
  /** 'note': the hint as Odoo's italic grey help text under a field (e.g. V-11 invoice policy). */
  hintStyle?: 'note';
  /** Words after the value on the same line (e.g. a product's cost "par Unité", catalogue V-11). */
  suffix?: (draft: D, rec: R | null) => string | null;
  /** Permissions the field needs (me.permissions); without them it is not drawn (e.g. Coût without costs.view). */
  needs?: readonly PermissionCode[];
  /** Permissions needed to CHANGE the field on top of the form's editNeeds (else drawn read-only, e.g. Coût without costs.edit). */
  editNeeds?: readonly PermissionCode[];
  /** Hook: not drawn at all while the typed draft says so (e.g. the batch of an item that has none). Hooks allowed. */
  useHidden?: (draft: D, rec: R | null) => boolean;
  /** Not drawn at all for this record (e.g. "Montant dû" when the server sends null: nothing, never 0). */
  hidden?: (rec: R | null) => boolean;
}

export interface LineColumn<L> {
  id: string;
  labelKey: LabelKey;
  widget: 'many2one' | 'char' | 'number' | 'money' | 'selection' | 'amount';
  positive?: boolean;
  /** Prices may be zero, but cannot be negative on a purchase order. */
  nonnegativePrice?: boolean;
  get: (line: L, ctx?: FormContext) => unknown;
  set?: (line: L, value: unknown) => L;
  /** This cell is read-only on this line (e.g. the item of an invoice line made from an order line: the server keeps it). */
  readOnlyFor?: (line: L) => boolean;
  width?: number;
  required?: boolean;
  useOptions?: () => Option[];
  source?: Many2OneSource;
  /** Hook: the label of a many2one value (e.g. an item name looked up from its id), or the text of a read-only cell. Called on every render. */
  useDisplay?: (line: L) => string;
  /** Hook: this line's own choices (e.g. GW1 I-99: only the item's units marked for sale); undefined = useOptions. */
  useLineOptions?: (line: L) => Option[] | undefined;
  /** Absent = always shown; 'show' / 'hide' = in the lines' optional-columns menu, shown / hidden by default (V-48 / I-103). */
  optional?: 'show' | 'hide';
  /** An optional column a line total depends on (Rem.%): shown whenever a line has a value, whatever the menu says. */
  whenSet?: boolean;
  /** S4: optional hook returning a short suffix appended to the column header (e.g. 'TTC' or 'HT' in FR and AR). */
  useHeaderSuffix?: (draft?: unknown) => string | null;
  /** Hook: this cell is read-only for this line (e.g. the lot of an item without lot tracking). */
  useReadOnly?: (line: L) => boolean;
  /** Hook: a warning on this cell (orange, with this sentence as its title), e.g. a net under the proposed price; null = none. */
  useMark?: (line: L) => string | null;
  /** GA-13: wrap multi-word text (e.g. product variant names) instead of clipping with an ellipsis. */
  wrap?: boolean;
  /**
   * Hook (many2one): Enter on typed text that matches no choice (e.g. GW1: a scanned barcode). Resolves to
   * the new line, or to a sentence to show under the cell (e.g. "introuvable").
   */
  useEnterText?: () => (line: L, text: string) => Promise<L | string>;
}

export interface LinesDef<D, L> {
  get: (draft: D) => L[];
  set: (draft: D, lines: L[]) => D;
  newLine: () => L;
  key: (line: L) => string;
  columns: LineColumn<L>[];
  /** Section / note lines: the database has none yet (stubs). */
  stubLinks: LabelKey[];
  /** The add link's words when the lines are not products (e.g. DO-11 "Ajouter une ligne"); default "Ajouter un produit". */
  addKey?: LabelKey;
  /** The add control drawn as a visible button, not a small link (Ali 2026-11-30, the quote form). */
  addButton?: boolean;
  /** The rows are given (e.g. GW5: one per delivery note line of a bon de retour): no add link, no trash. A function: per record (e.g. N2: an invoice made from delivery notes). */
  fixed?: boolean | ((draft: D) => boolean);
  /** Rows can be removed but not added here (e.g. W2-E: a product step needs its picture, added by its own dialog). */
  noAdd?: boolean;
  /** This line's cells are not edited in place (e.g. an older PO line typed as printed, A3d); it can still be removed. */
  lineReadOnly?: (line: L) => boolean;
  /** Hook: optional columns shown by default for these lines (e.g. Lot / Péremption once a line's item is lot-tracked), until hidden from the menu. */
  useAutoShow?: (lines: L[]) => readonly string[];
  /** Hook: columns left out for these lines (e.g. Reçu / Maximum once a return is posted). */
  useHiddenColumns?: (lines: L[]) => readonly string[];
  /** A block under the lines with the draft in hand (e.g. GW2: the price proposal of changed lines, the Remise button). */
  extra?: ComponentType<{ draft: D; editable: boolean; onChange: (draft: D) => void }>;
  /**
   * Camera scan (views/scan, Ali 2026-12-03): a "Scanner" button over the editable lines. useApply (a hook) gives the
   * rule: the scanned item into the lines (the new lines + the sentence said on the sheet), or a plain refusal.
   */
  scan?: {
    titleKey: LabelKey;
    useApply: () => (lines: L[], hit: ScanHit, qty: number) => { lines: L[]; text: string } | { refused: string };
  };
}

export interface FormAction<R> {
  id: string;
  labelKey: LabelKey;
  /** Draws the words itself when they depend on live data (e.g. 0186 gear: Bloquer / Débloquer le client); labelKey stays the fallback. */
  labelAs?: ComponentType<{ rec: R }>;
  primary?: boolean;
  destructive?: boolean;
  /** Writes nothing: stays open for a read-only company (pdf, preview and "print..." ids do without saying so). */
  reads?: boolean;
  /** A write the server still allows a read-only company (contract PLAN_READ_ONLY_WRITE_ALLOW): stays open. */
  readOnlyAllowed?: boolean;
  /** Phone: the one button that stays in the bar beside the pinned one, instead of going to "Actions". */
  keepOnPhone?: boolean;
  /** The button is drawn disabled while `when` says so; `Why` is drawn next to it, says why and what to do (`id` = its description). */
  blocked?: { when: (rec: R, ctx: FormContext) => boolean; Why: ComponentType<{ id: string }> };
  /** Gear actions that must operate on the exact saved record on screen. */
  requiresClean?: boolean;
  /** Drawn only in replica builds; never fakes the action. */
  stub?: boolean;
  /**
   * Asks first (a dialog), then runs. `values` fills the texts' placeholders from the record (e.g. the
   * order number and the customer); `confirmKey` / `backKey` replace the buttons' default words.
   * `detail` says more under the body with the record in hand (FW1: the number, the totals and the consequence of
   * posting an invoice); `dirty` = the screen holds changes not saved yet (they are saved first, then it runs), `draft` = those changes.
   * A `destructive` action's question puts the safe answer first: it has the focus and the primary style (FW1);
   * without a `confirmKey` its button says the action's own label. `danger`: the same window for a step that cannot be
   * undone but keeps its place among the buttons (a destructive one moves to the Actions menu).
   */
  confirm?: { titleKey: LabelKey; bodyKey: LabelKey; values?: (rec: R) => Record<string, string>; confirmKey?: LabelKey; backKey?: LabelKey; danger?: boolean; detail?: ComponentType<{ rec: R; dirty: boolean; draft?: unknown }> };
  /** Ask `confirm` only when this says so, from the record and the draft on screen (e.g. an expired lot received); absent = always. */
  confirmWhen?: (rec: R, draft: unknown) => boolean;
  run?: (client: ApiClient, rec: R, transport: Transport) => Promise<unknown>;
  /** Opens a server-made PDF of the record. */
  pdf?: PdfKind;
  /**
   * Opens a screen of the form's FormDef.preview (V9): 'preview' = the document as the customer would see it
   * (Aperçu, J12, inside the app only); 'email' = the "Envoyer par email" composer as a preview (never sends).
   * A stub with `opens` is drawn in the replica build only and opens its preview there (the e-mail button: no
   * e-mail is sent before Ali's OK and a mail service).
   */
  opens?: 'preview' | 'email' | 'duplicate';
  /** On 409 already_decided (someone decided it first): reload the record and show it, no error. */
  reloadOnDecided?: boolean;
  /** Other codes meaning "the record changed meanwhile" (e.g. invalid_transition): reload and show it, no error box. */
  reloadOn?: readonly FailureCode[];
  /** A plain sentence for a known refusal (e.g. document_linked) instead of the generic error. */
  errorKeys?: Partial<Record<FailureCode, LabelKey>>;
  /** A sentence made from the refusal itself (e.g. which receipt line lacks its lot); wins over errorKeys; null = none. */
  errorText?: (error: unknown) => string | null;
  /** Permissions the action needs (me.permissions); without them the action is not drawn. */
  needs?: PermissionNeeds;
  /** Opens this dialog instead of running (e.g. V5 "Créer une facture": the invoice type, then the op). */
  /**
   * `onFollow` closes the dialog and presses another action of the form the usual way (its permission is checked by
   * the form; e.g. "Demander la vérification" when Confirmer inside the dialog answers check_required).
   */
  dialog?: ComponentType<{ rec: R; onClose: () => void; onFollow?: (next: FormAction<R>) => void }>;
  /**
   * A known refusal answered by its own dialog (plain French, e.g. not_live / check_required on Confirmer),
   * with an optional follow-up button (`follow`) (e.g. "Demander la vérification").
   */
  errorDialogs?: Partial<Record<FailureCode, ErrorDialog<R>>>;
  /** The toast after a successful run (default "Fait"). */
  doneKey?: LabelKey;
  /** The toast's words made from what `run` returned (e.g. a download that also carries a notice); wins over doneKey. */
  doneKeyFor?: (result: unknown) => { key: LabelKey; warning?: boolean };
}

export interface ErrorDialog<R> {
  titleKey: LabelKey;
  bodyKey: LabelKey;
  /**
   * Says more than bodyKey with the record in hand (e.g. W2-A: which legal mention is missing, and whose); drawn under it.
   * `error` = the refusal itself (e.g. 0732: the receipt lines beyond their order it carries).
   * `onRetry` = close the dialog and run the refused action again at once (no confirmation sheet: it was answered
   * already), e.g. the owner approves his own first invoice in the dialog, then it is confirmed (ventes/checks.tsx).
   */
  detail?: ComponentType<{ rec: R; error?: unknown; onClose?: () => void; onRetry?: () => void }>;
  /** The follow-up button (primary unless closePrimary), e.g. "Demander la vérification". */
  follow?: FormAction<R>;
  /** The close button's words instead of "Fermer" (e.g. 0732 "Corriger"). */
  closeKey?: LabelKey;
  /** The close button is the default one and the follow-up the second (e.g. 0732: "Corriger" before "Recevoir quand même"). */
  closePrimary?: boolean;
}

/** Kinds of the server's document PDF route (contract PDF_DOCUMENT_KINDS). */
export type PdfKind = 'quote' | 'delivery_note' | 'invoice' | 'order' | 'purchase_order' | 'rfq' | 'tender' | 'delivery_return' | 'bank_deposit';

/** One line of the previewed document, as the database gives it. */
export interface PreviewLine {
  key: string;
  description: string;
  /** Decimal string of the database ("2.000"). */
  qty: string;
  /** null = the database has none (an older PO line typed as printed, A3d): the cell stays empty. */
  unitPriceCentimes: number | null;
  listPriceCentimes?: number | null;
  discountBp?: number | null;
  vatRateBp: number | null;
  htCentimes: number;
}

/**
 * The document of a record as its customer would see it (V9: Aperçu / e-mail preview, journey J12). Every
 * figure is the record's (the database's); the official file stays the server's PDF.
 */
export interface PreviewDef<R> {
  unavailable?: (rec: R) => LabelKey | null;
  pdf: 'quote' | 'order' | 'purchase_order' | 'invoice';
  /** The document's name: "Devis", "Bon de commande". */
  docKey: LabelKey | ((rec: R) => LabelKey);
  /** The label before the partner's name (default "Client"; a purchase order: "Fournisseur"). */
  partyKey?: LabelKey;
  /** The printed number, or null (a draft has none: it carries the draft mark instead). */
  number: (rec: R) => string | null;
  /** The server's mark on the PDF (contract DRAFT_MARK / CANCELLED_MARK), or null. */
  mark: (rec: R) => 'draft' | 'cancelled' | null;
  customer: (rec: R) => string;
  /** S5: partner id and invoice id (if any) so Aperçu loads the same legal details / snapshots as the PDF. */
  partnerId?: (rec: R) => string | null;
  invoiceId?: (rec: R) => string | null;
  pricesIncludeVat?: (rec: R) => boolean | undefined;
  dates: (rec: R) => { labelKey: LabelKey; date: string | null }[];
  lines: (rec: R) => PreviewLine[];
  /** Accepter et signer / Refuser on the customer page: a quote waiting for an answer (stubs: no portal). */
  awaitsAnswer: (rec: R) => boolean;
}

export interface Step {
  id: string;
  labelKey: LabelKey;
  /** The step's name as the server gives it (e.g. a CRM stage), shown instead of labelKey. */
  text?: string;
}

/** A smart button of the control panel (catalogue V-03: "Livraison 1", "Factures 1"): a count from the record. */
export interface SmartButton {
  searchCaption?: import('../search/model').SearchCaption;
  id: string;
  /** Opens the attachments panel of the current record using the same rights as the paperclip. */
  attachments?: boolean;
  labelKey: LabelKey;
  /** null = no count in the database (a stub draws the label alone, never an invented number). */
  count: number | null;
  /** The one document it opens, named by its number in place of the count ("Avoir AV-2026-0001": one button per document). */
  number?: string | null;
  icon: 'truck' | 'invoice' | 'sales' | 'document' | 'inout' | 'flask' | 'swap';
  /** No screen to open yet: drawn, inert. */
  inert?: boolean;
  /** Not in the database: drawn inert in the replica build only. */
  stub?: boolean;
  /** A second label line instead of the count (e.g. "Entrée : / Sortie :"). */
  label2Key?: LabelKey;
  /** Opens this path (in the app), e.g. "Factures 1" -> the invoice. */
  to?: string;
  /** The rights `to` needs (its action's and app's); without them the button is drawn inert (apps/permissions linkAllowed). */
  needs?: readonly PermissionCode[];
  /** As wide as its label (e.g. C-11 "Bons de commande 1", 154 wide), never wrapped. */
  fit?: boolean;
}

/**
 * What a form's buttons may depend on besides the record: the company's flags (me.company), read only when
 * the form asks for them (FormDef.usesCompany). null while loading or when not asked.
 */
export interface FormContext {
  company: { lockConfirmedOrders: boolean; invoicingLive: boolean; pricesIncludeVat?: boolean; ublEnabled?: boolean } | null;
}

export interface FormDef<R, D, L = unknown> {
  /** Reading layout when a saved document is opened from its list. Full details
   * remain available for editing metadata, printing and the activity thread. */
  document?: {
    labelKey: LabelKey;
    listLabelKey?: LabelKey;
    itemsLabelKey?: LabelKey;
    totalLabels?: Partial<Record<LabelKey, LabelKey>>;
    party: (record: R, draft: D) => string;
    details: ComponentType<{ record: R; draft: D }>;
    dates: (record: R, draft: D) => { labelKey: LabelKey; value: string | null }[];
    editNeeds: readonly PermissionCode[];
    canReviewLines?: (record: R) => boolean;
  };
  key: string;
  /**
   * What a save, an action or a step refreshes (GA-04): absent = every query; 'document' = all but the shell and
   * the catalogue lookups (a quote / order / invoice / purchase order changes neither).
   */
  refresh?: RefreshScope;
  /** The buttons depend on me.company (e.g. "Verrouiller" only with "Verrouiller les ventes confirmées" on). */
  usesCompany?: boolean;
  /** Only an action marked `primary` is the filled / pinned button: with none, the first action is not promoted. */
  markedPrimaryOnly?: boolean;
  /** A pill at the sheet's top end (e.g. Odoo's "Verrouillé" padlock, or G11 "Coût saisi"), or null. */
  sheetBadge?: (rec: R) => { labelKey: LabelKey; icon?: 'lock' | 'danger'; tone?: 'warning' | 'info' | 'neutral' } | null;
  /** The record's state as the list's status chip (shape + word), on its own row under the title. */
  titleChip?: (rec: R) => { labelKey: LabelKey; tone: BadgeTone; s?: Status } | null;
  /** No create op the web can call yet: "Nouveau" is a stub (replica build only) and /new shows nothing. */
  createStub?: boolean;
  /** Permissions needed to edit the fields (me.permissions); without them the record is read-only. */
  editNeeds?: PermissionNeeds | ((rec: R | null) => PermissionNeeds);
  /** Where "Nouveau" leads (default: this action's new record), e.g. an order is born as a quote. */
  newPath?: string;
  /** When creating the record immediately starts work, name that effect on the save button. */
  createLabelKey?: LabelKey;
  /** The toast after a save (default "Enregistré"), e.g. a customer whose legal fields go to the Checker. */
  savedKey?: (draft: D, rec: R | null) => LabelKey | null;
  /**
   * Partner-style sheet (catalogue K-10 / K-11): a radio row above the title (e.g. Particulier / Société, its
   * choices from useOptions), the title as an input bound to this field, and a drawn picture box at the top
   * end (never a photo of a person: a building or a silhouette).
   */
  topRadio?: FieldDef<D, R>;
  titleField?: FieldDef<D, R>;
  /** The record's secondary actions under "Actions" in every app that opens it (one partner record, H7). */
  actionMenuLabel?: boolean;
  /** Let the sheet show the full name over several lines while the input is at rest. */
  wrapTitle?: boolean;
  picture?: (draft: D) => 'company' | 'person';
  /** A line above the sheet about the record's state (e.g. a customer's Checker status), or null. */
  banner?: (rec: R, ctx: FormContext) => { tone: 'info' | 'success' | 'warning' | 'danger'; labelKey: LabelKey; text?: string } | null;
  /**
   * A block of its own above the sheet, under the banner (e.g. GW2c: Odoo's orange credit alert V-46, read
   * from its own op): rendered for a saved record only.
   */
  notice?: ComponentType<{ rec: R }>;
  /** Navigation beside the workflow steps on a saved record, outside of write actions. */
  statusLinks?: ComponentType<{ rec: R }>;
  /**
   * Optional block rendered for both NEW and saved records with the live draft in hand
   * (e.g. W5-3d late-payer warning banner on a new quote as soon as a customer is chosen).
   */
  draftNotice?: ComponentType<{ draft: D; rec: R | null }>;
  /** The payment (or won) mark, or null: a status tag beside the title (`s` its shape, else the tone's); the replica
   * draws it as the ribbon across the sheet's top end corner (catalogue C-11: PARTIEL, EN PAIEMENT, PAYÉ). */
  ribbon?: (rec: R) => { labelKey: LabelKey; tone: 'success' | 'info' | 'warning' | 'neutral'; s?: 'ok' | 'warn' | 'danger' | 'info' | 'draft' } | null;
  /** Smart buttons in the control panel's middle (counts from the record). */
  smartButtons?: (rec: R) => SmartButton[];
  /** The "Plus" dropdown after the smart buttons (catalogue V-11-plus-menu); stubs only today (replica build). */
  smartMore?: (rec: R) => SmartButton[];
  /** A small label above the title (catalogue V-11 "Nom du produit"; C-11 / C-13 "Facture client" / "Note de crédit client" by record). */
  titleLabelKey?: LabelKey | ((rec: R | null) => LabelKey);
  /** The favourite star before the title (no favourites in the database: stub, replica build only). */
  titleStar?: boolean;
  /** Product-style picture box at the top end: the record's photo URL, or the drawn empty box (camera +). */
  photo?: (rec: R | null) => string | null;
  /** A row of checkboxes under the title (catalogue V-11: Peut être vendu …). */
  headerChecks?: FieldDef<D, R>[];
  /** Loads the record; null = it does not exist (or is another company's). */
  useRecord: (id: string | null) => { data: R | null | undefined; isPending: boolean; error: unknown; refetch: () => void };
  recordId: (rec: R) => string;
  title: (rec: R | null) => string | null;
  /** Display the stored total only while this unnumbered draft matches the server. */
  savedDraft?: (rec: R) => { status: LabelKey; total: LabelKey; centimes: number } | null;
  toDraft: (rec: R | null) => D;
  /** Opt in to a copy. Start from new defaults and select reusable fields from the freshly loaded record. */
  duplicate?: (source: R, base: D, ctx: FormContext) => D;
  /** Forms whose normal creation flow is a standalone dialog, e.g. invoices. */
  duplicateDialog?: ComponentType<{ rec: R; onClose: () => void }>;
  /** Optional hook returning async default field values (e.g. default warehouse) merged into the untouched base draft. */
  useDefaults?: (rec: R | null) => Partial<D> | null;
  /**
   * A NEW record may start from what the previous screen handed over in the navigation state (`navigate(path, { state })`,
   * never from the URL: nobody can craft a link that fills a form): e.g. a purchase order prepared from the reorder list. Returns
   * the draft to start from (typed by the person, saved with the usual Enregistrer) or null to start empty. Never read for
   * an existing record.
   */
  prefill?: (state: unknown, base: D) => D | null;
  /** Optional help above a new form, based on what the previous screen passed in. */
  newIntro?: ComponentType<{ state: unknown }>;
  /** Field errors before saving: field id -> message key (views:form.*). */
  validate: (draft: D, rec: R | null) => Record<string, 'required' | 'invalidNumber' | 'positiveQuantity' | 'defaultWarehouse' | 'invalidAmount' | 'invalidDate' | 'noLines' | 'chooseProduct'>;
  /** The record's id, or { kept: true }: no answer, kept on the phone and sent later (offline/slot.ts). */
  save: (client: ApiClient, draft: D, rec: R | null, transport?: Transport) => Promise<string | { kept: true }>;
  /** A plain sentence for a known refusal of save (e.g. invalid_event: it may already be saved). */
  saveErrorKeys?: Partial<Record<FailureCode, LabelKey>>;
  /** A sentence made from the refusal itself (e.g. GW2 discount_over_limit with the person's maximum); null = saveErrorKeys / generic. */
  saveErrorText?: (error: unknown) => string | null;
  canEdit: (rec: R | null) => boolean;
  status: (rec: R | null) => string;
  steps: Step[];
  /** Hook: the steps from the server (e.g. the company's CRM stages), replacing `steps`; called on every render. */
  useSteps?: (rec: R | null) => Step[];
  /**
   * A click on a step moves the record there (e.g. CR-10: opportunities.set_stage); null / absent = steps are
   * not clickable for this record. The record is read again after; a refusal shows as the action errors do.
   */
  stepTo?: (rec: R) => ((client: ApiClient, stepId: string) => Promise<unknown>) | null;
  /** Steps shown only when the record is in them (e.g. refused / expired at the end). */
  extraSteps: Step[];
  actions: (rec: R | null, ctx: FormContext) => FormAction<R>[];
  /** Only the first permitted `primary` action is drawn as the primary button; the next ones are secondary. */
  onePrimary?: boolean;
  /**
   * After a 409 already_decided: what became of the record (read again from the server). Returns the
   * text to show (already translated), e.g. "already confirmed: sales order BC-2026-0087", or null.
   */
  onDecided?: (client: ApiClient, rec: R) => Promise<string | null>;
  /** Entries of the record's gear menu (catalogue V-03-gear); stubs shown in replica builds only. */
  gear?: (rec: R | null) => FormAction<R>[];
  /** Optional headings for the two primary field groups, in reading order. */
  groupLabels?: readonly [LabelKey, LabelKey];
  left: FieldDef<D, R>[];
  right: FieldDef<D, R>[];
  /** Notebook tabs; `when` = shown only for these records (e.g. Produits optionnels on quotes only). */
  tabs: {
    id: string;
    labelKey: LabelKey;
    stub?: boolean;
    when?: (rec: R | null) => boolean;
    /** Replace the tab title and omit the lines when only a balance was imported. */
    totalsOnlyLabel?: (rec: R | null) => LabelKey | null;
    /** The tab's own two field groups (catalogue V-11 notebook); absent = the lines and totals. */
    left?: FieldDef<D, R>[];
    right?: FieldDef<D, R>[];
    /** A screen of its own in the tab (e.g. W8 Bilan / Journal): rendered, and so fetched, only while the tab is open. */
    panel?: ComponentType<{ rec: R }>;
    /** Permissions the tab needs (me.permissions); without them the tab is not drawn and its panel never mounts. */
    needs?: readonly PermissionCode[];
  }[];
  /** The lines table under the tabs; absent = a record without lines (e.g. a customer). */
  lines?: LinesDef<D, L>;
  /** `text` replaces the label (already translated, e.g. "Payé le 12/11/2026"); `due` = the "Montant dû" row. */
  /** `pending`: a line has an error to fix; the row says « à corriger » instead of an amount (the area stays in place). */
  /** `keep`: a document number inside the label that is never cut over two lines; `deduction`: a deposit taken off. */
  /** `wide`: a line taken off after the total (a credit note, its payment): on a phone the row takes the whole width. */
  totals?: (rec: R | null, draft?: D, ctx?: FormContext) => { labelKey: LabelKey; centimes: number; big?: boolean; text?: string; due?: boolean; pending?: boolean; keep?: string; deduction?: boolean; wide?: boolean }[];
  /** The chatter under a saved record (W12): its record type and id for the chatter ops. */
  chatter?: (rec: R) => ChatterRecord;
  /** The history's words for states that read otherwise on this record (money paid out: "Payé"; an avoir is masculine). */
  chatterWords?: (rec: R) => ChatterWords | undefined;
  /** Permissions the chatter needs beyond the form's own (the record type's See code in app.chatter_require); without them it is not drawn. */
  chatterNeeds?: readonly PermissionCode[];
  /** The customer's view of the document (Aperçu) and the e-mail preview (V9). */
  preview?: PreviewDef<R>;
}
