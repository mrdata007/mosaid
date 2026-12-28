// GW1 — product form, tab Ventes (I-94 .. I-98): Conditionnements = the item's unit conversions as tags
// with the ratio in grey (I-95 / I-96), "-> Codes-barres" (the packaging barcodes list on this product,
// I-97), the item's barcodes (base unit or a packaging) and its weight. Every change is one items.save
// with the WHOLE list (contract 0088), written at once (catalog.edit), read back from items.packaging.
// A factor change / removal of a unit a document uses is refused (document_linked), said in French.
import { i18n } from '../../../i18n';
import { itemsSave, unitsList, type OpInput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useApiClient, useOp } from '../../../api/query';
import { useLabel, usePermissions } from '../../../shell/context';
import { Dialog } from '../../../views/dialog/Dialog';
import { CloseIcon } from '../../../views/icons';
import { Loading, ErrorState, useToast } from '../../../views/states/states';
import type { LabelKey } from '../../registry';
import type { Product } from '../produits.form';
import { wholesaleError } from './errors';
import { useItemPackaging } from './lines';
import { barcodesInput, factorText, isBarcode, packagingName, packagingsInput, type ItemPackaging, type PackagingRow } from './packaging';
import './wholesale.css';
import { normalizeNumberText } from '../../../views/form/parse';
import { unitLabel } from '../../../i18n/seed-label';

const k = (s: string) => `ventes:wholesale.product.${s}` as LabelKey;

