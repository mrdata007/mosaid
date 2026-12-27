import { readFile } from 'node:fs/promises';
import type { Db } from '../../../db/src/db.js';
import { SILHOUETTE_PNG, SILHOUETTE_SHA256 } from '../files/silhouette.js';
import { copyTables, skippedTables } from './company-copy-policy.js';

export const identifier = (s: string) => '"' + s.replaceAll('"', '""') + '"';
const tableSql = (s: string) => (s.includes('.') ? s : 'public.' + s).split('.').map(identifier).join('.');
interface Column {
  name: string;
  type: string;
  identity: boolean;
  generated: boolean;
}
interface CatalogRow extends Column {
  schema: string;
  relation: string;
}
export type Catalog = Map<string, Column[]>;

export async function catalog(db: Db): Promise<Catalog> {
  const rows = await db.query<CatalogRow>(`
    SELECT n.nspname AS schema, t.relname AS relation, a.attname AS name, y.typname AS type,
           a.attidentity<>'' AS identity, a.attgenerated<>'' AS generated
      FROM pg_class t JOIN pg_namespace n ON n.oid=t.relnamespace
      JOIN pg_attribute a ON a.attrelid=t.oid JOIN pg_type y ON y.oid=a.atttypid
     WHERE t.relkind IN ('r','p') AND n.nspname IN ('public','app','auth','staff')
       AND a.attnum>0 AND NOT a.attisdropped ORDER BY 1,2,a.attnum`);
  const tables: Catalog = new Map();
  for (const r of rows) {
    const name = r.schema === 'public' ? r.relation : r.schema + '.' + r.relation;
    if (!tables.has(name)) tables.set(name, []);
    tables.get(name)!.push(r);
  }
  const reviewed = new Set<string>([...copyTables, ...Object.values(skippedTables).flat()]);
  for (const [name, cols] of tables) {
    if (
      !name.startsWith('auth.') &&
      !name.startsWith('staff.') &&
      cols.some((c) => c.name === 'company_id') &&
      !reviewed.has(name)
    ) {
      throw new Error('Unclassified company table: ' + name);
    }
  }
  for (const name of reviewed) if (!tables.has(name)) throw new Error('Missing company table: ' + name);
  return tables;
}

const sequenceTables = ['cash_movements', 'stock_movements', 'ledger_entries', 'payment_status_history'];
export async function prepareCopy(db: Db, source: string, target: string) {
  await db.query("SELECT set_config('app.copy_source',$1,true),set_config('app.copy_target',$2,true)", [source, target]);
  await db.exec(await readFile(new URL('./company-copy.sql', import.meta.url), 'utf8'));
  await db.query(
    `INSERT INTO copy_faces
    WITH paths AS (
      SELECT face_photo_path AS path FROM public.employees WHERE company_id=$1
      UNION SELECT face_photo_path FROM public.worker_proposals WHERE company_id=$1
      UNION SELECT u.face_photo_path FROM public.users u JOIN public.memberships m ON m.user_id=u.id WHERE m.company_id=$1
    )
    SELECT f.id FROM public.files f WHERE f.company_id=$1 AND (f.kind='face' OR EXISTS (SELECT FROM paths WHERE path='file:'||f.id))`,
    [source],
  );
  await db.query(
    `INSERT INTO copy_notices SELECT notice_id FROM public.tenders WHERE company_id=$1 AND notice_id IS NOT NULL
    UNION SELECT notice_id FROM public.tender_notice_marks WHERE company_id=$1
    UNION SELECT notice_id FROM public.tender_pv_revisions WHERE company_id=$1 AND notice_id IS NOT NULL
    UNION SELECT notice_id FROM public.tender_history_entries WHERE company_id=$1 AND notice_id IS NOT NULL`,
    [source],
  );
  await db.query(
    `INSERT INTO copy_silhouette SELECT gen_random_uuid(),gen_random_uuid() WHERE EXISTS (SELECT FROM copy_faces)
    OR EXISTS (SELECT FROM public.employees WHERE company_id=$1) OR EXISTS (SELECT FROM public.worker_proposals WHERE company_id=$1)`,
    [source],
  );
  for (const table of sequenceTables) {
    await db.query(
      `INSERT INTO copy_sequences SELECT $1, ordered.seq, nextval(pg_get_serial_sequence($1,'seq'))
      FROM (SELECT seq FROM ${tableSql(table)} WHERE company_id=$2 ORDER BY seq) ordered`,
      ['public.' + table, source],
    );
  }
}

