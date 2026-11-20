// The import screens' French (views:import.*), for keys built from a code (steps, statuses, errors).
import { i18n } from '../../i18n';

const t = i18n.t.bind(i18n) as unknown as (key: string, opts?: Record<string, unknown>) => string;

export const tk = (key: string, opts?: Record<string, unknown>): string => t(`views:import.${key}`, opts);
