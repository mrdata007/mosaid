// W5-5 web tests:
//   - PublicUploadPage (/d/<token>): FR + AR RTL toggle, 4 type tiles, camera + file inputs, optional
//     name/phone, zero CNDP/certification claims in FR & AR, submit -> big "Reçu" / "تم الاستلام" confirmation.
//   - QR encoder (qrSvgPath): deterministic valid SVG path for upload URLs.
//   - W5-5 logic helpers: external panel filter, canAcceptExternal, canConfirmNotHr, canReleaseFromRh, linksAllowed.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { i18n, setLanguage } from '../../../i18n';
import arInbox from '../../../i18n/ar/inbox.json';
import frInbox from '../../../i18n/fr/inbox.json';
import { canAcceptExternal, canConfirmNotHr, canReleaseFromRh, linksAllowed, listInput, parsePanel } from '../logic';
import { PHONE_AR, compose } from '../../../views/form/__tests__/ime';
import { PublicUploadPage } from '../PublicUploadPage';
import { encodeQr, qrSvgPath } from '../qr';

afterEach(async () => {
  vi.restoreAllMocks();
  await setLanguage('fr', document, '');
});

describe('W5-5 compliance and pure logic', () => {
  it('contains zero CNDP or certification claims in FR and AR inbox i18n strings', () => {
    const allText = `${JSON.stringify(frInbox)}\n${JSON.stringify(arInbox)}`;
    expect(allText).not.toMatch(/\bCNDP\b/i);
    expect(allText).not.toMatch(/\bcertifi[eé]/i);
    expect(allText).not.toMatch(/اللجنة الوطنية لمراقبة حماية المعطيات/);
  });

  it('supports external panel filter, external triage, RH gate actions, and links management rights', () => {
    expect(parsePanel('external')).toBe('external');
    expect(listInput('external', false)).toEqual({ mine: false, offset: 0, limit: 80, status: null, class: null, external: true });

    const process = new Set(['inbox.process', 'inbox.view']);
    const rhProcess = new Set(['inbox.process', 'inbox.view', 'employees.edit']);
    const manager = new Set(['inbox.view', 'inbox.manage']);

    expect(linksAllowed(process)).toBe(false);
    expect(linksAllowed(manager)).toBe(true);

    expect(canAcceptExternal({ full: true, external: true, acceptedAtLocal: null, status: 'received', hrGate: 'clear' }, process)).toBe(true);
    expect(canAcceptExternal({ full: true, external: true, acceptedAtLocal: null, status: 'not_read', hrGate: 'hr' }, process)).toBe(false);
    expect(canAcceptExternal({ full: true, external: true, acceptedAtLocal: '2026-12-02T10:00', status: 'received', hrGate: 'clear' }, process)).toBe(false);

    expect(canConfirmNotHr({ full: true, hrGate: 'unknown', status: 'needs_check' }, process)).toBe(true);
    expect(canConfirmNotHr({ full: true, hrGate: 'hr', status: 'not_read' }, process)).toBe(false);

    expect(canReleaseFromRh({ full: true, hrGate: 'hr', status: 'not_read' }, process)).toBe(false);
    expect(canReleaseFromRh({ full: true, hrGate: 'hr', status: 'not_read' }, rhProcess)).toBe(true);
  });

  it('encodes public upload URLs into a valid square QR matrix and SVG path', () => {
    const url = 'https://app.mosaid.ma/d/YWJjZGVm.1234567890abcdef1234567890abcdef';
    const mat = encodeQr(url);
    expect(mat.size).toBeGreaterThanOrEqual(21);
    expect(mat.modules.length).toBe(mat.size);
    const svg = qrSvgPath(url);
    expect(svg.viewBox).toBe(mat.size + 8);
    expect(svg.d.startsWith('M')).toBe(true);
  });
});

