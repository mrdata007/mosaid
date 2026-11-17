# Plan 4b appendix — Chatter (W12): data, permissions, operations

By Fable (delegated by Ali). Reference: `replica/odoo-catalogue/00-global.md` G-22, `ventes.md` V-03-chatter, V-01-activity, V-01-actpop. Rules: `db/README.md` (never a role name in SQL; permission lists; audit lists). **Builder: read the real `audit_log` columns, `files` policy and `create_company` seeding before writing SQL; where they differ from what is assumed here, stop and report.**

## For Ali — 4 lines

1. Under every record (quote, order, invoice, customer, …) the team gets what they know from today's ERP: internal notes, to-dos with a date and a person ("Activités"), who follows the record, and the history of changes.
2. Whoever may see a record may read what is under it. Writing notes and to-dos is a tick the CEO gives per role (on by default for office roles, off for workers and drivers).
3. The history never shows costs, wages or margins to someone who may not see them.
4. "Envoyer un message" (e-mail to the customer) and WhatsApp stay off. No cost, no new service.

## 1. Scope

| Part of Odoo's chatter | W12a (build now) | Later |
|---|---|---|
| Note ("Enregistrer une note interne…", Publier) | live | — |
| Activités (Planifier une activité, done, cancel, reschedule; clock in lists; systray counter; popover) | live | activity *view* (records × types matrix) with W14 |
| Tracking lines ("Devis → Bon de commande (Statut)") | live, read from the audit trail | — |
| Followers (count, Suivre / Abonné(e), add / remove) | live, **internal users only** | notifications to followers |
| Rechercher des messages | live (search in note text) | — |
| Paperclip (attachments) | stub | W12b, design in §7, needs its own security review (it changes who can read a file) |
| Envoyer un message, e-mail wizard, "À : client" | **stub** (Ali's OK + a mail service needed) | — |
| WhatsApp button, Emojis, Éditeur avancé, activity types tied to other products (Vente incitative, Demander une signature, Approuver), Plans d'activité | drop | — |

## 2. Record types

One enum `chatter_record_type`. A record type = one table + the permission that lets a person **see** that record. Kept in one SQL function with a fixed `CASE` (no dynamic SQL, no table name from a client):

| `record_type` | Table | See = |
|---|---|---|
| `quote`, `sales_order`, `delivery_note`, `invoice` | `quotes`, `sales_orders`, `delivery_notes`, `invoices` | `sales.view` |
| `customer`, `supplier` | `customers`, `suppliers` | `partners.view` |
| `purchase_order`, `receipt`, `supplier_invoice` | same names | `purchases.view` |
| `payment` | `payments` | `payments.view` |
| `expense` | `expenses` | `expenses.view` |
| `product`, `item` | `products`, `items` | member (no code) |
| `production_run` | `production_runs` | `production.manage` |
| `project` | `projects` | `projects.manage` |
| `employee` | `employees` | `employees.view` |

The builder checks each "See" code against the SELECT policy of that table and uses **the same code the table's own policy uses**; a mismatch is reported, not guessed. A new record type later = one enum value + one `CASE` branch + rows in `chatter_tracked_fields` + a probe in the tests.

`app.chatter_require(p_type, p_id, p_write boolean)` — `SECURITY DEFINER`, `search_path` pinned: raises `not_found` unless the row exists **in the caller's company** in that type's table; raises `forbidden_role` unless the caller holds the See code; when `p_write`, also requires `chatter.post`. Every function below calls it first. Same `not_found` for "does not exist" and "other company".

## 3. Permissions

- **Read** (notes, activities, followers, tracking of a record) = the record's See code. No new code.
- **New code `chatter.post`**: post a note, plan / complete / cancel / reschedule an activity, follow, add or remove followers. `requires`: none. Not shop-safe (every chatter op has `shop: false`; draft-only roles are refused by the database too).
- Templates that get it for **new** companies: `admin`, `achats`, `ventes`, `finance`, `rh`, `magasin`, `production`, `checker`, `rep`. Not: `worker`, `driver`, the shop account. Existing companies: owners only until the CEO ticks it (the README rule, same as `users.manage` in 0039).
- Delete a note: its author within 24 h, or an owner (`app.is_owner()`), soft delete. Nobody edits a note.
- Activity types: `company.edit`.
- Add to `PERMISSIONS`, a probe in `MATRIX`, `TEMPLATE_ROLES`, `template_role_permissions`. Admin's `ADMIN_EXCLUDED` list is unchanged.

## 4. Tables — migration `0045_chatter` (check the last number first; today 0044)

All four company tables: `company_id uuid NOT NULL` FK, RLS **enabled and forced** with the usual company policy, and **no privilege at all for `app_user`** (not even SELECT): every read and write goes through the functions of §5, because the right to see a row depends on the record it hangs on. No polymorphic FK: `chatter_require` proves the record exists at write time; a record that is later deleted leaves orphans that no function returns (drafts only can be deleted).

```
record_notes      id uuid pk · company_id · record_type · record_id uuid · kind ('note' | 'activity_done')
                  author_user_id · body text (plain text, 1..4000 chars) · created_at
                  client_event_id uuid, UNIQUE (company_id, client_event_id)        -- same send twice = one row
                  deleted_at · deleted_by            -- soft delete: body no longer returned
                  INDEX (company_id, record_type, record_id, created_at DESC, id)

activity_types    id uuid pk · company_id · key text · name text · icon text · default_days int · sort int · active bool
                  UNIQUE (company_id, key)
                  seeded per company (create_company + backfill): todo "À faire" (5 days, default), call "Appeler",
                  meeting "Réunion", email "Email", reminder "Rappel", upload "Télécharger un document"

record_activities id uuid pk · company_id · record_type · record_id uuid · activity_type_id FK
                  summary text (0..200) · note text (0..2000, plain) · due_date date
                  assigned_user_id (active, non-shop member of the company — checked in the function)
                  state ('planned' | 'done' | 'cancelled') · created_by · created_at
                  done_at · done_by · feedback text (0..2000)
                  client_event_id uuid, UNIQUE (company_id, client_event_id)
                  INDEX (company_id, record_type, record_id) WHERE state = 'planned'
                  INDEX (company_id, assigned_user_id, due_date) WHERE state = 'planned'

record_followers  company_id · record_type · record_id uuid · user_id · added_by · created_at
                  PRIMARY KEY (company_id, record_type, record_id, user_id)
```

One global reference table (no `company_id`, read-only, seeded by the migration; add it to the `rls-meta` `ALLOWLIST` with that reason):

```
chatter_tracked_fields  record_type · column_name · label_key · value_kind ('status' | 'text' | 'date' | 'money' | 'customer' | 'supplier' | 'user')
                        needs_permission text NULL REFERENCES permissions(code)     -- extra code to see this field's changes
                        PRIMARY KEY (record_type, column_name)
```

Text is **plain text** everywhere (no HTML stored, the web renders text nodes only, no auto-links): the chatter is the first place where one user's typing is shown to another.

## 5. Functions (all `app.*`, `SECURITY DEFINER`, pinned `search_path`, first line = `chatter_require` unless said)

| Function | Rule |
|---|---|
| `post_note(type, id, body, client_event_id) → uuid` | write; trims; empty → `invalid_event`; same `client_event_id` → the first row's id |
| `delete_note(note_id)` | author and < 24 h, or `is_owner()`; else `forbidden_role`; `kind = 'activity_done'` cannot be deleted |
| `plan_activity(type, id, activity_type_id, summary, note, due_date, assigned_user_id, client_event_id) → uuid` | write; type active and of this company; assignee an active non-shop member; `due_date` not more than 5 years away |
| `complete_activity(activity_id, feedback)` | write on the activity's record; only `planned`; sets done fields **and inserts a `record_notes` row `kind = 'activity_done'`** (type name, summary, feedback) so the thread keeps the trace |
| `cancel_activity(activity_id)` · `reschedule_activity(activity_id, due_date, assigned_user_id, summary)` | write; only `planned` |
| `record_activities(type, id)` | read; planned ones, each with `due_state` = `overdue` / `today` / `planned` computed in SQL against today in `Africa/Casablanca` |
| `record_activity_state(type, id) → text` | `none` / `overdue` / `today` / `planned` — worst planned one; used by list ops for the clock column. `STABLE`; **no `chatter_require`** (it returns no content and the list op already filtered rows by the See code) but it filters on the caller's company |
| `my_activities(...)` | the caller's own planned activities across records: type, summary, due state, record type, record id, record label (document number or name through a fixed `CASE`); no See check — being the assignee is the right to see the summary; opening the record stays guarded |
| `follow(type, id)` / `unfollow(type, id)` | read is enough to follow oneself (it writes nothing others rely on) — **decision: needs `chatter.post`** all the same, one rule to explain |
| `add_follower(type, id, user_id)` / `remove_follower(...)` | write; user an active non-shop member |
| `record_followers(type, id)` | read; id, display name, face file id |
| `record_thread(type, id, before_at, before_id, limit ≤ 50, q)` | read; one statement: notes (not deleted; `q` matched with `ILIKE` on an escaped pattern) `UNION ALL` tracking lines (§6; skipped when `q` is set), newest first, keyset on `(at, id)` |
| `chatter_summary(type, id)` | read; follower count, `i_follow`, planned-activity count, `can_post` (holds `chatter.post`), attachment count (0 until W12b) |
| `list_activity_types()` / `save_activity_type(...)` | member / `company.edit` |

## 6. Tracked changes from the existing audit trail

`audit_log` is readable only with `audit.view` (which requires cost and stock-value rights), and its `old_row` / `new_row` hold cost and wage columns. So the chatter **never reads it directly and never returns a whole row**:

- Inside `record_thread`, after `chatter_require(read)`: take the `audit_log` rows of the mapped table and `row_id` in the caller's company; for each row, join `chatter_tracked_fields` of that record type and keep a field only when `old_row ->> column IS DISTINCT FROM new_row ->> column` **and** (`needs_permission IS NULL` or `(SELECT app.has_permission(needs_permission))`).
- Output per line: `at`, author (user id, display name, face file id), `label_key`, `value_kind`, `old_value`, `new_value` as text. `status` values go out as the stored code (the web translates); `customer` / `supplier` / `user` ids are resolved to names by fixed joins inside the function; `money` goes out as centimes. An INSERT gives one "created" line; DELETE gives nothing (the record is gone).
- Seed (builder checks each column exists): status and main references only — quote / order / delivery note / invoice: status, customer, document date, validity or due date, total TTC; customer / supplier: name, ICE, check status; purchase documents: status, supplier, total; payment: status; expense: status, amount; production run: status, quantity; project: status, name; employee: name, active, and **hourly cost with `needs_permission = 'wages.view'`**. Nothing from a cost table.
- **Meta-test:** every `chatter_tracked_fields` column that is in `SENSITIVE_COLUMNS` must have a `needs_permission`; a probe proves a `ventes` user gets no wage / cost line.
- A table of §2 that has no `audit_row` trigger simply has no tracking lines. If it is financial (a `*_centimes` column) and not audited, that is an existing gap: add the trigger in this migration and the table to `AUDITED_TABLES`. Check there is an index on `audit_log (table, row_id, at)`; add one if not.

## 7. Audit lists

- `AUDITED_TABLES`: the four new tables are **not** added. They hold no amount; notes are append-only with `deleted_by`, activities keep `created_by` / `done_by` and leave a note when done. They have no `*_centimes` column, so `NOT_AUDITED` needs no entry either.
- `SENSITIVE_COLUMNS`: none added (no cost, wage or price column). `COST_TABLES`: none.
- `ALLOWLIST` (`rls-meta`): `chatter_tracked_fields` (global, read-only reference). The four company tables pass the normal RLS test; the "app_user has no privilege" state gets its own probe.
- `PERMISSIONS` / `MATRIX` / templates: `chatter.post` (§3).

**W12b attachments (later, separate review):** `record_attachments (company_id, record_type, record_id, file_id FK files, added_by, created_at, client_event_id)`; a new file kind `attachment` whose read rule in the `files` policy is "a `record_attachments` row exists and the caller passes that record's See check". Upload reuses `POST /v1/files`. Not built in W12a because it widens the file-read policy.

## 8. Operations (contract `contract/src/ops/chatter.ts`, registry `api/src/registry/chatter.ts`; fixed SQL = one function call each; none is `stepUp`; none is `shop`)

`RecordRef = { recordType: enum, recordId: uuid }`

| Op | Input → output |
|---|---|
| `chatter.summary` | `RecordRef` → `{ followerCount, iFollow, plannedActivities, canPost, attachments }` |
| `chatter.thread` | `RecordRef & { before?: { at, id }, limit (1..50), q?: string(1..100) }` → `{ items: (Note | Tracking | ActivityDone)[], hasMore }` (keyset, not `ListQuery`: it is a feed) |
| `notes.post` | `RecordRef & { body, clientEventId }` → `{ id }` |
| `notes.delete` | `{ noteId }` → ok |
| `activities.for_record` | `RecordRef` → planned activities with `dueState` |
| `activities.plan` | `RecordRef & { activityTypeId, summary, note, dueDate, assignedUserId, clientEventId }` → `{ id }` |
| `activities.done` · `activities.cancel` · `activities.reschedule` | `{ activityId, … }` → ok |
| `activities.mine` | **`ListQuery`**: filters `overdue` / `today` / `planned`; groupBy `type` / `record_type` / `due_state`; sort `due_date`; search field `summary` → `ListPage<MyActivity>` |
| `activities.my_summary` | `{}` → per record type `{ overdue, today, planned }` (systray clock) |
| `activity_types.list` · `activity_types.save` | — |
| `followers.list` · `followers.follow` · `followers.unfollow` · `followers.add` · `followers.remove` | `RecordRef (+ userId)` |
| `members.pick` | `{ q?: string }` → active non-shop members `{ id, displayName, faceFileId }`, max 20 — **only if no existing op already gives this to a plain member** |

List ops of each app add `activityState` per row by calling `app.record_activity_state` in their fixed SQL (the api builder who owns that registry file does it; one file owner at a time).

## 9. Web (`web/src/views/chatter/*`, strings in `i18n/fr/views.json`)

Top bar exactly as G-22: Envoyer un message (stub), Note, Activités; right: search, paperclip (stub), followers count, Abonné(e) / Suivre. Composer, "Planifier une activité" dialog (Planifier; "Planifier & Marquer comme fait"; "Fait & Planifier suivant"; Annuler), followers dropdown, thread with date separators and tracking lines, activity popover on list rows, systray clock. Buttons that need `chatter.post` are hidden when `canPost` is false. Gates 1–3 on the V-03-chatter ids.

## 10. Done when

- db (PGlite + PG16), full suite green, counts pasted, plus new tests:
  - company A can never read, post, follow or plan on a record of company B (`not_found`, same as an unknown id);
  - a person without the record's See code gets `forbidden_role` on every read function; with See but without `chatter.post` reads work and every write is `forbidden_role`; shop / draft-only roles are refused;
  - `app_user` has no direct privilege on the four tables (probe with plain `SELECT` / `INSERT`);
  - tracking: a status change gives one line with the right old / new; a cost or wage change gives **no** line to a person without the code and one line with it; the meta-test of §6;
  - same `client_event_id` twice → one note / one activity; completing an activity twice → second is refused; completing writes the `activity_done` note;
  - note deletion rules (author < 24 h, owner, others refused); body length limits; a body with `<script>` comes back as the same text;
  - permission lists equal between TS and SQL; a new company's templates hold `chatter.post` as in §3; an existing company's roles do not.
- api: registry meta-test still green (one literal SQL per op); every chatter op refused to a shop session; `chatter.thread` paging has no duplicate and no gap across 120 mixed items.
- web: component tests for every state; a note with HTML is shown as text; gates 1–3.
- **REVIEW STOP:** Sonnet security read of the migration (cross-company, tracking leak, definer functions' `search_path`), then Fable verdict, before the web part ships.

## Risks

1. **Definer functions are the whole wall** (no table grants). One missed `chatter_require` leaks; the test "every `app.*` chatter function refuses a stranger" enumerates the functions from `pg_proc` by name prefix so a new one cannot be forgotten.
2. **Free text can hold anything** (a price typed in a note). Accepted: only people who may see the record read it.
3. **The See-code table of §2 is my reading of the policies**, not verified line by line — the builder verifies first.
4. **Orphans** when a draft record is deleted: invisible, never returned; a cleanup job can come later.
