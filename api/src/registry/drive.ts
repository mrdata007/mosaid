// Drive (0064, plan 2026-11-18-plan-new-apps.md §3). Reads are fixed SELECTs under row security
// (drive_documents / versions / tags follow app.drive_doc_visible: folder rule AND record rule) with
// the app permission checked once in a CTE; writes are one app.* definer call each. Declared guards
// are what the matrix test (setup-ops) sees for its sample bodies (folders without rules, a fresh
// document each time): reads drive.view, document writes drive.upload, folders / rules / tags / lock /
// bin drive.manage, the log audit.view.
//
// DRIVE_INTERNAL_ENTRIES: run only by the /v1/files routes (key of the company before an upload,
// the drive file row, open a file for download + its log line). Never reachable through /v1/op.
import {
  defineOp,
  driveDocumentsAggregate,
  driveDocumentsCreate,
  driveDocumentsDeletePermanently,
  driveDocumentsGet,
  driveDocumentsLink,
  driveDocumentsList,
  driveDocumentsLock,
  driveDocumentsMove,
  driveDocumentsNewVersion,
  driveDocumentsRename,
  driveDocumentsRestore,
  driveDocumentsSetDetails,
  driveDocumentsSetTags,
  driveDocumentsTrash,
  driveDocumentsUnlink,
  driveEventsList,
  driveFoldersArchive,
  driveActionsList,
  driveActionsSave,
  driveActionsRun,
  driveFoldersGet,
  driveFoldersList,
  driveFoldersMove,
  driveFoldersRoles,
  driveFoldersSave,
  driveFoldersSetAccess,
  DriveMime,
  driveRecordDocuments,
  driveRetention,
  driveSetRetention,
  driveTagsList,
  driveTagsSave,
  driveTagsSaveCategory,
  driveUsage,
  driveVersionsList,
  driveVersionsRestore,
  VAULT_DOC_TYPES,
  z,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, int, ok, pageOf, str } from '../rows.js';

const col = (rows: Record<string, unknown>[], name: string): unknown => rows[0]?.[name] ?? null;
const arr = (rows: Record<string, unknown>[], name: string): never => (Array.isArray(rows[0]?.[name]) ? rows[0]![name] : []) as never;

