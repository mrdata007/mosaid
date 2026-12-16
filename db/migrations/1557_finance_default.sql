-- Switch on the Finance application for existing and future companies.
-- The pilot default from 1524 marks the one-time rollout. Include every
-- company, even a disabled pilot. Preserve later edits on a raw replay.
-- Access checks and owner email subscriptions remain unchanged.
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
    UPDATE public.companies SET weekly_money_brief = true
     WHERE NOT weekly_money_brief;
  END IF;
END
$rollout$;
