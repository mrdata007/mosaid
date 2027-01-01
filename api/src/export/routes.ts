import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { moroccoDay, z } from '@erp/contract';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ApiError } from '../errors.js';
import type { DbConn } from '../db.js';
import {
  checkCaller,
  enterAsCaller,
  inTransaction,
  runBatch,
  type BatchTx,
  type ExecDeps,
  type Session,
} from '../executor.js';
import { sessionToken, type WebCookies } from '../http.js';
import { accountantRights, accountantSheets } from './accountant.js';
import { csv } from './csv.js';
import { lists } from './lists/index.js';
import type { FileStore } from '../files/store.js';
import { readLetterhead } from '../pdf/letterhead-load.js';
import { onLetterhead, reportPdf, type Stamp } from './pdf.js';
import { counted, MAX_ROWS, pages, read, tooLarge } from './read.js';
import { pick, reportData, reportOps, sentenceReport, titles } from './reports.js';
import { workbook } from './xlsx.js';

/** 1571: the file name of a list export, in French where the op name reads badly to a person (else the op name). */
const FILE_NAMES: Readonly<Record<string, string>> = { 'invoices.list': 'factures', assistant: 'rapport' };

const lang = z.enum(['fr', 'ar']);
const obj = z.record(z.string(), z.unknown());
const inputs = {
  list: z.strictObject({
    kind: z.literal('list'),
    op: z.string().max(100),
    query: obj,
    format: z.enum(['xlsx', 'csv']),
    lang,
    columns: z.array(z.string().min(1).max(80)).min(1).max(150).optional(),
  }),
  report: z.strictObject({
    kind: z.literal('report'),
    report: z.enum(['aged_customers', 'aged_suppliers', 'customer_statement', 'tax_report', 'assistant']),
    params: obj,
    format: z.enum(['pdf', 'xlsx']),
    lang,
  }),
  accountant: z
    .strictObject({ kind: z.literal('accountant'), from: z.iso.date(), to: z.iso.date(), lang })
    .refine((v) => v.from <= v.to && v.from >= '2000-01-01' && v.to <= '2100-12-31'),
};
type Kind = keyof typeof inputs;
type Input = z.output<(typeof inputs)[Kind]>;
type Deps = ExecDeps & { cookies: WebCookies; files: FileStore; ipMax: number };

async function header(conn: DbConn, when: Date): Promise<Stamp> {
  // Only the report masthead. All financial data goes through the registered ops.
  const [stamp] = await conn.query<
    Omit<Stamp, 'when'>
  >(`SELECT coalesce(d.legal_name,c.name) AS company, d.ice, d.tax_id AS "taxId",
    d.trade_register AS rc, u.display_name AS who, app.today()::text AS today FROM public.companies c
    JOIN public.users u ON u.id=app.current_user_id() LEFT JOIN public.company_legal_details d ON d.company_id=c.id
    WHERE c.id=app.current_company_id()`);
  if (!stamp) throw new ApiError(403, 'not_member');
  return { ...stamp, when };
}

const allowed = new Set([
  ...lists.keys(),
  ...Object.values(reportOps),
  'me.permissions',
  // 0727: the cost basis labels the purchase VAT of the tax report / accountant workbook (reports.ts costBasisTtc)
  'me.company',
  'suppliers.get',
  'expenses.list',
  // 1600: the "TVA récupérable" column of the expenses sheet
  'vat.recoverable_expenses',
  // the assistant's reports (sentence-reports.ts)
  'invoices.aggregate',
  'orders.aggregate',
  'quotes.aggregate',
  'purchase_orders.aggregate',
  'supplier_invoices.aggregate',
  'expenses.aggregate',
  // 1601: the "Remboursements clients" sheet
  'customer_refunds.list',
]);
const gate = (accountant: boolean) => ({
  name: accountant ? 'export.accountant' : 'export.read',
  shop: !accountant,
  stepUp: accountant,
});