export const DRIVE_ENTRIES = [
  // ---- folders ----------------------------------------------------------------------------------
  registerOp(driveFoldersList, {
    sql: `WITH g AS (SELECT app.require_permission('drive.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_agg(jsonb_build_object(
                           'id', f.id, 'parentId', f.parent_id, 'name', f.name, 'position', f.position, 'systemKey', f.system_key,
                           'description', f.description, 'archived', f.archived, 'level', app.drive_level(f.id),
                           'documentCount', (SELECT count(*)::int FROM public.drive_documents d
                                              WHERE d.company_id = f.company_id AND d.folder_id = f.id AND d.trashed_at IS NULL))
                           || CASE WHEN app.drive_identity_type_required(f.id) THEN '{"identityTypeRequired":true}'::jsonb ELSE '{}'::jsonb END
                           ORDER BY f.parent_id NULLS FIRST, f.position, lower(f.name), f.id)
                    FROM public.drive_folders f
                   WHERE f.company_id = app.current_company_id() AND ($1::boolean OR NOT f.archived)) AS list
            FROM g`,
    params: (i) => [i.includeArchived],
    guard: { permission: 'drive.view' },
    map: (rows) => arr(rows, 'list'),
  }),

  // rulesFromFolderId: the nearest folder (itself, then parents) with rules; the rules table is
  // readable with drive.manage only, so it is null for everyone else.
  registerOp(driveFoldersGet, {
    sql: `WITH RECURSIVE g AS (SELECT app.require_permission('drive.view') AS ok),
          f AS (SELECT x.* FROM public.drive_folders x WHERE x.company_id = app.current_company_id() AND x.id = $1::uuid),
          up (id, parent_id, depth) AS (
            SELECT f.id, f.parent_id, 0 FROM f
            UNION ALL
            SELECT p.id, p.parent_id, u.depth + 1 FROM public.drive_folders p JOIN up u ON p.id = u.parent_id
             WHERE p.company_id = app.current_company_id() AND u.depth < 64
          ),
          rf AS (SELECT u.id FROM up u WHERE EXISTS (SELECT 1 FROM public.drive_folder_access a WHERE a.folder_id = u.id) ORDER BY u.depth LIMIT 1)
          SELECT g.ok IS NULL AS checked,
                 (SELECT jsonb_build_object(
                           'id', f.id, 'parentId', f.parent_id, 'name', f.name, 'position', f.position, 'systemKey', f.system_key,
                           'description', f.description, 'archived', f.archived, 'level', app.drive_level(f.id),
                           'documentCount', (SELECT count(*)::int FROM public.drive_documents d
                                              WHERE d.company_id = f.company_id AND d.folder_id = f.id AND d.trashed_at IS NULL),
                           'access', coalesce((SELECT json_agg(json_build_object('roleId', a.role_id, 'level', a.level, 'roleName', r.name)
                                                               ORDER BY lower(coalesce(r.name, '')), a.role_id)
                                                 FROM public.drive_folder_access a
                                                 LEFT JOIN public.company_roles r ON r.company_id = a.company_id AND r.id = a.role_id
                                                WHERE a.folder_id = f.id), '[]'::json),
                           'rulesFromFolderId', (SELECT rf.id FROM rf))
                           || CASE WHEN app.drive_identity_type_required(f.id) THEN '{"identityTypeRequired":true}'::jsonb ELSE '{}'::jsonb END
                    FROM f) AS folder
            FROM g`,
    params: (i) => [i.id],
    guard: { permission: 'drive.view' },
    map: (rows) => col(rows, 'folder') as never,
  }),

  registerOp(driveActionsList, {
    sql: `SELECT app.drive_workspace_actions($1,$2) AS list`,
    params: (i) => [i.folderId, i.config],
    guard: { anyOf: ['drive.manage', 'drive.upload'] },
    map: (rows) => arr(rows, 'list'),
  }),
  registerOp(driveActionsSave, {
    sql: `SELECT app.drive_save_workspace_action_once($1,$2,$3,$4,$5,$6,$7,$8)::text AS id`,
    params: (i) => [i.clientEventId, i.folderId, i.id, i.revision, i.label, i.destinationId, i.tagId, i.enabled],
    guard: { permission: 'drive.manage' },
    map: idOf,
  }),
  registerOp(driveActionsRun, {
    sql: `SELECT app.drive_run_workspace_action_once($1,$2,$3,$4)::text AS id`,
    params: (i) => [i.clientEventId, i.documentId, i.actionId, i.revision],
    guard: { permission: 'drive.upload' },
    map: idOf,
  }),

  registerOp(driveFoldersSave, {
    sql: `SELECT app.drive_save_folder_once($1, $2, $3, $4, $5, $6)::text AS id`,
    params: (i) => [i.clientEventId, i.id, i.parentId, i.name, i.description, i.position],
    guard: { permission: 'drive.manage' },
    map: idOf,
  }),
  registerOp(driveFoldersMove, {
    sql: `SELECT app.drive_move_folder($1, $2)`,
    params: (i) => [i.id, i.parentId],
    guard: { permission: 'drive.manage' },
    map: ok,
  }),
  registerOp(driveFoldersArchive, {
    sql: `SELECT app.drive_archive_folder($1, $2)`,
    params: (i) => [i.id, i.archived],
    guard: { permission: 'drive.manage' },
    map: ok,
  }),
  registerOp(driveFoldersSetAccess, {
    sql: `SELECT app.drive_set_folder_access($1, $2::jsonb)`,
    params: (i) => [i.folderId, JSON.stringify(i.rules.map((r) => ({ role_id: r.roleId, level: r.level })))],
    guard: { permission: 'drive.manage' },
    map: ok,
  }),
  // 1156 (Issue #115): active non-owner roles for the folder-access picker (drive.manage only; no permission codes).
  registerOp(driveFoldersRoles, {
    sql: `SELECT id::text AS id, name FROM app.drive_access_roles()`,
    params: () => [],
    guard: { permission: 'drive.manage' },
    map: (rows) => rows.map((r) => ({ id: str(r.id), name: str(r.name) })),
  }),

  // ---- documents --------------------------------------------------------------------------------
  // $1 filters, $2 groupBy, $3 search field, $4 search text, $5 sort field, $6 sort dir, $7 offset,
  // $8 limit, $9 folderId, $10 tagIds (deduplicated), $11 linked type, $12 linked id, $13 / $14 open
  // one group, $15 docType (null = all), $16 vault doc types (null = no vault filter). Today = Casablanca calendar day.
  registerOp(driveDocumentsList, {
    sql: `WITH g AS (SELECT app.require_permission('drive.view') AS ok),
          td AS (SELECT (now() AT TIME ZONE 'Africa/Casablanca')::date AS d),
          base AS (
            SELECT d.id, d.folder_id, d.name, d.current_version, d.owner_id, d.linked_type, d.linked_id, d.source, d.doc_type,
                   d.issued_on, d.expires_on, d.locked, d.trashed_at, d.created_at, d.updated_at,
                   v.file_id, f.mime, v.bytes AS size_bytes, fo.name AS folder_name, u.display_name AS owner_name,
                   CASE WHEN d.expires_on IS NULL THEN NULL
                        WHEN d.expires_on < (SELECT td.d FROM td) THEN 'expired'
                        WHEN d.expires_on <= (SELECT td.d FROM td) + 30 THEN 'soon'
                        ELSE 'valid' END AS expiry_state
              FROM public.drive_documents d
              JOIN public.drive_document_versions v ON v.company_id = d.company_id AND v.document_id = d.id AND v.version_no = d.current_version
              JOIN public.files f ON f.company_id = v.company_id AND f.id = v.file_id
              LEFT JOIN public.drive_folders fo ON fo.company_id = d.company_id AND fo.id = d.folder_id
              LEFT JOIN public.users u ON u.id = d.owner_id
             WHERE d.company_id = app.current_company_id()
               AND (CASE WHEN 'trashed' = ANY ($1::text[]) THEN d.trashed_at IS NOT NULL ELSE d.trashed_at IS NULL END)
               AND (NOT 'mine' = ANY ($1::text[]) OR d.owner_id = app.current_user_id())
               AND (NOT 'locked' = ANY ($1::text[]) OR d.locked)
               AND (NOT ($1::text[] && ARRAY['linked', 'unlinked'])
                    OR ('linked' = ANY ($1::text[]) AND d.linked_id IS NOT NULL) OR ('unlinked' = ANY ($1::text[]) AND d.linked_id IS NULL))
               AND (NOT ($1::text[] && ARRAY['expiring', 'expired'])
                    OR ('expiring' = ANY ($1::text[]) AND d.expires_on >= (SELECT td.d FROM td) AND d.expires_on <= (SELECT td.d FROM td) + 30)
                    OR ('expired' = ANY ($1::text[]) AND d.expires_on < (SELECT td.d FROM td)))
               AND ($9::uuid IS NULL OR d.folder_id = $9::uuid)
               AND (cardinality($10::uuid[]) = 0
                    OR (SELECT count(*) FROM public.drive_document_tags t WHERE t.document_id = d.id AND t.tag_id = ANY ($10::uuid[])) = cardinality($10::uuid[]))
               AND ($11::text IS NULL OR (d.linked_type::text = $11::text AND d.linked_id = $12::uuid))
               AND ($15::text IS NULL OR d.doc_type = $15::text)
               AND ($16::text[] IS NULL OR d.doc_type = ANY ($16::text[]))
               AND ($3::text IS NULL OR ($3::text = 'name' AND strpos(lower(d.name), lower($4::text)) > 0))
          ),
          keyed AS (
            SELECT b.*, CASE $2::text WHEN 'folder' THEN b.folder_id::text WHEN 'owner' THEN b.owner_id::text
                                      WHEN 'doc_type' THEN b.doc_type WHEN 'expiry' THEN b.expiry_state END AS gkey,
                        CASE $2::text WHEN 'folder' THEN b.folder_name WHEN 'owner' THEN b.owner_name
                                      WHEN 'doc_type' THEN b.doc_type WHEN 'expiry' THEN b.expiry_state END AS glabel
              FROM base b
          ),
          filtered AS (SELECT k.* FROM keyed k WHERE NOT $13::boolean OR ($2::text IS NOT NULL AND k.gkey IS NOT DISTINCT FROM $14::text)),
          ranked AS (
            SELECT b.*, row_number() OVER (ORDER BY
                     CASE WHEN $5::text = 'name' AND $6::text = 'asc' THEN lower(b.name) END ASC,
                     CASE WHEN $5::text = 'name' AND $6::text = 'desc' THEN lower(b.name) END DESC,
                     CASE WHEN $5::text = 'created' AND $6::text = 'asc' THEN b.created_at END ASC,
                     CASE WHEN $5::text = 'created' AND $6::text = 'desc' THEN b.created_at END DESC,
                     CASE WHEN $5::text = 'updated' AND $6::text = 'asc' THEN b.updated_at END ASC,
                     CASE WHEN $5::text = 'updated' AND $6::text = 'desc' THEN b.updated_at END DESC,
                     CASE WHEN $5::text = 'expires' AND $6::text = 'asc' THEN b.expires_on END ASC NULLS LAST,
                     CASE WHEN $5::text = 'expires' AND $6::text = 'desc' THEN b.expires_on END DESC NULLS LAST,
                     lower(b.name), b.id) AS rn
              FROM filtered b
          ),
          page AS MATERIALIZED (SELECT r.* FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int)
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM filtered) AS total,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', NULL, 'ttcCentimes', NULL) FROM filtered) AS totals,
                 (SELECT json_agg(json_build_object(
                           'id', r.id, 'folderId', r.folder_id, 'folderName', r.folder_name, 'name', r.name,
                           'currentVersion', r.current_version, 'fileId', r.file_id, 'mime', r.mime, 'bytes', r.size_bytes,
                           'ownerId', r.owner_id, 'ownerName', r.owner_name, 'linkedType', r.linked_type, 'linkedId', r.linked_id,
                           'linkedRecordState', app.drive_linked_state(app.current_company_id(), r.linked_type, r.linked_id),
                           'deletable', CASE WHEN r.linked_type IS NULL AND r.linked_id IS NULL THEN r.trashed_at IS NOT NULL
                                             ELSE app.drive_doc_deletable(app.current_company_id(), r.linked_type, r.linked_id) END,
                           'source', r.source, 'docType', r.doc_type, 'issuedOn', r.issued_on, 'expiresOn', r.expires_on,
                           'expiryState', r.expiry_state, 'locked', r.locked, 'trashedAt', r.trashed_at,
                           'createdAt', r.created_at, 'updatedAt', r.updated_at,
                           'tagIds', coalesce((SELECT json_agg(t.tag_id ORDER BY t.tag_id) FROM public.drive_document_tags t WHERE t.document_id = r.id), '[]'::json))
                           ORDER BY r.rn)
                    FROM page r) AS list,
                 (SELECT json_agg(json_build_object('key', x.gkey, 'label', x.glabel, 'count', x.n, 'htCentimes', NULL, 'ttcCentimes', NULL)
                                  ORDER BY x.glabel NULLS LAST, x.gkey)
                    FROM (SELECT k.gkey, min(k.glabel) AS glabel, count(*)::int AS n FROM keyed k WHERE $2::text IS NOT NULL GROUP BY k.gkey) x) AS groups
            FROM g`,
    params: (i) => [
      i.filters,
      i.groupBy,
      i.search?.field ?? null,
      i.search?.text ?? null,
      i.sort.field,
      i.sort.dir,
      i.offset,
      i.limit,
      i.folderId,
      [...new Set(i.tagIds)],
      i.linked?.recordType ?? null,
      i.linked?.recordId ?? null,
      i.groupKey !== null,
      i.groupKey?.value ?? null,
      i.docType,
      i.anyVaultType ? [...VAULT_DOC_TYPES] : null,
    ],
    guard: { permission: 'drive.view' },
    map: pageOf,
  }),

  registerOp(driveDocumentsAggregate, {
    sql: `WITH g AS (SELECT app.require_permission('drive.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_agg(json_build_object('folderId', x.folder_id, 'count', x.n) ORDER BY x.folder_id)
                    FROM (SELECT d.folder_id, count(*)::int AS n FROM public.drive_documents d
                           WHERE d.company_id = app.current_company_id() AND (d.trashed_at IS NOT NULL) = $1::boolean
                           GROUP BY d.folder_id) x) AS list
            FROM g`,
    params: (i) => [i.trashed],
    guard: { permission: 'drive.view' },
    map: (rows) => arr(rows, 'list'),
  }),

  registerOp(driveDocumentsGet, {
    sql: `WITH g AS (SELECT app.require_permission('drive.view') AS ok),
          td AS (SELECT (now() AT TIME ZONE 'Africa/Casablanca')::date AS d),
          r AS (
            SELECT d.*, v.file_id, f.mime, v.bytes AS size_bytes, fo.name AS folder_name, u.display_name AS owner_name
              FROM public.drive_documents d
              JOIN public.drive_document_versions v ON v.company_id = d.company_id AND v.document_id = d.id AND v.version_no = d.current_version
              JOIN public.files f ON f.company_id = v.company_id AND f.id = v.file_id
              LEFT JOIN public.drive_folders fo ON fo.company_id = d.company_id AND fo.id = d.folder_id
              LEFT JOIN public.users u ON u.id = d.owner_id
             WHERE d.company_id = app.current_company_id() AND d.id = $1::uuid
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_build_object(
                           'id', r.id, 'folderId', r.folder_id, 'folderName', r.folder_name, 'name', r.name,
                           'currentVersion', r.current_version, 'fileId', r.file_id, 'mime', r.mime, 'bytes', r.size_bytes,
                           'ownerId', r.owner_id, 'ownerName', r.owner_name, 'linkedType', r.linked_type, 'linkedId', r.linked_id,
                           'linkedRecordState', app.drive_linked_state(app.current_company_id(), r.linked_type, r.linked_id),
                           'deletable', CASE WHEN r.linked_type IS NULL AND r.linked_id IS NULL THEN r.trashed_at IS NOT NULL
                                             ELSE app.drive_doc_deletable(app.current_company_id(), r.linked_type, r.linked_id) END,
                           'source', r.source, 'docType', r.doc_type, 'issuedOn', r.issued_on, 'expiresOn', r.expires_on,
                           'expiryState', CASE WHEN r.expires_on IS NULL THEN NULL
                                               WHEN r.expires_on < (SELECT td.d FROM td) THEN 'expired'
                                               WHEN r.expires_on <= (SELECT td.d FROM td) + 30 THEN 'soon' ELSE 'valid' END,
                           'locked', r.locked, 'trashedAt', r.trashed_at, 'createdAt', r.created_at, 'updatedAt', r.updated_at,
                           'tagIds', coalesce((SELECT json_agg(t.tag_id ORDER BY t.tag_id) FROM public.drive_document_tags t WHERE t.document_id = r.id), '[]'::json),
                           'canWrite', app.has_permission('drive.upload') AND app.drive_level(r.folder_id) = 'write'
                                       AND r.trashed_at IS NULL AND NOT r.locked,
                           'canManage', app.has_permission('drive.manage'))
                    FROM r) AS doc
            FROM g`,
    params: (i) => [i.id],
    guard: { permission: 'drive.view' },
    map: (rows) => col(rows, 'doc') as never,
  }),

  registerOp(driveDocumentsCreate, {
    sql: `SELECT app.drive_create_document_once($1, $2, $3, $4, $5, $6, $7, $8, $9)::text AS id`,
    params: (i) => [i.clientEventId, i.folderId, i.name, i.fileId, i.linked?.recordType ?? null, i.linked?.recordId ?? null, i.docType, i.issuedOn, i.expiresOn],
    guard: { permission: 'drive.upload' },
    map: idOf,
  }),
  registerOp(driveDocumentsNewVersion, {
    sql: `SELECT app.drive_new_version_once($1, $2, $3, $4) AS version_no`,
    params: (i) => [i.clientEventId, i.documentId, i.fileId, i.note],
    guard: { permission: 'drive.upload' },
    map: (rows) => ({ versionNo: int(rows[0]?.version_no) }),
  }),
  registerOp(driveDocumentsRename, {
    sql: `SELECT app.drive_rename_document($1, $2)`,
    params: (i) => [i.id, i.name],
    guard: { permission: 'drive.upload' },
    map: ok,
  }),
  registerOp(driveDocumentsSetDetails, {
    sql: `SELECT app.drive_set_document_details($1, $2, $3, $4)`,
    params: (i) => [i.id, i.docType, i.issuedOn, i.expiresOn],
    guard: { permission: 'drive.upload' },
    map: ok,
  }),
  registerOp(driveDocumentsMove, {
    sql: `SELECT app.drive_move_document($1, $2)`,
    params: (i) => [i.id, i.folderId],
    guard: { permission: 'drive.upload' },
    map: ok,
  }),
  registerOp(driveDocumentsSetTags, {
    sql: `SELECT app.drive_set_document_tags($1, $2::uuid[])`,
    params: (i) => [i.id, i.tagIds],
    guard: { permission: 'drive.upload' },
    map: ok,
  }),
  registerOp(driveDocumentsLink, {
    sql: `SELECT app.drive_link_document($1, $2, $3)`,
    params: (i) => [i.id, i.recordType, i.recordId],
    guard: { permission: 'drive.upload' },
    map: ok,
  }),
  registerOp(driveDocumentsUnlink, {
    sql: `SELECT app.drive_unlink_document($1)`,
    params: (i) => [i.id],
    guard: { permission: 'drive.upload' },
    map: ok,
  }),
  registerOp(driveDocumentsLock, {
    sql: `SELECT app.drive_lock_document($1, $2)`,
    params: (i) => [i.id, i.locked],
    guard: { permission: 'drive.manage' },
    map: ok,
  }),
  registerOp(driveDocumentsTrash, {
    sql: `SELECT app.drive_trash_document($1)`,
    params: (i) => [i.id],
    guard: { permission: 'drive.manage' },
    map: ok,
  }),
  registerOp(driveDocumentsRestore, {
    sql: `SELECT app.drive_restore_document($1)`,
    params: (i) => [i.id],
    guard: { permission: 'drive.manage' },
    map: ok,
  }),
  // 0107: deliberate permanent delete of a document of a cancelled record (drive.manage + PIN).
  registerOp(driveDocumentsDeletePermanently, {
    sql: `SELECT app.drive_delete_permanently($1, $2, $3)`,
    params: (i) => [i.id, i.confirmPermanent, i.clientEventId ?? null],
    guard: { permission: 'drive.manage' },
    map: ok,
  }),

  // ---- versions ---------------------------------------------------------------------------------
  registerOp(driveVersionsList, {
    sql: `WITH g AS (SELECT app.require_permission('drive.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_agg(json_build_object(
                           'versionNo', v.version_no, 'fileId', v.file_id, 'mime', f.mime, 'bytes', v.bytes, 'sha256', v.sha256,
                           'note', v.note, 'restoredFrom', v.restored_from, 'createdBy', v.created_by, 'createdByName', u.display_name,
                           'createdAt', v.created_at) ORDER BY v.version_no DESC)
                    FROM public.drive_document_versions v
                    JOIN public.files f ON f.company_id = v.company_id AND f.id = v.file_id
                    LEFT JOIN public.users u ON u.id = v.created_by
                   WHERE v.company_id = app.current_company_id() AND v.document_id = $1::uuid) AS list
            FROM g`,
    params: (i) => [i.documentId],
    guard: { permission: 'drive.view' },
    map: (rows) => arr(rows, 'list'),
  }),
  registerOp(driveVersionsRestore, {
    sql: `SELECT app.drive_restore_version_once($1, $2, $3) AS version_no`,
    params: (i) => [i.clientEventId, i.documentId, i.versionNo],
    guard: { permission: 'drive.upload' },
    map: (rows) => ({ versionNo: int(rows[0]?.version_no) }),
  }),

  // ---- tags -------------------------------------------------------------------------------------
  registerOp(driveTagsList, {
    sql: `WITH g AS (SELECT app.require_permission('drive.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_agg(json_build_object(
                           'id', c.id, 'name', c.name, 'folderId', c.folder_id, 'position', c.position,
                           'tags', coalesce((SELECT json_agg(json_build_object('id', t.id, 'name', t.name, 'color', t.color, 'position', t.position)
                                                             ORDER BY t.position, lower(t.name), t.id)
                                               FROM public.drive_tags t WHERE t.company_id = c.company_id AND t.category_id = c.id), '[]'::json))
                           ORDER BY c.position, lower(c.name), c.id)
                    FROM public.drive_tag_categories c WHERE c.company_id = app.current_company_id()) AS list
            FROM g`,
    params: () => [],
    guard: { permission: 'drive.view' },
    map: (rows) => arr(rows, 'list'),
  }),
  registerOp(driveTagsSave, {
    sql: `SELECT app.drive_save_tag($1, $2, $3, $4, $5)::text AS id`,
    params: (i) => [i.id, i.categoryId, i.name, i.color, i.position],
    guard: { permission: 'drive.manage' },
    map: idOf,
  }),
  registerOp(driveTagsSaveCategory, {
    sql: `SELECT app.drive_save_tag_category($1, $2, $3, $4)::text AS id`,
    params: (i) => [i.id, i.name, i.folderId, i.position],
    guard: { permission: 'drive.manage' },
    map: idOf,
  }),

  // ---- log, usage, record -----------------------------------------------------------------------
  // limit + 1 rows: the map tells hasMore.
  registerOp(driveEventsList, {
    sql: `WITH g AS (SELECT app.require_permission('audit.view') AS ok)
          SELECT g.ok IS NULL AS checked, $5::int AS req,
                 (SELECT json_agg(json_build_object(
                           'seq', x.seq::text, 'at', x.at, 'userId', x.user_id, 'userName', x.user_name, 'action', x.action,
                           'documentId', x.document_id, 'folderId', x.folder_id, 'versionNo', x.version_no, 'detail', x.detail) ORDER BY x.seq DESC)
                    FROM (SELECT e.*, u.display_name AS user_name
                            FROM public.drive_events e
                            LEFT JOIN public.users u ON u.id = e.user_id
                           WHERE e.company_id = app.current_company_id()
                             AND ($1::uuid IS NULL OR e.document_id = $1::uuid)
                             AND ($2::uuid IS NULL OR e.folder_id = $2::uuid)
                             AND ($3::bigint IS NULL OR e.seq < $3::bigint)
                           ORDER BY e.seq DESC
                           LIMIT $4::int) x) AS list
            FROM g`,
    params: (i) => [i.documentId, i.folderId, i.beforeSeq, i.limit + 1, i.limit],
    guard: { permission: 'audit.view' },
    map: (rows) => {
      const list = arr(rows, 'list') as unknown[];
      const req = int(rows[0]?.req);
      return { rows: list.slice(0, req) as never, hasMore: list.length > req };
    },
  }),
  registerOp(driveUsage, {
    sql: `SELECT bytes_used::text AS bytes_used, quota_bytes::text AS quota_bytes FROM app.drive_usage()`,
    params: () => [],
    guard: { permission: 'drive.view' },
    map: (rows) => ({ bytesUsed: int(rows[0]?.bytes_used), quotaBytes: int(rows[0]?.quota_bytes) }),
  }),
  // Row security already hides a document whose record the caller may not see (and every document of
  // a record of another company): an unknown, foreign or hidden record answers { count: 0, rows: [] }.
  registerOp(driveRecordDocuments, {
    sql: `WITH g AS (SELECT app.require_permission('drive.view') AS ok),
          td AS (SELECT (now() AT TIME ZONE 'Africa/Casablanca')::date AS d),
          base AS (
            SELECT d.*, v.file_id, f.mime, v.bytes AS size_bytes, fo.name AS folder_name, u.display_name AS owner_name
              FROM public.drive_documents d
              JOIN public.drive_document_versions v ON v.company_id = d.company_id AND v.document_id = d.id AND v.version_no = d.current_version
              JOIN public.files f ON f.company_id = v.company_id AND f.id = v.file_id
              LEFT JOIN public.drive_folders fo ON fo.company_id = d.company_id AND fo.id = d.folder_id
              LEFT JOIN public.users u ON u.id = d.owner_id
             WHERE d.company_id = app.current_company_id() AND d.trashed_at IS NULL
               AND d.linked_type::text = $1::text AND d.linked_id = $2::uuid
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM base) AS total,
                 (SELECT json_agg(x.j ORDER BY x.updated_at DESC, x.id)
                    FROM (SELECT r.id, r.updated_at, json_build_object(
                           'id', r.id, 'folderId', r.folder_id, 'folderName', r.folder_name, 'name', r.name,
                           'currentVersion', r.current_version, 'fileId', r.file_id, 'mime', r.mime, 'bytes', r.size_bytes,
                           'ownerId', r.owner_id, 'ownerName', r.owner_name, 'linkedType', r.linked_type, 'linkedId', r.linked_id,
                           'linkedRecordState', app.drive_linked_state(app.current_company_id(), r.linked_type, r.linked_id),
                           -- 0242 (T11-001): the same rule as drive_documents.list / .get (unlinked: only in the bin).
                           'deletable', CASE WHEN r.linked_type IS NULL AND r.linked_id IS NULL THEN r.trashed_at IS NOT NULL
                                             ELSE app.drive_doc_deletable(app.current_company_id(), r.linked_type, r.linked_id) END,
                           'source', r.source, 'docType', r.doc_type, 'issuedOn', r.issued_on, 'expiresOn', r.expires_on,
                           'expiryState', CASE WHEN r.expires_on IS NULL THEN NULL
                                               WHEN r.expires_on < (SELECT td.d FROM td) THEN 'expired'
                                               WHEN r.expires_on <= (SELECT td.d FROM td) + 30 THEN 'soon' ELSE 'valid' END,
                           'locked', r.locked, 'trashedAt', r.trashed_at, 'createdAt', r.created_at, 'updatedAt', r.updated_at,
                           'tagIds', coalesce((SELECT json_agg(t.tag_id ORDER BY t.tag_id) FROM public.drive_document_tags t WHERE t.document_id = r.id), '[]'::json)) AS j
                            FROM base r ORDER BY r.updated_at DESC, r.id LIMIT 80) x) AS list
            FROM g`,
    params: (i) => [i.recordType, i.recordId],
    guard: { permission: 'drive.view' },
    map: (rows) => ({ count: int(rows[0]?.total), rows: arr(rows, 'list') }),
  }),  // 0101 keeping periods: read by Drive users; changed by the owner only (the database says
  // forbidden_role to anyone else), fresh PIN (contract stepUp).
  registerOp(driveRetention, {
    sql: `SELECT app.drive_retention() AS v`,
    params: () => [],
    guard: { permission: 'drive.view' },
    map: (rows) => {
      const v = (rows[0]?.v ?? {}) as Record<string, unknown>;
      return { binDays: int(v.binDays), refusedPhotoDays: int(v.refusedPhotoDays), leftWorkerMonths: int(v.leftWorkerMonths), unattachedHours: int(v.unattachedHours) };
    },
  }),
  registerOp(driveSetRetention, {
    sql: `SELECT app.set_drive_retention($1::jsonb) AS done`,
    params: (i) => [
      JSON.stringify({
        ...(i.binDays === undefined ? {} : { bin_days: i.binDays }),
        ...(i.refusedPhotoDays === undefined ? {} : { refused_photo_days: i.refusedPhotoDays }),
        ...(i.leftWorkerMonths === undefined ? {} : { left_worker_months: i.leftWorkerMonths }),
        ...(i.unattachedHours === undefined ? {} : { unattached_hours: i.unattachedHours }),
      }),
    ],
    guard: 'owner',
    map: ok,
  }),
];