export const nullFields: Record<string, string[]> = {
  companies: [
    'ai_consent_version',
    'ai_consent_by',
    'ai_consent_at',
    'voice_chat_notice',
    'voice_chat_by',
    'voice_chat_at',
    // text chat (0850): a real user's switch; the copy starts with it off (text_chat below)
    'text_chat_notice',
    'text_chat_by',
    'text_chat_at',
    // W5-7 (1250): a test copy starts with portal off and no public portal_code (avoids unique clash).
    'portal_code',
    // 1390: a test copy never carries the live company's subscription dates (they would make it read-only after its grace)
    'paid_until',
    'grace_until',
  ],
  // Payroll C2: the day rate is written from the pay terms (real pay); a test copy never carries it.
  employees: ['user_id', 'day_rate_centimes'],
  run_step_totals: ['daily_labour'],
  customers: ['salesperson_user_id'],
  opportunities: ['salesperson_user_id'],
  projects: ['manager_user_id'],
  tenders: ['responsible_user_id'],
  ledger_settings: ['live_at'],
  material_usages: ['device_id'],
  step_events: ['device_id'],
  import_refs: ['job_id'],
  inbox_items: ['ai_reserve_id', 'ai_reserved_at', 'ai_reserved_model', 'next_attempt_at'],
};
// Per-person wage cost (lead, C2 review of #210): an hourly cost reveals pay, and copies are read by automated
// test agents. Every copied column holding a person's rate or wage cost is 0, with the per-person amount derived
// from it (run_step_totals.labour_centimes = minutes x hourly cost). Run-level values already posted (finished
// goods stock value, ledger) are company totals and stay as they are.
export const zeroFields: Record<string, string[]> = {
  employees: ['hourly_cost_centimes'],
  timesheet_lines: ['hourly_cost_centimes'],
  step_events: ['hourly_cost_centimes'],
  run_step_totals: ['labour_centimes'],
};
// payroll_enabled (C2): pay data is never copied, so the copy starts with payroll off. 0972: payroll follows the plan,
// so the copy carries the owner's "off" instead (payroll_opt_out = true below); the retired payroll_enabled stays false.
const disabledCompany = ['ai_connectors_allowed', 'ai_drafts_allowed', 'voice_chat', 'voice_listening', 'voice_names', 'payroll_enabled', 'text_chat', 'inbox_public', 'customer_portal', 'team_chat'];
const contactText =
  /address|contact|note|description|body|summary|feedback|reason|message|architect|office|officer|label|sender|comment|title|text|name|source_ref/i;

