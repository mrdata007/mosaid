// « Prévenez-moi au-dessus de… » (1639): the owner's own limits for the nightly warnings. An empty field = that rule is off.
import { financeOwnRules, financeOwnRuleSave, type FinanceOwnRule } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { refreshAfterWrite, useApiClient, useOp } from '../../../api/query';
import { moneyInput, parseMoney } from '../../../views/form/parse';
import { Loading, useToast } from '../../../views/states/states';

/** Same bounds as the database: 1 DH to 10 billion DH. */
const MIN = 100;
const MAX = 1_000_000_000_000;

export function OwnRulesCard({ enabled }: { enabled: boolean }) {
  const { t } = useTranslation('compta');
  const { t: tv } = useTranslation('views');
  const client = useApiClient();
  const qc = useQueryClient();
  const toast = useToast();
  const rules = useOp(financeOwnRules, {});
  const [drafts, setDrafts] = useState<Partial<Record<FinanceOwnRule, string>>>({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const rows = (rules.data ?? []).map((r) => {
    const text = drafts[r.rule] ?? (r.limitCentimes === null ? '' : moneyInput(r.limitCentimes).replace(/,00$/, ''));
    const limit = text.trim() === '' ? null : parseMoney(text);
    const wrong = text.trim() !== '' && (limit === null || limit < MIN || limit > MAX);
    return { rule: r.rule, text, limit, wrong, changed: !wrong && limit !== r.limitCentimes };
  });
  const changed = rows.filter((r) => r.changed);

  const save = async () => {
    setBusy(true);
    setFailed(false);
    try {
      for (const r of changed) await client.callOp(financeOwnRuleSave, { rule: r.rule, limitCentimes: r.limit });
      toast.success(tv('form.saved'));
    } catch {
      setFailed(true);
    } finally {
      await refreshAfterWrite(qc, { only: ['finance_agent.'] });
      setBusy(false);
    }
  };

  return (
    <section className="mo-fin-card" data-own-rules="">
      <h2>{t('financeAgent.own.title')}</h2>
      <p className="mo-fin-asof">{t('financeAgent.own.help')}</p>
      {!enabled && <p className="mo-fin-asof">{t('financeAgent.own.off')}</p>}
      {rules.isPending ? (
        <Loading rows={4} />
      ) : rules.isError ? (
        <p role="alert">{t('financeAgent.errors.generic')}</p>
      ) : (
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {rows.map((r) => (
            <div className="mo-fin-field" key={r.rule}>
              <label htmlFor={`fin-own-${r.rule}`}>{t(`financeAgent.own.${r.rule}`)}</label>
              <input
                id={`fin-own-${r.rule}`}
                dir="ltr"
                inputMode="decimal"
                autoComplete="off"
                placeholder={t('financeAgent.own.none')}
                value={r.text}
                aria-invalid={r.wrong || undefined}
                aria-describedby={r.wrong ? `fin-own-${r.rule}-err` : undefined}
                onChange={(e) => setDrafts((d) => ({ ...d, [r.rule]: e.target.value }))}
              />
              {r.wrong && (
                <p className="mo-fin-field__error" id={`fin-own-${r.rule}-err`} role="alert">
                  {t('financeAgent.own.wrong')}
                </p>
              )}
            </div>
          ))}
          {failed && <p role="alert">{t('financeAgent.errors.generic')}</p>}
          <div className="mo-fin-btn-group">
            <button type="submit" className="o-btn o-btn--primary" disabled={busy || changed.length === 0 || rows.some((r) => r.wrong)}>
              {t('financeAgent.settings.save')}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
