// Marchés › Configuration › Coûts IA (0140 ai.usage_summary, owner only). The menu entry needs ai_log.view (no
// template role holds it); the page itself asks me.company and shows nothing to anyone but the owner (the op is not
// even called). The month's limit and spend in USD (micro-USD from the server / 1e6, 2 decimals, display only), the
// cost per Casablanca month / task / model (calls, tokens, cost) and the last calls. Months and times are the
// server's text.
import { aiUsageSummary, meCompany } from '@erp/contract';
import { useOp } from '../../api/query';
import { formatNumber0 } from '../../i18n/format';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { showStubs } from '../../views/replica';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { aiModelLabel, usdText } from './ai-logic';
import { localText } from './logic';
import { mk, mt } from './ui';

// No dirham rate is stored for AI spend: the currency is said, the figure set like every other amount.
const usd = (micro: number) => <bdi className="mo-money" dir="ltr">{mt('ai.costs.usd', { v: usdText(micro) })}</bdi>;
// 120 000, never 120.000 (the browser's fr-MA groups with a dot)
const int = (n: number) => formatNumber0(n);

export function AiCostsPage() {
  const label = useLabel();
  const a = useAction();
  const me = useOp(meCompany, {});
  const owner = me.data?.isOwner === true;
  const q = useOp(aiUsageSummary, {}, { enabled: owner });
  let body;
  if (me.isPending) body = <Loading rows={3} />;
  else if (me.isError) body = <ErrorState error={me.error} onRetry={() => void me.refetch()} />;
  else if (!owner) body = <Empty help={label(mk('ai.costs.ownerOnly'))} />;
  else if (q.isPending) body = <Loading rows={5} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else {
    const d = q.data;
    body = (
      <div className="o-mp-ai__costs">
        <p>{label(mk('ai.costs.currency'))}</p>
        <dl className="o-mp-ai__totals">
          <div>
            <dt>{label(mk('ai.costs.limit'))}</dt>
            <dd>{usd(d.limitMicroUsd)}</dd>
            {d.limitMicroUsd === 0 && <dd>{label(mk('zeroLimit'))}</dd>}
          </div>
          <div>
            <dt>{label(mk('ai.costs.spent'))}</dt>
            <dd>{usd(d.spentMicroUsd)}</dd>
          </div>
        </dl>
        <section aria-label={label(mk('ai.costs.byMonth'))}>
          <h2 className="o-mp-ai__h">{label(mk('ai.costs.byMonth'))}</h2>
          {d.months.length === 0 ? (
            <Empty help={label(mk('ai.costs.empty'))} />
          ) : (
            <div className="o-mp-table-wrap" tabIndex={0} role="region" aria-label={label(mk('ai.costs.byMonth'))}>
              <table className="o-mp-table" aria-label={label(mk('ai.costs.byMonth'))}>
                <thead>
                  <tr>
                    <th>{label(mk('ai.costs.month'))}</th>
                    <th>{label(mk('ai.costs.task'))}</th>
                    <th>{label(mk('ai.costs.model'))}</th>
                    <th className="o-mp-num">{label(mk('ai.costs.calls'))}</th>
                    <th className="o-mp-num">{label(mk('ai.costs.tokensIn'))}</th>
                    <th className="o-mp-num">{label(mk('ai.costs.tokensOut'))}</th>
                    <th className="o-mp-num">{label(mk('ai.costs.cost'))}</th>
                  </tr>
                </thead>
                <tbody>
                  {d.months.map((m) => (
                    <tr key={`${m.month}-${m.task}-${m.model}`}>
                      <td dir="ltr">{m.month}</td>
                      <td>{label(mk(`ai.task.${m.task}`))}</td>
                      <td dir="ltr">{aiModelLabel(m.model)}</td>
                      <td className="o-mp-num">{int(m.calls)}</td>
                      <td className="o-mp-num">{int(m.inputTokens)}</td>
                      <td className="o-mp-num">{int(m.outputTokens)}</td>
                      <td className="o-mp-num">{usd(m.costMicroUsd)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        {(d.months.length > 0 || d.recent.length > 0) && <section aria-label={label(mk('ai.costs.recent'))}>
          <h2 className="o-mp-ai__h">{label(mk('ai.costs.recent'))}</h2>
          {d.recent.length === 0 ? (
            <Empty help={label(mk('ai.costs.empty'))} />
          ) : (
            <div className="o-mp-table-wrap" tabIndex={0} role="region" aria-label={label(mk('ai.costs.recent'))}>
              <table className="o-mp-table" aria-label={label(mk('ai.costs.recent'))}>
                <thead>
                  <tr>
                    <th>{label(mk('ai.costs.when'))}</th>
                    <th>{label(mk('ai.costs.task'))}</th>
                    <th>{label(mk('ai.costs.model'))}</th>
                    <th>{label(mk('ai.costs.who'))}</th>
                    <th>{label(mk('ai.costs.outcome'))}</th>
                    <th className="o-mp-num">{label(mk('ai.costs.tokensIn'))}</th>
                    <th className="o-mp-num">{label(mk('ai.costs.tokensOut'))}</th>
                    <th className="o-mp-num">{label(mk('ai.costs.cost'))}</th>
                  </tr>
                </thead>
                <tbody>
                  {d.recent.map((r) => (
                    <tr key={r.id}>
                      <td dir="ltr">{localText(r.atLocal)}</td>
                      <td>{label(mk(`ai.task.${r.task}`))}</td>
                      <td dir="ltr">{aiModelLabel(r.model)}</td>
                      <td>{r.userName ?? ''}</td>
                      <td>{label(mk(`ai.costs.outcomes.${r.outcome}`))}</td>
                      <td className="o-mp-num">{int(r.inputTokens)}</td>
                      <td className="o-mp-num">{int(r.outputTokens)}</td>
                      <td className="o-mp-num">{usd(r.costMicroUsd)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>}
      </div>
    );
  }
  return (
    <div className="o-list-view o-mp-page" data-bureau={showStubs() ? undefined : 'page'}>
      <ControlPanel start={<Breadcrumbs crumbs={[{ label: label(a.action.titleKey) }]} />} />
      <div className="o-content">{body}</div>
    </div>
  );
}
