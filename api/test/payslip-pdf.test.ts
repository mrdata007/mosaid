// Payroll C7: the bulletin de paie PDF (api/src/pdf/payslip.ts), read on its TEXT LAYER (never pixels). No database:
// the renderer takes the payslip as payroll.payslip_print answers it (invented company, person and figures).
//   * one test per mention of arrêté 346-05 (the twelve of the research, C15);
//   * French and Arabic on ONE page, both fonts embedded, every Arabic label present, a snapshot of the text layer;
//   * the same document gives the same bytes (a re-print is the same payslip);
//   * an incomplete payslip is refused, never printed half-empty.
import { PAYSLIP_PDF_LAYOUTS } from '@erp/contract';
import { describe, expect, it } from 'vitest';
import { mapDbError } from '../src/errors.js';
import {
  MONTHS_AR,
  PAYSLIP_PDF_LAYOUT,
  PAYSLIP_RENDERERS,
  PayslipIncomplete,
  PayslipLayoutUnknown,
  type PayslipRenderer,
  payslipCarriesCnss,
  payslipFileName,
  payslipGaps,
  renderPayslip,
  renderPayslipStatement,
} from '../src/pdf/payslip.js';
import { payslipDoc } from './fixtures/payslip-doc.js';
import { pdfPages, pdfPieces } from './pdf-text.js';

const AR_FONT = /\/BaseFont \/[A-Z]{6}\+IBMPlexSansArabic-Regular/;
const AR_FONT_BOLD = /\/BaseFont \/[A-Z]{6}\+IBMPlexSansArabic-Bold/;

const text = async (d = payslipDoc()) => pdfPieces(await renderPayslip(d));
/** A French piece holding every part, in this order. */
const has = (pieces: string[], ...parts: string[]) =>
  pieces.some((p) => {
    let at = 0;
    for (const part of parts) {
      const i = p.indexOf(part, at);
      if (i < 0) return false;
      at = i + part.length;
    }
    return true;
  });
/** Every word of an Arabic label is a piece of the text layer (Arabic is drawn word by word). */
const hasArabic = (pieces: string[], label: string) =>
  label.split(/\s+/).filter((w) => /[؀-ۿ]/.test(w)).every((w) => pieces.includes(w));

