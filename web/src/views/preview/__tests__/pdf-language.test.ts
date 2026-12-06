// #444: the PDF request carries the language of the screen, so the server prints the quote in it (Arabic right to left).
import { afterEach, describe, expect, it } from 'vitest';
import { fixtureTransport } from '../../../api/transport';
import { i18n, setLanguage } from '../../../i18n';
import { documentPdfUrl } from '../pdf';

const ID = '00000000-0000-4000-8000-000000000970';
const FILE = '00000000-0000-4000-8000-00000000f9a0';
const key = `POST /v1/documents/quote/${ID}/pdf`;

afterEach(async () => {
  await setLanguage('fr', document, '');
});

describe('documentPdfUrl language', () => {
  it('French screen: lang fr', async () => {
    await setLanguage('fr', document, '');
    const transport = fixtureTransport([], { [key]: { status: 200, body: { fileId: FILE, bytes: 900 } } });
    expect(await documentPdfUrl(transport, 'quote', ID)).toBe(`/v1/files/${FILE}`);
    expect(transport.calls.map((c) => c.input)).toEqual([{ lang: 'fr' }]);
  });

  it('Arabic screen: lang ar', async () => {
    await setLanguage('ar', document, '');
    expect(i18n.language).toBe('ar');
    const transport = fixtureTransport([], { [key]: { status: 200, body: { fileId: FILE, bytes: 900 } } });
    await documentPdfUrl(transport, 'quote', ID);
    expect(transport.calls.map((c) => c.input)).toEqual([{ lang: 'ar' }]);
  });
});
