// 0728 (W3-A5, GA-01 phase 2): controlled TTC -> HT switch tool and stored justification report.
// Dry-run preview first, owner question on 3455 VAT recovery ('yes' / 'no' / 'unknown'), accountant
// stamp when 'no' / 'unknown', ETIC sentence to copy, per-item / per-rate / per-year / open-project
// breakdown, Excel/CSV export via /v1/export/list, and PIN-protected replay-safe confirmation.
import {
  companyCostBasisSwitchGet,
  companyCostBasisSwitchPreview,
  companySwitchCostBasis,
  type CostBasisSwitchReport,
  type meCompany,
  type OpOutput,
  type VatRecoveredAnswer,
  type z,
} from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { formatMoney, formatNumber } from '../../i18n/format';
import { Money } from '../../i18n/Money';
import { usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { useExport } from '../../views/export/download';
import { formatDateValue } from '../../views/list/widgets';
import { ErrorState, Loading, useToast } from '../../views/states/states';
import './cost-basis-switch.css';
import { unitLabel } from '../../i18n/seed-label';

type Company = OpOutput<typeof meCompany>;
type Report = z.output<typeof CostBasisSwitchReport>;
type Answer = z.output<typeof VatRecoveredAnswer>;
type ComptaT = ReturnType<typeof useTranslation<'compta'>>['t'];

const ANSWERS: readonly Answer[] = ['yes', 'no', 'unknown'];

const ANSWER_LABEL_KEY = {
  yes: 'parametres.costBasisSwitch.answerYes',
  no: 'parametres.costBasisSwitch.answerNo',
  unknown: 'parametres.costBasisSwitch.answerUnknown',
} as const;

const BASIS_KIND_KEY = {
  actual: 'parametres.costBasisSwitch.basisKinds.actual',
  estimated: 'parametres.costBasisSwitch.basisKinds.estimated',
  uncovered: 'parametres.costBasisSwitch.basisKinds.uncovered',
} as const;

const MOVE_TYPE_KEY = {
  opening: 'parametres.costBasisSwitch.movementTypes.opening',
  receipt: 'parametres.costBasisSwitch.movementTypes.receipt',
  production_output: 'parametres.costBasisSwitch.movementTypes.production_output',
  customer_return: 'parametres.costBasisSwitch.movementTypes.customer_return',
  adjustment: 'parametres.costBasisSwitch.movementTypes.adjustment',
  return_production: 'parametres.costBasisSwitch.movementTypes.return_production',
  other: 'parametres.costBasisSwitch.movementTypes.other',
} as const;

const ERROR_KEYS = {
  already_decided: 'parametres.costBasisSwitch.errors.already_decided',
  ledger_live_basis: 'parametres.costBasisSwitch.errors.ledger_live_basis',
  forbidden_role: 'parametres.costBasisSwitch.errors.forbidden_role',
  pin_required: 'parametres.costBasisSwitch.errors.pin_required',
  invalid_event: 'parametres.costBasisSwitch.errors.invalid_event',
} as const;

/** Formats basis points (e.g. 2000) into a plain rate percentage string (e.g. "20"). */
export function rateNumberText(rateBp: number): string {
  const pct = rateBp / 100;
  return Number.isInteger(pct) ? String(pct) : formatNumber(pct, { maximumFractionDigits: 2 });
}

const itemDisplay = (code: string, name: string) => `${code} — ${name}`;
const qtyUnit = (qty: string, unit: string) => `${qty} ${unit}`;
const qtyRatio = (a: string, b: string) => `${a} / ${b}`;

/** Builds the plain ETIC note sentence from the report totals. */
export function buildEticText(
  report: Pick<Report, 'switchedOn' | 'itemsRevalued' | 'deltaCentimes'>,
  t: ComptaT,
): string {
  return t('parametres.costBasisSwitch.eticText', {
    date: formatDateValue(report.switchedOn),
    count: report.itemsRevalued,
    amount: formatMoney(report.deltaCentimes),
  });
}

function refusalMessage(err: unknown, t: ComptaT): string {
  if (err instanceof ApiFailure && err.code in ERROR_KEYS) {
    return t(ERROR_KEYS[err.code as keyof typeof ERROR_KEYS]);
  }
  return t('parametres.costBasisSwitch.errors.other');
}

function ReportBody({
  report,
  isDryRun,
  vatRecovered,
}: {
  report: Report;
  isDryRun: boolean;
  vatRecovered: Answer;
}) {
  const { t } = useTranslation('compta');
  const exp = useExport();
  const [copied, setCopied] = useState(false);
  const etic = buildEticText(report, t);

  const copyEtic = async () => {
    try {
      await navigator.clipboard?.writeText(etic);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const exportLines = (format: 'xlsx' | 'csv') => {
    void exp.start('list', {
      op: 'company.cost_basis_switch_lines',
      query: isDryRun ? { dryRun: true, vatRecovered } : {},
      format,
    });
  };

  const uncoveredItems = report.items.filter((it) => Number(it.uncoveredQty) > 0 || it.uncoveredValueCentimes > 0);
  const hasCoverageNotes = report.estimatedLineCount > 0 || report.uncoveredItemsCount > 0;

  return (
    <>
      {report.needsAccountantVatStamp && (
        <div className="o-cbs-stamp" role="note">
          <p className="o-cbs-stamp__title">{t('parametres.costBasisSwitch.accountantStampTitle')}</p>
          <p className="o-cbs-stamp__body">{t('parametres.costBasisSwitch.accountantStampBody')}</p>
        </div>
      )}

      {hasCoverageNotes && (
        <div className="o-cbs-coverage" role="note">
          {report.estimatedLineCount > 0 && (
            <p>
              {t('parametres.costBasisSwitch.estimatedNotice', {
                value: formatMoney(report.estimatedValueCentimes),
                vat: formatMoney(report.estimatedVatCentimes),
              })}
            </p>
          )}
          {report.uncoveredItemsCount > 0 && (
            <p>
              {t('parametres.costBasisSwitch.uncoveredNotice', {
                count: report.uncoveredItemsCount,
                value: formatMoney(report.uncoveredValueCentimes),
              })}
            </p>
          )}
        </div>
      )}

      <dl className="o-cbs-summary">
        <div className="o-cbs-stat">
          <dt>{t('parametres.costBasisSwitch.summary.switchedOn')}</dt>
          <dd dir="ltr">{formatDateValue(report.switchedOn)}</dd>
        </div>
        <div className="o-cbs-stat">
          <dt>{t('parametres.costBasisSwitch.summary.itemsRevalued')}</dt>
          <dd dir="ltr">{report.itemsRevalued}</dd>
        </div>
        <div className="o-cbs-stat">
          <dt>{t('parametres.costBasisSwitch.summary.valueBefore')}</dt>
          <dd>
            <Money centimes={report.valueBeforeCentimes} />
          </dd>
        </div>
        <div className="o-cbs-stat">
          <dt>{t('parametres.costBasisSwitch.summary.valueAfter')}</dt>
          <dd>
            <Money centimes={report.valueAfterCentimes} />
          </dd>
        </div>
        <div className="o-cbs-stat">
          <dt>{t('parametres.costBasisSwitch.summary.delta')}</dt>
          <dd>
            <Money centimes={report.deltaCentimes} />
          </dd>
        </div>
        {report.estimatedLineCount > 0 && (
          <div className="o-cbs-stat">
            <dt>{t('parametres.costBasisSwitch.summary.estimatedVat')}</dt>
            <dd>
              <Money centimes={report.estimatedVatCentimes} />
            </dd>
          </div>
        )}
        {report.uncoveredItemsCount > 0 && (
          <div className="o-cbs-stat">
            <dt>{t('parametres.costBasisSwitch.summary.uncoveredPart')}</dt>
            <dd>
              <Money centimes={report.uncoveredValueCentimes} />
            </dd>
          </div>
        )}
        {report.projectsRestated > 0 && (
          <div className="o-cbs-stat">
            <dt>{t('parametres.costBasisSwitch.summary.projectsRestated')}</dt>
            <dd>
              <Money centimes={report.projectDeltaCentimes} />
            </dd>
          </div>
        )}
        {!isDryRun && (
          <div className="o-cbs-stat">
            <dt>{t('parametres.costBasisSwitch.summary.answerLabel')}</dt>
            <dd>{t(ANSWER_LABEL_KEY[report.vatAlreadyRecovered])}</dd>
          </div>
        )}
      </dl>

      <div className="o-cbs-actions">
        <button type="button" className="o-btn o-btn--secondary" disabled={exp.busy} onClick={() => exportLines('xlsx')}>
          {t('parametres.costBasisSwitch.exportExcel')}
        </button>
        <button type="button" className="o-btn o-btn--secondary" disabled={exp.busy} onClick={() => exportLines('csv')}>
          {t('parametres.costBasisSwitch.exportCsv')}
        </button>
        {exp.message && (
          <span className="o-cbs-alert" role="alert">
            {exp.message}
          </span>
        )}
      </div>

      {report.byRate.length > 0 && (
        <>
          <h3 className="o-cbs-section-title">{t('parametres.costBasisSwitch.sections.byRate')}</h3>
          <div className="o-cbs-scroll">
            <table className="o-cbs-table">
              <thead>
                <tr>
                  <th>{t('parametres.costBasisSwitch.columns.rate')}</th>
                  <th className="o-cbs-num">{t('parametres.costBasisSwitch.columns.vatRemoved')}</th>
                </tr>
              </thead>
              <tbody>
                {report.byRate.map((r) => (
                  <tr key={r.rateBp}>
                    <td dir="ltr">{t('parametres.costBasisSwitch.ratePct', { rate: rateNumberText(r.rateBp) })}</td>
                    <td className="o-cbs-num">
                      <Money centimes={r.vatRemovedCentimes} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {report.byYear.length > 0 && (
        <>
          <h3 className="o-cbs-section-title">{t('parametres.costBasisSwitch.sections.byYear')}</h3>
          <div className="o-cbs-scroll">
            <table className="o-cbs-table">
              <thead>
                <tr>
                  <th>{t('parametres.costBasisSwitch.columns.fiscalYear')}</th>
                  <th>{t('parametres.costBasisSwitch.columns.account')}</th>
                  <th className="o-cbs-num">{t('parametres.costBasisSwitch.columns.vatRemoved')}</th>
                </tr>
              </thead>
              <tbody>
                {report.byYear.map((y) => (
                  <tr key={`${y.fiscalYear}-${y.accountHint}`}>
                    <td dir="ltr">{y.fiscalYear}</td>
                    <td>{t(`parametres.costBasisSwitch.accounts.${y.accountHint}`)}</td>
                    <td className="o-cbs-num">
                      <Money centimes={y.vatRemovedCentimes} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <div className="o-cbs-etic">
        <h3 className="o-cbs-section-title">{t('parametres.costBasisSwitch.sections.etic')}</h3>
        <p className="o-cbs-etic__text">{etic}</p>
        <div className="o-cbs-actions">
          <button type="button" className="o-btn o-btn--secondary" onClick={() => void copyEtic()}>
            {copied ? t('parametres.costBasisSwitch.copied') : t('parametres.costBasisSwitch.copyEtic')}
          </button>
        </div>
      </div>

      <h3 className="o-cbs-section-title">{t('parametres.costBasisSwitch.sections.items')}</h3>
      {report.items.length === 0 ? (
        <p className="o-cbs-hint">{t('parametres.costBasisSwitch.noItems')}</p>
      ) : (
        <div className="o-cbs-scroll">
          <table className="o-cbs-table">
            <thead>
              <tr>
                <th>{t('parametres.costBasisSwitch.columns.item')}</th>
                <th>{t('parametres.costBasisSwitch.columns.basis')}</th>
                <th className="o-cbs-num">{t('parametres.costBasisSwitch.columns.qty')}</th>
                <th className="o-cbs-num">{t('parametres.costBasisSwitch.columns.before')}</th>
                <th className="o-cbs-num">{t('parametres.costBasisSwitch.columns.after')}</th>
                <th className="o-cbs-num">{t('parametres.costBasisSwitch.columns.delta')}</th>
              </tr>
            </thead>
            <tbody>
              {report.items.map((it) => (
                <tr key={it.itemId}>
                  <td>{itemDisplay(it.itemCode, it.itemName)}</td>
                  <td>
                    <span className="o-cbs-tag" data-kind={it.basisStatus}>
                      {t(BASIS_KIND_KEY[it.basisStatus])}
                    </span>
                  </td>
                  <td className="o-cbs-num" dir="ltr">{qtyUnit(it.qtyOnHand, unitLabel(it.unitCode, it.qtyOnHand))}</td>
                  <td className="o-cbs-num">
                    <Money centimes={it.valueBeforeCentimes} />
                  </td>
                  <td className="o-cbs-num">
                    <Money centimes={it.valueAfterCentimes} />
                  </td>
                  <td className="o-cbs-num">
                    <Money centimes={it.deltaCentimes} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {uncoveredItems.length > 0 && (
        <>
          <h3 className="o-cbs-section-title">{t('parametres.costBasisSwitch.sections.uncovered')}</h3>
          <div className="o-cbs-scroll">
            <table className="o-cbs-table">
              <thead>
                <tr>
                  <th>{t('parametres.costBasisSwitch.columns.item')}</th>
                  <th className="o-cbs-num">{t('parametres.costBasisSwitch.columns.uncoveredQty')}</th>
                  <th className="o-cbs-num">{t('parametres.costBasisSwitch.columns.uncoveredValue')}</th>
                </tr>
              </thead>
              <tbody>
                {uncoveredItems.map((it) => (
                  <tr key={it.itemId}>
                    <td>{itemDisplay(it.itemCode, it.itemName)}</td>
                    <td className="o-cbs-num" dir="ltr">{qtyUnit(it.uncoveredQty, unitLabel(it.unitCode, it.uncoveredQty))}</td>
                    <td className="o-cbs-num">
                      <Money centimes={it.uncoveredValueCentimes} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {report.projects.length > 0 && (
        <>
          <h3 className="o-cbs-section-title">{t('parametres.costBasisSwitch.sections.projects')}</h3>
          <div className="o-cbs-scroll">
            <table className="o-cbs-table">
              <thead>
                <tr>
                  <th>{t('parametres.costBasisSwitch.columns.project')}</th>
                  <th className="o-cbs-num">{t('parametres.costBasisSwitch.columns.materialsVat')}</th>
                  <th className="o-cbs-num">{t('parametres.costBasisSwitch.columns.otherVat')}</th>
                  <th className="o-cbs-num">{t('parametres.costBasisSwitch.columns.totalVat')}</th>
                </tr>
              </thead>
              <tbody>
                {report.projects.map((p) => (
                  <tr key={p.projectId}>
                    <td>{p.projectName}</td>
                    <td className="o-cbs-num">
                      <Money centimes={p.materialsVatCentimes} />
                    </td>
                    <td className="o-cbs-num">
                      <Money centimes={p.otherVatCentimes} />
                    </td>
                    <td className="o-cbs-num">
                      <Money centimes={-p.totalVatCentimes} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {report.lines.length > 0 && (
        <details className="o-cbs-details">
          <summary>{t('parametres.costBasisSwitch.sections.lines', { count: report.lines.length })}</summary>
          <div className="o-cbs-scroll">
            <table className="o-cbs-table">
              <thead>
                <tr>
                  <th>{t('parametres.costBasisSwitch.columns.item')}</th>
                  <th>{t('parametres.costBasisSwitch.columns.basis')}</th>
                  <th>{t('parametres.costBasisSwitch.columns.receiptRef')}</th>
                  <th>{t('parametres.costBasisSwitch.columns.receiptDate')}</th>
                  <th className="o-cbs-num">{t('parametres.costBasisSwitch.columns.qtyAttributed')}</th>
                  <th className="o-cbs-num">{t('parametres.costBasisSwitch.columns.rate')}</th>
                  <th className="o-cbs-num">{t('parametres.costBasisSwitch.columns.vatRemoved')}</th>
                  <th className="o-cbs-num">{t('parametres.costBasisSwitch.columns.fiscalYear')}</th>
                </tr>
              </thead>
              <tbody>
                {report.lines.map((ln) => (
                  <tr key={ln.lineNo}>
                    <td>{itemDisplay(ln.itemCode, ln.itemName)}</td>
                    <td>
                      <span className="o-cbs-tag" data-kind={ln.basisKind}>
                        {t(BASIS_KIND_KEY[ln.basisKind])}
                      </span>
                    </td>
                    <td>{ln.receiptRef ?? t(MOVE_TYPE_KEY[ln.movementType ?? 'other'])}</td>
                    <td dir="ltr">{formatDateValue(ln.receiptDate)}</td>
                    <td className="o-cbs-num" dir="ltr">{qtyRatio(ln.qtyAttributed, ln.qtyReceived)}</td>
                    <td className="o-cbs-num" dir="ltr">
                      {ln.observedRateBp === null
                        ? t('parametres.costBasisSwitch.noRate')
                        : t('parametres.costBasisSwitch.ratePct', { rate: rateNumberText(ln.observedRateBp) })}
                    </td>
                    <td className="o-cbs-num">
                      <Money centimes={ln.vatRemovedCentimes} />
                    </td>
                    <td className="o-cbs-num" dir="ltr">
                      {ln.fiscalYear}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </>
  );
}

export function CostBasisSwitchDialog({
  mode,
  initialReport,
  onClose,
}: {
  mode: 'switch' | 'view';
  initialReport?: Report | null;
  onClose: () => void;
}) {
  const { t } = useTranslation('compta');
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();

  const [answer, setAnswer] = useState<Answer | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const sending = useRef(false);
  const eventRef = useRef<{ answer: Answer; id: string } | null>(null);

  const previewQuery = useOp(
    companyCostBasisSwitchPreview,
    { vatRecovered: answer ?? 'unknown' },
    { enabled: mode === 'switch' && !confirmed },
  );
  const storedQuery = useOp(companyCostBasisSwitchGet, {}, { enabled: mode === 'view' || confirmed });

  const isDryRun = mode === 'switch' && !confirmed;
  const activeReport = isDryRun ? previewQuery.data : (storedQuery.data ?? initialReport ?? null);
  const isLoading = isDryRun ? previewQuery.isPending : storedQuery.isPending && !activeReport;
  const loadError = isDryRun ? previewQuery.error : storedQuery.error;

  const confirmSwitch = async () => {
    if (!answer || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    if (!eventRef.current || eventRef.current.answer !== answer) {
      eventRef.current = { answer, id: crypto.randomUUID() };
    }
    const clientEventId = eventRef.current.id;
    try {
      await client.callOp(companySwitchCostBasis, { clientEventId, vatRecovered: answer });
      setConfirmed(true);
      await queryClient.invalidateQueries();
      toast.success(t('parametres.costBasisSwitch.done'));
    } catch (err) {
      setError(err);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  const buttons = isDryRun
    ? [
        {
          label: busy ? t('parametres.costBasisSwitch.working') : t('parametres.costBasisSwitch.confirm'),
          primary: true,
          disabled: busy || answer === null || previewQuery.isPending || previewQuery.isError,
          onClick: () => void confirmSwitch(),
        },
        { label: t('parametres.costBasisSwitch.cancel'), disabled: busy, onClick: onClose },
      ]
    : [{ label: t('parametres.costBasisSwitch.close'), primary: true, onClick: onClose }];

  return (
    <Dialog
      title={isDryRun ? t('parametres.costBasisSwitch.title') : t('parametres.costBasisSwitch.reportTitle')}
      buttons={buttons}
      onClose={onClose}
    >
      <div className="o-cbs-box">
        {isDryRun && <p className="o-cbs-intro">{t('parametres.costBasisSwitch.intro')}</p>}
        {confirmed && (
          <p className="o-cbs-done" role="status">
            {t('parametres.costBasisSwitch.done')}
          </p>
        )}

        {isDryRun && (
          <fieldset className="o-cbs-question">
            <legend>{t('parametres.costBasisSwitch.question3455')}</legend>
            <div className="o-cbs-radios" role="radiogroup" aria-label={t('parametres.costBasisSwitch.question3455')}>
              {ANSWERS.map((a) => (
                <label key={a} className="o-cbs-radio">
                  <input
                    type="radio"
                    name="cbs-vat-recovered"
                    value={a}
                    checked={answer === a}
                    disabled={busy}
                    onChange={() => {
                      setAnswer(a);
                      setError(null);
                    }}
                  />
                  {t(ANSWER_LABEL_KEY[a])}
                </label>
              ))}
            </div>
            {answer === null && <p className="o-cbs-hint">{t('parametres.costBasisSwitch.pickAnswerFirst')}</p>}
          </fieldset>
        )}

        {error !== null && (
          <p className="o-cbs-alert" role="alert">
            {refusalMessage(error, t)}
          </p>
        )}

        {isLoading ? (
          <Loading rows={4} />
        ) : loadError ? (
          <ErrorState
            error={loadError}
            message={refusalMessage(loadError, t)}
            onRetry={() => void (isDryRun ? previewQuery.refetch() : storedQuery.refetch())}
          />
        ) : activeReport ? (
          <ReportBody report={activeReport} isDryRun={isDryRun} vatRecovered={answer ?? 'unknown'} />
        ) : null}
      </div>
    </Dialog>
  );
}

/**
 * Shown under "TVA sur les achats" in Comptabilité > Paramètres:
 * - Locked TTC company without live ledger (owner only): "Passer en hors taxe" button -> dry-run & confirm dialog.
 * - Switched HT company (owner or costs.view): "Voir le rapport de passage en hors taxe" -> stored report dialog.
 */
export function CostBasisSwitchAction({ company }: { company: Company | undefined }) {
  const { t } = useTranslation('compta');
  const granted = usePermissions();
  const [open, setOpen] = useState<'switch' | 'view' | null>(null);

  const canSwitch =
    company !== undefined &&
    company.isOwner &&
    company.costBasis === 'ttc' &&
    company.costBasisStatus.locked &&
    !company.costBasisStatus.ledgerLive;

  const canReadReport =
    company !== undefined &&
    company.costBasis === 'ht' &&
    (company.isOwner || granted.has('costs.view'));

  const stored = useOp(companyCostBasisSwitchGet, {}, { enabled: canReadReport });

  if (!canSwitch && !stored.data && open === null) return null;

  return (
    <>
      {canSwitch && (
        <button type="button" className="o-btn o-btn--secondary" onClick={() => setOpen('switch')}>
          {t('parametres.costBasisSwitch.open')}
        </button>
      )}
      {!canSwitch && stored.data && (
        <button type="button" className="o-btn o-btn--secondary" onClick={() => setOpen('view')}>
          {t('parametres.costBasisSwitch.viewReport')}
        </button>
      )}
      {open !== null && (
        <CostBasisSwitchDialog
          mode={open}
          initialReport={open === 'view' ? stored.data : null}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}
