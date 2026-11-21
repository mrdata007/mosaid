READY R2-T11-001 [S2] Enforce app.can_see_project in chatter_require for project and project_task
Branch: gemini/fix-R2-T11-001   Commit: f0831cc41e8509fdfd3aceda5e6a158024f7d2e7   Based on main: 5a429eb
Migration: 0405_chatter_project_visibility
Root cause: `app._chatter_require_before_crm` (`0130_contracts.sql`, wrapped by `0145_crm.sql`) checked only `company_id` + `projects.manage`/`tasks.manage` for `'project'` and `'project_task'` without checking `app.can_see_project`, leaking chatter threads, notes, activities, and linked Drive documents (`app.drive_doc_visible`) of hidden chantiers.
Fix: `db/migrations/0405_chatter_project_visibility.sql` restates `app._chatter_require_before_crm` (preserving `0145_crm` wrapper) and raises `not_found` when `NOT app.can_see_project(v_project_id)` for `'project'` and `'project_task'`. Bumped `api/test/health.test.ts`.
Tests: new tests in `db/test/projects-site-visibility.test.ts` (13/13) and `api/test/projects-site-visibility.test.ts` (9/9); db 84/84 across 5 suites (`projects-site-visibility`, `chatter`, `drive-rights`, `drive-cancelled-keep`, `crm`), api 14/14 (`projects-site-visibility`, `health`), tsc clean.
Risk: Low — callers with `sites.view_all`, site members, and regular projects/CRM records are unaffected.
