// Admin support & diagnostics (migration 1493): company activity radar, searchable staff journal, infrastructure pulse.
// Counts, dates and fixed metadata only: no document content ever crosses these schemas (strict objects).
// TODO(contract-index): add `export * from './admin-diagnostics.js';` to contract/src/index.ts (a shared file this branch
// does not edit); until then api and web import this file by its relative path.
import { z } from 'zod';

export const RADAR_TABS = ['all', 'active', 'at_risk', 'dormant'] as const;
export const RADAR_SORTS = ['name', 'last_login', 'invoices', 'quotes', 'stock', 'score', 'created'] as const;
export const RADAR_PAGE_SIZE = 50;

/** GET /admin/v1/diagnostics/companies?search=&tab=&sort=&dir=&page= */
export const AdminRadarQuery = z.strictObject({
  search: z.string().trim().max(100).optional(),
  tab: z.enum(RADAR_TABS).default('all'),
  sort: z.enum(RADAR_SORTS).default('created'),
  dir: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

export const AdminRadarRow = z.strictObject({
  id: z.string(),
  name: z.string(),
  status: z.string(),
  createdAt: z.string(),
  lastLoginAt: z.string().nullable(),
  invoices7d: z.number().int(),
  quotes7d: z.number().int(),
  stock7d: z.number().int(),
  /** 0-100, formula in db/migrations/1493_admin_diagnostics.sql (staff._radar_constants). */
  score: z.number().int(),
  flag: z.enum(['active', 'at_risk', 'dormant']),
});

export const AdminRadarAnswer = z.strictObject({
  total: z.number().int(),
  /** The one rule's window, from the database (staff._radar_constants): the page never hard-codes 7. */
  windowDays: z.number().int(),
  counts: z.strictObject({ all: z.number().int(), active: z.number().int(), atRisk: z.number().int(), dormant: z.number().int() }),
  rows: z.array(AdminRadarRow),
});

/** GET /admin/v1/diagnostics/audit?q=&action=&staffId=&companyId=&since=&until=&page= */
export const AdminAuditSearchQuery = z.strictObject({
  q: z.string().trim().max(100).optional(),
  action: z.string().regex(/^[a-z_]+(\.[a-z_]+)*$/).max(60).optional(),
  staffId: z.uuid().optional(),
  companyId: z.uuid().optional(),
  since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

export const AdminAuditSearchRow = z.strictObject({
  id: z.string(),
  at: z.string(),
  actor: z.enum(['staff', 'cli']),
  staffId: z.string().nullable(),
  staffEmail: z.string().nullable(),
  action: z.string(),
  companyId: z.string().nullable(),
  companyName: z.string().nullable(),
  target: z.string().nullable(),
  reason: z.string(),
  before: z.unknown(),
  after: z.unknown(),
  ip: z.string().nullable(),
  result: z.string(),
});
export const AdminAuditSearchAnswer = z.strictObject({ total: z.number().int(), rows: z.array(AdminAuditSearchRow) });

/** GET /admin/v1/diagnostics/audit/facets */
export const AdminAuditFacetsAnswer = z.strictObject({
  actions: z.array(z.string()),
  staff: z.array(z.strictObject({ id: z.string(), email: z.string() })),
  companies: z.array(z.strictObject({ id: z.string(), name: z.string() })),
});

export const INFRA_JOBS = ['backup', 'backup_check', 'purge_drive', 'purge_demo_requests', 'import_notices', 'health_beat', 'notice_reader', 'finance_agent'] as const;

/** Backup older than this many hours is shown red (a nightly job + margin). Mirrors the SQL (26 hours). */
export const BACKUP_STALE_HOURS = 26;

const Beat = z.strictObject({
  state: z.enum(['ok', 'failed', 'late', 'unknown']),
  at: z.string().nullable(),
  lastOkAt: z.string().nullable(),
  ageSeconds: z.number().int().nullable(),
});

/** GET /admin/v1/diagnostics/infra */
export const AdminInfraAnswer = z.strictObject({
  serverTime: z.string(),
  lastMigration: z.string().nullable(),
  databaseBytes: z.number().int(),
  /** null = nothing is reported by the server yet (the route is a stub). */
  backup: z
    .strictObject({
      state: z.enum(['ok', 'failed', 'stale', 'unknown']),
      at: z.string().nullable(),
      lastOkAt: z.string().nullable(),
      ageSeconds: z.number().int().nullable(),
      sizeBytes: z.number().int().nullable(),
      checksum: z.string().nullable(),
    })
    .nullable(),
  backupCheck: Beat.nullable(),
  jobs: z.array(
    z.strictObject({
      job: z.enum(INFRA_JOBS),
      state: z.enum(['ok', 'failed', 'late', 'unknown']),
      at: z.string().nullable(),
      ok: z.boolean().nullable(),
      detail: z.string().nullable(),
      lastOkAt: z.string().nullable(),
    }),
  ),
});
