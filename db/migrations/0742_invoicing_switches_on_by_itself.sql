-- 0742: Official invoicing switches on by itself once the OWNER's legal details are approved.
--
-- Before: the owner fills the legal details (ICE, IF, RC, ...; app.set_company_legal_details, 0106), the Checker
-- approves the 'company_legal' check (the owner may approve his own, 0231), then the owner must still find the
-- "Facturation en service" switch (app.set_invoicing_live, PIN). Now:
--
-- 1. companies.invoicing_switched_off_at: the owner switched official invoicing OFF himself (app.set_invoicing_live
--    false). Then it is never switched back on by itself. Cleared when the owner switches it on again. Backfilled
--    from the audit log (the last true -> false change of a company still off).
--    companies.invoicing_auto_on_at / invoicing_auto_notice_seen_at: when it was switched on by itself, and when
--    the owner closed the notice "Facturation officielle activée" (me.company.invoicingAutoNotice).
-- 2. Trigger text_checks_company_legal_auto_live (AFTER UPDATE OF status): a 'company_legal' check going
--    waiting -> approved, by any route (decide_text_check, decide_text_check_at, the bulk decide), switches
--    official invoicing on when ALL of:
--      - the check was requested by an active OWNER of the company (non-owners saving details: nothing);
--      - it is the check of the CURRENT legal revision (the legal row is locked FOR SHARE NOWAIT first, as
--        app.set_invoicing_live locks it, so a concurrent edit cannot slip between the check and the switch;
--        a save holding that row means a newer revision is coming: no switch, and no wait, so the two never
--        deadlock: the save locks the legal row then the check, the approval the check then the legal row);
--      - invoicing is off and the owner did not switch it off himself (invoicing_switched_off_at IS NULL);
--      - app.company_invoicing_status() says ready, exactly the gate of app.set_invoicing_live: every required
--        mention rule verified, the legal check approved, no required seller mention missing.
--    Never more than the owner's own switch could do: same gate, the Checker's approval is the trigger. The
--    switch is audited (companies audit_row) under the approver.
-- 3. app.set_invoicing_live (0563 body) records an explicit off (and clears it on an explicit on).
-- 4. app.ack_invoicing_auto_notice(): owner only (forbidden_role); closes the notice.
--    app.invoicing_auto_notice(): true for the owner while the notice is open (me.company; the new columns are not
--    granted to app_user, as most companies columns).

ALTER TABLE public.companies
  ADD COLUMN invoicing_switched_off_at timestamptz,
  ADD COLUMN invoicing_auto_on_at timestamptz,
  ADD COLUMN invoicing_auto_notice_seen_at timestamptz;

UPDATE public.companies c
   SET invoicing_switched_off_at = a.at
  FROM (SELECT l.company_id, max(l.at) AS at
          FROM public.audit_log l
         WHERE l.table_name = 'companies' AND l.action = 'update'
           AND l.old_row ->> 'invoicing_live' = 'true' AND l.new_row ->> 'invoicing_live' = 'false'
         GROUP BY l.company_id) a
 WHERE a.company_id = c.id AND NOT c.invoicing_live;

