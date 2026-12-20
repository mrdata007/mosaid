// "Télécharger XML (UBL 2.1)" on an issued (posted) invoice: GET /v1/invoices/:id/ubl (api/src/einvoice), saved under the
// invoice number. It is a plain XML export of the issued invoice, checked against the UBL 2.1 schemas; Mosaid claims
// nothing more about it. Same entitlement as opening the invoice (sales.view), no PIN. The route answers 422 { code }
// when the invoice cannot be written (EinvoiceError): the words below say what to fix and where, never the code.
import { invoicesMissingMentions, z } from '@erp/contract';
import { useTranslation } from 'react-i18next';
import { useOp } from '../../api/query';
import { ApiFailure } from '../../api/errors';
import { i18n } from '../../i18n';
import type { ApiClient } from '../../api/client';
import type { Transport } from '../../api/transport';
import type { FormAction } from '../../views/form/types';
import type { LabelKey } from '../registry';
import { groupMentions } from './mentions';

const k = (s: string) => `ventes:ubl.${s}` as LabelKey;

export const ublPath = (invoiceId: string) => `/v1/invoices/${encodeURIComponent(invoiceId)}/ubl`;

/** The file name: the invoice number (FA-2026-0001.xml); characters a file name cannot hold become "-". */
export function ublFileName(rec: { displayNumber: string | null; id: string }): string {
  const base = (rec.displayNumber ?? rec.id).replace(/[^\p{L}\p{N}._-]+/gu, '-');
  return `${base}.xml`;
}

/** Saves the XML text as a file (nothing is kept in the page: the object URL is released right after the click). */
export function saveXml(text: string, fileName: string, doc: Document = document): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/xml;charset=utf-8' }));
  try {
    const a = doc.createElement('a');
    a.href = url;
    a.download = fileName;
    a.rel = 'noopener';
    a.style.display = 'none';
    doc.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
}

const Answered = z.union([
  z.object({ xml: z.string(), vatRoundingWarning: z.boolean() }),
  z.object({ refused: z.string() }),
]);

export interface UblDownload {
  fileName: string;
  vatRoundingWarning: boolean;
}

/** The route's own refusal (422 { code }) as an ApiFailure whose `detail` is the EinvoiceError code; the screen words it. */
const REFUSAL_CODES = [
  'einvoice_not_posted',
  'einvoice_holdback_unsupported',
  'einvoice_deposit_unsupported',
  'einvoice_unsupported_kind',
  'einvoice_invalid_input',
] as const;

export async function downloadUbl(client: ApiClient, transport: Transport, rec: { id: string; displayNumber: string | null }): Promise<UblDownload> {
  const answer = await client.route(async () => {
    const res = await transport.get(ublPath(rec.id));
    if (res.status === 422) {
      const code = (res.body as { code?: unknown } | null)?.code;
      return { status: 200, body: { refused: typeof code === 'string' ? code : '' } };
    }
    if (res.status === 200 && typeof res.body === 'string') {
      return { status: 200, body: { xml: res.body, vatRoundingWarning: res.headers?.has('X-Vat-Rounding-Warning') === true } };
    }
    // a 200 without the XML text is not an answer we can save
    return res.status === 200 ? { status: 502, body: { code: 'bad_answer' } } : res;
  }, Answered);
  if ('refused' in answer) {
    // einvoice_invalid_input is the only one that stands for fields to fill in: it opens the dialog (errorDialogs)
    throw new ApiFailure(422, answer.refused === 'einvoice_invalid_input' ? 'invalid_input' : 'unknown_code', undefined, answer.refused);
  }
  const fileName = ublFileName(rec);
  saveXml(answer.xml, fileName);
  return { fileName, vatRoundingWarning: answer.vatRoundingWarning };
}

/** Words for a refusal that has no dialog; null = the generic error of the screen. */
export function ublErrorKey(error: unknown): LabelKey | null {
  if (!(error instanceof ApiFailure)) return null;
  if (error.status === 404 || error.code === 'not_found') return k('errors.notFound');
  if (error.detail === 'einvoice_not_posted') return k('errors.notPosted');
  if (error.detail === 'einvoice_holdback_unsupported') return k('errors.holdback');
  // 1570: a deposit invoice, an invoice that deducts a deposit, or a credit note on either (api/src/einvoice/source.ts)
  if (error.detail === 'einvoice_deposit_unsupported') return k('errors.deposit');
  if (error.detail === 'einvoice_unsupported_kind') return k('errors.kind');
  if (error.detail && (REFUSAL_CODES as readonly string[]).includes(error.detail)) return k('errors.other');
  return null;
}

/** Dialog detail: which legal fields are missing now, and whose (our company, the customer), as on "Confirmer". */
export function UblMissingDetail({ rec }: { rec: { id: string; customerName: string } }) {
  const { t, i18n } = useTranslation('ventes');
  const q = useOp(invoicesMissingMentions, { invoiceId: rec.id });
  const field = (name: string) => (i18n.exists(`ventes:mentions.fields.${name}`) ? t(`mentions.fields.${name}` as 'mentions.fields.ice') : name.replace(/_/g, ' '));
  if (q.isPending) return <p className="o-dialog__text">{t('mentions.loading')}</p>;
  if (q.isError || !q.data) return <p className="o-dialog__text">{t('ubl.noList')}</p>;
  const groups = groupMentions(q.data.missing);
  if (groups.length === 0) return <p className="o-dialog__text">{t('ubl.noneMissing')}</p>;
  return (
    <ul className="o-dialog__text" data-testid="ubl-missing">
      {groups.map((g) => (
        <li key={g.owner}>{t(`mentions.${g.owner}` as 'mentions.seller', { fields: g.fields.map(field).join(', '), name: rec.customerName })}</li>
      ))}
    </ul>
  );
}

/** The button of a posted invoice, from the form's own action helper. */
export function ublAction<R extends { id: string; displayNumber: string | null; customerName: string }>(base: FormAction<R>): FormAction<R> {
  return {
    ...base,
    needs: ['sales.view'],
    reads: true,
    run: (client, rec, transport) => downloadUbl(client, transport, rec),
    doneKeyFor: (result) => ({ key: (result as UblDownload).vatRoundingWarning ? k('doneWarning') : k('done'), warning: (result as UblDownload).vatRoundingWarning }),
    errorDialogs: { invalid_input: { titleKey: k('missing.title'), bodyKey: k('missing.body'), detail: UblMissingDetail } },
    errorText: (error) => {
      const key = ublErrorKey(error);
      return key ? (i18n.t as unknown as (k: string) => string)(key) : null;
    },
  };
}
