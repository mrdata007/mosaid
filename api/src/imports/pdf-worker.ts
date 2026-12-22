// PDF reader thread: the ONLY file that imports pdf.js (Mozilla's reader, pdfjs-dist). Started by parse.ts for one PDF, as it was uploaded,
// with a memory limit and a time limit, then thrown away. Text alone: no image is decoded, no script or form runs, no other file and no
// address is opened. Node runs this file by itself (types erased, no import of ours): tsx's loader makes pdf.js cost 150 MB more.
import { parentPort } from 'node:worker_threads';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PdfText } from './parse.js';

// a statement has some 120 texts and 2 000 characters a page
const MAX_PAGES = 200;
const MAX_TEXTS = 50_000;
const MAX_CHARS = 500_000;

function tooLong(): never {
  throw Object.assign(new Error(), { name: 'too_many_rows' });
}

/** Every text of the pages, as written. A PDF with a fault in it is refused, not repaired. */
async function read(bytes: Uint8Array): Promise<PdfText[]> {
  const pdf = await getDocument({ data: bytes, stopAtErrors: true, useWasm: false, verbosity: 0 }).promise;
  if (pdf.numPages > MAX_PAGES) tooLong();
  const texts: PdfText[] = [];
  let chars = 0;
  for (let page = 1; page <= pdf.numPages; page++) {
    for (const item of (await (await pdf.getPage(page)).getTextContent()).items) {
      if (!('str' in item) || !item.str.trim()) continue;
      const [left, y] = item.transform.slice(4) as [number, number];
      texts.push({ page, y, left, right: left + item.width, text: item.str });
      chars += item.str.length;
    }
    if (texts.length > MAX_TEXTS || chars > MAX_CHARS) tooLong();
  }
  return texts;
}

const port = parentPort;
if (port) {
  port.on('message', (job: { id: number; file: ArrayBuffer }) => {
    read(new Uint8Array(job.file)).then(
      (rows) => port.postMessage({ type: 'done', id: job.id, ok: true, rows }),
      (err: unknown) => port.postMessage({ type: 'done', id: job.id, ok: false, error: err instanceof Error ? err.name : 'Error' }),
    );
  });
  port.postMessage({ type: 'ready' });
}
