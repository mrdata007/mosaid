// Screen preferences kept in this browser (plan W-D4: favourites in localStorage until a server op
// exists; W7: optional columns kept per browser). The ONLY file allowed to touch browser storage:
// it holds view settings, never a PIN, a token or business data (no-token-storage test).
const PREFIX = 'mosaid.v1.';

export function readPref<T>(key: string, fallback: T, valid: (v: unknown) => v is T): T {
  try {
    const raw = globalThis.localStorage?.getItem(PREFIX + key);
    if (raw === null || raw === undefined) return fallback;
    const v: unknown = JSON.parse(raw);
    return valid(v) ? v : fallback;
  } catch {
    return fallback; // storage off (private mode) or a broken value: use the default
  }
}

export function writePref(key: string, value: unknown): void {
  try {
    globalThis.localStorage?.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    // storage full or off: the preference simply is not kept
  }
}

export const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

export const isBooleanPref = (v: unknown): v is boolean => typeof v === 'boolean';

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