// ---- internal (file routes) ---------------------------------------------------------------------

/** The company's data key before an upload (the server's candidate is stored only if it has none). */
export const filesDriveKey = defineOp({
  name: 'files.drive_key',
  input: z.strictObject({ candidateId: z.uuid(), candidateWrapped: z.string().min(1).max(300) }),
  output: z.strictObject({ keyId: z.uuid(), wrappedKey: z.string(), companyId: z.uuid() }),
});
/** The drive file row (enc aesgcm-v1 with the company's key), as the caller. */
export const filesRegisterDrive = defineOp({
  name: 'files.register_drive',
  input: z.strictObject({ id: z.uuid(), mime: DriveMime, bytes: z.number().int(), sha256: z.string().regex(/^[0-9a-f]{64}$/), keyId: z.uuid() }),
  output: z.strictObject({ id: z.uuid(), companyId: z.uuid() }),
});
/**
 * 0101: the Checker's photo of a waiting worker_identity check ('id' = the ID card, a Drive file:
 * wrapped key + one log line; 'face' = the plain face photo). text.check; else not_found.
 */
export const filesOpenCheckPhoto = defineOp({
  name: 'files.open_check_photo',
  input: z.strictObject({ checkId: z.uuid(), which: z.enum(['id', 'face']) }),
  output: z.strictObject({
    fileId: z.uuid(),
    companyId: z.uuid(),
    mime: z.string(),
    bytes: z.number().int(),
    enc: z.string(),
    keyId: z.uuid().nullable(),
    wrappedKey: z.string().nullable(),
    name: z.string(),
  }).nullable(),
});
/** One download: the visible version's document, its log line, the wrapped key. */
export const filesOpenDrive = defineOp({
  name: 'files.open_drive',
  input: z.strictObject({ id: z.uuid() }),
  output: z.strictObject({ keyId: z.uuid(), wrappedKey: z.string(), documentId: z.uuid(), versionNo: z.number().int(), name: z.string() }),
});