describe('PublicUploadPage (/d/<token>)', () => {
  it('loads display name + label only, toggles FR/AR RTL, submits a file, and displays "Reçu"', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      if (!init?.method || init.method === 'GET') {
        return new Response(JSON.stringify({ companyName: 'Atelier Atlas SARL', label: 'Fournisseurs', maxFileBytes: 5 * 1024 * 1024 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true, received: true }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    });

    const user = userEvent.setup();
    render(
      <I18nextProvider i18n={i18n}>
        <PublicUploadPage token="dGVzdA.sig" />
      </I18nextProvider>,
    );

    expect(await screen.findByRole('heading', { name: 'Atelier Atlas SARL' })).toBeInTheDocument();
    expect(screen.getByText('Fournisseurs')).toBeInTheDocument();
    // 4 type tiles present
    expect(screen.getByRole('button', { name: 'Facture' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Bon de livraison' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Document RH' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Autre' })).toBeInTheDocument();

    // Switch to Arabic RTL and back
    await user.click(screen.getByRole('button', { name: 'العربية' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'فاتورة' })).toBeInTheDocument();
    });
    expect(document.querySelector('.o-pub-upload')).toHaveAttribute('dir', 'rtl');

    await user.click(screen.getByRole('button', { name: 'Français' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Facture' })).toBeInTheDocument();
    });

    // Pick a PDF file, fill optional name/phone, select Document RH tile, and submit
    const fileInput = screen.getByLabelText('Choisir un fichier');
    const pdf = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])], 'facture.pdf', { type: 'application/pdf' });
    await user.upload(fileInput, pdf);
    await user.click(screen.getByRole('button', { name: 'Bon de livraison' }));
    await user.type(screen.getByLabelText('Votre nom (facultatif)'), 'Karim');
    await user.click(screen.getByRole('button', { name: 'Envoyer le document' }));

    expect(await screen.findByRole('heading', { name: 'Reçu' })).toBeInTheDocument();
    const postCall = fetchMock.mock.calls.find((c) => c[1]?.method === 'POST');
    expect(postCall).toBeTruthy();
    const headers = postCall![1]!.headers as Record<string, string>;
    expect(headers['x-inbox-type']).toBe('bon_livraison');
    expect(headers['x-inbox-sender-name']).toBe('Karim');
  });

  async function submitWithPhone(answer: { status: number; body: object }) {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      if (!init?.method || init.method === 'GET') {
        return new Response(JSON.stringify({ companyName: 'Atelier Atlas SARL', label: 'Fournisseurs', maxFileBytes: 5 * 1024 * 1024 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json' } });
    });
    const user = userEvent.setup();
    render(
      <I18nextProvider i18n={i18n}>
        <PublicUploadPage token="dGVzdA.sig" />
      </I18nextProvider>,
    );
    await screen.findByRole('heading', { name: 'Atelier Atlas SARL' });
    await user.upload(screen.getByLabelText('Choisir un fichier'), new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])], 'facture.pdf', { type: 'application/pdf' }));
    const phone = screen.getByLabelText('Téléphone (facultatif)');
    // an Arabic keyboard composes the ten digits once, then commits (#374): the field keeps them as typed, never twice
    compose(phone, [PHONE_AR.slice(0, 3), PHONE_AR]);
    expect(phone).toHaveValue(PHONE_AR);
    await user.click(screen.getByRole('button', { name: 'Envoyer le document' }));
    return fetchMock;
  }

  it('#374: the sender phone is never rewritten while an IME composes; it is sent exactly as it stands in the field (ten characters)', async () => {
    const fetchMock = await submitWithPhone({ status: 201, body: { ok: true, received: true } });
    expect(await screen.findByRole('heading', { name: 'Reçu' })).toBeInTheDocument();
    const postCall = fetchMock.mock.calls.find((c) => c[1]?.method === 'POST');
    const headers = postCall![1]!.headers as Record<string, string>;
    expect(decodeURIComponent(headers['x-inbox-sender-phone']!)).toBe(PHONE_AR);
  });

  it('#374: a phone the server refuses (invalid_phone) says so, in the form, and nothing is shown as received', async () => {
    await submitWithPhone({ status: 400, body: { code: 'invalid_phone' } });
    expect(await screen.findByRole('alert')).toHaveTextContent('Numéro de téléphone non valide');
    expect(screen.queryByRole('heading', { name: 'Reçu' })).not.toBeInTheDocument();
  });
});
