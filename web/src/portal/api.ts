// W5-7 Customer portal HTTP client. Talks ONLY to /v1/portal/* with its own CSRF header and portal cookie.
// Zero internal routes or op clients.
export class PortalApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

export interface PortalPublicInfo {
  status: 'ok' | 'unavailable';
  companyName: string | null;
  hasLogo: boolean;
}

export interface PortalMe {
  companyName: string;
  portalCode: string;
  hasLogo: boolean;
  customerName: string;
  contactName: string;
  contactEmail: string;
  language: 'fr' | 'ar';
  totalOpenCentimes: number;
  overdueCentimes: number;
  creditCentimes: number;
  openInvoicesCount: number;
  overdueInvoicesCount: number;
  invoicesCount: number;
  documentsCount: number;
}

export interface PortalInvoiceRow {
  id: string;
  kind: 'invoice' | 'opening' | 'credit_note';
  displayNumber: string | null;
  invoiceDate: string;
  dueDate: string | null;
  htCentimes: number;
  vatCentimes: number;
  ttcCentimes: number;
  openCentimes: number;
  paidCentimes: number;
  pendingCentimes: number;
  creditedCentimes: number;
  paymentState: 'paid' | 'not_paid' | 'partial' | 'in_payment' | 'overdue' | 'credited' | 'credit_note';
  overdueDays: number | null;
}

export interface PortalInvoiceDetail extends PortalInvoiceRow {
  creditCentimes: number;
  paymentTermsText: string | null;
  corrects: { displayNumber: string | null; invoiceDate: string | null } | null;
  vatBreakdown: { vatRateBp: number; htCentimes: number; vatCentimes: number }[];
  lines: {
    position: number;
    description: string;
    qty: string;
    unitPriceCentimes: number;
    listPriceCentimes: number | null;
    discountBp: number | null;
    vatRateBp: number;
    htCentimes: number;
    vatCentimes: number;
    ttcCentimes: number;
    vatOutOfScope: boolean;
    vatExemptionArticle: string | null;
    vatExemptionNote: string | null;
  }[];
  payments: {
    paidOn: string;
    method: string;
    status: string;
    amountCentimes: number;
  }[];
}

export interface PortalStatement {
  customerName: string;
  from: string;
  to: string;
  openingCentimes: number;
  closingCentimes: number;
  lines: {
    date: string;
    kind: string;
    documentId: string | null;
    number: string | null;
    method: string | null;
    instrumentNumber: string | null;
    paymentStatus: string | null;
    dueDate: string | null;
    debitCentimes: number;
    creditCentimes: number;
    balanceCentimes: number;
  }[];
}

export interface PortalDocument {
  id: string;
  name: string;
  mime: string;
  bytes: number;
  sharedAt: string;
}

async function portalFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'X-Mosaid-Portal': '1',
    ...(init.body ? { 'Content-Type': 'application/json' } : {}),
  };
  const res = await fetch(path, {
    ...init,
    credentials: 'same-origin',
    headers,
  });
  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  if (!res.ok) {
    throw new PortalApiError(res.status, typeof body.code === 'string' ? body.code : 'error');
  }
  return body as T;
}

export const portalApi = {
  async publicInfo(portalCode: string): Promise<PortalPublicInfo> {
    const r = await portalFetch<{ data: PortalPublicInfo }>(`/v1/portal/public/${encodeURIComponent(portalCode)}`);
    return r.data;
  },
  async requestCode(portalCode: string, email: string): Promise<void> {
    await portalFetch('/v1/portal/auth/request-code', {
      method: 'POST',
      body: JSON.stringify({ portalCode, email }),
    });
  },
  async verifyCode(portalCode: string, email: string, code: string): Promise<{ language: 'fr' | 'ar' }> {
    return portalFetch<{ language: 'fr' | 'ar' }>('/v1/portal/auth/verify-code', {
      method: 'POST',
      body: JSON.stringify({ portalCode, email, code }),
    });
  },
  async redeemLink(portalCode: string, token: string): Promise<{ language: 'fr' | 'ar' }> {
    return portalFetch<{ language: 'fr' | 'ar' }>('/v1/portal/auth/redeem-link', {
      method: 'POST',
      body: JSON.stringify({ portalCode, token }),
    });
  },
  async logout(): Promise<void> {
    await portalFetch('/v1/portal/auth/logout', { method: 'POST', body: '{}' });
  },
  async me(): Promise<PortalMe> {
    const r = await portalFetch<{ data: PortalMe }>('/v1/portal/me');
    return r.data;
  },
  async invoices(status?: 'open' | 'overdue' | 'paid'): Promise<{ total: number; items: PortalInvoiceRow[] }> {
    const qs = status ? `?status=${encodeURIComponent(status)}` : '';
    const r = await portalFetch<{ data: { total: number; items: PortalInvoiceRow[] } }>(`/v1/portal/invoices${qs}`);
    return r.data;
  },
  async invoice(id: string): Promise<PortalInvoiceDetail> {
    const r = await portalFetch<{ data: PortalInvoiceDetail }>(`/v1/portal/invoices/${encodeURIComponent(id)}`);
    return r.data;
  },
  async statement(from?: string, to?: string): Promise<PortalStatement> {
    const params = new URLSearchParams();
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    const qs = params.toString() ? `?${params.toString()}` : '';
    const r = await portalFetch<{ data: PortalStatement }>(`/v1/portal/statement${qs}`);
    return r.data;
  },
  async documents(): Promise<{ items: PortalDocument[] }> {
    const r = await portalFetch<{ data: { items: PortalDocument[] } }>('/v1/portal/documents');
    return r.data;
  },
  invoicePdfUrl(id: string): string {
    return `/v1/portal/invoices/${encodeURIComponent(id)}/pdf`;
  },
  documentDownloadUrl(id: string): string {
    return `/v1/portal/documents/${encodeURIComponent(id)}/download`;
  },
  logoUrl(): string {
    return '/v1/portal/logo';
  },
};
