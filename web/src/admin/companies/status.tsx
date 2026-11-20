// Company status badge and sector names (shared by the list and the company page). The status comes from the
// database (app._plan_access): trial, read_only (trial ended < 30 days), blocked, active, locked (= suspended).
import type { CompanyStatus, z } from '@erp/contract';
import { useTranslation } from 'react-i18next';

type Status = z.output<typeof CompanyStatus>;

const TONE: Record<Status, string> = { trial: 'info', read_only: 'warning', blocked: 'danger', active: 'success', locked: 'danger' };

export function StatusBadge({ status }: { status: Status }) {
  const { t } = useTranslation('admin');
  return (
    <span className="o-badge" data-tone={TONE[status]}>
      {t(`status.${status}`)}
    </span>
  );
}

export const SECTORS = ['btp', 'amenagement', 'negoce', 'fabrication'] as const;
export type Sector = (typeof SECTORS)[number];
export const isSector = (s: string): s is Sector => (SECTORS as readonly string[]).includes(s);

/** A known sector's French name; an unknown code as it is. */
export function useSectorLabel(): (s: string) => string {
  const { t } = useTranslation('admin');
  return (s) => (isSector(s) ? t(`sector.${s}`) : s);
}