describe('the 12 mentions of arrêté 346-05 (research C15), each read on the PDF text layer', () => {
  it('1. employer: name, address and CNSS affiliation number', async () => {
    const p = await text();
    expect(p).toContain('Atelier Fictif SARL');
    expect(p).toContain('12 rue des Essais, Casablanca');
    expect(p).toContain("N° d'affiliation CNSS : 7654321");
    expect(hasArabic(p, 'المشغل')).toBe(true);
    expect(hasArabic(p, 'رقم الانخراط بالصندوق الوطني للضمان الاجتماعي (CNSS)')).toBe(true);
  });

  it('2. employee: name, CNSS number (and CIN)', async () => {
    const p = await text();
    expect(p).toContain('Salma Fictive');
    expect(p).toContain('N° CNSS : 123456789');
    expect(p).toContain('CIN : ZZ123456');
    expect(hasArabic(p, 'رقم التسجيل في الصندوق الوطني للضمان الاجتماعي')).toBe(true);
  });

  it('3. job / professional category', async () => {
    const p = await text();
    expect(p).toContain('Emploi / catégorie : Menuisière');
    expect(hasArabic(p, 'الشغل / الفئة المهنية')).toBe(true);
  });

  it('4. hire date', async () => {
    const p = await text();
    expect(p).toContain("Date d'embauche : 01/02/2019");
    expect(hasArabic(p, 'تاريخ التشغيل')).toBe(true);
  });

  it('5. paid period and paid time: the month, its dates, hours paid (hourly pay) and overtime hours with their rate', async () => {
    const p = await text();
    expect(has(p, 'N° BP-2026-0007', 'Période : mars 2026', 'du 01/03/2026 au 31/03/2026')).toBe(true);
    expect(hasArabic(p, `فترة الأداء ${MONTHS_AR[2]}`)).toBe(true);
    // Monthly pay: the way of paying says what the paid time is.
    expect(p).toContain('Paie : mensuelle');
    // Overtime: hours, premium and hourly rate, in the summary and on its own line.
    expect(p).toContain('Heures supplémentaires : 8 h à +25 % (taux horaire 34,03 DH)');
    const row = p.indexOf('Heures supplémentaires de jour');
    expect(row).toBeGreaterThan(-1);
    expect(p.slice(row, row + 12)).toEqual(expect.arrayContaining(['34,03', '+25 %', '8 h', '340,32']));
    // Hourly pay: the hours line gives the hours paid; no overtime: "néant".
    const hourly = await text(payslipDoc({
      payBasis: 'heure',
      lines: [{ position: 1, rubric: 'hours', kind: 'gain', labelFr: 'Heures travaillées', labelAr: 'ساعات العمل', ledgerKey: 'payroll_wages',
        quantity: 191, unit: 'hour', baseCentimes: 1_792, rateBp: null, gainCentimes: 342_272, deductionCentimes: 0, employerCentimes: 0 }],
    }));
    expect(hourly).toContain('Heures payées : 191 h');
    expect(hourly).toContain('Heures supplémentaires : néant');
  });

  it('6. number of days paid', async () => {
    const p = await text();
    expect(p).toContain('Jours payés : 26 j');
    expect(hasArabic(p, 'الأيام المؤدى عنها')).toBe(true);
  });

  it('7. primes: each prime on its own line under "Primes et indemnités"', async () => {
    const p = await text();
    const section = p.indexOf('Primes et indemnités');
    expect(section).toBeGreaterThan(-1);
    const seniority = p.indexOf("Prime d'ancienneté");
    const bonus = p.indexOf('Prime imposable');
    expect(seniority).toBeGreaterThan(section);
    expect(p.slice(seniority, seniority + 8)).toEqual(expect.arrayContaining(['5 %', '325,00']));
    expect(p.slice(bonus, bonus + 8)).toContain('500,00');
    expect(hasArabic(p, 'المنح والتعويضات')).toBe(true);
    // None: the section says so.
    const none = await text(payslipDoc({ lines: payslipDoc().lines.filter((l) => !['anciennete', 'prime_imposable'].includes(l.rubric)) }));
    const at = none.indexOf('Primes et indemnités');
    expect(none.slice(at, at + 6)).toContain('néant');
    expect(none.slice(at, none.indexOf('Avantages en nature'))).not.toContain('Prime imposable');
  });

  it('8. benefits in kind: "néant" when none; a benefit line when there is one', async () => {
    const p = await text();
    const at = p.indexOf('Avantages en nature');
    expect(at).toBeGreaterThan(-1);
    expect(p.slice(at, at + 6)).toContain('néant');
    expect(hasArabic(p, 'الامتيازات العينية')).toBe(true);
    const lines = [...payslipDoc().lines, { position: 12, rubric: 'avantage_logement', kind: 'gain' as const, labelFr: 'Avantage en nature logement',
      labelAr: 'امتياز عيني سكن', ledgerKey: 'payroll_allowances', quantity: null, unit: null, baseCentimes: null, rateBp: null,
      gainCentimes: 80_000, deductionCentimes: 0, employerCentimes: 0 }];
    const withBenefit = await text(payslipDoc({ lines }));
    const section = withBenefit.indexOf('Avantages en nature');
    expect(withBenefit.indexOf('Avantage en nature logement')).toBeGreaterThan(section);
    expect(withBenefit).toContain('800,00');
  });

  it('9. gross salary, as stored', async () => {
    const p = await text();
    const at = p.indexOf('Salaire brut');
    expect(p.slice(at, at + 6)).toContain('7 665,32 DH');
    expect(hasArabic(p, 'الأجر الإجمالي')).toBe(true);
  });

  it('10. each deduction on its own line: CNSS, AMO, IR with base, rate and amount', async () => {
    const p = await text();
    const at = p.indexOf('Retenues', p.indexOf('Salaire brut'));
    expect(at).toBeGreaterThan(-1);
    for (const [label, parts] of [
      ['Cotisation CNSS', ['6 000,00', '4,48 %', '268,80']],
      ['Cotisation AMO', ['7 665,32', '2,26 %', '173,24']],
      ['Impôt sur le revenu (IR)', ['5 900,00', '612,34']],
    ] as const) {
      const row = p.indexOf(label, at);
      expect(row, label).toBeGreaterThan(at);
      expect(p.slice(row, row + 14), label).toEqual(expect.arrayContaining([...parts]));
    }
    expect(hasArabic(p, 'الاقتطاعات')).toBe(true);
  });

  it('11. net salary and net to pay, as stored', async () => {
    const p = await text();
    const net = p.indexOf('Salaire net');
    expect(p.slice(net, net + 5)).toContain('6 610,94 DH');
    const toPay = p.indexOf('NET À PAYER');
    expect(p.slice(toPay, toPay + 8)).toContain('6 610,94 DH');
    expect(hasArabic(p, 'الأجر الصافي')).toBe(true);
    expect(hasArabic(p, 'الصافي الواجب أداؤه')).toBe(true);
  });

  it('11b. real payslip layout (1175): base on 26 days, an allowance as days × daily amount, "Arrondies" before the net to pay', async () => {
    const base = payslipDoc();
    const lines = base.lines.map((l) => (l.rubric === 'base' ? { ...l, quantity: 26, unit: 'day' } : l));
    const at = Math.max(...lines.map((l) => l.position));
    lines.push(
      { position: at + 1, rubric: 'prime_panier', kind: 'gain', labelFr: 'Prime de panier', labelAr: 'منحة السلة', ledgerKey: 'payroll_allowances',
        quantity: 26, unit: 'day', baseCentimes: 3_100, rateBp: null, gainCentimes: 80_600, deductionCentimes: 0, employerCentimes: 0 },
      { position: at + 2, rubric: 'arrondi_net', kind: 'gain', labelFr: 'Arrondies', labelAr: 'فرق التقريب', ledgerKey: 'payroll_wages',
        quantity: null, unit: null, baseCentimes: null, rateBp: null, gainCentimes: 6, deductionCentimes: 0, employerCentimes: 0 },
    );
    // Invented figures: net 6 610,94 (as stored) + 0,06 = 6 611,00 to pay.
    const p = await text(payslipDoc({ lines, totals: { ...base.totals, net_to_pay_centimes: 661_100, net_rounding_centimes: 6 } }));
    const baseRow = p.indexOf('Salaire de base');
    expect(p.slice(baseRow, baseRow + 8)).toEqual(expect.arrayContaining(['26 j', '6 500,00']));
    const panier = p.indexOf('Prime de panier');
    expect(panier).toBeGreaterThan(p.indexOf('Primes et indemnités'));
    expect(p.slice(panier, panier + 8)).toEqual(expect.arrayContaining(['31,00', '26 j', '806,00']));
    // The rounding is after the net and before the net to pay, never among the salary lines (it is not in the gross).
    const net = p.indexOf('Salaire net', p.indexOf('Salaire net imposable') + 1);
    const rounding = p.indexOf('Arrondies');
    const toPay = p.indexOf('NET À PAYER');
    expect(rounding).toBeGreaterThan(net);
    expect(toPay).toBeGreaterThan(rounding);
    expect(p.slice(rounding, rounding + 6)).toContain('0,06');
    expect(p.slice(toPay, toPay + 8)).toContain('6 611,00 DH');
    expect(hasArabic(p, 'فرق التقريب')).toBe(true);
  });

  it('12. payment date (with the way of paying) and the delivery date', async () => {
    const p = await text();
    expect(p).toContain('Payé le : 31/03/2026 — par virement');
    expect(p).toContain('Délivré le : 02/04/2026 — paie PAIE-2026-0003');
    expect(hasArabic(p, 'تاريخ الأداء')).toBe(true);
    expect(hasArabic(p, 'تاريخ التسليم')).toBe(true);
  });
});

