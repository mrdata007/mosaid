// An account statement in PDF with the layout of Attijariwafa bank's (texts and places of a 2026 statement), every name and figure invented.
// What the layout does, and the reader must live with: no headings as text, no year beside the day of an operation, a debit and a credit
// told apart by their place alone, a value date set against a label that fills its column.
import PDFDocument from 'pdfkit';

export interface PdfOperation {
  /** Day and month, as printed: « 05 12 ». */
  day: string;
  label: string;
  value?: string;
  /** One of the two, as printed: « 1 234,56 ». */
  out?: string;
  into?: string;
  /** Where the amount ends, when it is not under its column. */
  end?: number;
}
export interface PdfStatement {
  operations: PdfOperation[];
  /** Date and balance, as printed: « 30 11 2026 », « 10 000,00 CREDITEUR ». The closing one and the totals follow from the operations. */
  opening?: [string, string];
  closing?: [string, string];
  /** Debits and credits, as printed; '' is a total the bank leaves out. */
  totals?: [string, string];
  currency?: string;
  bank?: string;
  /** Without the totals and the final balance: its last page is missing. */
  cut?: boolean;
}

const PER_PAGE = 25;
const LABEL_WIDTH = 35;
const DEBIT_END = 478.6;
const CREDIT_END = 592.6;

const cents = (amount: string) => Number(amount.replace(/[ ,]/g, ''));
export const printed = (n: number) => {
  const digits = String(Math.abs(n)).padStart(3, '0');
  return digits.slice(0, -2).replace(/\B(?=(\d{3})+$)/g, ' ') + ',' + digits.slice(-2);
};
const balance = (n: number) => `${printed(n)} ${n < 0 ? 'DEBITEUR' : 'CREDITEUR'}`;
const amountAndWord = (text: string) => text.split(/ (?=[CD])/) as [string, string?];

type Doc = InstanceType<typeof PDFDocument>;
export async function pdfFile(draw: (doc: Doc) => void, options: Record<string, unknown> = {}): Promise<Buffer> {
  const doc = new PDFDocument({ size: [652, 842], margin: 0, autoFirstPage: false, ...options });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', chunk => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  draw(doc);
  doc.end();
  return done;
}

/** A text whose first letter is at `x`, `y` points above the bottom of the page. */
const put = (doc: Doc, text: string, x: number, y: number) => void doc.font('Courier').fontSize(10).text(text, x, 842 - y, { lineBreak: false, baseline: 'alphabetic' });
/** A text that ends at `x`: 6 points a letter. */
const putEnd = (doc: Doc, text: string, x: number, y: number) => put(doc, text, x - text.length * 6, y);

export function drawStatement(doc: Doc, s: PdfStatement): void {
  const sum = (side: 'out' | 'into') => s.operations.reduce((n, o) => n + (o[side] ? cents(o[side]) : 0), 0);
  const [openedOn, opening] = s.opening ?? ['30 11 2026', '10 000,00 CREDITEUR'];
  const start = cents(amountAndWord(opening)[0]) * (opening.endsWith('DEBITEUR') ? -1 : 1);
  const [closedOn, closing] = s.closing ?? ['31 12 2026', balance(start - sum('out') + sum('into'))];
  const pages = Math.max(1, Math.ceil(s.operations.length / PER_PAGE));
  for (let page = 0; page < pages; page++) {
    doc.addPage();
    put(doc, 'AGENCE EXEMPLE CENTRE', 64, 666); put(doc, 'SOCIETE EXEMPLE SARL', 376, 678); put(doc, '12 RUE DE L EXEMPLE', 376, 654);
    put(doc, s.currency ?? 'DIRHAM', 64, 612); put(doc, '000 111 2222333344445555 66', 389, 582);
    put(doc, 'PAGE', 523, 531); put(doc, `${page + 1}/${pages}`, 572, 531);
    if (page === 0) { put(doc, `SOLDE DEPART AU ${openedOn}`, 163, 505); put(doc, opening, 443, 505); }
    s.operations.slice(page * PER_PAGE, (page + 1) * PER_PAGE).forEach((o, i) => {
      const y = 457 - i * 12.4;
      const value = o.value ?? `${o.day} 2026`;
      put(doc, `0123AB ${o.day}`, 17, y);
      if (o.label.length >= LABEL_WIDTH - 1) put(doc, o.label.slice(0, LABEL_WIDTH).padEnd(LABEL_WIDTH) + value, 93, y); // one text: nothing between them
      else { put(doc, o.label, 93, y); put(doc, value, 302, y); }
      if (o.out) putEnd(doc, o.out, o.end ?? DEBIT_END, y);
      if (o.into) putEnd(doc, o.into, o.end ?? CREDIT_END, y);
    });
    if (page === pages - 1 && !s.cut) {
      const [debits, credits] = s.totals ?? [printed(sum('out')), printed(sum('into'))];
      put(doc, 'OFFRE EXEMPLE', 371, 148); put(doc, 'TOTAL MOUVEMENTS', 153, 135); putEnd(doc, debits, DEBIT_END, 135); putEnd(doc, credits, CREDIT_END, 135);
      const [amount, word] = amountAndWord(closing);
      put(doc, 'SOLDE', 153, 123); put(doc, 'FINAL', 195, 123); put(doc, 'AU', 237, 123); put(doc, closedOn, 261, 123); putEnd(doc, amount, 448.6, 123); if (word) put(doc, word, 461, 123);
    }
    put(doc, `${s.bank ?? 'Attijariwafa bank'} societe anonyme au capital de 1 000 DH`, 94, 31);
  }
}
export const statementPdf = (s: PdfStatement) => pdfFile(doc => drawStatement(doc, s));
