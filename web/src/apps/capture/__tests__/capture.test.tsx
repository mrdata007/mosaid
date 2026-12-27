// Unit + component tests for Mosaid Capture Slice 1B.
import { mePermissions, moneyDirectorAccess } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
  MAX_CAPTURE_BYTES,
  captureErrorKey,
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
  prepareCaptureFile,
} from '../logic';

const BASE_CODES = ['inbox.submit', 'inbox.view', 'inbox.process', 'expenses.view', 'expenses.draft', 'stock.view_movements', 'users.manage', 'company.edit'];

function renderApp(path: string, opts: { capture?: CaptureOptions; permissions?: string[]; failApproveCode?: string; finance?: boolean } = {}) {
  const cap = captureServer({ on: true, ...opts.capture, failApproveCode: opts.failApproveCode });
  // finance: the server grants Mosaid Finance (the demo company has it off)
  const demo = demoFixtures().filter((f) => f.op !== mePermissions && !(opts.finance && f.op === moneyDirectorAccess));
  if (opts.finance) demo.push(fixture(moneyDirectorAccess, { enabled: true, owner: false, weekly: true, receivables: false, exposure: false, cash: true }));
  const transport = fixtureTransport(
    [fixture(mePermissions, opts.permissions ?? BASE_CODES), ...cap.entries, ...demo],
    {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
      'POST /v1/files': captureFileUploadRoute(fileUploadRoute),
    },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  const user = userEvent.setup();
  const queryClient = createQueryClient();
  const rendered = render(
    <SessionGate transport={transport} queryClient={queryClient}>
      <RouterProvider router={router} />
    </SessionGate>,
  );
  return {
    ...rendered,
    user,
    router,
    cap,
    queryClient,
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

  it('maps not_ready, invalid_amount, invalid_input, and forbidden_role to explicit error keys', () => {
    expect(captureErrorKey({ code: 'not_ready' })).toBe('errors.notReady');
    expect(captureErrorKey({ code: 'invalid_amount' })).toBe('errors.invalidAmount');
    expect(captureErrorKey({ code: 'invalid_input' })).toBe('errors.invalidInput');
    expect(captureErrorKey({ code: 'forbidden_role' })).toBe('errors.forbiddenRole');
  });

  it('shrinks an oversized JPEG (> 5 MB) cleanly via canvas before upload', async () => {
    const oversizedBytes = new Uint8Array(MAX_CAPTURE_BYTES + 1024);
    const bigFile = new File([oversizedBytes], 'facture-large.png', { type: 'image/png', lastModified: 12345 });
    const shrunkBlob = new Blob([new Uint8Array(128 * 1024)], { type: 'image/jpeg' });

    const drawImage = vi.fn();
    const toBlob = vi.fn((cb: (b: Blob | null) => void) => cb(shrunkBlob));
    const origCreateElement = document.createElement.bind(document);
    const createElementSpy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      if (tag === 'canvas') {
        return {
          width: 0,
          height: 0,
          getContext: () => ({ drawImage }),
          toBlob,
        } as unknown as HTMLCanvasElement;
      }
      return origCreateElement(tag);
    });

    const createObjectURL = vi.fn(() => 'blob:mock-large');
    const revokeObjectURL = vi.fn();
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;

    class MockImage {
      naturalWidth = 4000;
      naturalHeight = 3000;
      width = 4000;
      height = 3000;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_val: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal('Image', MockImage);

    try {
      const prepared = await prepareCaptureFile(bigFile);
      expect(prepared.name).toBe('facture-large.jpg');
      expect(prepared.type).toBe('image/jpeg');
      expect(prepared.size).toBeLessThanOrEqual(MAX_CAPTURE_BYTES);
      expect(prepared.lastModified).toBe(12345);
      expect(drawImage).toHaveBeenCalledTimes(1);
      const [, , , w, h] = drawImage.mock.calls[0] as [unknown, number, number, number, number];
      expect(w).toBe(2400);
      expect(h).toBe(1800);
      expect(toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/jpeg', 0.85);
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-large');
    } finally {
      createElementSpy.mockRestore();
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
      vi.unstubAllGlobals();
    }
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

  it('shows Mosaid IA accuracy counter only when Capture is ON and caller has inbox.view, with 30 j / Tout switch', async () => {
    const { user, calls } = renderApp('/a/parametres/general?section=ia', {
      capture: { on: true, isOwner: true },
    });
    expect(await screen.findByText('Suivi de précision Mosaid IA')).toBeInTheDocument();
    expect((await screen.findByTestId('capture-acc-invoices-pct')).textContent).toBe('60\u00a0%');
    expect(screen.getByTestId('capture-acc-invoices-unchanged')).toHaveTextContent('3');
    expect(screen.getByTestId('capture-acc-invoices-edited')).toHaveTextContent('1');
    expect(screen.getByTestId('capture-acc-invoices-rejected')).toHaveTextContent('1');
    expect(screen.getByTestId('capture-acc-invoices-pending')).toHaveTextContent('2');
    expect(screen.getByTestId('capture-acc-total-pct').textContent).toBe('67\u00a0%');
    expect(calls('capture.accuracy')[0]?.input).toEqual({ days: 30 });

    await user.click(screen.getByRole('button', { name: 'Tout' }));
    await waitFor(() => expect(screen.getByTestId('capture-acc-invoices-unchanged')).toHaveTextContent('10'));
    expect(screen.getByTestId('capture-acc-invoices-pct').textContent).toBe('77\u00a0%');
    expect(calls('capture.accuracy')[calls('capture.accuracy').length - 1]?.input).toEqual({});
  });

  it('shows — when totalDecided is 0, and hides accuracy card without inbox.view', async () => {
    const zeroBucket = {
      approvedUnchanged: 0,
      approvedEdited: 0,
      rejected: 0,
      pendingDraft: 0,
      totalDecided: 0,
      unchangedPct: null,
    };
    const { unmount } = renderApp('/a/parametres/general?section=ia', {
      capture: {
        on: true,
        isOwner: true,
        accuracy: (days) => ({
          windowDays: days,
          supplierInvoices: zeroBucket,
          byMode: { invoice: zeroBucket, receipt: zeroBucket, handwritten: zeroBucket, stock_photo: zeroBucket },
          total: zeroBucket,
        }),
      },
    });
    expect(await screen.findByTestId('capture-acc-invoices-pct')).toHaveTextContent('—');
    expect(screen.getByTestId('capture-acc-total-pct')).toHaveTextContent('—');
    unmount();

    const { calls } = renderApp('/a/parametres/general?section=ia', {
      capture: { on: true, isOwner: false },
      permissions: ['inbox.submit', 'company.edit', 'users.manage'],
    });
    expect(await screen.findByText('Mosaid Capture')).toBeInTheDocument();
    expect(screen.queryByTestId('capture-accuracy-card')).not.toBeInTheDocument();
    expect(calls('capture.accuracy')).toHaveLength(0);
  });

  it('renders accuracy counter in Arabic RTL with Western digits and Mosaid IA', async () => {
    await setLanguage('ar');
    renderApp('/a/parametres/general?section=ia', {
      capture: { on: true, isOwner: true },
    });
    expect(await screen.findByText('متابعة دقة Mosaid IA')).toBeInTheDocument();
    expect((await screen.findByTestId('capture-acc-invoices-pct')).textContent).toBe('\u206660\u00a0%\u2069');
    expect(screen.getByText('فواتير المورّدين')).toBeInTheDocument();
    expect(screen.getByText('إجمالي الالتقاط')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /30\sيومًا/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'الكل' })).toHaveAttribute('aria-pressed', 'false');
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
  it('renders unsent receipt fields read-only, preserves editable expense edits on error, and sends strict snake_case fields', async () => {
    const { user, calls } = renderApp(`/a/capture/a-valider?tab=to_validate&item=${CAP_IDS.receiptFuel}`, {
      failApproveCode: 'network',
    });
    const summary = await screen.findByTestId('receipt-detected-summary');
    expect(within(summary).getByTestId('receipt-detected-merchant')).toHaveTextContent('Station Afriquia — Autoroute Casablanca');
    expect(within(summary).queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Commerçant' })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'ICE (15 chiffres)' })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Montant HT (DH)' })).not.toBeInTheDocument();
    expect(screen.getAllByTestId('low-confidence-badge').length).toBeGreaterThanOrEqual(2);

    const ttcInput = screen.getByLabelText('Total TTC (DH)');
    await user.clear(ttcInput);
    await user.type(ttcInput, '680,00');
    await user.click(screen.getByRole('button', { name: /Approuver \(créer proposition de dépense\)/i }));

    await waitFor(() => expect(calls('capture.approve').length).toBe(1));
    expect(calls('capture.approve')[0]?.input).toMatchObject({
      id: CAP_IDS.receiptFuel,
      target: 'expense',
      fields: {
        total_centimes: 68000,
        vat_centimes: 5909,
        vat_rate_bp: 1000,
        expense_date: '2026-12-18',
      },
    });
    expect(await screen.findByTestId('capture-review-error')).toBeInTheDocument();
    expect(screen.getByLabelText('Total TTC (DH)')).toHaveValue('680,00');
  });

  it('shows calm reading-in-progress state with NO editable form or Approve/Reject buttons, then initializes fresh fields when reading arrives', async () => {
    const readingId = '00000000-0000-4000-8000-00000000c099';
    const { cap, queryClient } = renderApp(`/a/capture/a-valider?tab=to_validate&item=${readingId}`);
    cap.items.set(readingId, {
      id: readingId,
      mode: 'handwritten',
      review: 'reading',
      status: 'reading',
      checkReason: null,
      hrGate: 'clear',
      class: null,
      senderName: 'Karim Chauffeur',
      mine: false,
      receivedAtLocal: '2026-12-19T11:00',
      note: 'Note en cours',
      pages: 1,
      firstFileId: null,
      full: true,
      lowCount: null,
      target: null,
      linkedExpenseId: null,
      linkedType: null,
      linkedId: null,
      decidedAtLocal: null,
      files: [],
      reading: null,
      approved: null,
    });

    expect(await screen.findByTestId('capture-reading-state')).toHaveTextContent(/Lecture par Mosaid IA en cours/i);
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Approuver/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Rejeter' })).not.toBeInTheDocument();

    // Reading arrives -> review transitions from 'reading' to 'waiting' -> ReviewForm mounts fresh keyed by `${id}:${review}`.
    const row = cap.items.get(readingId)!;
    row.review = 'waiting';
    row.status = 'needs_check';
    row.reading = {
      mode: 'handwritten',
      title: 'Liste fraîche après lecture',
      date: '2026-12-19',
      noteText: 'Texte extrait',
      suggestedTarget: 'note',
      lines: [],
      confidence: {},
    };
    await queryClient.invalidateQueries();
    expect(await screen.findByLabelText('Titre')).toHaveValue('Liste fraîche après lecture');
    expect(screen.getByRole('button', { name: 'Approuver' })).toBeInTheDocument();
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

  it('1595: the notice leads to the expenses to confirm; once approved, the same receipt stays open and opens its expense', async () => {
    const permissions = [...BASE_CODES, 'cash.view', 'payments.view', 'supplier_payments.view'];
    const { user, router } = renderApp(`/a/capture/a-valider?tab=to_validate&item=${CAP_IDS.receiptFuel}`, { permissions, finance: true });
    expect(await screen.findByText(/elle ne compte pas encore\. Confirmez-la ensuite dans Mosaid Finance, page Dépenses/)).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Voir les dépenses à confirmer' })).toHaveAttribute('href', '/a/finance/depenses');
    await user.click(screen.getByRole('button', { name: /Approuver \(créer proposition de dépense\)/i }));
    const banner = await screen.findByTestId('capture-decided-banner');
    expect(banner).toHaveTextContent('Proposition de dépense créée');
    expect(within(banner).getByRole('link', { name: 'Ouvrir la dépense' })).toHaveAttribute('href', '/a/finance/depenses?id=00000000-0000-4000-8000-00000000e099');
    expect(router.state.location.search).toBe(`?tab=done&item=${CAP_IDS.receiptFuel}`);
  });

  it('1595: a person without Mosaid Finance gets the same words and no link', async () => {
    const { user } = renderApp(`/a/capture/a-valider?tab=to_validate&item=${CAP_IDS.receiptFuel}`);
    expect(await screen.findByText(/Confirmez-la ensuite dans Mosaid Finance/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Voir les dépenses à confirmer' })).toBeNull();
    await user.click(screen.getByRole('button', { name: /Approuver \(créer proposition de dépense\)/i }));
    expect(within(await screen.findByTestId('capture-decided-banner')).queryByRole('link')).toBeNull();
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

  it('loads real extracted invoice reading via inbox.get (never senderName/receivedAtLocal) and reuses inbox.create_draft', async () => {
    const { user, calls } = renderApp(`/a/capture/a-valider?tab=to_validate&item=${CAP_IDS.invoiceAtlas}`);
    expect(await screen.findByTestId('invoice-supplier-name')).toHaveTextContent('ATLAS MATÉRIAUX SARL');
    expect(screen.getByTestId('invoice-date')).toHaveTextContent('17/12/2026');
    expect(screen.getByTestId('invoice-ht')).toHaveTextContent('12 000,00 DH');
    expect(screen.getByTestId('invoice-vat')).toHaveTextContent('2 400,00 DH');
    expect(screen.getByTestId('invoice-ttc')).toHaveTextContent('14 400,00 DH');
    expect(screen.getByTestId('invoice-warning-banner')).toHaveTextContent(/Fournisseur non encore reconnu/i);
    expect(screen.getByTestId('invoice-open-inbox-link')).toHaveAttribute(
      'href',
      `/a/inbox/boite?item=${CAP_IDS.invoiceAtlas}`,
    );
    expect(screen.getByTestId('invoice-reading-summary')).not.toHaveTextContent('Karim Chauffeur');
    expect(calls('inbox.get').length).toBeGreaterThanOrEqual(1);
    expect(calls('inbox.get')[0]?.input).toEqual({ id: CAP_IDS.invoiceAtlas });

    const draftBtn = screen.getByRole('button', { name: /Créer brouillon facture fournisseur/i });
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
    const { unmount } = renderApp('/a/capture/capturer');
    expect(await screen.findByText('ما نوع الوثيقة التي ترسلونها؟')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /فاتورة \/ وصل تسليم/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /وصل \/ تذكرة/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /ملاحظة بخط اليد/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /صورة مخزون/i })).toBeInTheDocument();
    unmount();

    renderApp(`/a/capture/a-valider?tab=to_validate&item=${CAP_IDS.stockShelf}`);
    const range = await screen.findByTestId('stock-range-0');
    expect(range).toHaveTextContent('حوالي 24 صناديق (بين 22 و 26)');
  });

  it('links, displays one-time code, copies, and self-revokes WhatsApp phone in WhatsAppLinkCard (FR & AR)', async () => {
    const { user, calls } = renderApp('/a/capture/capturer', {
      capture: {
        initialWaLinks: [
          {
            userId: '00000000-0000-4000-8000-00000000a001',
            phoneE164: '+212600112233',
            status: 'verified',
            active: true,
            verifyExpiresAt: null,
            verifiedAt: '2026-12-18T10:00:00.000Z',
            createdAt: '2026-12-18T09:50:00.000Z',
          },
        ],
      },
    });
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);

    const card = await screen.findByTestId('whatsapp-link-card');
    expect(await within(card).findByText('+212600112233')).toBeInTheDocument();
    expect(within(card).getByText('Vérifié')).toBeInTheDocument();

    // Invalid phone number rejected client-side
    const input = within(card).getByLabelText(/Numéro WhatsApp/i);
    await user.type(input, '0612345678');
    await user.click(within(card).getByRole('button', { name: /Générer un code de liaison/i }));
    expect(await within(card).findByTestId('whatsapp-link-error')).toBeInTheDocument();
    expect(calls('whatsapp.link_set')).toHaveLength(0);

    // Valid E.164 phone creates pending code once and copies it
    await user.clear(input);
    await user.type(input, '+212612345678');
    await user.click(within(card).getByRole('button', { name: /Générer un code de liaison/i }));
    const codeEl = await within(card).findByTestId('whatsapp-verify-code');
    expect(codeEl.textContent).toMatch(/^MOSAID-[0-9A-F]{8}$/);
    expect(calls('whatsapp.link_set')).toHaveLength(1);
    expect(calls('whatsapp.link_set')[0]?.input).toEqual({ phoneE164: '+212612345678' });

    await user.click(within(card).getByRole('button', { name: /Copier le code/i }));
    expect(writeText).toHaveBeenCalledWith(codeEl.textContent);
    expect(await within(card).findByRole('button', { name: /Code copié/i })).toBeInTheDocument();

    // Self-revoke requires confirmation step
    const verifiedRow = await within(card).findByTestId('whatsapp-link-+212600112233');
    await user.click(within(verifiedRow).getByRole('button', { name: 'Supprimer' }));
    await user.click(within(verifiedRow).getByRole('button', { name: 'Confirmer la suppression' }));
    await waitFor(() => expect(calls('whatsapp.link_revoke')).toHaveLength(1));
    expect(calls('whatsapp.link_revoke')[0]?.input).toEqual({ phoneE164: '+212600112233' });
    await waitFor(() => expect(within(card).queryByText('+212600112233')).not.toBeInTheDocument());

    // Arabic copy sanity (no Said, Western digits, LRI/PDI isolation, Mosaid number shown)
    await setLanguage('ar');
    expect(await within(card).findByText('الإرسال عبر واتساب')).toBeInTheDocument();
    expect(within(card).getByTestId('whatsapp-mosaid-number')).toHaveTextContent('+212600000000');
    expect(within(card).getByText('حذف')).toBeInTheDocument();
    expect(card.textContent).not.toContain('الرقم المهني لشركتكم');
    expect(card.textContent).toContain('\u2066+212600000000\u2069');
  });

  it('hides WhatsAppLinkCard when whatsapp.status().enabled is false or displayNumber is null', async () => {
    const { unmount } = renderApp('/a/capture/capturer', {
      capture: { waEnabled: false },
    });
    expect(await screen.findByText('Capturez vos documents en quelques secondes')).toBeInTheDocument();
    expect(screen.queryByTestId('whatsapp-link-card')).not.toBeInTheDocument();
    unmount();

    renderApp('/a/capture/capturer', {
      capture: { waEnabled: true, waDisplayNumber: null },
    });
    expect(await screen.findByText('Capturez vos documents en quelques secondes')).toBeInTheDocument();
    expect(screen.queryByTestId('whatsapp-link-card')).not.toBeInTheDocument();
  });

  it('shows Mosaid WhatsApp number with LRI/PDI isolation in code instructions (FR & AR)', async () => {
    const { user, calls } = renderApp('/a/capture/capturer', {
      capture: { waEnabled: true, waDisplayNumber: '+212 6 11 22 33 44' },
    });
    const card = await screen.findByTestId('whatsapp-link-card');
    expect(within(card).getByTestId('whatsapp-mosaid-number')).toHaveTextContent('+212 6 11 22 33 44');
    expect(card.textContent).not.toContain('numéro professionnel de votre société');

    const input = within(card).getByLabelText(/Numéro WhatsApp/i);
    await user.type(input, '+212612345678');
    await user.click(within(card).getByRole('button', { name: /Générer un code de liaison/i }));
    const box = await within(card).findByTestId('whatsapp-verify-code-box');
    expect(box.textContent).toContain('\u2066+212612345678\u2069');
    expect(box.textContent).toContain('\u2066+212 6 11 22 33 44\u2069');
    expect(calls('whatsapp.status').length).toBeGreaterThanOrEqual(1);

    await setLanguage('ar');
    expect(box.textContent).toContain('\u2066+212612345678\u2069');
    expect(box.textContent).toContain('\u2066+212 6 11 22 33 44\u2069');
    expect(box.textContent).not.toContain('الرقم المهني لشركتكم');
  });

  it('auto-refreshes whatsapp.my_links every 5s while a link is pending and reflects verified status', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { cap, calls } = renderApp('/a/capture/capturer', {
        capture: {
          initialWaLinks: [
            {
              userId: '00000000-0000-4000-8000-00000000a001',
              phoneE164: '+212633445566',
              status: 'pending',
              active: false,
              verifyExpiresAt: '2026-12-19T14:15:00.000Z',
              verifiedAt: null,
              createdAt: '2026-12-19T14:00:00.000Z',
            },
          ],
        },
      });
      const card = await screen.findByTestId('whatsapp-link-card');
      expect(await within(card).findByText('En attente')).toBeInTheDocument();
      const initialCalls = calls('whatsapp.my_links').length;

      // Simulate server verifying the link via webhook
      cap.waLinks.set('+212633445566', {
        userId: '00000000-0000-4000-8000-00000000a001',
        phoneE164: '+212633445566',
        status: 'verified',
        active: true,
        verifyExpiresAt: null,
        verifiedAt: '2026-12-19T14:01:00.000Z',
        createdAt: '2026-12-19T14:00:00.000Z',
      });

      await vi.advanceTimersByTimeAsync(5200);
      await waitFor(() => expect(calls('whatsapp.my_links').length).toBeGreaterThan(initialCalls));
      expect(await within(card).findByText('Vérifié')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('auto-clears issued code box and stops 5s polling immediately once the issued phone is verified', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { user, cap, calls } = renderApp('/a/capture/capturer');
      const card = await screen.findByTestId('whatsapp-link-card');
      const input = within(card).getByLabelText(/Numéro WhatsApp/i);
      await user.type(input, '+212644556677');
      await user.click(within(card).getByRole('button', { name: /Générer un code de liaison/i }));
      expect(await within(card).findByTestId('whatsapp-verify-code-box')).toBeInTheDocument();

      // Simulate webhook verifying the newly issued phone
      cap.waLinks.set('+212644556677', {
        userId: '00000000-0000-4000-8000-00000000a001',
        phoneE164: '+212644556677',
        status: 'verified',
        active: true,
        verifyExpiresAt: null,
        verifiedAt: '2026-12-19T14:02:00.000Z',
        createdAt: '2026-12-19T14:00:00.000Z',
      });

      await vi.advanceTimersByTimeAsync(5200);
      await waitFor(() => expect(within(card).queryByTestId('whatsapp-verify-code-box')).not.toBeInTheDocument());
      expect(await within(card).findByText('Vérifié')).toBeInTheDocument();

      const countAfterVerified = calls('whatsapp.my_links').length;
      await vi.advanceTimersByTimeAsync(15_500);
      expect(calls('whatsapp.my_links').length).toBe(countAfterVerified);
    } finally {
      vi.useRealTimers();
    }
  });

  it('requires fresh dataUpdatedAt before clearing issued code box on verified status', async () => {
    let myLinksCallCount = 0;
    const phone = '+212655667788';
    const verifiedRow = {
      userId: '00000000-0000-4000-8000-00000000a001',
      phoneE164: phone,
      status: 'verified' as const,
      active: true,
      verifyExpiresAt: null,
      verifiedAt: '2026-12-19T10:00:00.000Z',
      createdAt: '2026-12-19T09:58:00.000Z',
    };
    const baseEntries = [
      fixture(mePermissions, BASE_CODES),
      ...captureServer({ on: true, initialWaLinks: [verifiedRow] }).entries,
      ...demoFixtures().filter((f) => f.op !== mePermissions),
    ];
    let releaseRefetch!: () => void;
    const refetchGate = new Promise<void>((resolve) => {
      releaseRefetch = resolve;
    });
    const transport = fixtureTransport(baseEntries, {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
      'POST /v1/files': captureFileUploadRoute(fileUploadRoute),
    });
    const origPost = transport.post.bind(transport);
    transport.post = async (path, body, headers, signal) => {
      if (path.endsWith('/whatsapp.my_links')) {
        myLinksCallCount += 1;
        if (myLinksCallCount === 2) {
          // Hold the refetch open so linksQuery.dataUpdatedAt stays EQUAL to issuedAtDataUpdatedAt.
          await refetchGate;
        }
        return origPost(path, body, headers, signal);
      }
      if (path.endsWith('/whatsapp.link_set')) {
        return {
          status: 200,
          body: {
            data: {
              phoneE164: phone,
              status: 'pending',
              verifyCode: 'MOSAID-A1B2C3D4',
              verifyExpiresAt: '2026-12-19T15:00:00.000Z',
            },
          },
        };
      }
      return origPost(path, body, headers, signal);
    };

    const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/capture/capturer'] });
    const user = userEvent.setup();
    const queryClient = createQueryClient();
    render(
      <SessionGate transport={transport} queryClient={queryClient}>
        <RouterProvider router={router} />
      </SessionGate>,
    );

    const card = await screen.findByTestId('whatsapp-link-card');
    await within(card).findByTestId(`whatsapp-link-${phone}`);
    expect(myLinksCallCount).toBe(1);

    const input = within(card).getByLabelText(/Numéro WhatsApp/i);
    await user.type(input, phone);
    await user.click(within(card).getByRole('button', { name: /Générer un code de liaison/i }));

    // While refetch is still in flight (stale dataUpdatedAt === issuedAtDataUpdatedAt),
    // the cached `verified` row MUST NOT prematurely dismiss the newly issued code box.
    expect(await within(card).findByTestId('whatsapp-verify-code-box')).toBeInTheDocument();
    expect(within(card).getByTestId('whatsapp-verify-code')).toHaveTextContent('MOSAID-A1B2C3D4');

    // Once the fresh refetch lands with a newer dataUpdatedAt, `verified` dismisses the code box.
    releaseRefetch();
    await waitFor(() => expect(within(card).queryByTestId('whatsapp-verify-code-box')).not.toBeInTheDocument());
    expect(myLinksCallCount).toBeGreaterThanOrEqual(2);
  });
});