export const DRIVE_INTERNAL_ENTRIES = [
  registerOp(filesDriveKey, {
    sql: `SELECT * FROM app.drive_upload_key($1, $2)`,
    params: (i) => [i.candidateId, i.candidateWrapped],
    guard: { permission: 'drive.upload' },
    map: (rows) => ({ keyId: str(rows[0]?.key_id), wrappedKey: str(rows[0]?.wrapped_key), companyId: str(rows[0]?.company_id) }),
  }),
  registerOp(filesRegisterDrive, {
    sql: `SELECT app.register_file($1::uuid, 'drive', $2::text, $3::integer, $4::text, 'aesgcm-v1', $5::uuid)::text AS id,
                 app.current_company_id()::text AS company_id`,
    params: (i) => [i.id, i.mime, i.bytes, i.sha256, i.keyId],
    guard: { permission: 'drive.upload' },
    map: (rows) => ({ id: str(rows[0]?.id), companyId: str(rows[0]?.company_id) }),
  }),
  registerOp(filesOpenCheckPhoto, {
    sql: `SELECT * FROM app.worker_check_photo($1, $2)`,
    params: (i) => [i.checkId, i.which],
    guard: { permission: 'text.check' },
    map: (rows) => {
      const r = rows[0];
      if (!r) return null;
      return {
        fileId: str(r.file_id),
        companyId: str(r.company_id),
        mime: str(r.mime),
        bytes: int(r.bytes),
        enc: str(r.enc),
        keyId: r.key_id == null ? null : str(r.key_id),
        wrappedKey: r.wrapped_key == null ? null : str(r.wrapped_key),
        name: str(r.name),
      };
    },
  }),
  registerOp(filesOpenDrive, {
    sql: `SELECT * FROM app.drive_open_file($1)`,
    params: (i) => [i.id],
    guard: { permission: 'drive.view' },
    map: (rows) => {
      const r = rows[0] ?? {};
      return { keyId: str(r.key_id), wrappedKey: str(r.wrapped_key), documentId: str(r.document_id), versionNo: int(r.version_no), name: str(r.name) };
    },
  }),
];
