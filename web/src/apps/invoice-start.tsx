// 2026-12-22 (first invoice number, HIGH). A company coming from other software goes on with its own invoice numbers:
// the owner chooses the first one, with the PIN (company.set_invoice_start_number, 1162 / 1267). The rule and its lock
// are the database's: refused for good once an invoice has its official number. No screen offered it, so the first
// invoice took FA-2026-0001 again, a number the earlier software had already used. Three places lead to one dialog:
// - Comptabilité › Paramètres, under the number format (StartNumberSetting);
// - the end of the import of the unpaid customer invoices (StartNumberAfterImport);
// - the confirmation sheet of an invoice while none has its number: the last moment to choose (StartNumberCheck).
// An API that does not know company.invoice_numbering yet (unknown_op): nothing is drawn, the screens are as before.
import { companyInvoiceNumbering, companySetInvoiceStartNumber, invoicesNextNumber, meCompany, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Trans, useTranslation } from 'react-i18next';
import { ApiFailure } from '../api/errors';
import { refreshAfterWrite, useApiClient, useOp } from '../api/query';
import { i18n } from '../i18n';
import { usePermissions } from '../shell/context';
import { Dialog } from '../views/dialog/Dialog';
import { ErrorState, Loading, useToast } from '../views/states/states';
import { LAST_NUMBER, numberIn, parseFirstNumber, printedNumber } from './invoice-start.logic';
import './invoice-start.css';

type Company = OpOutput<typeof meCompany>;

/** A number inside a sentence: left to right in Arabic too, whole on its line. */
const marks = { n: <bdi dir="ltr" className="o-start-number__n" /> };

const useNumbering = (year?: number) => useOp(companyInvoiceNumbering, year === undefined ? {} : { year });

/** Nothing to tell this person: the API does not know the read yet, or they may not see the sales. */
const silent = (e: unknown) => e instanceof ApiFailure && (e.code === 'unknown_op' || e.status === 403);

