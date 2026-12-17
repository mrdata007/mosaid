// Small shared pieces of the tenants screens: the status pill (colour + shape + text), skeletons shaped like the content, and the
// plan / period / status labels.
import { useTranslation } from 'react-i18next';
import { Shape, type Status } from '../../mosaid/Shape';
import { TENANTS_NS } from './i18n';
import './tenants.css';

export type PillKind = 'active' | 'trial' | 'expired' | 'suspended' | 'overdue' | 'dormant';

/** active = green circle, trial = indigo loop, expired / suspended / overdue = red square, dormant = amber triangle. */
const SHAPE: Record<PillKind, Status> = { active: 'ok', trial: 'info', expired: 'danger', suspended: 'danger', overdue: 'danger', dormant: 'warn' };

type Tn = (key: string, options?: Record<string, unknown>) => string;

/** The admin-tenants catalogue. Its keys are not in the app's typed resource map, so `t` takes plain strings. */
export function useTn(): { t: Tn } {
  const { t } = useTranslation(TENANTS_NS as 'admin');
  return { t: t as unknown as Tn };
}

export function TenantPill({ kind }: { kind: PillKind }) {
  const { t } = useTn();
  return (
    <span className="mo-tn-pill" data-s={SHAPE[kind]} data-kind={kind}>
      <Shape s={SHAPE[kind]} />
      {t(`status.${kind}`)}
    </span>
  );
}

export function useLabels() {
  const { t } = useTn();
  return {
    plan: (code: string) => (['atelier', 'pro', 'marches'].includes(code) ? t(`plan.${code}`) : code),
    period: (code: string) => (['quarterly', 'semiannual', 'yearly', 'monthly'].includes(code) ? t(`periodShort.${code}`) : code),
    sector: (code: string) => (['btp', 'amenagement', 'negoce', 'fabrication'].includes(code) ? t(`sector.${code}`) : code),
  };
}

/** Rows of grey bars with the table's own columns: what is loading has the shape of what will show. */
export function TableSkeleton({ columns, rows = 8, label }: { columns: number; rows?: number; label: string }) {
  const widths = ['lg', 'sm', 'md', 'md', 'sm', 'md', 'md'] as const;
  return (
    <table className="mo-tn-table" role="status" aria-busy="true" aria-label={label}>
      <tbody>
        {Array.from({ length: rows }, (_, r) => (
          <tr key={r} aria-hidden="true">
            {Array.from({ length: columns }, (_c, c) => (
              <td key={c}>
                <span className="mo-tn-skel" data-w={widths[c % widths.length]} />
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