export function registerExportRoutes(app: FastifyInstance, deps: Deps) {
  const sessionsInUse = new Set<string>();
  const calls = new Map<string, number[]>();
  function rate(user: string) {
    const now = deps.now().getTime();
    for (const [key, times] of calls) if (times.at(-1)! <= now - 60_000) calls.delete(key);
    const recent = (calls.get(user) ?? []).filter((t) => t > now - 60_000);
    if (recent.length >= 10) throw new ApiError(429, 'rate_limited');
    calls.set(user, [...recent, now]);
  }

  async function send(kind: Kind, req: FastifyRequest, reply: FastifyReply) {
    const token = sessionToken(req, deps.cookies);
    if (!token) throw new ApiError(401, 'no_session');
    const parsed = inputs[kind].safeParse({ ...(req.body as object), kind });
    if (!parsed.success) throw new ApiError(400, 'invalid_input');
    const input: Input = parsed.data;
    if (input.kind === 'list' && !lists.has(input.op)) throw new ApiError(400, 'invalid_input');
    const target = input.kind === 'list' ? input.op : input.kind === 'report' ? input.report : 'accountant';
    const format = input.kind === 'accountant' ? 'xlsx' : input.format;
    const params =
      input.kind === 'list' ? input.query : input.kind === 'report' ? input.params : { from: input.from, to: input.to };
    const key = createHash('sha256').update(token).digest('hex');
    if (sessionsInUse.has(key)) throw new ApiError(429, 'rate_limited');
    sessionsInUse.add(key);
    let dir: string | undefined;
    let delivering = false;
    let released = false;
    const release = () => {
      if (!released) {
        released = true;
        sessionsInUse.delete(key);
      }
    };
    const clean = async () => {
      release();
      if (dir) await rm(dir, { recursive: true, force: true });
    };
    const count = { rows: 0 };
    const when = deps.now();
    try {
      let conn!: DbConn;
      // The resolver is the first step in runBatch's transaction, before any read.
      // tx.run retains the executor's own input, output, RLS, plan and pack checks on every page.
      const snapshot: ExecDeps = {
        ...deps,
        sessions: async (c, t) => {
          await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
          conn = c;
          return deps.sessions(c, t);
        },
      };
      async function render(tx: BatchTx) {
        const rights = new Set(await read<string[]>(tx, 'me.permissions', {}));
        if (input.kind === 'accountant') {
          if (!accountantRights.every((r) => rights.has(r))) throw new ApiError(403, 'forbidden_role');
          checkCaller(tx.session, gate(true), when);
        }
        rate(tx.session.userId);
        if (input.kind === 'list') {
          const permitted = lists.get(input.op)!.filter((c) => c.needs?.every((r) => rights.has(r)) ?? true);
          const columns = input.columns
            ? [...new Set(input.columns)].flatMap((id) => permitted.filter((c) => c.id === id))
            : permitted;
          if (!columns.length) throw new ApiError(400, 'invalid_input');
          const sheet = {
            name: input.lang === 'fr' ? 'Liste' : 'اللائحة',
            columns,
            rows: counted(pages(tx, input.op, input.query), count),
          };
          if (format === 'xlsx') return workbook([sheet], input.lang);
          // Spool row by row with backpressure; even a late failure (including audit) returns no partial file.
          dir = await mkdtemp(join(tmpdir(), 'mosaid-export-'));
          await pipeline(
            Readable.from(csv(sheet, input.lang)),
            createWriteStream(join(dir, 'list.csv'), { flags: 'wx', mode: 0o600 }),
          );
          return null;
        }
        const stamp = await header(conn, when);
        if (input.kind === 'report') {
          const data = input.report === 'assistant'
            ? await sentenceReport(tx, input.params, input.lang, stamp.today)
            : await reportData(tx, input.report, input.params, input.lang, stamp.today);
          count.rows = data.rows.length;
          if (count.rows > MAX_ROWS) tooLarge();
          if (input.format === 'pdf') {
            const paper = onLetterhead(input.report) ? (await conn.query<{ v: Parameters<typeof readLetterhead>[1] }>('SELECT app.company_letterhead() AS v'))[0]?.v : null;
            return reportPdf(data, input.report, input.lang, stamp, await readLetterhead(deps.files, paper));
          }
          const noteRows = (data.notes ?? []).map((note) => ({ [data.columns[0]!.id]: note }));
          return workbook(
            [
              {
                name: input.report === 'assistant' ? pick(input.lang, ['Rapport', 'تقرير']) : pick(input.lang, titles[input.report]),
                columns: data.columns,
                rows: [...data.rows, ...data.footerRows, ...noteRows],
                subtotals: false,
              },
            ],
            input.lang,
          );
        }
        const sheets = await accountantSheets(tx, input.from, input.to, input.lang, stamp, rights, count);
        return workbook(sheets, input.lang);
      }
      const result = await runBatch(
        snapshot,
        token,
        gate(false),
        {},
        async (tx) => ({
          session: tx.session,
          data: await render(tx),
        }),
        { commit: true, allowEntry: (e) => allowed.has(e.op.name) },
      );

      // A READ ONLY snapshot cannot append the audit event. Reauthenticate and commit it before delivery.
      await inTransaction(deps.pool, async (c) => {
        const { session } = await enterAsCaller(
          c,
          deps,
          token,
          gate(kind === 'accountant'),
          {},
          { allowWriteWhenReadOnly: true },
        );
        for (const field of ['companyId', 'userId', 'deviceId'] as const satisfies readonly (keyof Session)[]) {
          if (session[field] !== result.session[field]) throw new ApiError(401, 'no_session');
        }
        await c.query('SELECT app.log_export($1,$2,$3::jsonb,$4,$5,$6)', [
          kind,
          target,
          JSON.stringify(params),
          format,
          input.lang,
          count.rows,
        ]);
      });
      const date = moroccoDay(when);
      reply
        .header('Cache-Control', 'private, no-store')
        .header('X-Content-Type-Options', 'nosniff')
        .header('Content-Disposition', `attachment; filename="mosaid-${FILE_NAMES[target] ?? target}-${date}.${format}"`)
        .type(
          format === 'pdf'
            ? 'application/pdf'
            : format === 'csv'
              ? 'text/csv; charset=utf-8'
              : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        );
      reply.raw.once('finish', release);
      reply.raw.once('close', release);
      if (result.data) {
        delivering = true;
        return reply.send(result.data);
      }
      const stream = createReadStream(join(dir!, 'list.csv'));
      stream.once('end', release);
      stream.once('close', () => {
        void clean().catch((err) => req.log.error({ err }, 'export cleanup'));
      });
      delivering = true;
      return reply.send(stream);
    } finally {
      if (!delivering) await clean();
    }
  }
  for (const kind of ['list', 'report', 'accountant'] as const) {
    app.post('/v1/export/' + kind, { config: { rateLimit: { max: deps.ipMax, timeWindow: 60_000 } } }, (req, reply) => send(kind, req, reply));
  }
}
