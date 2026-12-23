// Fabrication › Produits fabriqués (Mosaid; the reference's closest screens are the hidden work-centre / operation
// lists F-51 / F-52): what the workshop makes and its work steps in order, as the shop phone shows them.
// products.list (every member) / products.get (steps incl. inactive, the stock item, run counts) / products.save +
// products.save_steps (catalog.edit). The form renames the product, links its stock item (the output of a closed run
// goes there), archives it, renames or removes steps (a step left out is deactivated by the server, never deleted;
// its minutes stay). A new step needs its picture (the shop phone shows pictures, not words): "Ajouter une étape"
// uploads it (POST /v1/files kind catalog, id made when the dialog opens: a retry is the same file) and then sends
// the steps. W2-E (FAB-03): Nouveau opens a short dialog (name + picture, uploaded like a step's, then products.save)
// and lands on the new product's form (stock item, steps). The Étapes tab adds no row in place (FAB-05: a new step
// needs its picture, so it only comes from "Ajouter une étape"). Steps keep their order (no drag in the shared lines
// editor: gaps).
import { FILE_MAX_BYTES, FileUploadAnswer, filePath, productsGet, productsList, productsSave, productsSaveSteps, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { request, type ApiClient } from '../../api/client';
import { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { useSession } from '../../auth/session';
import { i18n } from '../../i18n';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { FilePicker } from '../../views/form/FilePicker';
import type { FieldDef, FormAction, FormDef, Option, SmartButton } from '../../views/form/types';
import { defineLocalList, localPage } from '../../views/list/types';
import type { ListQueryLike } from '../../views/search/model';
import { InfoHint } from '../../views/info/InfoHint';
import { useToast } from '../../views/states/states';
import { itemSource } from '../inventaire/receptions';
import { photoUrl } from '../ventes/produits.values';
import type { LabelKey } from '../registry';

const k = (s: string) => `fabrication:products.${s}` as LabelKey;
const tf = (key: string, o: Record<string, unknown> = {}) => i18n.t(key as 'app', { ns: 'fabrication', ...o });
export type ProductRow = OpOutput<typeof productsList>[number];
export type Product = NonNullable<OpOutput<typeof productsGet>>;
const EDIT = ['catalog.edit'] as const;
const NO_ID = '00000000-0000-4000-8000-000000000000';

/** The products of one page: archived ones only with the Archivé facet (else the active ones). */
export function productsPage(all: readonly ProductRow[], query: ListQueryLike) {
  const archived = query.filters.includes('archived');
  return localPage(
    all.filter((p) => p.active !== archived),
    query,
    { search: { name: (p) => p.name }, sort: { name: (p) => p.name, steps: (p) => activeSteps(p) } },
  );
}
export const activeSteps = (p: Pick<ProductRow, 'steps'>) => p.steps.filter((s) => s.active).length;

export const FICHES_LIST = defineLocalList({
  op: productsList,
  key: 'fabrication.fiches.list',
  rowId: (p: ProductRow) => p.id,
  columns: [
    { id: 'name', labelKey: k('columns.name'), widget: 'text', value: (p: ProductRow) => p.name, sort: 'name', grow: true, strong: true },
    { id: 'steps', labelKey: k('columns.steps'), widget: 'text', value: (p: ProductRow) => String(activeSteps(p)), sort: 'steps', width: 120 },
    { id: 'stock', labelKey: k('columns.stock'), widget: 'text', value: (p: ProductRow) => tf(p.stockItemId ? 'itemLinked' : 'itemUnlinked'), width: 150 },
  ],
  page: (all, query) => productsPage(all, query),
  search: {
    filters: [{ id: 'archived', labelKey: k('filters.archived'), group: 1 }],
    groupBys: [],
    searchFields: [{ id: 'name', labelKey: k('columns.name') }],
    defaultFilters: [],
    maxGroupBys: 1,
  },
  sortFields: ['name', 'steps'],
  defaultSort: { field: 'name', dir: 'asc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  // W2-E (FAB-03): products.save needs a picture on create, so Nouveau is a dialog (name + picture), then the form
  createStub: false,
  createNeeds: EDIT,
  createDialog: NewProductDialog,
  minRows: 4,
});

// ---- the form ------------------------------------------------------------------------------------------------

export interface StepLine {
  key: string;
  /** null = a line added in the editor (refused: a new step needs its picture, "Ajouter une étape"). */
  id: string | null;
  name: string;
}
export interface ProductDraft {
  name: string;
  stockItem: Option | null;
  active: boolean;
  steps: StepLine[];
}

export function productDraft(p: Product | null): ProductDraft {
  return {
    name: p?.name ?? '',
    stockItem: p?.stockItem ? { value: p.stockItem.id, label: p.stockItem.name } : null,
    active: p?.active ?? true,
    steps: (p?.steps ?? []).filter((s) => s.active).map((s) => ({ key: s.id, id: s.id, name: s.name })),
  };
}

export function validateProduct(d: ProductDraft): Record<string, 'required'> {
  const e: Record<string, 'required'> = {};
  if (!d.name.trim()) e.name = 'required';
  if (d.steps.some((s) => s.id === null || !s.name.trim())) e.lines = 'required';
  return e;
}

/** products.save input: the id and only what changed (absent key = unchanged). */
export function productSaveInput(d: ProductDraft, p: Product) {
  const out: { id: string; name?: string; stockItemId?: string | null; active?: boolean } = { id: p.id };
  if (d.name.trim() !== p.name) out.name = d.name.trim();
  const item = d.stockItem?.value ?? null;
  if (item !== (p.stockItem?.id ?? null)) out.stockItemId = item;
  if (d.active !== p.active) out.active = d.active;
  return out;
}

/** products.save_steps input, or null when the steps did not change (order, names, removals). */
export function stepsSaveInput(d: ProductDraft, p: Product) {
  const before = p.steps.filter((s) => s.active);
  const same = before.length === d.steps.length && before.every((s, i) => s.id === d.steps[i]!.id && s.name === d.steps[i]!.name.trim());
  if (same) return null;
  return {
    productId: p.id,
    steps: d.steps.map((s) => {
      const old = before.find((b) => b.id === s.id);
      return old && old.name === s.name.trim() ? { id: s.id } : { id: s.id, name: s.name.trim() };
    }),
  };
}

export async function saveProduct(client: ApiClient, d: ProductDraft, p: Product): Promise<string> {
  const head = productSaveInput(d, p);
  if (Object.keys(head).length > 1) await client.callOp(productsSave, head);
  const steps = stepsSaveInput(d, p);
  if (steps) await client.callOp(productsSaveSteps, steps);
  return p.id;
}

function useProduct(id: string | null) {
  const q = useOp(productsGet, { productId: id ?? NO_ID }, { enabled: id !== null });
  return { data: q.data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
}

export function productSmartButtons(p: Product): SmartButton[] {
  const q = (f: string) => `/a/fabrication/ordres?${new URLSearchParams({ f, q: `product:${p.name}` }).toString()}`;
  return [
    { id: 'open', labelKey: k('smart.open'), count: p.runs.open, icon: 'flask', to: q('open') },
    { id: 'closed', labelKey: k('smart.closed'), count: p.runs.closed, icon: 'flask', to: q('closed') },
  ];
}

type PF = FieldDef<ProductDraft, Product>;
const addStepAction: FormAction<Product> = { id: 'addStep', labelKey: k('actions.addStep'), needs: EDIT, dialog: AddStepDialog };

export const FICHE_FORM: FormDef<Product, ProductDraft, StepLine> = {
  key: 'fabrication.product.form',
  createStub: true,
  editNeeds: EDIT,
  useRecord: useProduct,
  recordId: (p) => p.id,
  chatter: (p) => ({ recordType: 'product', recordId: p.id }),
  titleLabelKey: k('nameLabel'),
  titleField: { id: 'name', labelKey: k('columns.name'), widget: 'char', required: true, get: (d) => d.name, set: (d, v) => ({ ...d, name: String(v ?? '') }) } satisfies PF,
  title: (p) => p?.name ?? null,
  photo: (p) => photoUrl(p?.photoPath),
  toDraft: productDraft,
  validate: (d) => validateProduct(d),
  save: (client, d, p) => saveProduct(client, d, p!),
  saveErrorKeys: { not_found: k('errors.notFound'), invalid_event: k('errors.invalid') },
  canEdit: (p) => p !== null,
  status: () => '',
  steps: [],
  extraSteps: [],
  smartButtons: productSmartButtons,
  actions: (p) => (p ? [addStepAction] : []),
  left: [
    {
      id: 'stockItem',
      labelKey: k('fields.stockItem'),
      widget: 'many2one',
      opens: 'item',
      source: itemSource,
      get: (d) => d.stockItem,
      set: (d, v) => ({ ...d, stockItem: (v as Option | null) ?? null }),
      hintStyle: 'note',
      hintAlways: true, useHint: () => tf('products.fields.stockItemHint'),
    } satisfies PF,
  ],
  right: [{ id: 'active', labelKey: k('fields.active'), widget: 'boolean', get: (d) => d.active, set: (d, v) => ({ ...d, active: v === true }) } satisfies PF],
  tabs: [{ id: 'steps', labelKey: k('tabs.steps') }],
  lines: {
    get: (d) => d.steps,
    set: (d, steps) => ({ ...d, steps }),
    key: (l) => l.key,
    newLine: () => ({ key: crypto.randomUUID(), id: null, name: '' }),
    // W2-E (FAB-05): rename / remove here; a new step only through "Ajouter une étape" (it needs its picture)
    noAdd: true,
    extra: StepsHint,
    stubLinks: [],
    columns: [
      { id: 'name', labelKey: k('lines.name'), widget: 'char', get: (l) => l.name, set: (l, v) => ({ ...l, name: String(v ?? '') }) },
    ],
  },
};

function StepsHint({ editable }: { editable: boolean }) {
  const label = useLabel();
  return editable ? <p className="o-fab-dialog__hint">{label(k('stepsHint'))}</p> : null;
}

// ---- Nouveau produit fabriqué (picture + name, W2-E FAB-03) ------------------------------------------------------

/** products.save input of a new manufactured product: its name and the picture just uploaded. */
export function newProductInput(name: string, fileId: string) {
  return { name: name.trim(), photoPath: filePath(fileId) };
}

export function NewProductDialog({ onClose }: { onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const session = useSession();
  const queryClient = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const nameId = useId();
  const fileInput = useId();
  // one id per picked picture: sent again it is the same upload (contract files.ts), another picture is a new one
  const [fileId, setFileId] = useState(() => crypto.randomUUID());
  const [name, setName] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<StepRefusal | 'name' | 'file' | null>(null);

  async function send() {
    if (sending.current) return;
    if (!name.trim()) return setRefusal('name');
    if (!file) return setRefusal('file');
    if (file.size > FILE_MAX_BYTES) return setRefusal('too_large');
    const upload = session.transport.upload?.bind(session.transport);
    if (!upload) return setRefusal('unsupported');
    sending.current = true;
    setBusy(true);
    setRefusal(null);
    try {
      await request(() => upload(`/v1/files?id=${fileId}&kind=catalog`, file), FileUploadAnswer, false);
      const { id } = await client.callOp(productsSave, newProductInput(name, fileId));
      await queryClient.invalidateQueries();
      toast.success(label(k('new.done')));
      onClose();
      void navigate(`/a/fabrication/fiches/${encodeURIComponent(id)}`);
    } catch (e) {
      setRefusal(stepRefusalOf(e));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={label(k('new.title'))}
      onClose={onClose}
      buttons={[
        { label: label(k('new.confirm')), primary: true, disabled: busy, onClick: () => void send() },
        { label: label('fabrication:runs.dialog.back'), onClick: onClose },
      ]}
    >
      <p className="o-fab-dialog__text">
        {label(k('new.body'))}
        <InfoHint label={label(k('workersSee'))}>{label(k('new.info'))}</InfoHint>
      </p>
      <div className="o-fab-dialog__fields">
        <label className="o-fab-dialog__label" htmlFor={nameId}>
          {label(k('columns.name'))}
        </label>
        <input id={nameId} className="o-field__input" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
        <label className="o-fab-dialog__label" htmlFor={fileInput}>
          {label(k('addStep.picture'))}
        </label>
        <FilePicker id={fileInput} accept="image/jpeg,image/png,image/webp" onChange={(e) => (setFile(e.target.files?.[0] ?? null), setFileId(crypto.randomUUID()))} />
      </div>
      {refusal && (
        <p className="o-fab-dialog__error" role="alert">
          {label(refusal === 'name' ? k('new.refusalName') : refusal === 'file' ? k('new.refusalFile') : k(`addStep.refusal.${refusal}`))}
        </p>
      )}
    </Dialog>
  );
}

// ---- Ajouter une étape (picture + name) --------------------------------------------------------------------------

export const STEP_REFUSALS = ['invalid_file', 'too_large', 'network', 'forbidden', 'unsupported', 'invalid_event', 'not_found', 'other'] as const;
export type StepRefusal = (typeof STEP_REFUSALS)[number];
export function stepRefusalOf(e: unknown): StepRefusal {
  if (!(e instanceof ApiFailure)) return 'other';
  if (e.code === 'network' || e.status >= 500) return 'network';
  if (e.status === 403) return 'forbidden';
  return (STEP_REFUSALS as readonly string[]).includes(e.code) ? (e.code as StepRefusal) : 'other';
}

/** The steps sent when one is added at the end: every active step kept by id (left out = deactivated), then the new one. */
export function addStepInput(p: Product, name: string, fileId: string) {
  return { productId: p.id, steps: [...p.steps.filter((s) => s.active).map((s) => ({ id: s.id })), { name: name.trim(), photoPath: filePath(fileId) }] };
}

export function AddStepDialog({ rec, onClose }: { rec: Product; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const session = useSession();
  const queryClient = useQueryClient();
  const toast = useToast();
  const nameId = useId();
  const fileInput = useId();
  // one id per picked picture: sent again it is the same upload (contract files.ts), another picture is a new one
  const [fileId, setFileId] = useState(() => crypto.randomUUID());
  const [name, setName] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<StepRefusal | 'name' | 'file' | null>(null);

  async function send() {
    if (sending.current) return;
    if (!name.trim()) return setRefusal('name');
    if (!file) return setRefusal('file');
    if (file.size > FILE_MAX_BYTES) return setRefusal('too_large');
    const upload = session.transport.upload?.bind(session.transport);
    if (!upload) return setRefusal('unsupported');
    sending.current = true;
    setBusy(true);
    setRefusal(null);
    try {
      await request(() => upload(`/v1/files?id=${fileId}&kind=catalog`, file), FileUploadAnswer, false);
      await client.callOp(productsSaveSteps, addStepInput(rec, name, fileId));
      await queryClient.invalidateQueries();
      toast.success(label(k('addStep.done')));
      onClose();
    } catch (e) {
      setRefusal(stepRefusalOf(e));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={label(k('addStep.title'))}
      onClose={onClose}
      buttons={[
        { label: label(k('addStep.confirm')), primary: true, disabled: busy, onClick: () => void send() },
        { label: label('fabrication:runs.dialog.back'), onClick: onClose },
      ]}
    >
      <p className="o-fab-dialog__text">
        {label(k('addStep.body'))}
        <InfoHint label={label(k('workersSee'))}>{label(k('addStep.info'))}</InfoHint>
      </p>
      <div className="o-fab-dialog__fields">
        <label className="o-fab-dialog__label" htmlFor={nameId}>
          {label(k('lines.name'))}
        </label>
        <input id={nameId} className="o-field__input" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        <label className="o-fab-dialog__label" htmlFor={fileInput}>
          {label(k('addStep.picture'))}
        </label>
        <FilePicker id={fileInput} accept="image/jpeg,image/png,image/webp" onChange={(e) => (setFile(e.target.files?.[0] ?? null), setFileId(crypto.randomUUID()))} />
      </div>
      {refusal && (
        <p className="o-fab-dialog__error" role="alert">
          {label(k(`addStep.refusal.${refusal}`))}
        </p>
      )}
    </Dialog>
  );
}