function expression(table: string, c: Column): string {
  const name = c.name;
  const value = 's.' + identifier(name);
  if (name === 'company_id' || (table === 'companies' && name === 'id')) return '$2::uuid';
  if (table === 'companies' && name === 'name') return '$3::text';
  if (name === 'arf_prior_entry' && (table === 'companies' || table === 'suppliers')) {
    const party = table === 'companies' ? 'NULL::uuid' : 's.id';
    return `s.tax_certificate_date IS NULL AND app._cgi_arf_was_recorded($1,${party})`;
  }
  // inbox_items_check5: received / reading rows need next_attempt_at, which a copy never keeps (the reader must not
  // run on a test company). Such a row becomes failed with a reason, so it is visible and retried only by hand.
  if (table === 'inbox_items' && name === 'status')
    return `CASE WHEN ${value} IN ('received','reading') THEN 'failed' ELSE ${value} END`;
  if (table === 'inbox_items' && name === 'check_reason')
    return `CASE WHEN s.status IN ('received','reading') THEN 'copied_not_read' ELSE ${value} END`;
  if (nullFields[table]?.includes(name)) return 'NULL';
  // Only a production start carries an hourly rate. A finish or pause must keep its NULL.
  if (zeroFields[table]?.includes(name)) return `CASE WHEN ${value} IS NOT NULL THEN 0 END`;
  if ((table === 'companies' && disabledCompany.includes(name)) || (table === 'ledger_settings' && name === 'live'))
    return 'false';
  if (table === 'companies' && name === 'ai_vendors') return 'ARRAY[]::text[]';
  if (table === 'companies' && name === 'payroll_opt_out') return 'true';
  if (table === 'files' && name === 'key_id') return "CASE WHEN s.enc='none' THEN NULL ELSE (SELECT id FROM copy_key) END";
  if (table === 'bank_accounts' && name === 'rib_key_id') return '(SELECT id FROM copy_key)';
  if (table === 'bank_accounts' && name === 'rib_enc') return '(SELECT sealed FROM copy_ribs WHERE id=s.id)';
  // Older photo references can point at a file that was registered with a non-face kind.
  if (table === 'drive_document_versions' && (name === 'bytes' || name === 'sha256')) {
    const placeholder = name === 'bytes' ? String(SILHOUETTE_PNG.length) : "'" + SILHOUETTE_SHA256 + "'";
    return `CASE WHEN s.file_id IN (SELECT id FROM copy_faces) THEN ${placeholder} ELSE ${value} END`;
  }
  if (table === 'company_storage' && name === 'bytes_used') {
    return `greatest(0,${value} - (SELECT coalesce(sum(f.bytes),0) FROM public.files f JOIN copy_faces p ON p.id=f.id WHERE f.kind='drive'))`;
  }
  if (name === 'face_photo_path') return "(SELECT 'file:'||id FROM copy_silhouette)";
  if (name === 'file_id' || name === 'logo_file_id')
    return `CASE WHEN ${value} IN (SELECT id FROM copy_faces) THEN (SELECT id FROM copy_silhouette) ELSE pg_temp.copy_id(${value}) END`;
  // The copied budget survives without its excluded commercial calculation.
  if (table === 'project_budget_lines' && name === 'calc_line_id') return 'NULL::uuid';
  if (name === 'notice_id') return value; // Shared public Marchés publication.
  if (name === 'source_event' && table.startsWith('ledger_')) {
    return `CASE WHEN s.source_type='payment' AND ${value} ~ '^status:[0-9]+$' THEN
      (SELECT 'status:'||new_seq FROM copy_sequences WHERE rel='public.payment_status_history' AND old_seq=substr(${value},8)::bigint)
      ELSE pg_temp.copy_text(${value},false) END`;
  }
  // An import key can be a third-party UUID or a contact address. Only the latter needs masking.
  if (name === 'external_ref') return `pg_temp.copy_text(${value},true,false)`;
  if (['number', 'display_number', 'document_number', 'supplier_ref', 'reference'].includes(name)) return value;
  if (c.identity) return `(SELECT new_seq FROM copy_sequences WHERE rel='public.${table}' AND old_seq=${value})`;
  if (table === 'fiscal_periods' && name === 'lock_seq')
    return `CASE WHEN ${value} IS NOT NULL THEN coalesce(
    (SELECT max(new_seq) FROM copy_sequences WHERE rel='public.ledger_entries' AND old_seq<=${value}),0) END`;
  if (table === 'cost_basis_switches' && name === 'last_movement_seq')
    return `coalesce((SELECT max(new_seq) FROM copy_sequences WHERE rel='public.stock_movements' AND old_seq<=${value}),0)`;
  if (c.type === 'uuid') return `pg_temp.copy_id(${value})`;
  if (c.type === '_uuid')
    return `CASE WHEN ${value} IS NOT NULL THEN ARRAY(SELECT pg_temp.copy_id(x) FROM unnest(${value}) WITH ORDINALITY u(x,n) ORDER BY n) END`;
  if (c.type === '_text')
    return `CASE WHEN ${value} IS NOT NULL THEN ARRAY(SELECT pg_temp.copy_text(x,true) FROM unnest(${value}) WITH ORDINALITY u(x,n) ORDER BY n) END`;
  if (c.type === 'jsonb') return `pg_temp.copy_json(${value})`;
  if (name === 'email' || name === 'phone') return `pg_temp.copy_contact(${value},${name === 'email'})`;
  if (c.type === 'text' || c.type === 'varchar') return `pg_temp.copy_text(${value},${contactText.test(name)})`;
  return value;
}