describe('French + Arabic on one page', () => {
  it('one A4 page with Helvetica and IBM Plex Sans Arabic (regular and bold); every line has its Arabic label', async () => {
    const d = payslipDoc();
    const bytes = await renderPayslip(d);
    const s = bytes.toString('latin1');
    expect(pdfPages(bytes)).toBe(1);
    expect(s).toMatch(AR_FONT);
    expect(s).toMatch(AR_FONT_BOLD);
    expect(s).toContain('/BaseFont /Helvetica');
    const p = pdfPieces(bytes);
    for (const l of d.lines) expect(hasArabic(p, l.labelAr), l.labelAr).toBe(true);
    expect(hasArabic(p, 'ورقة الأداء')).toBe(true);
    // Western digits only: no Arabic-Indic digit anywhere.
    expect(p.join('')).not.toMatch(/[٠-٩۰-۹]/);
  });

  it('still one page with thirty lines', async () => {
    const base = payslipDoc().lines;
    const many = Array.from({ length: 30 }, (_, i) => ({ ...base[i % base.length]!, position: i + 1 }));
    expect(pdfPages(await renderPayslip(payslipDoc({ lines: many })))).toBe(1);
  });

  it('prints a planned date and the actual state of the wage account without implying an individual transfer', async () => {
    expect(PAYSLIP_PDF_LAYOUT).toBe('v2');
    const doc = payslipDoc({}, { layoutVersion: 'v2' });
    await expect(renderPayslipStatement(doc)).rejects.toThrow('missing_wage_settlement');
    for (const [state, dates, expected] of [
      ['unpaid', [], 'Aucun règlement des salaires enregistré'],
      ['nothing_due', [], 'Aucun salaire à régler pour la période'],
      ['cancelled', [], 'Paie annulée'],
      ['partial', ['2026-04-01'], 'Salaires de la période réglés en partie'],
      ['settled', ['2026-04-01', '2026-04-03'], 'Salaires de la période soldés le 03/04/2026'],
    ] as const) {
      const bytes = await renderPayslipStatement({ ...doc, settlement: { state, dates: [...dates] } });
      const pieces = pdfPieces(bytes);
      expect(pieces).toContain('Paiement prévu le : 31/03/2026 — par virement');
      expect(pieces).toContain(expected);
      expect(pieces.join(' ')).not.toContain('Payé le');
      if (dates.length) expect(pieces.join(' ')).toContain('01/04/2026');
    }
  });

  it('distinguishes the old date on a current statement and preserves the v1 archive', async () => {
    const old = payslipDoc();
    const archived = await renderPayslip(old);
    const issued = await renderPayslipStatement({ ...old, settlement: { state: 'settled', dates: ['2026-04-01'] } });
    expect(pdfPieces(issued)).toContain('Date indiquée au premier tirage : 31/03/2026 — par virement');
    expect(pdfPieces(issued)).toContain('Salaires de la période soldés le 01/04/2026');
    expect(await renderPayslip(old)).toEqual(archived);
  });

  it('snapshot of the text layer (layout v1)', async () => {
    expect(payslipDoc().mentions.layoutVersion).toBe('v1');
    expect((await text()).join('\n')).toMatchSnapshot();
  });

  it('a cancelled payslip carries ANNULÉ', async () => {
    expect(await text(payslipDoc({ status: 'annule', cancelledAt: '2026-04-10T08:00:00.000Z' }))).toContain('ANNULÉ');
    expect(await text()).not.toContain('ANNULÉ');
  });

  it('wrapped Emploi / catégorie (e.g. Conducteur de travaux) advances y cleanly above Date d\'embauche (#508)', async () => {
    const decodeWin = (hexes: string[]) => hexes.map((h) => Buffer.from(h, 'hex').toString('latin1')).join('');
    for (const job of ['Conducteur de travaux', 'Chef de chantier principal gros œuvre et finitions']) {
      const bytes = await renderPayslip(payslipDoc({}, { employeeJob: job }));
      expect(pdfPages(bytes)).toBe(1);
      const pieces = pdfPieces(bytes);
      expect(hasArabic(pieces, 'الشغل / الفئة المهنية')).toBe(true);
      expect(hasArabic(pieces, 'تاريخ التشغيل')).toBe(true);
      expect(hasArabic(pieces, 'رقم التسجيل في الصندوق الوطني للضمان الاجتماعي')).toBe(true);
      // Extract positioned Latin text runs (PDF y increases upward).
      const runs = [...bytes.toString('latin1').matchAll(/1 0 0 1 ([\d.]+) ([\d.]+) Tm\n\/F\d+ [\d.]+ Tf\n\[((?:<[0-9a-fA-F]*>\s*-?[\d.]*\s*)+)\] TJ/g)]
        .map((m) => ({
          x: Number(m[1]),
          y: Number(m[2]),
          text: decodeWin([...m[3]!.matchAll(/<([0-9a-fA-F]*)>/g)].map((h) => h[1]!)),
        }));
      const jobStartIdx = runs.findIndex((r) => r.text.startsWith('Emploi / cat'));
      const hireIdx = runs.findIndex((r) => r.text.startsWith("Date d'embauche"));
      const depIdx = runs.findIndex((r) => r.text.startsWith('Personnes'));
      expect(jobStartIdx).toBeGreaterThan(-1);
      expect(hireIdx).toBeGreaterThan(jobStartIdx);
      expect(depIdx).toBeGreaterThan(hireIdx);
      // Collect all wrapped lines belonging to the Salarié job field (same x as Emploi / catégorie, strictly before Date d'embauche).
      const jobX = runs[jobStartIdx]!.x;
      const jobLines = runs.slice(jobStartIdx, hireIdx).filter((r) => Math.abs(r.x - jobX) < 1);
      expect(jobLines.length).toBeGreaterThanOrEqual(2);
      const lowestJobLineY = Math.min(...jobLines.map((r) => r.y));
      const hireY = runs[hireIdx]!.y;
      const depY = runs[depIdx]!.y;
      // In PDF bottom-up coords, the last line of Emploi / catégorie must stay strictly above Date d'embauche with >= 10 pt spacing.
      expect(lowestJobLineY - hireY, job).toBeGreaterThanOrEqual(10);
      expect(hireY - depY, job).toBeGreaterThanOrEqual(10);
    }
  });
});

