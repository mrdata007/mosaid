-- 0940 (G12, UI review 2026-11-30): ONE status for a Projet task, its board column (project_task_stages).
-- The task form used to set project_tasks.state on its own ("État": a task in "À faire" showed "En cours", a task
-- marked "Terminé" stayed in its open column). From now on the web sets the column only (tasks.set_stage) and the
-- state follows it as 0066 defined for a drag: in a closing column -> done, out of it -> in_progress; cancelled is
-- kept. This aligns, once, the rows the old field left out of step, exactly as a drag to their own column would:
--   1. an open task (in_progress | changes_requested | approved) in a closing column -> done (closed_at set);
--   2. a done task in an open column -> in_progress (closed_at cleared).
-- Nothing else changes: no row deleted, no column or position moved, cancelled tasks untouched, open tasks in open
-- columns keep their state. Data only (no function, no grant). Audited row by row (audit_row trigger of 0066).

UPDATE public.project_tasks t
   SET state = 'done',
       closed_at = coalesce(t.closed_at, now())
  FROM public.project_task_stages s
 WHERE s.company_id = t.company_id
   AND s.id = t.stage_id
   AND s.is_closed
   AND t.state IN ('in_progress', 'changes_requested', 'approved');

UPDATE public.project_tasks t
   SET state = 'in_progress',
       closed_at = NULL
  FROM public.project_task_stages s
 WHERE s.company_id = t.company_id
   AND s.id = t.stage_id
   AND NOT s.is_closed
   AND t.state = 'done';