function copyWhere(table: string): string {
  if (table === 'companies') return 's.id=$1';
  if (table === 'files') return 's.company_id=$1 AND NOT EXISTS (SELECT FROM copy_faces WHERE id=s.id) AND s.kind<>\'chat\'';
  if (table === 'rep_scopes' || table === 'discount_limits') return 's.company_id=$1 AND s.user_id IS NULL';
  // W5-5 (1220-1222): external inbox items (reference skipped inbox_upload_links) and HR-routed items
  // (sensitive HR docs / hr_drive_document_id) must never be copied into test company clones.
  if (table === 'inbox_items') return "s.company_id=$1 AND NOT s.external AND s.hr_gate<>'hr' AND s.hr_drive_document_id IS NULL";
  if (table === 'inbox_item_files')
    return "s.company_id=$1 AND EXISTS (SELECT 1 FROM public.inbox_items i WHERE i.company_id=s.company_id AND i.id=s.item_id AND NOT i.external AND i.hr_gate<>'hr' AND i.hr_drive_document_id IS NULL)";
  // 1579: capture_results.decided_by references memberships (no seat on a clone) and its CHECK ties decided_by to status/decided_at.
  // Keep only pending rows whose parent inbox_items row is copied; decided rows are dropped so clone status stays coherent.
  if (table === 'capture_results')
    return "s.company_id=$1 AND s.decided_by IS NULL AND EXISTS (SELECT 1 FROM public.inbox_items i WHERE i.company_id=s.company_id AND i.id=s.item_id AND NOT i.external AND i.hr_gate<>'hr' AND i.hr_drive_document_id IS NULL)";
  return 's.company_id=$1';
}

function insertSelect(table: string, catalog: Catalog): string {
  const cols = catalog.get(table)!.filter((c) => !c.generated);
  return `INSERT INTO ${tableSql(table)} (${cols.map((c) => identifier(c.name)).join(',')})
    OVERRIDING SYSTEM VALUE SELECT ${cols.map((c) => expression(table, c)).join(',')} FROM ${tableSql(table)} s WHERE ${copyWhere(table)}`;
}

// Replay a snapshot, not business actions (posting again would duplicate stock, ledger, audit and
// seed rows). Only the migrator, on one connection in one transaction, changes user trigger modes.
// PostgreSQL keeps enforcing PKs, CHECKs and FKs. Other writers wait during the final database copy;
// ordinary readers can continue. Rollback restores every trigger mode automatically.
export async function withoutBusinessTriggers<T>(db: Db, tables: string[], action: () => Promise<T>): Promise<T> {
  const triggers = await db.query<{ relation: string; name: string; mode: string }>(
    `SELECT format('%I.%I',n.nspname,t.relname) AS relation, g.tgname AS name, g.tgenabled AS mode
       FROM pg_trigger g JOIN pg_class t ON t.oid=g.tgrelid JOIN pg_namespace n ON n.oid=t.relnamespace
      WHERE NOT g.tgisinternal AND g.tgenabled IN ('O','A') AND (n.nspname||'.'||t.relname)=ANY($1::text[])
      ORDER BY n.nspname,t.relname,g.tgname`,
    [tables.map((t) => (t.includes('.') ? t : 'public.' + t))],
  );
  const alter = (restore: boolean) =>
    triggers
      .map(
        (t) =>
          `ALTER TABLE ${t.relation} ${
            restore ? (t.mode === 'A' ? 'ENABLE ALWAYS' : 'ENABLE') : 'DISABLE'
          } TRIGGER ${identifier(t.name)}`,
      )
      .join(';\n');
  if (triggers.length) await db.exec(alter(false));
  const result = await action();
  await db.exec('SET CONSTRAINTS ALL IMMEDIATE');
  if (triggers.length) await db.exec(alter(true));
  return result;
}

