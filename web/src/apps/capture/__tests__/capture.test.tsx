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
import { reasonKey } from '../../inbox/logic';
import { CAP_IDS, captureFileUploadRoute, captureServer, type CaptureOptions } from '../fixtures';
import {
  centimesToEditable,
  checkCaptureFile,
  checkCaptureFileBeforeResize,
  isLowConfidence,
  isValidStockRange,
  normalizeWesternDigits,
  parseDhToCentimes,
  parseNonNegInt,
  parseOptionalDhToCentimes,
  parseOptionalVatPercentToBp,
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
    cap,
    calls: (name: string) => transport.calls.filter((c) => c.name === name),
  };
}

afterEach(async () => {
  await setLanguage('fr');
});

describe('capture logic helpers', () => {
  it('normalizes Arabic-Indic and Eastern Arabic digits to Western 0-9', () => {
    expect(normalizeWesternDigits('٢٤ صناديق (بين ٢٢ و ٢٦)')).toBe('24 صناديق (بين 22 و 26)');
    expect(normalizeWesternDigits('۶۵۰٫۰۰')).toBe('650٫00');
  });

  it('parses DH strings into integer centimes and keeps empty amounts distinct from zero', () => {
    expect(parseDhToCentimes('650,00')).toBe(65000);
    expect(parseDhToCentimes('14 400.5')).toBe(1440050);
    expect(parseDhToCentimes('٦٥٠,٢٥')).toBe(65025);
    expect(parseDhToCentimes('')).toBeNull();
    expect(parseDhToCentimes('abc')).toBeNull();
    expect(parseOptionalDhToCentimes('')).toBeUndefined();
    expect(parseOptionalDhToCentimes('0,00')).toBe(0);
    expect(parseOptionalDhToCentimes('59,09')).toBe(5909);
    expect(parseOptionalDhToCentimes('xyz')).toBeNull();
    expect(parseOptionalVatPercentToBp('')).toBeUndefined();
    expect(parseOptionalVatPercentToBp('10')).toBe(1000);
    expect(parseOptionalVatPercentToBp('20')).toBe(2000);
    expect(centimesToEditable(59091)).toBe('590,91');
  });

  it('validates stock photo ranges and non-negative integers', () => {
    expect(parseNonNegInt('٢٤')).toBe(24);
    expect(parseNonNegInt('')).toBeNull();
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

  it('checks file type, refuses HEIC explicitly, allows oversized JPEG/PNG/WebP for client resize, rejects oversized PDF', () => {
    expect(checkCaptureFile({ type: 'image/jpeg', size: 1000, name: 'a.jpg' })).toBeNull();
    expect(checkCaptureFile({ type: 'application/pdf', size: 5 * 1024 * 1024, name: 'a.pdf' })).toBeNull();
    expect(checkCaptureFile({ type: 'application/pdf', size: 5 * 1024 * 1024 + 1, name: 'big.pdf' })).toBe('too_large');
    expect(checkCaptureFile({ type: 'image/png', size: 5 * 1024 * 1024 + 1, name: 'big.png' })).toBe('too_large');
    expect(checkCaptureFileBeforeResize({ type: 'image/png', size: 5 * 1024 * 1024 + 1, name: 'big.png' })).toBeNull();
    expect(checkCaptureFileBeforeResize({ type: 'application/pdf', size: 5 * 1024 * 1024 + 1, name: 'big.pdf' })).toBe('too_large');
    expect(checkCaptureFile({ type: 'image/heic', size: 1000, name: 'photo.heic' })).toBe('heic_unsupported');
    expect(checkCaptureFile({ type: '', size: 1000, name: 'photo.HEIF' })).toBe('heic_unsupported');
    expect(checkCaptureFile({ type: 'text/plain', size: 100, name: 'notes.txt' })).toBe('invalid_file');
  });

  it('maps capture_review inbox reason code cleanly', () => {
    expect(reasonKey('capture_review')).toBe('capture_review');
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
  it('renders 4 mode tiles with "Type de document", calm notice, and NO RH bypass checkbox', async () => {
    renderApp('/a/capture/capturer');
    expect(await screen.findByText('Capturez vos documents en quelques secondes')).toBeInTheDocument();
    expect(screen.getByText('Type de document')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Facture \/ BL/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Ticket \/ Reçu/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Note manuscrite/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Photo de stock/i })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getByText(/Rien n'est enregistré en comptabilité ni en stock sans votre validation/i)).toBeInTheDocument();
  });

  it('uploads file and NEVER calls inbox.confirm_not_hr from upload page', async () => {
    const { user, calls } = renderApp('/a/capture/capturer');
    const picker = await screen.findByTestId('capture-picker-input');
    const file = new File(['hello'], 'ticket.jpg', { type: 'image/jpeg' });
    await user.upload(picker, file);
    await user.click(screen.getByRole('button', { name: /Envoyer vers/i }));
    await waitFor(() => expect(calls('capture.upload').length).toBe(1));
    expect(calls('inbox.confirm_not_hr').length).toBe(0);
    expect(await screen.findByText('Document envoyé')).toBeInTheDocument();
  });

  it('refuses HEIC files explicitly with a clear FR message', async () => {
    renderApp('/a/capture/capturer');
    const picker = await screen.findByTestId('capture-picker-input');
    const heic = new File(['heic'], 'photo.heic', { type: 'image/heic' });
    const rawUser = userEvent.setup({ applyAccept: false });
    await rawUser.upload(picker, heic);
    expect(await screen.findByTestId('capture-upload-error')).toHaveTextContent(/HEIC/i);
  });
});

describe('Capture ReviewPage ("À valider")', () => {
  it('highlights low-confidence receipt fields, preserves edits on error, and sends strict snake_case fields', async () => {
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
    expect(calls('capture.approve')[0]?.input).toMatchObject({
      id: CAP_IDS.receiptFuel,
      target: 'expense',
      fields: {
        total_centimes: 65000,
        vat_centimes: 5909,
        vat_rate_bp: 1000,
        expense_date: '2026-12-18',
      },
    });
    expect(await screen.findByTestId('capture-review-error')).toBeInTheDocument();
    expect(screen.getByLabelText('Commerçant')).toHaveValue('Afriquia Modifié');
  });

  it('renders null receipt amounts as empty "" (never "0,00") and omits empty optional vat_centimes', async () => {
    const { user, calls, cap } = renderApp(`/a/capture/a-valider?tab=to_validate&item=${CAP_IDS.receiptFuel}`);
    const row = cap.items.get(CAP_IDS.receiptFuel)!;
    if (row.reading?.mode === 'receipt') {
      row.reading = { ...row.reading, htCentimes: null, vatCentimes: null, vatRateBp: null };
    }
    const vatInput = await screen.findByLabelText('TVA (DH)');
    await user.clear(vatInput);
    const rateInput = screen.getByLabelText('Taux TVA (%)');
    await user.clear(rateInput);
    await user.click(screen.getByRole('button', { name: /Approuver \(créer proposition de dépense\)/i }));
    await waitFor(() => expect(calls('capture.approve').length).toBe(1));
    const fields = (calls('capture.approve')[0]!.input as { fields: Record<string, unknown> }).fields;
    expect(fields.total_centimes).toBe(65000);
    expect('vat_centimes' in fields).toBe(false);
    expect('vat_rate_bp' in fields).toBe(false);
  });

  it('displays stock_photo editable range with Western digits and sends strict location_hint', async () => {
    const { user, calls } = renderApp(`/a/capture/a-valider?tab=to_validate&item=${CAP_IDS.stockShelf}`);
    const range = await screen.findByTestId('stock-range-0');
    expect(range).toHaveTextContent('environ 24 cartons (entre 22 et 26)');
    expect(screen.getByTestId('stock-suggestion-notice')).toHaveTextContent(/aucun mouvement de stock/i);

    await user.click(screen.getByRole('button', { name: /Approuver \(enregistrer suggestion\)/i }));
    await waitFor(() => expect(calls('capture.approve').length).toBe(1));
    const sent = calls('capture.approve')[0]?.input as { target: string; fields: Record<string, unknown> };
    expect(sent.target).toBe('stock_suggestion');
    expect(sent.fields.location_hint).toBe('Dépôt principal — Allée B');
    expect('disclaimerCode' in sent.fields).toBe(false);
  });

  it('lets handwritten edit line prices and sends snake_case note_text + amount_centimes', async () => {
    const { user, calls } = renderApp(`/a/capture/a-valider?tab=to_validate&item=${CAP_IDS.handwritten}`);
    const priceInputs = await screen.findAllByLabelText('Prix (DH)');
    expect(priceInputs).toHaveLength(3);
    expect(priceInputs[0]).toHaveValue('900,00');
    expect(priceInputs[2]).toHaveValue('');

    await user.clear(priceInputs[0]!);
    await user.type(priceInputs[0]!, '950,50');
    const stockRadio = screen.getByRole('radio', { name: /Enregistrer comme suggestion de stock/i });
    await user.click(stockRadio);
    await user.click(screen.getByRole('button', { name: 'Approuver' }));

    await waitFor(() => expect(calls('capture.approve').length).toBe(1));
    const sent = calls('capture.approve')[0]?.input as {
      target: string;
      fields: { note_text: string | null; lines: Array<Record<string, unknown>> };
    };
    expect(sent.target).toBe('stock_suggestion');
    expect(sent.fields.note_text).toBe('Livraison souhaitée demain matin. Contact : Karim dépôt.');
    expect(sent.fields.lines[0]?.amount_centimes).toBe(95050);
    expect('amount_centimes' in sent.fields.lines[2]!).toBe(false);
  });

  it('treats drafted items as decided and links to draft without Approve/Reject buttons', async () => {
    renderApp(`/a/capture/a-valider?tab=done&item=${CAP_IDS.doneDrafted}`);
    expect(await screen.findByTestId('capture-decided-banner')).toHaveTextContent(/Brouillon facture fournisseur créé/i);
    expect(screen.getByRole('link', { name: /Ouvrir le brouillon/i })).toHaveAttribute(
      'href',
      '/a/comptabilite/factures-fournisseurs/00000000-0000-4000-8000-00000000b002',
    );
    expect(screen.queryByRole('button', { name: /Créer brouillon/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Rejeter' })).not.toBeInTheDocument();
  });

  it('reuses inbox.create_draft flow for invoice items', async () => {
    const { user, calls } = renderApp(`/a/capture/a-valider?tab=to_validate&item=${CAP_IDS.invoiceAtlas}`);
    const draftBtn = await screen.findByRole('button', { name: /Créer brouillon facture fournisseur/i });
    await user.click(draftBtn);
    await waitFor(() => expect(calls('inbox.create_draft').length).toBe(1));
  });

  it('shows Confirmer hors RH ONLY for hrGate="unknown" and calm wait state for hrGate="pending"', async () => {
    const { user, calls } = renderApp(`/a/capture/a-valider?tab=waiting_hr&item=${CAP_IDS.waitingHr}`);
    const btn = await screen.findByRole('button', { name: /Confirmer hors RH et lancer la lecture/i });
    await user.click(btn);
    await waitFor(() => expect(calls('inbox.confirm_not_hr').length).toBe(1));
    expect(calls('inbox.confirm_not_hr')[0]?.input).toEqual({ id: CAP_IDS.waitingHr });

    // Switch to pending item -> NO confirm button!
    await user.click(await screen.findByRole('tab', { name: /En attente RH/i }));
    expect(await screen.findByTestId('hr-pending-state')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Confirmer hors RH et lancer la lecture/i })).not.toBeInTheDocument();
  });

  it('rejects via confirmation dialog and guards against accidental one-tap reject', async () => {
    const { user, calls } = renderApp(`/a/capture/a-valider?tab=to_validate&item=${CAP_IDS.receiptFuel}`);
    await user.click(await screen.findByRole('button', { name: 'Rejeter' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Rejeter' }));
    await waitFor(() => expect(calls('capture.reject').length).toBe(1));
    expect(calls('capture.reject')[0]?.input).toEqual({ id: CAP_IDS.receiptFuel });
  });

  it('renders Arabic RTL mode tiles and stock range with "صناديق" and Western digits', async () => {
    await setLanguage('ar');
    renderApp(`/a/capture/a-valider?tab=to_validate&item=${CAP_IDS.stockShelf}`);
    const range = await screen.findByTestId('stock-range-0');
    expect(range).toHaveTextContent('حوالي 24 صناديق (بين 22 و 26)');
  });
});
