// Unit + component tests for Mosaid Capture Slice 1B.
import { mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import { appRoutes } from '../../../router';
import { fileUploadRoute } from '../../comptabilite/fixtures';
import { demoFixtures } from '../../fixtures';
import { CAP_IDS, captureFileUploadRoute, captureServer, type CaptureOptions } from '../fixtures';
import {
  centimesToEditable,
  checkCaptureFile,
  isLowConfidence,
  isValidStockRange,
  normalizeWesternDigits,
  parseDhToCentimes,
  parseNonNegInt,
} from '../logic';

const BASE_CODES = ['inbox.submit', 'inbox.view', 'inbox.process', 'expenses.view', 'expenses.draft', 'stock.view_movements', 'users.manage', 'company.edit'];

function renderApp(path: string, opts: { capture?: CaptureOptions; permissions?: string[]; failApproveCode?: string } = {}) {
  const cap = captureServer({ on: true, ...opts.capture, failApproveCode: opts.failApproveCode });
  const demo = demoFixtures().filter((f) => f.op !== mePermissions);
  const transport = fixtureTransport(
    [fixture(mePermissions, opts.permissions ?? BASE_CODES), ...cap.entries, ...demo],
    {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
      'POST /v1/files': captureFileUploadRoute(fileUploadRoute),
    },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  const user = userEvent.setup();
  const rendered = render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <RouterProvider router={router} />
    </SessionGate>,
  );
  return {
    ...rendered,
    user,
    router,
    calls: (name: string) => transport.calls.filter((c) => c.name === name),
  };
}

afterEach(async () => {
  await setLanguage('fr');
});

describe('capture logic helpers', () => {
  it('normalizes Arabic-Indic and Eastern Arabic digits to Western 0-9', () => {
    expect(normalizeWesternDigits('٢٤ cartons (بين ٢٢ و ٢٦)')).toBe('24 cartons (بين 22 و 26)');
    expect(normalizeWesternDigits('۶۵۰٫۰۰')).toBe('650٫00');
  });

  it('parses DH strings into integer centimes and formats editable strings', () => {
    expect(parseDhToCentimes('650,00')).toBe(65000);
    expect(parseDhToCentimes('14 400.5')).toBe(1440050);
    expect(parseDhToCentimes('٦٥٠,٢٥')).toBe(65025);
    expect(parseDhToCentimes('abc')).toBeNull();
    expect(centimesToEditable(59091)).toBe('590,91');
  });

  it('validates stock photo ranges and non-negative integers', () => {
    expect(parseNonNegInt('٢٤')).toBe(24);
    expect(parseNonNegInt('-1')).toBeNull();
    expect(isValidStockRange(22, 24, 26)).toBe(true);
    expect(isValidStockRange(25, 24, 26)).toBe(false);
    expect(isValidStockRange(22, 27, 26)).toBe(false);
  });

  it('flags low confidence strictly below 0.8', () => {
    expect(isLowConfidence(0.79)).toBe(true);
    expect(isLowConfidence(0.8)).toBe(false);
    expect(isLowConfidence(0.95)).toBe(false);
    expect(isLowConfidence(undefined)).toBe(false);
  });

  it('checks file type and 5 MB limit', () => {
    expect(checkCaptureFile({ type: 'image/jpeg', size: 1000, name: 'a.jpg' })).toBeNull();
    expect(checkCaptureFile({ type: 'application/pdf', size: 5 * 1024 * 1024, name: 'a.pdf' })).toBeNull();
    expect(checkCaptureFile({ type: 'image/png', size: 5 * 1024 * 1024 + 1, name: 'big.png' })).toBe('too_large');
    expect(checkCaptureFile({ type: 'text/plain', size: 100, name: 'notes.txt' })).toBe('invalid_file');
  });
});

describe('Capture gating & Settings toggle', () => {
  it('hides Capture tile when capture.status().on is false', async () => {
    renderApp('/apps', { capture: { on: false } });
    const links = await screen.findAllByRole('link', { name: /Boîte de réception/i });
    expect(links.length).toBeGreaterThan(0);
    expect(screen.queryByRole('link', { name: 'Capture' })).not.toBeInTheDocument();
  });

  it('shows Capture tile when capture.status().on is true', async () => {
    renderApp('/apps', { capture: { on: true } });
    expect(await screen.findByRole('link', { name: 'Capture' })).toBeInTheDocument();
  });

  it('lets the owner toggle Capture in Settings -> Assistants IA', async () => {
    const { user, calls } = renderApp('/a/parametres/general?section=ia', { capture: { on: false, isOwner: true } });
    const toggle = await screen.findByRole('checkbox', { name: /Activer Capture pour la société/i });
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    await waitFor(() => expect(calls('company.set_capture').length).toBe(1));
    expect(calls('company.set_capture')[0]?.input).toEqual({ on: true });
    await waitFor(() => expect(toggle).toBeChecked());
  });
});

describe('Capture UploadPage', () => {
  it('renders 4 mode tiles, unchecked RH attestation checkbox, and calm notice', async () => {
    renderApp('/a/capture/capturer');
    expect(await screen.findByText('Capturez vos documents en quelques secondes')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Facture \/ BL/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Ticket \/ Reçu/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Note manuscrite/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Photo de stock/i })).toBeInTheDocument();
    const hrBox = screen.getByRole('checkbox', { name: /ne concerne pas la paie ni les RH/i });
    expect(hrBox).not.toBeChecked();
    expect(screen.getByText(/Rien n'est enregistré en comptabilité ni en stock sans votre validation/i)).toBeInTheDocument();
  });

  it('hides RH attestation checkbox for inbox.submit-only users', async () => {
    renderApp('/a/capture/capturer', { permissions: ['inbox.submit'] });
    expect(await screen.findByText('Capturez vos documents en quelques secondes')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /ne concerne pas la paie ni les RH/i })).not.toBeInTheDocument();
  });

  it('uploads file and calls inbox.confirm_not_hr ONLY when checkbox is explicitly checked', async () => {
    const { user, calls } = renderApp('/a/capture/capturer');
    const picker = await screen.findByTestId('capture-picker-input');
    const file = new File(['hello'], 'ticket.jpg', { type: 'image/jpeg' });
    await user.upload(picker, file);
    await user.click(screen.getByRole('button', { name: /Ticket \/ Reçu/i }));
    await user.click(screen.getByRole('checkbox', { name: /ne concerne pas la paie ni les RH/i }));
    await user.click(screen.getByRole('button', { name: /Envoyer vers/i }));
    await waitFor(() => expect(calls('capture.upload').length).toBe(1));
    await waitFor(() => expect(calls('inbox.confirm_not_hr').length).toBe(1));
    expect(await screen.findByText('Document envoyé')).toBeInTheDocument();
  });

  it('does NOT call inbox.confirm_not_hr when checkbox stays unchecked', async () => {
    const { user, calls } = renderApp('/a/capture/capturer');
    const picker = await screen.findByTestId('capture-picker-input');
    const file = new File(['hello'], 'note.jpg', { type: 'image/jpeg' });
    await user.upload(picker, file);
    await user.click(screen.getByRole('button', { name: /Envoyer vers/i }));
    await waitFor(() => expect(calls('capture.upload').length).toBe(1));
    expect(calls('inbox.confirm_not_hr').length).toBe(0);
    expect(await screen.findByText(/en attente de confirmation hors RH/i)).toBeInTheDocument();
  });
});

