// W4-4 (1030-1031): occasional outside workers (a private person paid once, IR withheld at the flat rate of
// CGI art. 73-II-G-1°). Every op name starts with "payroll.": the executor calls app.require_payroll_enabled() (AI wall +
// company switch) before the statement and every database function starts with app._payroll_guard. None is a model tool
// (api/test/payroll-ai-wall.test.ts). PIN: payroll.occasional_payee_rib_set, payroll.occasional_confirm,
// payroll.occasional_reverse. Reads answer one jsonb value (no top-level bigint column).
import { createHmac, hkdfSync, randomUUID } from 'node:crypto';
import {
  payrollOccasionalConfirm,
  payrollOccasionalCreate,
  payrollOccasionalDiscard,
  payrollOccasionalGet,
  payrollOccasionalList,
  payrollOccasionalPayeeRibSet,
  payrollOccasionalPayeeSave,
  payrollOccasionalPayeesList,
  payrollOccasionalRate,
  payrollOccasionalReverse,
  payrollOccasionalYear,
} from '@erp/contract';
import { ApiError } from '../errors.js';
import { encryptStream, newDataKey, unwrapKey, wrapKey } from '../files/crypto.js';
import { registerOp, type OpPreparation } from '../op-registry.js';
import { idOf, int, isoOrNull, str, strOrNull } from '../rows.js';

type Json = Record<string, unknown>;
const view = { permission: 'payroll.view' } as const;
const prepare = { permission: 'payroll.prepare' } as const;
const list = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);
const day = (v: unknown): string => String(v).slice(0, 10);
const dayOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : day(v));

/**
 * The payee's RIB, sealed like the employee RIB (registry/payroll.ts) with its own context: the company file key from
 * app.payroll_rib_key (0954, payroll.prepare), AES envelope, the last four digits and a keyed replay fingerprint.
 */
async function sealPayeeRib(
  { conn, companyId, filesMasterKey }: OpPreparation,
  payeeId: string,
  eventId: string,
  rib: string,
): Promise<[string, Buffer, string, string]> {
  if (!filesMasterKey) {
    const [r] = await conn.query<{ ok: boolean }>("SELECT app.has_permission('payroll.prepare') AS ok");
    if (r?.ok !== true) throw new ApiError(403, 'forbidden_role');
    throw new ApiError(500, 'internal');
  }
  const candidateId = randomUUID();
  const candidate = newDataKey();
  let candidateWrapped: string;
  try {
    candidateWrapped = wrapKey(filesMasterKey, companyId, candidateId, candidate);
  } finally {
    candidate.fill(0);
  }
  const [stored] = await conn.query<{ key_id: string; wrapped_key: string; company_id: string }>(
    'SELECT key_id::text, wrapped_key, company_id::text FROM app.payroll_rib_key($1, $2)',
    [candidateId, candidateWrapped],
  );
  if (!stored || stored.company_id !== companyId) throw new ApiError(500, 'internal');
  const dataKey = unwrapKey(filesMasterKey, companyId, stored.key_id, stored.wrapped_key);
  const plain = Buffer.from(rib, 'utf8');
  try {
    const context = ['mosaid-occasional-rib-v1', companyId, payeeId].join(':');
    const chunks: Buffer[] = [];
    for await (const part of encryptStream((async function* () { yield plain; })(), dataKey, context)) chunks.push(part);
    const replayKey = Buffer.from(hkdfSync('sha256', filesMasterKey.key, Buffer.alloc(0), Buffer.from('mosaid-occasional-rib-event-v1'), 32));
    try {
      const digest = createHmac('sha256', replayKey).update([companyId, eventId, payeeId, rib].join(':')).digest('hex');
      return [stored.key_id, Buffer.concat(chunks), rib.slice(-4), digest];
    } finally {
      replayKey.fill(0);
    }
  } finally {
    plain.fill(0);
    dataKey.fill(0);
  }
}

function companyOf(v: unknown) {
  const c = (v ?? {}) as Json;
  return {
    name: str(c.name), ice: strOrNull(c.ice), taxId: strOrNull(c.tax_id), rc: strOrNull(c.rc), address: strOrNull(c.address),
    city: strOrNull(c.city),
  };
}

function rowOf(r: Json) {
  return {
    id: str(r.id), payeeId: str(r.payee_id), payeeName: str(r.payee_name), paidOn: day(r.paid_on), description: str(r.description),
    method: str(r.method) as never, grossCentimes: int(r.gross_centimes), rateBp: int(r.rate_bp),
    withholdingCentimes: int(r.withholding_centimes), netCentimes: int(r.net_centimes), status: str(r.status) as never,
    number: strOrNull(r.number), confirmedAt: isoOrNull(r.confirmed_at), cancelledAt: isoOrNull(r.cancelled_at),
  };
}