export function ProductSalePanel({ rec }: { rec: Product }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const canEdit = usePermissions().has('catalog.edit') && rec.active;
  const pack = useItemPackaging(rec.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<PackagingRow | 'new' | null>(null);
  const toast = useToast();

  if (pack === undefined) return <Loading rows={2} />;
  if (pack === null) return <ErrorState error={null} />;

  async function save(input: Omit<OpInput<typeof itemsSave>, 'id'>): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    setError(null);
    try {
      await client.callOp(itemsSave, { id: rec.id, ...input });
      await queryClient.invalidateQueries();
      toast.success(label('views:form.saved' as LabelKey));
      return true;
    } catch (e) {
      setError(wholesaleError(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const removePackaging = (p: PackagingRow) => void save({ packagings: packagingsInput(pack.packagings.filter((x) => x.unitId !== p.unitId)) });

  return (
    <div className="o-wholesale-product">
      <div className="o-wholesale-section">{label(k('section'))}</div>
      <div className="o-wholesale-form">
        <span className="o-field__label">{label(k('packagings'))}</span>
        <div>
          <div className="o-wholesale-tags" aria-label={label(k('packagings'))}>
            {pack.packagings.length === 0 && <span className="o-wholesale-muted">{label(k('noPackaging'))}</span>}
            {pack.packagings.map((p) => (
              <span key={p.unitId} className="o-wholesale-tag">
                <button type="button" disabled={!canEdit} onClick={() => setEditing(p)}>
                  {packagingName(p)}
                  <span className="o-wholesale-muted">{i18n.t('wholesale.product.ratio', { ns: 'ventes', factor: factorText(p.factorToBase), unit: unitLabel(pack.baseUnitCode, p.factorToBase) })}</span>
                </button>
                {canEdit && (
                  <button type="button" className="o-wholesale-tag__remove" aria-label={`${label(k('remove'))} ${packagingName(p)}`} disabled={busy} onClick={() => removePackaging(p)}>
                    <CloseIcon />
                  </button>
                )}
              </span>
            ))}
            {canEdit && (
              <button type="button" className="o-link" onClick={() => setEditing('new')}>
                {label(k('addPackaging'))}
              </button>
            )}
          </div>
          {/* I-97: "-> Codes-barres" opens the packaging barcodes list on this product */}
          <button type="button" className="o-link" onClick={() => navigate(`/a/ventes/codes-barres?q=${encodeURIComponent(`item:${rec.name}`)}`)}>
            {label(k('barcodesLink'))}
          </button>
        </div>
      </div>
      <Barcodes pack={pack} canEdit={canEdit} busy={busy} onSave={(barcodes) => save({ barcodes })} />
      <Weight pack={pack} canEdit={canEdit} busy={busy} onSave={(weightGrams) => save({ weightGrams })} />
      {error && (
        <p className="o-field__error" role="alert">
          {error}
        </p>
      )}
      {editing && (
        <PackagingDialog
          pack={pack}
          row={editing === 'new' ? null : editing}
          busy={busy}
          onClose={() => setEditing(null)}
          onSave={async (row) => {
            const others = pack.packagings.filter((x) => x.unitId !== (editing === 'new' ? row.unitId : editing.unitId));
            const ok = await save({ packagings: [...packagingsInput(others), row] });
            if (ok) setEditing(null);
          }}
        />
      )}
    </div>
  );
}

type BarcodeInput = { code: string; unitId: string | null };

function Barcodes({ pack, canEdit, busy, onSave }: { pack: ItemPackaging; canEdit: boolean; busy: boolean; onSave: (rows: BarcodeInput[]) => Promise<boolean> }) {
  const label = useLabel();
  const [code, setCode] = useState('');
  const [unitId, setUnitId] = useState('');
  const unitName = (id: string | null) => (id === null ? unitLabel(pack.baseUnitCode) : (pack.packagings.find((p) => p.unitId === id) ? packagingName(pack.packagings.find((p) => p.unitId === id)!) : ''));
  const bad = code.trim() !== '' && !isBarcode(code);
  return (
    <>
      <div className="o-wholesale-section">{label(k('barcodes'))}</div>
      <table className="o-wholesale-table">
        <thead>
          <tr>
            <th>{label(k('barcode'))}</th>
            <th>{label(k('unit'))}</th>
            <th aria-label={label(k('remove'))} />
          </tr>
        </thead>
        <tbody>
          {pack.barcodes.length === 0 && (
            <tr>
              <td colSpan={3} className="o-wholesale-muted">
                {label(k('noBarcode'))}
              </td>
            </tr>
          )}
          {pack.barcodes.map((b) => (
            <tr key={b.code}>
              <td>{b.code}</td>
              <td>{unitName(b.unitId)}</td>
              <td>
                {canEdit && (
                  <button type="button" className="o-lines__delete" aria-label={`${label(k('remove'))} ${b.code}`} disabled={busy} onClick={() => void onSave(barcodesInput(pack.barcodes.filter((x) => x.code !== b.code)))}>
                    <CloseIcon />
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {canEdit && (
        <div className="o-wholesale-actions">
          <input className="o-field__input" aria-label={label(k('newBarcode'))} placeholder={label(k('newBarcode'))} value={code} aria-invalid={bad || undefined} onChange={(e) => setCode(e.target.value)} />
          <select className="o-field__input" aria-label={label(k('unit'))} value={unitId} onChange={(e) => setUnitId(e.target.value)}>
            <option value="">{unitLabel(pack.baseUnitCode)}</option>
            {pack.packagings.map((p) => (
              <option key={p.unitId} value={p.unitId}>
                {packagingName(p)}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="o-btn o-btn--secondary"
            disabled={busy || code.trim() === '' || bad}
            onClick={() =>
              void onSave([...barcodesInput(pack.barcodes), { code: code.trim(), unitId: unitId || null }]).then((ok) => {
                if (ok) setCode('');
              })
            }
          >
            {label(k('addBarcode'))}
          </button>
        </div>
      )}
    </>
  );
}

function Weight({ pack, canEdit, busy, onSave }: { pack: ItemPackaging; canEdit: boolean; busy: boolean; onSave: (grams: number | null) => Promise<boolean> }) {
  const label = useLabel();
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? (pack.weightGrams === null ? '' : String(pack.weightGrams));
  const grams = shown.trim() === '' ? null : /^\d{1,10}$/.test(normalizeNumberText(shown)) ? Number(normalizeNumberText(shown)) : 'invalid';
  return (
    <div className="o-wholesale-form" style={{ marginTop: 16 }}>
      <label className="o-field__label" htmlFor="o-weight">
        {label(k('weight'))}
      </label>
      <div className="o-wholesale-actions" style={{ marginTop: 0 }}>
        {canEdit ? (
          <>
            <input id="o-weight" className="o-field__input o-wholesale-limit-input" inputMode="numeric" value={shown} aria-invalid={grams === 'invalid' || undefined} onChange={(e) => setText(e.target.value)} />
            <span>{label('ventes:wholesale.grams')}</span>
            {text !== null && (
              <button type="button" className="o-btn o-btn--secondary" disabled={busy || grams === 'invalid'} onClick={() => grams !== 'invalid' && void onSave(grams).then((ok) => ok && setText(null))}>
                {label(k('saveWeight'))}
              </button>
            )}
          </>
        ) : (
          <span id="o-weight">{pack.weightGrams === null ? null : i18n.t('wholesale.gramsValue', { ns: 'ventes', g: pack.weightGrams })}</span>
        )}
      </div>
    </div>
  );
}

type PackagingInputRow = ReturnType<typeof packagingsInput>[number];

/** A packaging: Unité · Contient (base units) · Libellé · Ventes · Achats (I-89 / I-91 in the item's terms). */
function PackagingDialog({ pack, row, busy, onClose, onSave }: { pack: ItemPackaging; row: PackagingRow | null; busy: boolean; onClose: () => void; onSave: (row: PackagingInputRow) => Promise<void> }) {
  const label = useLabel();
  const units = useOp(unitsList, {});
  const taken = new Set([pack.baseUnitId, ...pack.packagings.map((p) => p.unitId)]);
  const choices = (units.data ?? []).filter((u) => !taken.has(u.id) || u.id === row?.unitId);
  const [unitId, setUnitId] = useState(row?.unitId ?? '');
  const [factor, setFactor] = useState(row ? factorText(row.factorToBase) : '');
  const [name, setName] = useState(row?.label ?? '');
  const [forSale, setForSale] = useState(row?.forSale ?? true);
  const [forPurchase, setForPurchase] = useState(row?.forPurchase ?? true);
  const f = Number(normalizeNumberText(factor).replace(',', '.'));
  const factorOk = /^\d+([.,]\d{1,6})?$/.test(normalizeNumberText(factor)) && f > 0;
  const ok = unitId !== '' && factorOk;
  return (
    <Dialog
      title={label(k(row ? 'editPackaging' : 'addPackaging'))}
      onClose={onClose}
      buttons={[
        { label: label(k('save')), primary: true, disabled: !ok || busy, onClick: () => void onSave({ unitId, factorToBase: f, label: name.trim() || null, forSale, forPurchase }) },
        { label: label(k('cancel')), onClick: onClose },
      ]}
    >
      <div className="o-wholesale-form">
        <label className="o-field__label" htmlFor="pk-unit">
          {label(k('unit'))}
        </label>
        <select id="pk-unit" className="o-field__input" value={unitId} disabled={row !== null} onChange={(e) => setUnitId(e.target.value)}>
          <option value="" />
          {choices.map((u) => (
            <option key={u.id} value={u.id}>
              {unitLabel(u.code)}
            </option>
          ))}
        </select>
        <label className="o-field__label" htmlFor="pk-factor">
          {label(k('factor'))}
        </label>
        <span className="o-wholesale-actions" style={{ marginTop: 0 }}>
          <input id="pk-factor" className="o-field__input o-wholesale-limit-input" inputMode="decimal" value={factor} aria-invalid={(factor !== '' && !factorOk) || undefined} onChange={(e) => setFactor(e.target.value)} />
          <span>{unitLabel(pack.baseUnitCode)}</span>
        </span>
        <label className="o-field__label" htmlFor="pk-label">
          {label(k('label'))}
        </label>
        <input id="pk-label" className="o-field__input" placeholder={label(k('labelPlaceholder'))} value={name} onChange={(e) => setName(e.target.value)} />
        <label className="o-field__label" htmlFor="pk-sale">
          {label(k('forSale'))}
        </label>
        <input id="pk-sale" type="checkbox" className="o-check" checked={forSale} onChange={(e) => setForSale(e.target.checked)} />
        <label className="o-field__label" htmlFor="pk-purchase">
          {label(k('forPurchase'))}
        </label>
        <input id="pk-purchase" type="checkbox" className="o-check" checked={forPurchase} onChange={(e) => setForPurchase(e.target.checked)} />
      </div>
    </Dialog>
  );
}
