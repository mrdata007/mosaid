-- Switch on the Finance application for existing and future companies.
-- 1524's default false was a deployment gate. A recorded switch from on to
-- off is an explicit exception. Neither access checks nor mail consent change.
-- The migration runner wraps this block and its checksum in one transaction.
DO $rollout$
BEGIN
  -- Serialize the default change and backfill with company creation and edits.
  LOCK TABLE public.companies IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'companies'
       AND column_name = 'weekly_money_brief' AND column_default = 'false'
  ) THEN
    ALTER TABLE public.companies ALTER COLUMN weekly_money_brief SET DEFAULT true;
    UPDATE public.companies c SET weekly_money_brief = true
     WHERE NOT c.weekly_money_brief
       AND NOT EXISTS (
         SELECT 1 FROM public.audit_log a
          WHERE a.company_id = c.id AND a.table_name = 'companies' AND a.row_id = c.id::text
            AND a.action = 'update'
            AND a.old_row->>'weekly_money_brief' = 'true'
            AND a.new_row->>'weekly_money_brief' = 'false'
       );
  END IF;
END
$rollout$;