export async function copyBusinessRows(db: Db, tables: Catalog, source: string, target: string, name: string) {
  await db.query(insertSelect('companies', tables), [source, target, name]);
  await db.query("INSERT INTO app.test_companies(company_id, origin) VALUES ($1, 'clone')", [target]);
  await db.query(
    `INSERT INTO app.company_record_actors(company_id,user_id)
    SELECT $2::uuid,pg_temp.copy_id(user_id) FROM app.company_record_actors WHERE company_id=$1
    UNION ALL SELECT $2::uuid,actor FROM copy_silhouette`,
    [source, target],
  );
  await db.query('INSERT INTO public.company_file_keys(company_id,id,wrapped_key) SELECT $1,id,wrapped FROM copy_key', [target]);
  await db.query(
    `INSERT INTO public.files(company_id,id,kind,mime,bytes,sha256,created_by)
    SELECT $1,id,'face','image/png',$2,$3,actor FROM copy_silhouette`,
    [target, SILHOUETTE_PNG.length, SILHOUETTE_SHA256],
  );
  await db.query('INSERT INTO public.face_placeholders(company_id,file_id) SELECT $1,id FROM copy_silhouette', [target]);
  // FK checks see the complete statement, including cycles and self references. The application
  // never observes an intermediate row. Counts come from the inserts themselves.
  const ctes = copyTables.map((t, i) => `c${i} AS (${insertSelect(t, tables)} RETURNING 1)`);
  const counts = copyTables.map((t, i) => `SELECT '${t}' AS relation,count(*)::int AS rows FROM c${i}`);
  const rows = await db.query<{ relation: string; rows: number }>(`WITH ${ctes.join(',')} ${counts.join(' UNION ALL ')}`, [
    source,
    target,
  ]);
  // The check digest includes tenant-local UUIDs. Renew a digest only if it still matched the
  // source bill. A previously stale check must never authorize the current copy.
  await db.query(
    `UPDATE public.text_checks dst
        SET snapshot=jsonb_set(dst.snapshot,'{hash}',to_jsonb(app._supplier_invoice_content_hash(dst.subject_id)))
       FROM public.text_checks src
      WHERE src.company_id=$1 AND src.subject_type='supplier_invoice'
        AND dst.company_id=$2 AND dst.id=pg_temp.copy_id(src.id)
        AND src.snapshot->>'hash'=app._supplier_invoice_content_hash(src.subject_id)`,
    [source, target],
  );
  await db.query('INSERT INTO public.ai_budgets(company_id,monthly_limit_micro_usd) VALUES ($1,0)', [target]);
  await db.query(
    `INSERT INTO public.mail_settings(company_id,master_on,c1_on,c2_on,c3_on,i1_on,m1_on,m2_on)
    VALUES ($1,false,false,false,false,false,false,false)`,
    [target],
  );
  const [masked] = await db.query<{ count: number }>('SELECT count(*)::int AS count FROM copy_contacts');
  return { rows: Object.fromEntries([['companies', 1], ...rows.map((r) => [r.relation, r.rows])]), contacts: masked!.count };
}

export function deletionTables(tables: Catalog) {
  return [...tables.entries()]
    .filter(([name, cols]) => !name.startsWith('staff.') && cols.some((c) => c.name === 'company_id'))
    .map(([name]) => name);
}

export async function deleteBusinessRows(db: Db, tables: string[], target: string) {
  // Device secrets and refresh tokens have only a device FK. Personal identities and credentials
  // are global and may serve another company. Staff's independent operations journal is retained.
  await db.query(
    `DELETE FROM auth.connector_tokens WHERE device_id IN (SELECT id FROM public.enrolled_devices WHERE company_id=$1)`,
    [target],
  );
  await db.query(
    `DELETE FROM auth.device_secrets WHERE device_id IN (SELECT id FROM public.enrolled_devices WHERE company_id=$1)`,
    [target],
  );
  const ctes = tables.map((t, i) => `d${i} AS (DELETE FROM ${tableSql(t)} WHERE company_id=$1)`);
  await db.query(`WITH ${ctes.join(',')} DELETE FROM public.companies WHERE id=$1`, [target]);
}
