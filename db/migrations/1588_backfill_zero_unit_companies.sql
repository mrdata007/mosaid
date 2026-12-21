-- 1588: One-time backfill of standard units of measure for existing companies that have ZERO units.
--
-- Approved by Ali on 2026-12-21 ("Yes, backfill", item 1 of
-- to-lead/20261221-former-lead-answers-newcustomer-decisions.md).
-- Guarded rules:
--   1. Only companies with zero rows in public.units are touched.
--   2. Mon Atelier (49ab0e08...) is explicitly excluded and guarded with RAISE EXCEPTION.
--   3. Only the 10 standard units (pièce, kg, m, m², m³, ml, h, jour, lot, forfait) are added.
--   4. ubl_code stays NULL (same as app.save_unit; [Verify: e-invoicing decree]).
--   5. Idempotent (ON CONFLICT DO NOTHING) and runs inside the migration's single transaction.
--
-- Read-only pre-check on live (2026-12-21) found 5 companies with 0 units:
--   748a3578-e98a-4a63-9f61-13daa0bf7d6a (created 2026-12-18, trial_ends_on 2026-12-25)
--   7f6653d1-a714-423b-9235-d01dbd55f61b (created 2026-11-26, trial_ends_on 2026-12-26)
--   48409dc8-7a1b-4410-ae7c-f2a54ec6da84 (created 2026-11-22, trial_ends_on 2026-12-22)
--   9c5d4efc-3081-4d85-b122-0efd8406b6d6 (created 2026-11-21, trial_ends_on 2026-12-21)
--   aeb39260-f826-443d-8fd5-3dbab55a225a (created 2026-11-20, trial_ends_on 2026-12-20)
--
-- Exact undo: every inserted (unit_id, company_id, added_at) row is recorded in
-- public.migration_1588_added_units inside the same transaction (and printed via RAISE NOTICE
-- in the deploy log). To undo exactly what 1588 added:
--   DELETE FROM public.units
--    WHERE id IN (SELECT unit_id FROM public.migration_1588_added_units);
-- No foreign key points from migration_1588_added_units to public.units, so the ledger survives
-- undo as a permanent audit trail.

-- Audit ledger of the exact rows inserted by 1588. Private to admin/owner (no app_user / app_auth access).
CREATE TABLE IF NOT EXISTS public.migration_1588_added_units (
  unit_id    uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  added_at   timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.migration_1588_added_units OWNER TO app_owner;
ALTER TABLE public.migration_1588_added_units ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.migration_1588_added_units FROM PUBLIC, app_user, app_auth;
DROP POLICY IF EXISTS migration_1588_added_units_none ON public.migration_1588_added_units;
CREATE POLICY migration_1588_added_units_none ON public.migration_1588_added_units
  FOR SELECT TO app_user USING (company_id = (SELECT app.current_company_id()) AND false);

DO $$
DECLARE
  v_targets   uuid[];
  v_added_ids uuid[];
BEGIN
  SELECT coalesce(array_agg(c.id ORDER BY c.created_at, c.id), '{}'::uuid[])
    INTO v_targets
    FROM public.companies c
   WHERE c.id::text NOT LIKE '49ab0e08%'
     AND NOT EXISTS (
       SELECT 1 FROM public.units u WHERE u.company_id = c.id
     );

  -- Hard safety stop: never touch Mon Atelier (49ab0e08...).
  IF EXISTS (
    SELECT 1 FROM unnest(v_targets) AS id WHERE id::text LIKE '49ab0e08%'
  ) THEN
    RAISE EXCEPTION 'refusing_to_touch_mon_atelier';
  END IF;

  RAISE NOTICE '1588_units_backfill: target_companies=% target_company_ids=%',
    cardinality(v_targets), v_targets;

  IF cardinality(v_targets) = 0 THEN
    RAISE NOTICE '1588_units_backfill: units_added=0 added_unit_ids=%', '{}'::uuid[];
    RETURN;
  END IF;

  WITH inserted AS (
    INSERT INTO public.units (company_id, code)
    SELECT t.company_id, u.code
      FROM unnest(v_targets) AS t (company_id)
     CROSS JOIN (VALUES
       ('pièce'),
       ('kg'),
       ('m'),
       ('m²'),
       ('m³'),
       ('ml'),
       ('h'),
       ('jour'),
       ('lot'),
       ('forfait')
     ) AS u (code)
    ON CONFLICT (company_id, code) DO NOTHING
    RETURNING id, company_id
  ),
  recorded AS (
    INSERT INTO public.migration_1588_added_units (unit_id, company_id)
    SELECT id, company_id
      FROM inserted
    ON CONFLICT (unit_id) DO NOTHING
    RETURNING unit_id
  )
  SELECT coalesce(array_agg(unit_id ORDER BY unit_id), '{}'::uuid[])
    INTO v_added_ids
    FROM recorded;

  RAISE NOTICE '1588_units_backfill: companies=% target_company_ids=% units_added=% added_unit_ids=%',
    cardinality(v_targets), v_targets, cardinality(v_added_ids), v_added_ids;
END
$$;