CREATE OR REPLACE FUNCTION app.set_invoicing_live(p_live boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    readiness jsonb;
  BEGIN
    IF NOT app.is_owner() THEN RAISE EXCEPTION 'forbidden_role'; END IF;
    IF p_live IS NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
    IF p_live THEN
      PERFORM 1 FROM public.company_legal_details WHERE company_id = v_company FOR SHARE;
      readiness := app.company_invoicing_status();
      IF (readiness->>'mentionsRulesUnverified')::boolean THEN RAISE EXCEPTION 'mentions_unverified'; END IF;
      IF readiness->>'legalCheckStatus' <> 'approved' THEN RAISE EXCEPTION 'check_required'; END IF;
      IF jsonb_array_length(readiness->'missingSellerFields') > 0 THEN RAISE EXCEPTION 'missing_mentions'; END IF;
      UPDATE public.companies SET invoicing_live = true, invoicing_switched_off_at = NULL WHERE id = v_company;
    ELSE
      -- 0742: an explicit off is remembered: an approval never switches it back on by itself.
      UPDATE public.companies
         SET invoicing_live = false, invoicing_switched_off_at = now(), invoicing_auto_notice_seen_at = coalesce(invoicing_auto_notice_seen_at, now())
       WHERE id = v_company;
    END IF;
  END
  $$;

CREATE FUNCTION app.tg_company_legal_auto_live() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_rev integer;
    co public.companies;
    readiness jsonb;
  BEGIN
    -- The decide functions work in the caller's company only; anything else is left alone.
    IF NEW.company_id IS DISTINCT FROM app.current_company_id() THEN
      RETURN NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.memberships m
                     JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
                    WHERE m.company_id = NEW.company_id AND m.user_id = NEW.requested_by
                      AND m.active AND r.active AND r.is_owner) THEN
      RETURN NULL;
    END IF;
    -- N1: app.set_company_legal_details locks the legal row (FOR UPDATE) and then supersedes the waiting check;
    -- this approval holds the check and would wait for the legal row: the opposite order. Never wait here: a save
    -- in progress makes this revision stale anyway, so the approval stands and invoicing stays off.
    BEGIN
      SELECT d.legal_rev INTO v_rev FROM public.company_legal_details d WHERE d.company_id = NEW.company_id FOR SHARE NOWAIT;
    EXCEPTION WHEN lock_not_available THEN
      RETURN NULL;
    END;
    IF v_rev IS NULL OR NEW.subject_rev IS DISTINCT FROM v_rev THEN
      RETURN NULL;
    END IF;
    SELECT * INTO co FROM public.companies x WHERE x.id = NEW.company_id FOR NO KEY UPDATE;
    IF co.invoicing_live OR co.invoicing_switched_off_at IS NOT NULL THEN
      RETURN NULL;
    END IF;
    readiness := app.company_invoicing_status();
    IF (readiness ->> 'mentionsRulesUnverified')::boolean
       OR readiness ->> 'legalCheckStatus' IS DISTINCT FROM 'approved'
       OR jsonb_array_length(readiness -> 'missingSellerFields') > 0 THEN
      RETURN NULL;
    END IF;
    UPDATE public.companies
       SET invoicing_live = true, invoicing_auto_on_at = now(), invoicing_auto_notice_seen_at = NULL
     WHERE id = NEW.company_id;
    RETURN NULL;
  END
  $$;

CREATE TRIGGER text_checks_company_legal_auto_live
  AFTER UPDATE OF status ON public.text_checks
  FOR EACH ROW
  WHEN (NEW.subject_type = 'company_legal' AND OLD.status = 'waiting' AND NEW.status = 'approved')
  EXECUTE FUNCTION app.tg_company_legal_auto_live();

CREATE FUNCTION app.ack_invoicing_auto_notice() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    UPDATE public.companies
       SET invoicing_auto_notice_seen_at = now()
     WHERE id = app.current_company_id() AND invoicing_auto_on_at IS NOT NULL AND invoicing_auto_notice_seen_at IS NULL;
  END
  $$;

CREATE FUNCTION app.invoicing_auto_notice() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce((SELECT app.is_owner() AND c.invoicing_live AND c.invoicing_auto_on_at IS NOT NULL AND c.invoicing_auto_notice_seen_at IS NULL
                       FROM public.companies c WHERE c.id = app.current_company_id()), false)
  $$;

ALTER FUNCTION app.tg_company_legal_auto_live() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_company_legal_auto_live() FROM PUBLIC;
ALTER FUNCTION app.ack_invoicing_auto_notice() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.ack_invoicing_auto_notice() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ack_invoicing_auto_notice() TO app_user;
ALTER FUNCTION app.invoicing_auto_notice() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.invoicing_auto_notice() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.invoicing_auto_notice() TO app_user;
