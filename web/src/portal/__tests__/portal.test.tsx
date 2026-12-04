// W5-7 Web tests: standalone PortalApp (FR LTR + AR RTL, POST "Continuer" link step, no pay button,
// no CNDP/certification claim, unavailable state) + bundle isolation gate check.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PortalApp } from '../PortalApp';
import { portalApi, PortalApiError } from '../api';

const GATE_SCRIPT = resolve(process.cwd(), 'tools/no-internal-in-portal.mjs');

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('W5-7 Standalone Customer Portal Web App', () => {
  it('renders sign-in screen in FR with neutral notice, zero CNDP/certification claims, zero pay button', async () => {
    vi.spyOn(portalApi, 'me').mockRejectedValue(new PortalApiError(401, 'no_session'));
    vi.spyOn(portalApi, 'publicInfo').mockResolvedValue({
      status: 'ok',
      companyName: 'Atelier Atlas (fictif)',
      hasLogo: false,
    });

    const { container } = render(<PortalApp initialPortalCode="abc12345" initialLinkToken={null} initialLang="fr" />);
    await waitFor(() => expect(screen.getByText('Accéder à votre espace client')).toBeTruthy());

    expect(screen.getByText('Atelier Atlas (fictif)')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Recevoir mon code par e-mail' })).toBeTruthy();
    const text = (container.textContent ?? '').toLowerCase();
    expect(text).not.toContain('cndp');
    expect(text).not.toContain('certif');
    expect(text).not.toContain('payer maintenant');
  });

  it('one-time link screen does NOT auto-redeem on mount; redeems only when user clicks "Continuer"', async () => {
    vi.spyOn(portalApi, 'me').mockRejectedValue(new PortalApiError(401, 'no_session'));
    vi.spyOn(portalApi, 'publicInfo').mockResolvedValue({
      status: 'ok',
      companyName: 'Atelier Atlas',
      hasLogo: false,
    });
    const redeemSpy = vi.spyOn(portalApi, 'redeemLink').mockResolvedValue({ language: 'fr' });

    render(<PortalApp initialPortalCode="abc12345" initialLinkToken="tok_1234567890abcdef1234567890abcdef" initialLang="fr" />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Continuer' })).toBeTruthy());
    expect(redeemSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Continuer' }));
    await waitFor(() => expect(redeemSpy).toHaveBeenCalledWith('abc12345', 'tok_1234567890abcdef1234567890abcdef'));
  });

  it('renders authenticated Home, Invoices + PDF download, Statement, Documents, and switches to Arabic RTL', async () => {
    vi.spyOn(portalApi, 'me').mockResolvedValue({
      companyName: 'Atelier Atlas',
      portalCode: 'abc12345',
      hasLogo: false,
      customerName: 'Client Fictif SARL',
      contactName: 'Karim',
      contactEmail: 'karim@client.ma',
      language: 'fr',
      totalOpenCentimes: 120000,
      overdueCentimes: 0,
      creditCentimes: 0,
      openInvoicesCount: 1,
      overdueInvoicesCount: 0,
      invoicesCount: 1,
      documentsCount: 1,
    });
    vi.spyOn(portalApi, 'invoices').mockResolvedValue({
      total: 1,
      items: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          kind: 'invoice',
          displayNumber: 'FA-2026-0001',
          invoiceDate: '2026-11-15',
          dueDate: '2026-12-15',
          htCentimes: 100000,
          vatCentimes: 20000,
          ttcCentimes: 120000,
          openCentimes: 120000,
          paidCentimes: 0,
          pendingCentimes: 0,
          creditedCentimes: 0,
          paymentState: 'not_paid',
          overdueDays: null,
        },
      ],
    });
    vi.spyOn(portalApi, 'invoice').mockResolvedValue({
      id: '11111111-1111-4111-8111-111111111111',
      kind: 'invoice',
      displayNumber: 'FA-2026-0001',
      invoiceDate: '2026-11-15',
      dueDate: '2026-12-15',
      htCentimes: 100000,
      vatCentimes: 20000,
      ttcCentimes: 120000,
      openCentimes: 120000,
      paidCentimes: 0,
      pendingCentimes: 0,
      creditedCentimes: 0,
      creditCentimes: 0,
      paymentState: 'not_paid',
      overdueDays: null,
      paymentTermsText: '30 jours',
      corrects: null,
      vatBreakdown: [{ vatRateBp: 2000, htCentimes: 100000, vatCentimes: 20000 }],
      lines: [
        {
          position: 1,
          description: 'Prestation conseil',
          qty: '1',
          unitPriceCentimes: 100000,
          listPriceCentimes: null,
          discountBp: null,
          vatRateBp: 2000,
          htCentimes: 100000,
          vatCentimes: 20000,
          ttcCentimes: 120000,
          vatOutOfScope: false,
          vatExemptionArticle: null,
          vatExemptionNote: null,
        },
      ],
      payments: [],
    });

    const { container } = render(<PortalApp initialPortalCode="abc12345" initialLinkToken={null} initialLang="fr" />);
    await waitFor(() => expect(screen.getByText('Reste à payer')).toBeTruthy());
    expect(container.textContent).toContain('1\u00a0200,00\u00a0DH');

    // Open invoices -> open invoice detail -> verify "Télécharger le PDF" and ZERO pay button
    fireEvent.click(screen.getAllByRole('button', { name: /Factures/i })[0]!);
    await waitFor(() => expect(screen.getByText('FA-2026-0001')).toBeTruthy());
    fireEvent.click(screen.getByText('FA-2026-0001'));
    await waitFor(() => expect(screen.getByRole('link', { name: 'Télécharger le PDF' })).toBeTruthy());
    expect((container.textContent ?? '').toLowerCase()).not.toContain('payer maintenant');

    // Switch to Arabic RTL
    fireEvent.click(screen.getByRole('button', { name: 'العربية' }));
    await waitFor(() => expect(document.documentElement.dir).toBe('rtl'));
    expect(document.documentElement.lang).toBe('ar');
    expect(screen.getByRole('link', { name: 'تحميل ملف PDF' })).toBeTruthy();
  });

  it('shows Indisponible when company is blocked/unavailable', async () => {
    vi.spyOn(portalApi, 'me').mockRejectedValue(new PortalApiError(503, 'portal_unavailable'));
    render(<PortalApp initialPortalCode="abc12345" initialLinkToken={null} initialLang="fr" />);
    await waitFor(() => expect(screen.getByText('Indisponible')).toBeTruthy());
  });

  it('bundle isolation check catches forbidden internal routes / payment strings in a probe directory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'portal-bundle-probe-'));
    try {
      writeFileSync(join(dir, 'clean.js'), 'export const url = "/v1/portal/invoices";');
      const ok = spawnSync(process.execPath, [GATE_SCRIPT, dir], { encoding: 'utf8' });
      expect(ok.status).toBe(0);

      writeFileSync(join(dir, 'leak.js'), 'export const bad = "/v1/op/invoices.get";');
      const bad = spawnSync(process.execPath, [GATE_SCRIPT, dir], { encoding: 'utf8' });
      expect(bad.status).toBe(1);
      expect(bad.stderr).toContain('/v1/op/');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
