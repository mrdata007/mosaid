// The server's PDF of a document (POST /v1/documents/:kind/:id/pdf, then GET /v1/files/:fileId). Made only
// when the person asks (a button): a quote PDF is a new file each time (contract files.ts), so nothing here
// runs on page load. The draft / cancelled marks and the number rules are the server's.
import { PdfDocumentAnswer } from '@erp/contract';
import { request } from '../../api/client';
import type { Transport } from '../../api/transport';
import { currentLanguage } from '../../i18n';
import type { PdfKind } from '../form/types';

/** Makes (or finds) the file; returns where the browser reads it. */
export async function documentPdfUrl(transport: Transport, kind: PdfKind, id: string): Promise<string> {
  const answer = await request(() => transport.post(`/v1/documents/${kind}/${id}/pdf`, { lang: currentLanguage() }), PdfDocumentAnswer, false);
  return `/v1/files/${answer.fileId}`;
}

/**
 * An empty tab opened synchronously (inside the click) for a document that arrives later. Not opened with
 * "noopener" because that returns no handle to give it its address; the opener link is cut by hand instead.
 */
export function openBlankTab(): Window | null {
  const tab = window.open('', '_blank');
  if (tab) tab.opener = null;
  return tab;
}

/**
 * Opens the PDF in a new tab. Call it straight from the click: the tab is opened before the network wait
 * (popup blockers eat a tab opened after one, W10c-7) and closed again if the request fails.
 */
export async function openPdf(transport: Transport, kind: PdfKind, id: string): Promise<void> {
  const tab = openBlankTab();
  try {
    const url = await documentPdfUrl(transport, kind, id);
    if (tab) tab.location.href = url;
    else window.open(url, '_blank', 'noopener');
  } catch (e) {
    tab?.close();
    throw e;
  }
}

/** Saves the PDF under a readable name ("Devis - DV-2026-0012.pdf"). A download is not a popup: no tab. */
export async function downloadPdf(transport: Transport, kind: PdfKind, id: string, fileName: string): Promise<void> {
  const url = await documentPdfUrl(transport, kind, id);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  document.body.append(a);
  a.click();
  a.remove();
}

/** "Devis - DV-2026-0012.pdf"; a draft has no number: "Devis - brouillon.pdf". Never a path character. */
export function pdfFileName(doc: string, number: string | null, draftWord: string): string {
  return `${doc} - ${number ?? draftWord}.pdf`.replace(/[\\/:*?"<>|]/g, '-');
}