describe('a re-print is the same document', () => {
  it('same payslip, same bytes (the creation date is the first print)', async () => {
    const [a, b] = await Promise.all([renderPayslip(payslipDoc()), renderPayslip(payslipDoc())]);
    expect(a.equals(b)).toBe(true);
    expect(payslipFileName(payslipDoc())).toBe('Bulletin de paie - BP-2026-0007.pdf');
  });
});

describe('the layout of the first print, for good', () => {
  // A stub v2: another layout the server could ship later (here: the same payslip with a different title).
  const v2: PayslipRenderer = async (d) => Buffer.from(`%PDF-stub v2 ${d.number}`);
  const withV2 = { ...PAYSLIP_RENDERERS, v2 };

  it('every layout the contract lists has a renderer; the first print freezes the current one', () => {
    expect(Object.keys(PAYSLIP_RENDERERS).sort()).toEqual([...PAYSLIP_PDF_LAYOUTS].sort());
    expect(PAYSLIP_PDF_LAYOUTS).toContain(PAYSLIP_PDF_LAYOUT);
  });

  it("a payslip frozen with 'v1' reprints byte-identical when a 'v2' exists", async () => {
    const before = await renderPayslip(payslipDoc());
    const after = await renderPayslip(payslipDoc(), withV2);
    expect(after.equals(before)).toBe(true);
    expect(pdfPieces(after)).toContain('BULLETIN DE PAIE');
    // A payslip frozen with v2 is drawn by v2.
    expect((await renderPayslip(payslipDoc({}, { layoutVersion: 'v2' }), withV2)).toString()).toBe('%PDF-stub v2 BP-2026-0007');
  });

  it('a layout the server does not have is refused, never drawn with another one', async () => {
    await expect(renderPayslip(payslipDoc({}, { layoutVersion: 'v9' }))).rejects.toBeInstanceOf(PayslipLayoutUnknown);
  });
});

