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
import { useDeferredValue, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Trans, useTranslation } from 'react-i18next';
import { ApiFailure } from '../api/errors';
import { refreshAfterWrite, useApiClient, useOp } from '../api/query';
import { i18n } from '../i18n';
import { usePermissions } from '../shell/context';
import { Dialog, type DialogButton } from '../views/dialog/Dialog';
import { ErrorState, Loading, useToast } from '../views/states/states';
import { LAST_NUMBER, numberIn, parseFirstNumber, printedNumber } from './invoice-start.logic';
import './invoice-start.css';

type Company = OpOutput<typeof meCompany>;

/** A number inside a sentence: left to right in Arabic too, whole on its line. */
const marks = { n: <bdi dir="ltr" className="o-start-number__n" /> };

/** Where the invoice series stands for a year (absent = this year). */
export const useNumbering = (year?: number) => useOp(companyInvoiceNumbering, year === undefined ? {} : { year });
type Numbering = ReturnType<typeof useNumbering>;

/** Nothing to tell this person: the API does not know the read yet, or they may not see the sales. */
const silent = (e: unknown) => e instanceof ApiFailure && (e.code === 'unknown_op' || e.status === 403);

/** Whether StartNumberSetting draws something: the settings page leaves a space for a block even when it is empty. */
export const startNumberShown = (q: Numbering) => q.data !== undefined || (q.error !== null && !silent(q.error));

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
  // a number the imported invoices already reach is said on save (not at each key typed); only its own button keeps it
  const [warned, setWarned] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<unknown>(null);

  const first = parseFirstNumber(text);
  const ready = company.data !== undefined && q.data !== undefined;
  const open = ready && !q.data.started;
  const highest = q.data?.highestImported ?? null;

  async function save(year: number, anyway = false) {
    setTried(true);
    if (first === null) {
      field.current?.focus();
      return;
    }
    if (highest !== null && first <= highest.number && !anyway) {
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

  function buttons(): DialogButton[] {
    if (!open) return [{ label: t('dialog.close'), onClick: onClose }];
    const { year } = q.data;
    const cancel = { label: t('dialog.cancel'), onClick: onClose };
    if (busy) return [{ label: t('startNumber.dialog.saving'), primary: true, onClick: () => undefined }, cancel];
    if (!warned) return [{ label: t('startNumber.dialog.save'), primary: true, onClick: () => void save(year) }, cancel];
    // the safe answer takes the place of "Enregistrer": a double click there never keeps a number already used
    const fix = () => {
      setWarned(false);
      field.current?.focus();
      field.current?.select();
    };
    return [{ label: t('startNumber.dialog.fix'), primary: true, onClick: fix }, { label: t('startNumber.dialog.saveAnyway'), onClick: () => void save(year, true) }, cancel];
  }

  return createPortal(
    <Dialog title={t('startNumber.title')} compact busy={busy} onClose={onClose} buttons={buttons()}>
      {body()}
    </Dialog>,
    document.body,
  );
}

/** The dialog lives beside the block, not in it: the block may change or go (someone confirmed an invoice) while it is open. */
function WithDialog({ year, block }: { year?: number; block: (choose: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {block(() => setOpen(true))}
      {open && <StartNumberDialog year={year} onClose={() => setOpen(false)} />}
    </>
  );
}

/** `next`: the number as it stands (1 = nothing chosen). `focus`: this answer takes the focus when it appears. */
function ChooseButton({ next, focus = false, choose }: { next: number | null; focus?: boolean; choose: () => void }) {
  const { t } = useTranslation('views');
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focus) button.current?.focus();
  }, [focus]);
  return (
    <button ref={button} type="button" className="o-btn o-btn--secondary" onClick={choose}>
      {t(next !== null && next > 1 ? 'startNumber.change' : 'startNumber.choose')}
    </button>
  );
}

/**
 * Comptabilité › Paramètres, under "Format du numéro de facture": the next number, and the owner's way to choose the
 * first one. `series` is the page's own read: a block that read by itself would ask again each time it appears, and a
 * read that keeps failing would then loop (shown on the error, hidden while it asks, shown again).
 */
export function StartNumberSetting({ company, series }: { company: Company | undefined; series: Numbering }) {
  return <WithDialog block={(choose) => <SettingBlock company={company} q={series} choose={choose} />} />;
}

function SettingBlock({ company, q, choose }: { company: Company | undefined; q: Numbering; choose: () => void }) {
  const { t } = useTranslation('views');
  const id = useId();
  const mayEdit = usePermissions().has('company.edit');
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
      {!started && (company.isOwner && mayEdit ? <ChooseButton next={nextNumber} choose={choose} /> : <p className="o-start-number__hint">{t('startNumber.ownerOnly')}</p>)}
    </section>
  );
}

/** Under "Import terminé" of the unpaid customer invoices: does the next invoice follow the last one of the earlier software? */
export function StartNumberAfterImport() {
  return <WithDialog block={(choose) => <AfterImportBlock choose={choose} />} />;
}

function AfterImportBlock({ choose }: { choose: () => void }) {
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
      {company.data.isOwner ? <ChooseButton next={nextNumber} choose={choose} /> : <p>{t('startNumber.after.askOwner')}</p>}
    </section>
  );
}

/**
 * On the confirmation sheet of an invoice, while no invoice has its number: `printed` is the number it is about to get
 * (invoices.next_number). An imported invoice already reaches it -> a warning, and the owner's way to choose takes the
 * focus: Enter then never confirms by mistake. Otherwise one quiet line for the owner, the last moment to choose or
 * correct the number (they may come from another software without importing anything). It never blocks.
 */
export function StartNumberCheck({ invoiceDate, printed }: { invoiceDate: string | null; printed: string }) {
  const year = invoiceDate ? Number(invoiceDate.slice(0, 4)) : undefined;
  return <WithDialog year={year} block={(choose) => <CheckBlock year={year} printed={printed} choose={choose} />} />;
}

function CheckBlock({ year: asked, printed, choose }: { year?: number; printed: string; choose: () => void }) {
  const { t } = useTranslation('views');
  const company = useOp(meCompany, {});
  const q = useNumbering(asked);
  // never in the first paint: the sheet gives the focus to its first control, which must stay "Confirmer la facture"
  const shown = useDeferredValue(true, false);
  if (!company.data || !q.data || q.data.started) return null;
  const { isOwner, invoiceNumberFormat } = company.data;
  const { year, highestImported } = q.data;
  const next = numberIn(invoiceNumberFormat, year, printed);
  // a number that cannot be read back (it never should) is no reason to stay silent
  const used = highestImported !== null && (next === null || next <= highestImported.number) ? highestImported : null;
  if (!used && !(isOwner && shown)) return null;
  // one element for both: once the number is chosen, the dialog gives the focus back to the same button (never to
  // "Confirmer la facture": a held Enter key would confirm the invoice)
  return (
    <div
      className={used ? 'o-start-number o-start-number--card' : 'o-start-number'}
      data-tone={used ? 'warning' : undefined}
      role={used ? 'alert' : undefined}
      data-testid={used ? 'start-number-reused' : 'start-number-first'}
    >
      {used && <strong className="o-start-number__title">{t('startNumber.confirm.title')}</strong>}
      <p>
        {used ? (
          <Trans ns="views" i18nKey={isOwner ? 'startNumber.confirm.reused' : 'startNumber.confirm.askOwner'} values={{ ref: used.ref }} components={marks} />
        ) : (
          t('startNumber.confirm.first', { year })
        )}
      </p>
      {isOwner && <ChooseButton next={next} focus={used !== null} choose={choose} />}
    </div>
  );
}
