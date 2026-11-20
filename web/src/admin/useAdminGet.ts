// One GET of the admin API with its three states (loading, error, data) and a reload. While a new page or a
// reload loads, the last data stays on screen (the table dims: aria-busy).
import { useCallback, useEffect, useState } from 'react';
import { useAdminSession } from './session';

export interface AdminGet<T> {
  data: T | null;
  error: unknown;
  loading: boolean;
  reload: () => void;
}

export function useAdminGet<T>(path: string, query?: Record<string, string | number | undefined>): AdminGet<T> {
  const { api } = useAdminSession();
  const [tick, setTick] = useState(0);
  const [res, setRes] = useState<{ key: string; data: T | null; error: unknown } | null>(null);
  const q = JSON.stringify(query ?? {});
  const key = `${path}|${q}|${tick}`;

  useEffect(() => {
    let live = true;
    api.get<T>(path, JSON.parse(q) as Record<string, string | number | undefined>).then(
      (data) => live && setRes({ key, data, error: null }),
      (error: unknown) => live && setRes((prev) => ({ key, data: prev?.data ?? null, error })),
    );
    return () => {
      live = false;
    };
  }, [api, path, q, key]);

  const reload = useCallback(() => setTick((n) => n + 1), []);
  const loading = res?.key !== key;
  return { data: res?.data ?? null, error: loading ? null : (res?.error ?? null), loading, reload };
}