describe('never a half-empty payslip', () => {
  it('the renderer refuses a document missing a mandatory mention, naming it', async () => {
    const d = payslipDoc({}, { employeeCnss: '', employeeJob: ' ' });
    expect(payslipGaps(d)).toEqual(['employee_cnss', 'employee_job']);
    await expect(renderPayslip(d)).rejects.toBeInstanceOf(PayslipIncomplete);
    await expect(renderPayslip(d)).rejects.toMatchObject({ missing: ['employee_cnss', 'employee_job'] });
    expect(payslipGaps(payslipDoc())).toEqual([]);
  });

  // P1-17 (1173): a gérant outside the CNSS has no CNSS number (mentions.employeeCnss NULL) and a payslip without CNSS.
  const gerantOut = (o: Parameters<typeof payslipDoc>[0] = {}) => {
    const base = payslipDoc();
    return payslipDoc({
      totals: { ...base.totals, cnss_subject: 0, employer_total_centimes: 0 },
      lines: base.lines.filter((l) => !['cnss', 'amo', 'cnss_employer', 'allocations_familiales', 'amo_employer', 'tfp'].includes(l.rubric)),
      ...o,
    }, { employeeName: 'Gérant Fictif', employeeCnss: null });
  };

  it('P1-17: a payslip outside the CNSS prints without a CNSS number, saying "non assujetti (gérant)" in both languages', async () => {
    const d = gerantOut();
    expect(payslipCarriesCnss(d)).toBe(false);
    expect(payslipGaps(d)).toEqual([]);
    const p = await text(d);
    expect(p).toContain('N° CNSS : non assujetti (gérant)');
    expect(hasArabic(p, 'غير خاضع للضمان الاجتماعي')).toBe(true);
    expect(p.some((s) => s.includes('null'))).toBe(false);
    expect(p).toContain("N° d'affiliation CNSS : 7654321"); // the employer's affiliation stays printed
  });

  it('P1-17: no CNSS number on a payslip that carries CNSS (a salarié, a gérant assujetti) is still refused', async () => {
    // CNSS lines with amounts: refused.
    const salarie = payslipDoc({}, { employeeCnss: null });
    expect(payslipCarriesCnss(salarie)).toBe(true);
    expect(payslipGaps(salarie)).toEqual(['employee_cnss']);
    await expect(renderPayslip(salarie)).rejects.toMatchObject({ missing: ['employee_cnss'] });
    // No CNSS amount but no outside-CNSS marker (cnss_subject absent): refused.
    const noMarker = gerantOut({ totals: { ...payslipDoc().totals } });
    expect(payslipGaps(noMarker)).toEqual(['employee_cnss']);
    // The marker but a CNSS amount left on a line: refused.
    const marked = payslipDoc({ totals: { ...payslipDoc().totals, cnss_subject: 0 } }, { employeeCnss: null });
    expect(payslipGaps(marked)).toEqual(['employee_cnss']);
    // An empty (not NULL) number is always missing, even outside the CNSS.
    expect(payslipGaps(gerantOut({}))).toEqual([]);
    expect(payslipGaps({ ...gerantOut(), mentions: { ...gerantOut().mentions, employeeCnss: ' ' } })).toEqual(['employee_cnss']);
  });

  it("the database refusal reaches the caller as 409 payslip_incomplete with the missing field codes", () => {
    expect(mapDbError({ code: 'P0001', message: 'payslip_incomplete', detail: 'employer_cnss,employee_cnss' }))
      .toEqual({ status: 409, code: 'payslip_incomplete', detail: 'employer_cnss,employee_cnss' });
  });
});
