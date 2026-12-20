// Phone alert for a new lead (demo request, new company), sent to an ntfy topic.
// - ALERT_NTFY_URL unset: nothing is sent, nothing is logged.
// - Fire-and-forget: the caller never waits and never fails because of it. 3 s timeout.
// - A failure is logged as a short code only, never the URL (the topic name is the only secret).
// - The text carries no phone, e-mail or ICE: the admin page has them.
export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ ok: boolean; status: number }>;
export type LeadAlert = (message: string, opts?: { click?: string; tags?: string; title?: string }) => void;

export const NTFY_TIMEOUT_MS = 3000;
export const ADMIN_CLICK_URL = 'https://admin.mosaid.ma/';

// HTTP headers are Latin-1: the title is plain ASCII (no em dash).
const TITLE = 'Mosaid - nouvelle demande';

export function makeLeadAlert(
  url: string | null | undefined,
  log: { warn: (o: object, msg: string) => void },
  fetchImpl: Fetch = fetch as unknown as Fetch,
): LeadAlert {
  const target = url?.trim();
  if (!target) return () => {};
  return (message, opts = {}) => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), NTFY_TIMEOUT_MS);
    timer.unref?.();
    void (async () => {
      try {
        const res = await fetchImpl(target, {
          method: 'POST',
          headers: { Title: opts.title ?? TITLE, Tags: opts.tags ?? 'bell', Click: opts.click ?? ADMIN_CLICK_URL },
          body: message,
          signal: ctl.signal,
        });
        if (!res.ok) log.warn({ status: res.status }, 'lead_alert_failed');
      } catch (err) {
        log.warn({ errName: err instanceof Error ? err.name : 'unknown' }, 'lead_alert_failed');
      } finally {
        clearTimeout(timer);
      }
    })();
  };
}

/** Keep the push short and on one line (a name could carry line breaks). */
const clean = (s: string, max = 80): string => s.replace(/\s+/g, ' ').trim().slice(0, max);

export const demoAlertText = (entreprise: string, taille: string): string =>
  `Nouvelle demande de démo : ${clean(entreprise)} (${taille})`;

export const companyAlertText = (name: string): string => `Nouveau compte d'essai : ${clean(name)}`;

/** Companies made by CI, seed or swarm tools carry a test-like name: they never alert. */
export const isTestCompanyName = (name: string): boolean => /^\s*[[(]?\s*(test|tests|ci|swarm|seed|demo[-_ ]?test|qa)\b/i.test(name);
