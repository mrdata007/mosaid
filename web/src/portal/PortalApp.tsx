// W5-7 Standalone Customer Portal React App (FR + AR RTL, 375 px first, view & download ONLY).
// Zero imports from internal Mosaid web app, zero payment UI, zero literal JSX strings.
import './portal.css';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  portalApi,
  PortalApiError,
  type PortalDocument,
  type PortalInvoiceDetail,
  type PortalInvoiceRow,
  type PortalMe,
  type PortalPublicInfo,
  type PortalStatement,
} from './api';
import { formatAmount, formatBytes, formatIsoDate, PORTAL_DICT, type PortalDict, type PortalLang } from './i18n';

type Screen = 'home' | 'invoices' | 'invoice' | 'statement' | 'documents';
type InvoiceFilter = 'all' | 'open' | 'overdue' | 'paid';

const CODE_PARAM_RE = /^\/([a-z0-9]{6,24})(?:\/|$)/i;
const SPACE = ' ';
const COLON = ': ';
const MID_DOT = ' · ';
const DASH = '—';

function parseLocation(): { portalCode: string; linkToken: string | null } {
  const m = CODE_PARAM_RE.exec(window.location.pathname);
  const params = new URLSearchParams(window.location.search);
  return {
    portalCode: (m?.[1] ?? '').toLowerCase(),
    linkToken: params.get('token'),
  };
}

