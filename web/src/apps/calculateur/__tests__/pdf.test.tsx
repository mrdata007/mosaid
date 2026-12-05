// The calculator's PDF buttons (phase 2b): the annex of the quote (sales.view, once the quote exists) and the internal sheet
// (calc.price only). A métreur sees neither. Each asks the server for the PDF in the screen's language and saves it.
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../../../i18n';
import arCalc from '../../../i18n/ar/calc.json';
import frCalc from '../../../i18n/fr/calc.json';

const post = vi.fn();
let perms = new Set<string>();
vi.mock('../../../auth/session', () => ({ useSession: () => ({ transport: { post } }) }));
vi.mock('../../../shell/context', () => ({ usePermissions: () => perms }));

import { CalcPdfActions } from '../pdf';

const ID = '00000000-0000-4000-8000-0000000000a1';
const saved: string[] = [];

beforeEach(async () => {
  i18n.addResourceBundle('fr', 'calc', frCalc, true, true);
  i18n.addResourceBundle('ar', 'calc', arCalc, true, true);
  await i18n.changeLanguage('fr');
  post.mockReset();
  saved.length = 0;
  URL.createObjectURL = vi.fn(() => 'blob:calc');
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    saved.push(this.download);
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('CalcPdfActions', () => {
  it('shows nothing to a métreur (no price for him), nothing for the annex before the quote exists', () => {
    perms = new Set(['calc.use']);
    const a = render(<CalcPdfActions estimateId={ID} hasQuote canPrice={false} />);
    expect(a.container.textContent).toBe('');
    cleanup();
    perms = new Set(['calc.use', 'sales.view']);
    const b = render(<CalcPdfActions estimateId={ID} hasQuote={false} canPrice={false} />);
    expect(b.container.textContent).toBe('');
  });

  it('owner with a quote: both buttons; the annex asks POST /v1/calc/:id/annex in the screen language, saves it, says it was filed', async () => {
    perms = new Set(['calc.use', 'calc.price', 'sales.view']);
    post.mockResolvedValue({ status: 200, body: { fileName: 'Annexe au devis DV-2026-0001.pdf', pdfBase64: 'JVBERi0xLjM=', bytes: 8, documentId: ID, filed: true } });
    render(<CalcPdfActions estimateId={ID} hasQuote canPrice />);
    expect(screen.getByRole('button', { name: 'Fiche interne (PDF)' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Annexe du devis (PDF)' }));
    await waitFor(() => expect(saved).toEqual(['Annexe au devis DV-2026-0001.pdf']));
    expect(post).toHaveBeenCalledWith(`/v1/calc/${ID}/annex`, {}); // no language: the quote's document language
    expect(await screen.findByText('Annexe jointe au devis (voir ses documents).')).toBeInTheDocument();
  });

  it('the internal sheet only for calc.price; Arabic screen asks lang ar; a refusal is said in words', async () => {
    await i18n.changeLanguage('ar');
    perms = new Set(['calc.use', 'calc.price']);
    post.mockResolvedValue({ status: 403, body: { code: 'forbidden_role' } });
    render(<CalcPdfActions estimateId={ID} hasQuote={false} canPrice />);
    expect(screen.queryByRole('button', { name: 'ملحق عرض السعر (PDF)' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'الورقة الداخلية (PDF)' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith(`/v1/calc/${ID}/sheet`, { lang: 'ar' }));
    expect(await screen.findByText('ليس لديك صلاحية طباعة هذه الوثيقة.')).toBeInTheDocument();
    expect(saved).toEqual([]);
  });
  it('two small links give the annex in FR or AR on demand (the language is sent; the main button sends none)', async () => {
    perms = new Set(['sales.view']);
    post.mockResolvedValue({ status: 200, body: { fileName: 'Annexe au devis.pdf', pdfBase64: 'JVBERi0xLjM=', bytes: 8, documentId: null, filed: false } });
    render(<CalcPdfActions estimateId={ID} hasQuote canPrice={false} />);
    await userEvent.click(screen.getByRole('button', { name: 'Annexe en arabe (PDF)' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith(`/v1/calc/${ID}/annex`, { lang: 'ar' }));
    await userEvent.click(screen.getByRole('button', { name: 'Annexe en français (PDF)' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith(`/v1/calc/${ID}/annex`, { lang: 'fr' }));
  });
});
