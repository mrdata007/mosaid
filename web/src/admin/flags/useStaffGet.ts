// One GET of the module routes with its states (loading, error, data), a reload, and a setter for the optimistic
// moves of a switch. While a reload runs the last data of the SAME path stays on screen; another path starts empty.
import { useCallback, useEffect, useState } from 'react';
import { staffRequest } from '../security/staffClient';

export interface StaffGet<T> {
  data: T | null;
  error: unknown;
  loading: boolean;
  reload: () => void;
  /** Changes the data held on screen (the optimistic move of a switch, and its rollback). */
  update: (f: (d: T) => T) => void;
}

export function useStaffGet<T>(path: string): StaffGet<T> {
  const [tick, setTick] = useState(0);
  const [res, setRes] = useState<{ path: string; key: string; data: T | null; error: unknown } | null>(null);
  const key = `${path}|${tick}`;

  useEffect(() => {
    let live = true;
    staffRequest<T>('GET', path).then(
      (data) => live && setRes({ path, key, data, error: null }),
      (error: unknown) => live && setRes((prev) => ({ path, key, data: prev?.path === path ? prev.data : null, error })),
    );
    return () => {
      live = false;
    };
  }, [path, key]);

  const reload = useCallback(() => setTick((n) => n + 1), []);
  const update = useCallback((f: (d: T) => T) => setRes((prev) => (prev && prev.data ? { ...prev, data: f(prev.data) } : prev)), []);
  const same = res?.path === path;
  return { data: same ? res.data : null, error: same && res.key === key ? res.error : null, loading: !same || res.key !== key, reload, update };
}