function ReadAgain({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation('views');
  return (
    <div className="o-start-number" role="alert">
      <p>{t('startNumber.readError')}</p>
      <button type="button" className="o-btn o-btn--secondary" onClick={onRetry}>
        {t('startNumber.retry')}
      </button>
    </div>
  );
}

const REFUSALS = {
  already_decided: 'startNumber.refusal.already_decided',
  forbidden_role: 'startNumber.ownerOnly',
  pin_required: 'startNumber.refusal.pin_required',
} as const;

/** The first number, chosen by the owner. `year` as its opener asked it (absent = this year). */
function StartNumberDialog({ year: asked, onClose }: { year?: number; onClose: () => void }) {
  const { t } = useTranslation('views');
  const client = useApiClient();
  const cache = useQueryClient();
  const toast = useToast();
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const sending = useRef(false);
  const company = useOp(meCompany, {});
  const q = useNumbering(asked);
  const [text, setText] = useState('');
  const [tried, setTried] = useState(false);
  // a number the imported invoices already reach is said once, on save (not at each key typed): saving again keeps it
  const [warned, setWarned] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<unknown>(null);

  const first = parseFirstNumber(text);
  const ready = company.data !== undefined && q.data !== undefined;
  const open = ready && !q.data.started;
  const highest = q.data?.highestImported ?? null;

  async function save(year: number) {
    setTried(true);
    if (first === null) {
      field.current?.focus();
      return;
    }
    if (highest !== null && first <= highest.number && !warned) {
      setWarned(true);
      return;
    }
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setRefusal(null);
    try {
      const { displayNumber } = await client.callOp(companySetInvoiceStartNumber, { year, nextNumber: first });
      // only what shows this number: the draft invoice behind the confirmation sheet keeps its typed changes
      await refreshAfterWrite(cache, { only: [companyInvoiceNumbering.name, invoicesNextNumber.name] });
      toast.success(t('startNumber.saved', { number: i18n.dir() === 'rtl' ? `\u2066${displayNumber}\u2069` : displayNumber }));
      onClose();
    } catch (e) {
      setRefusal(e);
      // someone confirmed an invoice meanwhile: the dialog then says that the number is fixed
      if (e instanceof ApiFailure && e.code === 'already_decided') void q.refetch();
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  function body(): ReactNode {
    const failed = company.error ?? q.error;
    if (!ready) {
      if (!failed) return <Loading rows={3} />;
      const again = () => {
        void company.refetch();
        void q.refetch();
      };
      return <ErrorState error={failed} onRetry={again} />;
    }
    if (!open) return <p className="o-dialog__text">{t('startNumber.fixed')}</p>;
    const { year, nextNumber } = q.data;
    const printed = (n: number) => printedNumber(company.data.invoiceNumberFormat, year, n);
    const after = highest ?? { ref: printed(450), number: 450 };
    const suggested = Math.min(after.number + 1, LAST_NUMBER);
    const bad = tried && first === null;
    return (
      <div className="o-start-number">
        <p>{t('startNumber.dialog.intro')}</p>
        <dl className="o-start-number__facts">
          {highest && (
            <div>
              <dt>{t('startNumber.dialog.imported')}</dt>
              <dd>
                <bdi dir="ltr">{highest.ref}</bdi>
              </dd>
            </div>
          )}
          {nextNumber !== null && (
            <div>
              <dt>{t('startNumber.dialog.planned')}</dt>
              <dd>
                <bdi dir="ltr">{printed(nextNumber)}</bdi>
              </dd>
            </div>
          )}
        </dl>
        {highest && <p>{t('startNumber.dialog.importedOnly')}</p>}
        <div className="o-start-number__field">
          <label className="o-field__label" htmlFor={`${id}-n`}>
            {t('startNumber.dialog.field')}
          </label>
          <input
            ref={field}
            id={`${id}-n`}
            className="o-field__input"
            dir="ltr"
            inputMode="numeric"
            autoComplete="off"
            maxLength={20}
            value={text}
            disabled={busy}
            aria-invalid={bad || undefined}
            aria-describedby={bad ? `${id}-bad ${id}-ex` : `${id}-ex`}
            onChange={(e) => {
              setText(e.target.value);
              setWarned(false);
              setRefusal(null);
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              // this field only: Enter never reaches the screen behind
              e.preventDefault();
              e.stopPropagation();
              void save(year);
            }}
          />
          {bad && (
            <p className="o-field__error" role="alert" id={`${id}-bad`}>
              {t('startNumber.dialog.digits', { number: suggested })}
            </p>
          )}
          <p id={`${id}-ex`} className="o-start-number__hint">
            <Trans ns="views" i18nKey="startNumber.dialog.example" values={{ ref: after.ref, number: suggested }} components={marks} />
          </p>
        </div>
        {first !== null && (
          <p className="o-start-number__result" role="status">
            {t('startNumber.dialog.result')} <bdi dir="ltr">{printed(first)}</bdi>
          </p>
        )}
        {warned && highest && (
          <p className="o-start-number__warning" role="alert">
            <Trans ns="views" i18nKey="startNumber.dialog.taken" values={{ ref: highest.ref, number: suggested }} components={marks} />
          </p>
        )}
        <p className="o-start-number__hint">{t('startNumber.dialog.final')}</p>
        {refusal !== null &&
          (refusal instanceof ApiFailure && refusal.code in REFUSALS ? (
            <p className="o-field__error" role="alert">
              {t(REFUSALS[refusal.code as keyof typeof REFUSALS])}
            </p>
          ) : (
            <ErrorState error={refusal} />
          ))}
      </div>
    );
  }

  return createPortal(
    <Dialog
      title={t('startNumber.title')}
      compact
      busy={busy}
      onClose={onClose}
      buttons={
        open
          ? [
              { label: t(busy ? 'startNumber.dialog.saving' : warned ? 'startNumber.dialog.saveAnyway' : 'startNumber.dialog.save'), primary: true, onClick: () => void save(q.data.year) },
              { label: t('dialog.cancel'), onClick: onClose },
            ]
          : [{ label: t('dialog.close'), onClick: onClose }]
      }
    >
      {body()}
    </Dialog>,
    document.body,
  );
}

/** The button and its dialog. `focus`: the safe answer takes the focus when it appears (the confirmation sheet). */
function ChooseButton({ year, changed, focus }: { year?: number; changed?: boolean; focus?: boolean }) {
  const { t } = useTranslation('views');
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (focus) button.current?.focus();
  }, [focus]);
  return (
    <>
      <button ref={button} type="button" className="o-btn o-btn--secondary" onClick={() => setOpen(true)}>
        {t(changed ? 'startNumber.change' : 'startNumber.choose')}
      </button>
      {open && <StartNumberDialog year={year} onClose={() => setOpen(false)} />}
    </>
  );
}

/** Comptabilité › Paramètres, under "Format du numéro de facture": the next number, and the owner's way to choose the first one. */
export function StartNumberSetting({ company }: { company: Company | undefined }) {
  const { t } = useTranslation('views');
  const id = useId();
  const mayEdit = usePermissions().has('company.edit');
  const q = useNumbering();
  if (!q.data) return q.error && !silent(q.error) ? <ReadAgain onRetry={() => void q.refetch()} /> : null;
  if (!company) return null;
  const { year, started, nextNumber, highestImported } = q.data;
  const reused = !started && nextNumber !== null && highestImported !== null && nextNumber <= highestImported.number;
  return (
    <section className="o-start-number" aria-labelledby={id} data-testid="start-number">
      <h3 id={id} className="o-start-number__title">
        {t('startNumber.title')}
      </h3>
      {nextNumber !== null && (
        <p>
          {t('startNumber.next', { year })} <bdi dir="ltr" className="o-start-number__n">{printedNumber(company.invoiceNumberFormat, year, nextNumber)}</bdi>
        </p>
      )}
      {reused && (
        <p className="o-start-number__warning" role="note">
          <Trans ns="views" i18nKey="startNumber.reused" values={{ ref: highestImported.ref }} components={marks} />
        </p>
      )}
      <p className="o-start-number__hint">{t(started ? 'startNumber.fixed' : 'startNumber.untilFirst')}</p>
      {!started && (company.isOwner && mayEdit ? <ChooseButton changed={nextNumber !== null && nextNumber > 1} /> : <p className="o-start-number__hint">{t('startNumber.ownerOnly')}</p>)}
    </section>
  );
}

/** Under "Import terminé" of the unpaid customer invoices: does the next invoice follow the last one of the earlier software? */
export function StartNumberAfterImport() {
  const { t } = useTranslation('views');
  const id = useId();
  const company = useOp(meCompany, {});
  const q = useNumbering();
  if (!q.data) return q.error && !silent(q.error) ? <ReadAgain onRetry={() => void q.refetch()} /> : null;
  if (!company.data || q.data.started) return null;
  const { year, nextNumber, highestImported } = q.data;
  const next = nextNumber === null ? null : printedNumber(company.data.invoiceNumberFormat, year, nextNumber);
  const reused = nextNumber !== null && highestImported !== null && nextNumber <= highestImported.number;
  return (
    <section className="o-start-number o-start-number--card" data-tone={reused ? 'warning' : undefined} aria-labelledby={id} data-testid="start-number-after-import">
      <h3 id={id} className="o-start-number__title">
        {t('startNumber.after.title')}
      </h3>
      <p>
        {reused ? (
          <Trans ns="views" i18nKey="startNumber.after.reused" values={{ ref: highestImported.ref, next }} components={marks} />
        ) : next !== null ? (
          <Trans ns="views" i18nKey="startNumber.after.check" values={{ next }} components={marks} />
        ) : (
          t('startNumber.after.unknown')
        )}
      </p>
      {company.data.isOwner ? <ChooseButton changed={nextNumber !== null && nextNumber > 1} /> : <p>{t('startNumber.after.askOwner')}</p>}
    </section>
  );
}

/**
 * On the confirmation sheet of an invoice, while no invoice has its number: `printed` is the number it is about to get
 * (invoices.next_number). Already used by the earlier software -> a warning, and the owner's way to choose (it takes the
 * focus: Enter then never confirms by mistake). Nothing imported and number 1 -> one quiet line for the owner, who may
 * come from another software without importing anything. It never blocks: the owner may know better.
 */
export function StartNumberCheck({ invoiceDate, printed }: { invoiceDate: string | null; printed: string }) {
  const { t } = useTranslation('views');
  const company = useOp(meCompany, {});
  const asked = invoiceDate ? Number(invoiceDate.slice(0, 4)) : undefined;
  const q = useNumbering(asked);
  // the quiet line comes after the sheet has given the focus to "Confirmer la facture"
  const [shown, setShown] = useState(false);
  useEffect(() => setShown(true), []);
  if (!company.data || !q.data || q.data.started) return null;
  const { isOwner, invoiceNumberFormat } = company.data;
  const { year, highestImported } = q.data;
  const next = numberIn(invoiceNumberFormat, year, printed);
  // a number that cannot be read back (it never should) is no reason to stay silent
  if (highestImported !== null && (next === null || next <= highestImported.number)) {
    return (
      <div className="o-start-number o-start-number--card" data-tone="warning" role="alert" data-testid="start-number-reused">
        <strong className="o-start-number__title">{t('startNumber.confirm.title')}</strong>
        <p>
          <Trans ns="views" i18nKey={isOwner ? 'startNumber.confirm.reused' : 'startNumber.confirm.askOwner'} values={{ ref: highestImported.ref }} components={marks} />
        </p>
        {isOwner && <ChooseButton year={asked} focus />}
      </div>
    );
  }
  if (!shown || !isOwner || next !== 1) return null;
  return (
    <div className="o-start-number" data-testid="start-number-first">
      <p>{t('startNumber.confirm.first', { year })}</p>
      <ChooseButton year={asked} />
    </div>
  );
}
