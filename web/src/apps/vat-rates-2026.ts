// VAT 2026: the finance law 2024 (DGI note circulaire 735) ended 7 % and 14 % in 2024 and moved the reduced rates up
// in steps over 2024-2025; from 2026-01-01 (finance law 2026, note circulaire 737) the Moroccan VAT rates are 20 % and
// 10 %, plus exempt / 0 %. The pure rate rules, with no catalogue (any app's rate picker may import them: Achats,
// Chantiers, Marchés, Comptabilité › Taxes) — the same allow list as the server (0651 app.vat_2026_rate_ok). The
// sales banners and their words are in apps/ventes/vat2026.tsx.

/** The only rates (basis points) for operations dated from VAT_2026_START. */
export const ALLOWED_RATES_2026: readonly number[] = [0, 1000, 2000];
export const VAT_2026_START = '2026-01-01';

/** Today as YYYY-MM-DD in Morocco (the date a document without one will get). */
export function todayMorocco(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** Is this rate outside the allow list on this date? A missing date means today; no rate is never retired. */
export function isRetiredRate(rateBp: number | string | null | undefined, date: string | null | undefined, today = todayMorocco()): boolean {
  if (rateBp === null || rateBp === undefined || rateBp === '') return false;
  return !ALLOWED_RATES_2026.includes(Number(rateBp)) && (date || today) >= VAT_2026_START;
}
