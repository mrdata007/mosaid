import { z } from 'zod';
import { Id } from './ops/common.js';
import { InstrumentRejectionReasonCode } from './ops/portfolio.js';
import { IsoDate } from './ops/sales.js';

export const InstrumentKind = z.enum(['cheque', 'lcn']);
export const PrintLanguage = z.enum(['fr', 'ar']);
export const PrintFieldKey = z.enum(['amount_digits', 'amount_words', 'payee', 'place', 'date', 'place_date',
  'due_date', 'cause', 'drawer_name', 'drawer_address', 'drawee_name', 'drawee_address', 'drawee_branch', 'non_endossable',
  'payable_at_sight', 'acceptance_date', 'bon_pour_aval']);
const integer = z.number().int();
const size = z.number().min(6).max(24);
export const FormBox = z.tuple([integer, integer, integer.positive(), integer.positive()]);
const field = z.strictObject({
  box: FormBox, fontSize: size, minFontSize: size, maxLines: integer.min(1).max(5),
  line2X: integer.optional(), line2Right: integer.optional()
});
export const InstrumentLayoutSchema = z.strictObject({
  kind: InstrumentKind, fields: z.partialRecord(PrintFieldKey, field),
  protectedZones: z.record(z.string(), FormBox)
});
const offset = integer.min(-200).max(200).multipleOf(5);
export const PrintProfileSchema = z.strictObject({
  sheet: z.enum(['a4', 'exact']), feedEdge: z.enum(['long', 'short']),
  align: z.enum(['left', 'centre', 'right']), rotate: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
  dx: offset, dy: offset, nudges: z.partialRecord(PrintFieldKey, z.tuple([offset, offset])), nonEndossable: z.boolean()
});
/**
 * Print options ticked on the issue form, next to the printer's `nonEndossable`. All are off by default.
 * `crossed` (« barré », two parallel lines across the face) and `payableAtSight` (« payable à vue ») are for a cheque;
 * `acceptanceDate` (an ISO day, null = not printed) and `bonPourAval` are for an LCN.
 */
export const PrintOptionsSchema = z.strictObject({
  crossed: z.boolean(), payableAtSight: z.boolean(), acceptanceDate: IsoDate.nullable(), bonPourAval: z.boolean(),
});
export const DEFAULT_PRINT_OPTIONS: z.output<typeof PrintOptionsSchema> = {
  crossed: false, payableAtSight: false, acceptanceDate: null, bonPourAval: false,
};
export const PrintPaperSchema = z.strictObject({
  kind: InstrumentKind, lang: PrintLanguage, arabicWordsConfirmed: z.boolean().optional(),
  amountCentimes: integer.min(1).max(1_000_000_000_000), words: z.string().min(1).max(1000), payee: z.string().min(1).max(200),
  place: z.string().min(1).max(120), issueDate: IsoDate, dueDate: IsoDate.nullable(), drawerName: z.string().nullable(),
  drawerAddress: z.string().nullable(), cause: z.string().nullable(), draweeName: z.string().optional(),
  draweeAddress: z.string().optional(), draweeBranch: z.string().optional(), options: PrintOptionsSchema.optional()
});
export const PrintMode = z.enum(['live', 'scale', 'position']);
export const PrintSnapshot = z.strictObject({
  layout: InstrumentLayoutSchema, profile: PrintProfileSchema, paper: PrintPaperSchema, mode: PrintMode, deliveryId: Id.optional(),
});
export const PrinterLookup = z.strictObject({ bookId: Id, printer: z.string().trim().min(1).max(80) });
export const PrinterSave = PrinterLookup.extend({ settings: PrintProfileSchema });
export const SpecimenRequest = z.strictObject({ profileId: Id, mode: z.enum(['scale', 'position']), lang: PrintLanguage });
export const PrintJobId = z.strictObject({ id: Id });
const LeafNumber = z.string().regex(/^[0-9]+$/);
const Reason = z.string().trim().min(1).max(500);
const LivePaper = z.strictObject({
  paperId: Id, number: LeafNumber, previousJobId: Id.optional(), reprintReason: Reason.optional()
});
export const LivePrint = z.strictObject({ profileId: Id, papers: z.array(LivePaper).min(1).max(25) })
  .refine(p => new Set(p.papers.map(i => i.paperId)).size === p.papers.length);
export const PrintAnswer = z.discriminatedUnion('answer', [
  z.strictObject({ jobId: Id, answer: z.literal('ok'), receivedHash: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.strictObject({ jobId: Id, answer: z.enum(['spoiled','lost','nothing_out']), reason: Reason, photoFileId: Id.optional() }),
]);
export const PrintHistory = z.array(z.strictObject({
  jobId: Id, number: LeafNumber, state: z.enum(['printing','printed','spoiled','lost','used','recovery_blocked']),
  answer: z.enum(['ok','nothing_out','spoiled','lost']).nullable(), reason: z.string().nullable(),
  photoFileId: Id.nullable(), reprintReason: z.string().nullable(), current: z.boolean(),
}));
export const InstrumentGive = z.strictObject({
  clientEventId: Id, paperId: Id, number: LeafNumber, handwritten: z.boolean().default(false),
  givenTo: z.string().trim().min(1).max(200).optional(), receiptFileId: Id.optional(),
});
export const InstrumentOutcome = z.strictObject({
  clientEventId: Id, paperId: Id, outcome: z.enum(['cashed','rejected','cancelled']), on: IsoDate,
  reasonCode: InstrumentRejectionReasonCode.optional(),
  reason: Reason.optional(), noticeReceivedOn: IsoDate.optional(),
}).refine((v) => v.outcome === 'rejected' || !v.reasonCode, { path: ['reasonCode'] })
  .refine((v) => v.reasonCode !== 'autre' || !!v.reason, { path: ['reason'] });
export const SpecimenConfirmation = z.strictObject({ checkedAgainstRealLeaf: z.boolean().default(false) });
export const PrinterStatus = z.strictObject({
  id: Id.nullable(), layoutId: Id, layout: InstrumentLayoutSchema,
  version: integer.positive(), bankCode: z.string().regex(/^\d{3}$/).nullable(), bankFamily: z.string().nullable(),
  settings: PrintProfileSchema, generic: z.boolean(), scaleOk: z.boolean(), calibrated: z.boolean()
});
export const DEFAULT_PRINT_PROFILE: z.output<typeof PrintProfileSchema> = {
  sheet: 'a4', feedEdge: 'long', align: 'left', rotate: 0, dx: 0, dy: 0, nudges: {}, nonEndossable: false,
};