export const PAYROLL_OCCASIONAL_ENTRIES = [
  registerOp(payrollOccasionalPayeesList, {
    guard: view,
    sql: 'SELECT app.payroll_occasional_payees_list() AS list',
    params: () => [],
    map: (rs) => list(rs[0]?.list).map((p) => ({
      id: str(p.id), fullName: str(p.full_name), cin: str(p.cin), address: str(p.address), ribLast4: strOrNull(p.rib_last4),
      ribChangedAt: isoOrNull(p.rib_changed_at), createdAt: isoOrNull(p.created_at) ?? '',
    })),
  }),
  registerOp(payrollOccasionalPayeeSave, {
    guard: prepare,
    sql: 'SELECT app.payroll_occasional_payee_save_once($1, $2, $3, $4, $5)::text AS id',
    params: (i) => [i.clientEventId, i.payeeId, i.fullName, i.cin, i.address],
    map: idOf,
  }),
  registerOp(payrollOccasionalPayeeRibSet, {
    guard: prepare,
    sql: 'SELECT app.payroll_occasional_payee_rib_set_once($1, $2, $3, $4, $5, $6)::text AS id',
    async prepare(input, ctx) {
      const sealed = await sealPayeeRib(ctx, input.payeeId, input.clientEventId, input.rib);
      return [input.clientEventId, input.payeeId, ...sealed];
    },
    map: idOf,
  }),
  registerOp(payrollOccasionalRate, {
    guard: view,
    sql: 'SELECT app.payroll_occasional_rate($1) AS rate',
    params: (i) => [i.on],
    map: (rs) => {
      const r = (rs[0]?.rate ?? {}) as Json;
      return {
        code: str(r.code), rateBp: int(r.rate_bp), validFrom: day(r.valid_from), validTo: dayOrNull(r.valid_to),
        sourceUrl: str(r.source_url), sourceDate: day(r.source_date), verified: r.verified === true,
      };
    },
  }),
  registerOp(payrollOccasionalList, {
    guard: view,
    sql: 'SELECT app.payroll_occasional_list($1) AS list',
    params: (i) => [i.year],
    map: (rs) => list(rs[0]?.list).map(rowOf),
  }),
  registerOp(payrollOccasionalGet, {
    guard: view,
    sql: 'SELECT app.payroll_occasional_get($1) AS payment',
    params: (i) => [i.paymentId],
    map: (rs) => {
      const p = (rs[0]?.payment ?? {}) as Json;
      const payee = (p.payee ?? {}) as Json;
      const rate = (p.rate ?? {}) as Json;
      return {
        ...rowOf(p),
        payee: { fullName: str(payee.full_name), cin: str(payee.cin), address: str(payee.address), ribLast4: strOrNull(payee.rib_last4) },
        company: companyOf(p.company),
        rate: { code: str(rate.code), validFrom: day(rate.valid_from), sourceUrl: str(rate.source_url), sourceDate: day(rate.source_date) },
        netWordsFr: str(p.net_words_fr),
        createdAt: isoOrNull(p.created_at) ?? '',
        cancelReason: strOrNull(p.cancel_reason),
      };
    },
  }),
  registerOp(payrollOccasionalCreate, {
    guard: prepare,
    sql: 'SELECT app.payroll_occasional_create_once($1, $2, $3, $4, $5, $6, $7)::text AS id',
    params: (i) => [i.clientEventId, i.payeeId, i.paidOn, i.grossCentimes, i.description, i.method, i.bankAccountId ?? null],
    map: idOf,
  }),
  registerOp(payrollOccasionalDiscard, {
    guard: prepare,
    sql: 'SELECT app.payroll_occasional_discard_once($1, $2)::text AS id',
    params: (i) => [i.clientEventId, i.paymentId],
    map: idOf,
  }),
  registerOp(payrollOccasionalConfirm, {
    guard: { permission: 'payroll.pay' },
    sql: 'SELECT app.payroll_occasional_confirm_once($1, $2)::text AS id',
    params: (i) => [i.clientEventId, i.paymentId],
    map: idOf,
  }),
  registerOp(payrollOccasionalReverse, {
    guard: 'owner',
    sql: 'SELECT app.payroll_occasional_reverse_once($1, $2, $3)::text AS id',
    params: (i) => [i.clientEventId, i.paymentId, i.reason],
    map: idOf,
  }),
  registerOp(payrollOccasionalYear, {
    guard: view,
    sql: 'SELECT app.payroll_occasional_year($1) AS year',
    params: (i) => [i.year],
    map: (rs) => {
      const y = (rs[0]?.year ?? {}) as Json;
      return {
        company: companyOf(y.company),
        rows: list(y.rows).map((r) => ({
          payeeId: str(r.payee_id), fullName: str(r.full_name), cin: str(r.cin), address: str(r.address), payments: int(r.payments),
          grossCentimes: int(r.gross_centimes), withholdingCentimes: int(r.withholding_centimes), netCentimes: int(r.net_centimes),
        })),
      };
    },
  }),
] as const;
