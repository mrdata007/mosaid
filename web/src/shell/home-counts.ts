// F4: per app, the person's own activities that are late or due today (activities.my_summary, the same read as
// the navbar clock). A type counts on the first app where the person may open its records; no screen = no count.
import { grantedRecordPath } from '../apps/record-links';
import type { AppDef } from '../apps/registry';

export function dueByApp(
  apps: readonly AppDef[],
  granted: ReadonlySet<string>,
  rows: readonly { recordType: string; overdue: number; today: number }[],
): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) {
    const n = r.overdue + r.today;
    // the record id does not matter here: only the app segment of /a/<app>/<action>/… is read
    const app = n > 0 ? grantedRecordPath(apps, granted, r.recordType, '-')?.split('/')[2] : undefined;
    if (app) out.set(app, (out.get(app) ?? 0) + n);
  }
  return out;
}