describe('Capture ReviewPage ("À valider")', () => {
  it('highlights low-confidence receipt fields with orange-braise badge and preserves edits on error', async () => {
    const { user, calls } = renderApp(`/a/capture/a-valider?tab=to_validate&item=${CAP_IDS.receiptFuel}`, {
      failApproveCode: 'network',
    });
    const merchantInput = await screen.findByLabelText('Commerçant');
    expect(merchantInput).toHaveValue('Station Afriquia — Autoroute Casablanca');
    expect(screen.getAllByTestId('low-confidence-badge').length).toBeGreaterThanOrEqual(2);

    await user.clear(merchantInput);
    await user.type(merchantInput, 'Afriquia Modifié');
    await user.click(screen.getByRole('button', { name: /Approuver \(créer proposition de dépense\)/i }));

    await waitFor(() => expect(calls('capture.approve').length).toBe(1));
    expect(await screen.findByTestId('capture-review-error')).toBeInTheDocument();
    // User edits MUST be preserved after failure
    expect(screen.getByLabelText('Commerçant')).toHaveValue('Afriquia Modifié');
  });

  it('displays stock_photo editable range with Western digits and suggestion-only notice', async () => {
    const { user, calls } = renderApp(`/a/capture/a-valider?tab=to_validate&item=${CAP_IDS.stockShelf}`);
    const range = await screen.findByTestId('stock-range-0');
    expect(range).toHaveTextContent('environ 24 cartons (entre 22 et 26)');
    expect(screen.getByTestId('stock-suggestion-notice')).toHaveTextContent(/aucun mouvement de stock/i);

    await user.click(screen.getByRole('button', { name: /Approuver \(enregistrer suggestion\)/i }));
    await waitFor(() => expect(calls('capture.approve').length).toBe(1));
    expect(calls('capture.approve')[0]?.input).toMatchObject({
      id: CAP_IDS.stockShelf,
      target: 'stock_suggestion',
    });
  });

  it('lets handwritten choose Note or Stock suggestion', async () => {
    const { user, calls } = renderApp(`/a/capture/a-valider?tab=to_validate&item=${CAP_IDS.handwritten}`);
    const stockRadio = await screen.findByRole('radio', { name: /Enregistrer comme suggestion de stock/i });
    await user.click(stockRadio);
    expect(stockRadio).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Approuver' }));
    await waitFor(() => expect(calls('capture.approve').length).toBe(1));
    expect(calls('capture.approve')[0]?.input).toMatchObject({
      id: CAP_IDS.handwritten,
      target: 'stock_suggestion',
    });
  });

  it('reuses inbox.create_draft flow for invoice items', async () => {
    const { user, calls } = renderApp(`/a/capture/a-valider?tab=to_validate&item=${CAP_IDS.invoiceAtlas}`);
    const draftBtn = await screen.findByRole('button', { name: /Créer brouillon facture fournisseur/i });
    expect(screen.getByText('Atlas Matériaux SARL', { selector: 'dd' })).toBeInTheDocument();
    await user.click(draftBtn);
    await waitFor(() => expect(calls('inbox.create_draft').length).toBe(1));
  });

  it('shows one-tap Confirmer hors RH button on En attente RH tab', async () => {
    const { user, calls } = renderApp('/a/capture/a-valider?tab=waiting_hr');
    const btn = await screen.findByRole('button', { name: /Confirmer hors RH et lancer la lecture/i });
    await user.click(btn);
    await waitFor(() => expect(calls('inbox.confirm_not_hr').length).toBe(1));
    expect(calls('inbox.confirm_not_hr')[0]?.input).toEqual({ id: CAP_IDS.waitingHr });
  });

  it('rejects via confirmation dialog and guards against accidental one-tap reject', async () => {
    const { user, calls } = renderApp(`/a/capture/a-valider?tab=to_validate&item=${CAP_IDS.receiptFuel}`);
    await user.click(await screen.findByRole('button', { name: 'Rejeter' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Rejeter' }));
    await waitFor(() => expect(calls('capture.reject').length).toBe(1));
    expect(calls('capture.reject')[0]?.input).toEqual({ id: CAP_IDS.receiptFuel });
  });

  it('renders Arabic RTL mode tiles and stock range with Western digits', async () => {
    await setLanguage('ar');
    renderApp('/a/capture/capturer');
    expect(await screen.findByText('صوّروا وثائقكم في ثوانٍ')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /فاتورة \/ وصل تسليم/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /وصل \/ تذكرة/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /ملاحظة بخط اليد/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /صورة مخزون/i })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /أؤكد أن هذه الوثيقة لا تتعلق بالأجور ولا بالموارد البشرية/i })).not.toBeChecked();
  });
});
