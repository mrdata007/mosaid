import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateXML, type XMLFileInfo } from 'xmllint-wasm';
import { invoiceToUbl } from './ubl.js';
import { EinvoiceError, type EinvoiceInput } from './types.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const UBL_ROOT = resolve(HERE, 'schemas/xsd');

function loadCommonSchemas(): XMLFileInfo[] {
  const commonDir = join(UBL_ROOT, 'common');
  return readdirSync(commonDir)
    .filter((f) => f.endsWith('.xsd'))
    .sort()
    .map((f) => ({
      fileName: `xsd/common/${f}`,
      contents: readFileSync(join(commonDir, f), 'utf8'),
    }));
}

const COMMON_SCHEMAS = loadCommonSchemas();
const INVOICE_XSD: XMLFileInfo = {
  fileName: 'xsd/maindoc/UBL-Invoice-2.1.xsd',
  contents: readFileSync(join(UBL_ROOT, 'maindoc/UBL-Invoice-2.1.xsd'), 'utf8'),
};
const CREDIT_NOTE_XSD: XMLFileInfo = {
  fileName: 'xsd/maindoc/UBL-CreditNote-2.1.xsd',
  contents: readFileSync(join(UBL_ROOT, 'maindoc/UBL-CreditNote-2.1.xsd'), 'utf8'),
};

export async function validateAgainstUbl(xml: string, kind: 'invoice' | 'credit_note') {
  const schema = kind === 'invoice' ? INVOICE_XSD : CREDIT_NOTE_XSD;
  return validateXML({
    xml: { fileName: `${kind}.xml`, contents: xml },
    schema,
    preload: COMMON_SCHEMAS,
    maxMemoryPages: 2048,
  });
}

/** Offline schema validation is independent of DGI submission or acknowledgement. */
export async function validatedInvoiceToUbl(input: EinvoiceInput): Promise<string> {
  const xml = invoiceToUbl(input);
  const result = await validateAgainstUbl(xml, input.kind === 'credit_note' ? 'credit_note' : 'invoice');
  if (!result.valid) throw new EinvoiceError('einvoice_invalid_input', 'OASIS UBL 2.1 validation failed');
  return xml;
}