function StatusIcon({ tone }: { tone: 'ok' | 'warn' | 'danger' }) {
  if (tone === 'ok') {
    return (
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="7" fill="currentColor" opacity="0.16" />
        <path d="M4.5 8.2L7 10.6L11.6 5.6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (tone === 'danger') {
    return (
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="7" fill="currentColor" opacity="0.16" />
        <path d="M8 4.4v4.4M8 11.4h.01" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="7" fill="currentColor" opacity="0.16" />
      <path d="M8 4.6v3.6l2.4 1.4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function TileIcon({ kind }: { kind: 'invoices' | 'statement' | 'documents' }) {
  if (kind === 'invoices') {
    return (
      <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M6 2h9l5 5v15H6V2z" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
        <path d="M9 11h6M9 15h6M9 7h3" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
    );
  }
  if (kind === 'statement') {
    return (
      <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 5h16M4 10h16M4 15h10M4 20h10" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
    </svg>
  );
}

function invoiceBadge(inv: Pick<PortalInvoiceRow, 'paymentState' | 'overdueDays'>, d: PortalDict): { tone: 'ok' | 'warn' | 'danger'; label: string } {
  switch (inv.paymentState) {
    case 'paid':
      return { tone: 'ok', label: d.statusPaid };
    case 'credited':
      return { tone: 'ok', label: d.statusCredited };
    case 'credit_note':
      return { tone: 'ok', label: d.statusCreditNote };
    case 'overdue':
      return {
        tone: 'danger',
        label: inv.overdueDays ? `${d.statusOverdue} (${inv.overdueDays} ${d.daysLate})` : d.statusOverdue,
      };
    case 'in_payment':
      return { tone: 'warn', label: d.statusInPayment };
    case 'partial':
      return { tone: 'warn', label: d.statusPartial };
    default:
      return { tone: 'warn', label: d.statusOpen };
  }
}

function stmtKindLabel(kind: string, d: PortalDict): string {
  switch (kind) {
    case 'invoice':
      return d.stmtKindInvoice;
    case 'opening':
      return d.stmtKindOpening;
    case 'credit_note':
      return d.stmtKindCreditNote;
    case 'payment':
      return d.stmtKindPayment;
    case 'ras':
      return d.stmtKindRas;
    case 'payment_bounced':
      return d.stmtKindBounced;
    case 'payment_cancelled':
      return d.stmtKindCancelled;
    case 'ras_reversed':
      return d.stmtKindRasReversed;
    case 'refund':
      return d.stmtKindRefund;
    case 'refund_cancelled':
      return d.stmtKindRefundCancelled;
    default:
      return kind;
  }
}

function methodLabel(method: string, d: PortalDict): string {
  switch (method) {
    case 'cash':
      return d.paymentMethodCash;
    case 'cheque':
      return d.paymentMethodCheque;
    case 'lcn':
      return d.paymentMethodLcn;
    case 'transfer':
      return d.paymentMethodTransfer;
    default:
      return d.paymentMethodOther;
  }
}

export interface PortalAppProps {
  initialPortalCode?: string;
  initialLinkToken?: string | null;
  initialLang?: PortalLang;
}

export function PortalApp({ initialPortalCode, initialLinkToken, initialLang }: PortalAppProps = {}) {
  const loc = parseLocation();
  const portalCode = (initialPortalCode ?? loc.portalCode).toLowerCase();
  const [linkToken, setLinkToken] = useState<string | null>(initialLinkToken !== undefined ? initialLinkToken : loc.linkToken);
  const [lang, setLang] = useState<PortalLang>(initialLang ?? 'fr');
  const d = PORTAL_DICT[lang];

  const [booting, setBooting] = useState(true);
  const [unavailable, setUnavailable] = useState(false);
  const [publicInfo, setPublicInfo] = useState<PortalPublicInfo | null>(null);
  const [me, setMe] = useState<PortalMe | null>(null);

  // Sign-in state
  const [email, setEmail] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [code, setCode] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Authenticated screens
  const [screen, setScreen] = useState<Screen>('home');
  const [invFilter, setInvFilter] = useState<InvoiceFilter>('all');
  const [invoices, setInvoices] = useState<PortalInvoiceRow[]>([]);
  const [selectedInvoice, setSelectedInvoice] = useState<PortalInvoiceDetail | null>(null);
  const [statement, setStatement] = useState<PortalStatement | null>(null);
  // the UTC day is Morocco's day (UTC+0 since 2026-09-20), whatever the customer's device says
  const [stmtFrom, setStmtFrom] = useState(() => `${new Date().getUTCFullYear()}-01-01`);
  const [stmtTo, setStmtTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [documents, setDocuments] = useState<PortalDocument[]>([]);
  const [screenLoading, setScreenLoading] = useState(false);
  const [screenError, setScreenError] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.title = me?.companyName ? `${me.companyName} — ${d.title}` : d.title;
  }, [lang, me?.companyName, d.title]);

  const refreshSession = useCallback(async () => {
    setUnavailable(false);
    try {
      const profile = await portalApi.me();
      setMe(profile);
      setLang(profile.language === 'ar' ? 'ar' : 'fr');
      setBooting(false);
      return;
    } catch (err) {
      if (err instanceof PortalApiError && err.code === 'portal_unavailable') {
        setUnavailable(true);
        setBooting(false);
        return;
      }
      setMe(null);
    }

    if (!portalCode) {
      setUnavailable(true);
      setBooting(false);
      return;
    }
    try {
      const pub = await portalApi.publicInfo(portalCode);
      setPublicInfo(pub);
      if (pub.status !== 'ok') setUnavailable(true);
    } catch {
      setUnavailable(true);
    } finally {
      setBooting(false);
    }
  }, [portalCode]);

  useEffect(() => {
    let cancelled = false;
    async function boot() {
      try {
        const profile = await portalApi.me();
        if (cancelled) return;
        setMe(profile);
        setLang(profile.language === 'ar' ? 'ar' : 'fr');
        setUnavailable(false);
        setBooting(false);
        return;
      } catch (err) {
        if (cancelled) return;
        if (err instanceof PortalApiError && err.code === 'portal_unavailable') {
          setUnavailable(true);
          setBooting(false);
          return;
        }
        setMe(null);
      }

      if (!portalCode) {
        setUnavailable(true);
        setBooting(false);
        return;
      }
      try {
        const pub = await portalApi.publicInfo(portalCode);
        if (cancelled) return;
        setPublicInfo(pub);
        if (pub.status !== 'ok') setUnavailable(true);
      } catch {
        if (!cancelled) setUnavailable(true);
      } finally {
        if (!cancelled) setBooting(false);
      }
    }
    void boot();
    return () => {
      cancelled = true;
    };
  }, [portalCode]);

  const loadInvoices = useCallback(async (filter: InvoiceFilter) => {
    setScreenLoading(true);
    setScreenError(null);
    try {
      const res = await portalApi.invoices(filter === 'all' ? undefined : filter);
      setInvoices(res.items);
    } catch (err) {
      if (err instanceof PortalApiError && err.code === 'portal_unavailable') setUnavailable(true);
      else if (err instanceof PortalApiError && err.status === 401) setMe(null);
      else setScreenError(d.errorGeneric);
    } finally {
      setScreenLoading(false);
    }
  }, [d.errorGeneric]);

  const openInvoice = useCallback(async (id: string) => {
    setScreen('invoice');
    setScreenLoading(true);
    setScreenError(null);
    setSelectedInvoice(null);
    try {
      const detail = await portalApi.invoice(id);
      setSelectedInvoice(detail);
    } catch (err) {
      if (err instanceof PortalApiError && err.code === 'portal_unavailable') setUnavailable(true);
      else if (err instanceof PortalApiError && err.status === 401) setMe(null);
      else setScreenError(d.errorGeneric);
    } finally {
      setScreenLoading(false);
    }
  }, [d.errorGeneric]);

  const loadStatement = useCallback(async (from: string, to: string) => {
    setScreenLoading(true);
    setScreenError(null);
    try {
      const res = await portalApi.statement(from, to);
      setStatement(res);
    } catch (err) {
      if (err instanceof PortalApiError && err.code === 'portal_unavailable') setUnavailable(true);
      else if (err instanceof PortalApiError && err.status === 401) setMe(null);
      else setScreenError(d.errorGeneric);
    } finally {
      setScreenLoading(false);
    }
  }, [d.errorGeneric]);

  const loadDocuments = useCallback(async () => {
    setScreenLoading(true);
    setScreenError(null);
    try {
      const res = await portalApi.documents();
      setDocuments(res.items);
    } catch (err) {
      if (err instanceof PortalApiError && err.code === 'portal_unavailable') setUnavailable(true);
      else if (err instanceof PortalApiError && err.status === 401) setMe(null);
      else setScreenError(d.errorGeneric);
    } finally {
      setScreenLoading(false);
    }
  }, [d.errorGeneric]);

  function goScreen(next: Screen) {
    setScreen(next);
    setScreenError(null);
    if (next === 'invoices') void loadInvoices(invFilter);
    if (next === 'statement') void loadStatement(stmtFrom, stmtTo);
    if (next === 'documents') void loadDocuments();
  }

  async function handleRequestCode(e: FormEvent) {
    e.preventDefault();
    setAuthError(null);
    const cleaned = email.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(cleaned)) {
      setAuthError(d.invalidEmail);
      return;
    }
    setAuthBusy(true);
    try {
      await portalApi.requestCode(portalCode, cleaned);
      setCodeSent(true);
    } catch (err) {
      if (err instanceof PortalApiError && err.code === 'portal_unavailable') setUnavailable(true);
      else if (err instanceof PortalApiError && err.code === 'rate_limited') setAuthError(d.rateLimited);
      else setAuthError(d.errorGeneric);
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleVerifyCode(e: FormEvent) {
    e.preventDefault();
    setAuthError(null);
    const cleaned = code.replace(/\s+/g, '');
    if (!/^\d{6}$/.test(cleaned)) {
      setAuthError(d.invalidCode);
      return;
    }
    setAuthBusy(true);
    try {
      await portalApi.verifyCode(portalCode, email.trim(), cleaned);
      setCode('');
      setCodeSent(false);
      await refreshSession();
      setScreen('home');
    } catch (err) {
      if (err instanceof PortalApiError && err.code === 'portal_unavailable') setUnavailable(true);
      else if (err instanceof PortalApiError && err.code === 'rate_limited') setAuthError(d.rateLimited);
      else if (err instanceof PortalApiError && err.code === 'invalid_code') setAuthError(d.invalidCode);
      else setAuthError(d.errorGeneric);
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleRedeemLink() {
    if (!linkToken) return;
    setAuthBusy(true);
    setAuthError(null);
    try {
      await portalApi.redeemLink(portalCode, linkToken);
      setLinkToken(null);
      window.history.replaceState({}, '', `/${encodeURIComponent(portalCode)}`);
      await refreshSession();
      setScreen('home');
    } catch (err) {
      if (err instanceof PortalApiError && err.code === 'portal_unavailable') setUnavailable(true);
      else if (err instanceof PortalApiError && err.code === 'rate_limited') setAuthError(d.rateLimited);
      else setAuthError(d.invalidCode);
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleLogout() {
    try {
      await portalApi.logout();
    } finally {
      setMe(null);
      setScreen('home');
      setCodeSent(false);
      setCode('');
      await refreshSession();
    }
  }

  const companyName = me?.companyName ?? publicInfo?.companyName ?? d.title;
  const heroTone: 'ok' | 'warn' | 'danger' = !me
    ? 'ok'
    : me.overdueCentimes > 0
      ? 'danger'
      : me.totalOpenCentimes > 0
        ? 'warn'
        : 'ok';

  return (
    <div className="pt-shell" dir={lang === 'ar' ? 'rtl' : 'ltr'}>
      <header className="pt-header">
        <div className="pt-header__inner">
          <div className="pt-brand">
            {me?.hasLogo && <img className="pt-logo" src={portalApi.logoUrl()} alt={companyName} />}
            <div>
              <h1 className="pt-company-name">{companyName}</h1>
              {me && <p className="pt-customer-sub">{me.customerName}</p>}
            </div>
          </div>
          <div className="pt-header__actions">
            <button
              type="button"
              className="pt-btn pt-btn--sm"
              onClick={() => setLang(lang === 'fr' ? 'ar' : 'fr')}
            >
              {d.switchLang}
            </button>
            {me && (
              <button type="button" className="pt-btn pt-btn--sm" onClick={() => void handleLogout()}>
                {d.signOut}
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="pt-main">
        {booting && (
          <div className="pt-card pt-card--narrow" role="status">
            {d.loading}
          </div>
        )}

        {!booting && unavailable && (
          <section className="pt-card pt-card--narrow" role="alert">
            <h2 className="pt-heading">{d.unavailableTitle}</h2>
            <p>{d.unavailableBody}</p>
          </section>
        )}

        {!booting && !unavailable && !me && linkToken && (
          <section className="pt-card pt-card--narrow">
            <h2 className="pt-heading">{d.linkConfirmTitle}</h2>
            <p>{d.linkConfirmBody}</p>
            {authError && (
              <div className="pt-alert pt-alert--danger" role="alert">
                {authError}
              </div>
            )}
            <div className="pt-stack">
              <button
                type="button"
                className="pt-btn pt-btn--primary pt-btn--full"
                disabled={authBusy}
                onClick={() => void handleRedeemLink()}
              >
                {authBusy ? d.verifying : d.linkContinue}
              </button>
              <button
                type="button"
                className="pt-btn pt-btn--full"
                onClick={() => {
                  setLinkToken(null);
                  setAuthError(null);
                }}
              >
                {d.linkBackToEmail}
              </button>
            </div>
            <p className="pt-notice">{d.signInNotice}</p>
          </section>
        )}

        {!booting && !unavailable && !me && !linkToken && (
          <section className="pt-card pt-card--narrow">
            <h2 className="pt-heading">{d.signInTitle}</h2>
            <p>{d.signInLead}</p>
            {authError && (
              <div className="pt-alert pt-alert--danger" role="alert">
                {authError}
              </div>
            )}
            {!codeSent ? (
              <form onSubmit={(e) => void handleRequestCode(e)} noValidate>
                <div className="pt-field">
                  <label className="pt-label" htmlFor="portal-email">
                    {d.emailLabel}
                  </label>
                  <input
                    id="portal-email"
                    className="pt-input"
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    dir="ltr"
                    placeholder={d.emailPlaceholder}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                  />
                </div>
                <button type="submit" className="pt-btn pt-btn--primary pt-btn--full" disabled={authBusy}>
                  {authBusy ? d.sending : d.sendCode}
                </button>
              </form>
            ) : (
              <form onSubmit={(e) => void handleVerifyCode(e)} noValidate>
                <div className="pt-alert pt-alert--info" role="status">
                  {d.codeSentHint}
                </div>
                <div className="pt-field">
                  <label className="pt-label" htmlFor="portal-code">
                    {d.codeLabel}
                  </label>
                  <input
                    id="portal-code"
                    className="pt-input pt-input--code"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    dir="ltr"
                    placeholder={d.codePlaceholder}
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    required
                  />
                </div>
                <div className="pt-stack">
                  <button type="submit" className="pt-btn pt-btn--primary pt-btn--full" disabled={authBusy}>
                    {authBusy ? d.verifying : d.verifyCode}
                  </button>
                  <button
                    type="button"
                    className="pt-btn pt-btn--full"
                    onClick={() => {
                      setCodeSent(false);
                      setCode('');
                      setAuthError(null);
                    }}
                  >
                    {d.useAnotherEmail}
                  </button>
                </div>
              </form>
            )}
            <p className="pt-notice">{d.signInNotice}</p>
          </section>
        )}

        {!booting && !unavailable && me && (
          <>
            <nav className="pt-nav" aria-label={d.title}>
              <button
                type="button"
                className={`pt-nav__btn${screen === 'home' ? ' pt-nav__btn--active' : ''}`}
                onClick={() => goScreen('home')}
              >
                {d.navHome}
              </button>
              <button
                type="button"
                className={`pt-nav__btn${screen === 'invoices' || screen === 'invoice' ? ' pt-nav__btn--active' : ''}`}
                onClick={() => goScreen('invoices')}
              >
                {d.navInvoices}
              </button>
              <button
                type="button"
                className={`pt-nav__btn${screen === 'statement' ? ' pt-nav__btn--active' : ''}`}
                onClick={() => goScreen('statement')}
              >
                {d.navStatement}
              </button>
              <button
                type="button"
                className={`pt-nav__btn${screen === 'documents' ? ' pt-nav__btn--active' : ''}`}
                onClick={() => goScreen('documents')}
              >
                {d.navDocuments}
              </button>
            </nav>

            {screen === 'home' && (
              <>
                <section className="pt-card pt-hero">
                  <span className="pt-hero__label">{d.balanceLabel}</span>
                  <p className="pt-hero__amount">
                    <bdi dir="ltr">{formatAmount(me.totalOpenCentimes, lang)}</bdi>
                  </p>
                  <div>
                    <span className={`pt-badge pt-badge--${heroTone}`}>
                      <StatusIcon tone={heroTone} />
                      {heroTone === 'ok' ? d.balanceZero : heroTone === 'danger' ? d.balanceOverdue : d.balanceOpen}
                    </span>
                  </div>
                  {me.overdueCentimes > 0 && (
                    <p className="pt-hero__sub">
                      {d.overdueLabel}
                      {COLON}
                      <bdi dir="ltr">{formatAmount(me.overdueCentimes, lang)}</bdi>
                    </p>
                  )}
                </section>

                <div className="pt-tiles">
                  <button type="button" className="pt-tile" onClick={() => goScreen('invoices')}>
                    <div className="pt-tile__top">
                      <span className="pt-tile__icon">
                        <TileIcon kind="invoices" />
                      </span>
                      <span className="pt-tile__count">
                        <bdi dir="ltr">{me.invoicesCount}</bdi>
                      </span>
                    </div>
                    <h2 className="pt-tile__title">{d.tileInvoices}</h2>
                    <p className="pt-tile__desc">{d.tileInvoicesSub}</p>
                  </button>

                  <button type="button" className="pt-tile" onClick={() => goScreen('statement')}>
                    <div className="pt-tile__top">
                      <span className="pt-tile__icon">
                        <TileIcon kind="statement" />
                      </span>
                    </div>
                    <h2 className="pt-tile__title">{d.tileStatement}</h2>
                    <p className="pt-tile__desc">{d.tileStatementSub}</p>
                  </button>

                  <button type="button" className="pt-tile" onClick={() => goScreen('documents')}>
                    <div className="pt-tile__top">
                      <span className="pt-tile__icon">
                        <TileIcon kind="documents" />
                      </span>
                      <span className="pt-tile__count">
                        <bdi dir="ltr">{me.documentsCount}</bdi>
                      </span>
                    </div>
                    <h2 className="pt-tile__title">{d.tileDocuments}</h2>
                    <p className="pt-tile__desc">{d.tileDocumentsSub}</p>
                  </button>
                </div>
              </>
            )}

            {screen === 'invoices' && (
              <section>
                <div className="pt-filters">
                  {(['all', 'open', 'overdue', 'paid'] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      className={`pt-nav__btn${invFilter === f ? ' pt-nav__btn--active' : ''}`}
                      onClick={() => {
                        setInvFilter(f);
                        void loadInvoices(f);
                      }}
                    >
                      {f === 'all' ? d.filterAll : f === 'open' ? d.filterOpen : f === 'overdue' ? d.filterOverdue : d.filterPaid}
                    </button>
                  ))}
                </div>
                {screenLoading && <div className="pt-card">{d.loading}</div>}
                {screenError && (
                  <div className="pt-alert pt-alert--danger" role="alert">
                    {screenError}
                  </div>
                )}
                {!screenLoading && !screenError && invoices.length === 0 && <div className="pt-card">{d.noInvoices}</div>}
                {!screenLoading && !screenError && invoices.length > 0 && (
                  <div className="pt-list">
                    {invoices.map((inv) => {
                      const badge = invoiceBadge(inv, d);
                      return (
                        <button key={inv.id} type="button" className="pt-row-card" onClick={() => void openInvoice(inv.id)}>
                          <div className="pt-row-card__top">
                            <span className="pt-row-card__num">
                              <bdi dir="ltr">{inv.displayNumber ?? DASH}</bdi>
                            </span>
                            <span className={`pt-badge pt-badge--${badge.tone}`}>
                              <StatusIcon tone={badge.tone} />
                              {badge.label}
                            </span>
                          </div>
                          <div className="pt-row-card__meta">
                            <span>
                              {d.issueDateLabel}
                              {SPACE}
                              <bdi dir="ltr">{formatIsoDate(inv.invoiceDate)}</bdi>
                              {inv.dueDate ? `${MID_DOT}${d.dueDateLabel}${SPACE}` : ''}
                              {inv.dueDate ? <bdi dir="ltr">{formatIsoDate(inv.dueDate)}</bdi> : null}
                            </span>
                            <span className="pt-row-card__amount">
                              <bdi dir="ltr">{formatAmount(inv.ttcCentimes, lang)}</bdi>
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {screen === 'invoice' && (
              <section>
                <div className="pt-filters">
                  <button type="button" className="pt-btn pt-btn--sm" onClick={() => goScreen('invoices')}>
                    {d.backToInvoices}
                  </button>
                </div>
                {screenLoading && <div className="pt-card">{d.loading}</div>}
                {screenError && (
                  <div className="pt-alert pt-alert--danger" role="alert">
                    {screenError}
                  </div>
                )}
                {selectedInvoice && (
                  <div className="pt-card">
                    <div className="pt-row-card__top">
                      <h2 className="pt-heading">
                        <bdi dir="ltr">{selectedInvoice.displayNumber ?? DASH}</bdi>
                      </h2>
                      {(() => {
                        const badge = invoiceBadge(selectedInvoice, d);
                        return (
                          <span className={`pt-badge pt-badge--${badge.tone}`}>
                            <StatusIcon tone={badge.tone} />
                            {badge.label}
                          </span>
                        );
                      })()}
                    </div>

                    <div className="pt-summary-grid">
                      <div className="pt-summary-item">
                        <div className="pt-summary-item__label">{d.issueDateLabel}</div>
                        <div className="pt-summary-item__val">
                          <bdi dir="ltr">{formatIsoDate(selectedInvoice.invoiceDate)}</bdi>
                        </div>
                      </div>
                      <div className="pt-summary-item">
                        <div className="pt-summary-item__label">{d.dueDateLabel}</div>
                        <div className="pt-summary-item__val">
                          <bdi dir="ltr">{formatIsoDate(selectedInvoice.dueDate)}</bdi>
                        </div>
                      </div>
                      <div className="pt-summary-item">
                        <div className="pt-summary-item__label">{d.totalTtcLabel}</div>
                        <div className="pt-summary-item__val">
                          <bdi dir="ltr">{formatAmount(selectedInvoice.ttcCentimes, lang)}</bdi>
                        </div>
                      </div>
                      <div className="pt-summary-item">
                        <div className="pt-summary-item__label">{d.openAmountLabel}</div>
                        <div className="pt-summary-item__val">
                          <bdi dir="ltr">{formatAmount(selectedInvoice.openCentimes, lang)}</bdi>
                        </div>
                      </div>
                    </div>

                    {selectedInvoice.kind !== 'opening' && (
                      <a
                        className="pt-btn pt-btn--primary pt-btn--full"
                        href={portalApi.invoicePdfUrl(selectedInvoice.id)}
                        download
                      >
                        {d.downloadPdf}
                      </a>
                    )}

                    {selectedInvoice.paymentTermsText && (
                      <p className="pt-notice">
                        {d.paymentTermsLabel}
                        {COLON}
                        {selectedInvoice.paymentTermsText}
                      </p>
                    )}

                    {selectedInvoice.corrects?.displayNumber && (
                      <p className="pt-notice">
                        {d.correctsLabel}
                        {COLON}
                        <bdi dir="ltr">{selectedInvoice.corrects.displayNumber}</bdi>
                      </p>
                    )}

                    {selectedInvoice.lines.length > 0 && (
                      <>
                        <h3 className="pt-subheading">{d.linesHeading}</h3>
                        <div className="pt-table-wrap">
                          <table className="pt-table">
                            <thead>
                              <tr>
                                <th>{d.colDescription}</th>
                                <th className="pt-num">{d.colQty}</th>
                                <th className="pt-num">{d.colUnitPrice}</th>
                                <th className="pt-num">{d.colTotal}</th>
                              </tr>
                            </thead>
                            <tbody>
                              {selectedInvoice.lines.map((line) => (
                                <tr key={line.position}>
                                  <td>{line.description}</td>
                                  <td className="pt-num">
                                    <bdi dir="ltr">{line.qty}</bdi>
                                  </td>
                                  <td className="pt-num">
                                    <bdi dir="ltr">{formatAmount(line.unitPriceCentimes, lang)}</bdi>
                                  </td>
                                  <td className="pt-num">
                                    <bdi dir="ltr">{formatAmount(line.htCentimes, lang)}</bdi>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </>
                    )}

                    {selectedInvoice.payments.length > 0 && (
                      <>
                        <h3 className="pt-subheading">{d.paymentsHeading}</h3>
                        <div className="pt-table-wrap">
                          <table className="pt-table">
                            <tbody>
                              {selectedInvoice.payments.map((p, idx) => (
                                <tr key={`${p.paidOn}-${idx}`}>
                                  <td>
                                    <bdi dir="ltr">{formatIsoDate(p.paidOn)}</bdi>
                                  </td>
                                  <td>{methodLabel(p.method, d)}</td>
                                  <td className="pt-num">
                                    <bdi dir="ltr">{formatAmount(p.amountCentimes, lang)}</bdi>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </section>
            )}

            {screen === 'statement' && (
              <section className="pt-card">
                <h2 className="pt-heading">{d.tileStatement}</h2>
                <form
                  className="pt-period-bar"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void loadStatement(stmtFrom, stmtTo);
                  }}
                >
                  <div className="pt-field">
                    <label className="pt-label" htmlFor="stmt-from">
                      {d.statementFrom}
                    </label>
                    <input
                      id="stmt-from"
                      className="pt-input"
                      type="date"
                      dir="ltr"
                      value={stmtFrom}
                      onChange={(e) => setStmtFrom(e.target.value)}
                    />
                  </div>
                  <div className="pt-field">
                    <label className="pt-label" htmlFor="stmt-to">
                      {d.statementTo}
                    </label>
                    <input
                      id="stmt-to"
                      className="pt-input"
                      type="date"
                      dir="ltr"
                      value={stmtTo}
                      onChange={(e) => setStmtTo(e.target.value)}
                    />
                  </div>
                  <button type="submit" className="pt-btn pt-btn--primary" disabled={screenLoading}>
                    {d.statementRefresh}
                  </button>
                </form>

                {screenLoading && <p>{d.loading}</p>}
                {screenError && (
                  <div className="pt-alert pt-alert--danger" role="alert">
                    {screenError}
                  </div>
                )}
                {statement && !screenLoading && (
                  <>
                    <div className="pt-summary-grid">
                      <div className="pt-summary-item">
                        <div className="pt-summary-item__label">{d.statementOpening}</div>
                        <div className="pt-summary-item__val">
                          <bdi dir="ltr">{formatAmount(statement.openingCentimes, lang)}</bdi>
                        </div>
                      </div>
                      <div className="pt-summary-item">
                        <div className="pt-summary-item__label">{d.statementClosing}</div>
                        <div className="pt-summary-item__val">
                          <bdi dir="ltr">{formatAmount(statement.closingCentimes, lang)}</bdi>
                        </div>
                      </div>
                    </div>

                    {statement.lines.length === 0 ? (
                      <p>{d.statementEmpty}</p>
                    ) : (
                      <div className="pt-table-wrap">
                        <table className="pt-table">
                          <thead>
                            <tr>
                              <th>{d.colDate}</th>
                              <th>{d.colDocument}</th>
                              <th className="pt-num">{d.colDebit}</th>
                              <th className="pt-num">{d.colCredit}</th>
                              <th className="pt-num">{d.colBalance}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {statement.lines.map((line, i) => (
                              <tr key={`${line.date}-${line.documentId ?? i}-${i}`}>
                                <td>
                                  <bdi dir="ltr">{formatIsoDate(line.date)}</bdi>
                                </td>
                                <td>
                                  {stmtKindLabel(line.kind, d)}
                                  {line.number ? SPACE : ''}
                                  {line.number ? <bdi dir="ltr">{line.number}</bdi> : null}
                                </td>
                                <td className="pt-num">
                                  {line.debitCentimes > 0 ? <bdi dir="ltr">{formatAmount(line.debitCentimes, lang)}</bdi> : DASH}
                                </td>
                                <td className="pt-num">
                                  {line.creditCentimes > 0 ? <bdi dir="ltr">{formatAmount(line.creditCentimes, lang)}</bdi> : DASH}
                                </td>
                                <td className="pt-num">
                                  <bdi dir="ltr">{formatAmount(line.balanceCentimes, lang)}</bdi>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </>
                )}
              </section>
            )}

            {screen === 'documents' && (
              <section>
                <h2 className="pt-heading">{d.documentsTitle}</h2>
                {screenLoading && <div className="pt-card">{d.loading}</div>}
                {screenError && (
                  <div className="pt-alert pt-alert--danger" role="alert">
                    {screenError}
                  </div>
                )}
                {!screenLoading && !screenError && documents.length === 0 && <div className="pt-card">{d.documentsEmpty}</div>}
                {!screenLoading && !screenError && documents.length > 0 && (
                  <div className="pt-list">
                    {documents.map((doc) => (
                      <div key={doc.id} className="pt-doc-row">
                        <div>
                          <div className="pt-row-card__num">{doc.name}</div>
                          <div className="pt-customer-sub">
                            {d.sharedOn}
                            {SPACE}
                            <bdi dir="ltr">{formatIsoDate(doc.sharedAt)}</bdi>
                            {MID_DOT}
                            <bdi dir="ltr">{formatBytes(doc.bytes)}</bdi>
                          </div>
                        </div>
                        <a className="pt-btn pt-btn--primary pt-btn--sm" href={portalApi.documentDownloadUrl(doc.id)} download>
                          {d.downloadDocument}
                        </a>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}
          </>
        )}
      </main>

      <footer className="pt-footer">{d.readOnlyFooter}</footer>
    </div>
  );
}
