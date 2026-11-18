-- 0100: the Checker subjects of Marchés publics MP1 (0068): tender_bid, guarantee, company_qualification.
-- Its own file because 0075 (merged) drops and re-adds the subject_type CHECK of text_checks with its
-- own list, and 0075 runs AFTER 0068 on an empty database: the widening must come after 0075 (rule of
-- plan-new-apps §7 "lower number merged after a higher one"). Number 0100 (Fable verdict MP1: 0099 is
-- Achats A3d). The list is the FULL one: 'worker_identity' comes from C2a (0080, merged first); a
-- missing subject would make this file fail on a database already holding such a check.
-- Later subjects (0070 contract_terms, 0071 decompte_approved) follow the same pattern: drop the one
-- subject_type CHECK, add the full list back.

DO $$
DECLARE
  r record;
  v_dropped integer := 0;
BEGIN
  FOR r IN SELECT c.conname FROM pg_constraint c
            WHERE c.conrelid = 'public.text_checks'::regclass AND c.contype = 'c'
              AND pg_get_constraintdef(c.oid) LIKE '%subject_type%' LOOP
    EXECUTE format('ALTER TABLE public.text_checks DROP CONSTRAINT %I', r.conname);
    v_dropped := v_dropped + 1;
  END LOOP;
  IF v_dropped <> 1 THEN
    RAISE EXCEPTION '0100: expected one subject_type CHECK on text_checks, found %', v_dropped;
  END IF;
END
$$;
ALTER TABLE public.text_checks ADD CONSTRAINT text_checks_subject_type_check
  CHECK (subject_type IN ('company_legal', 'customer', 'supplier', 'invoice', 'supplier_invoice', 'worker_identity',
                          'tender_bid', 'guarantee', 'company_qualification'));

-- Verdict MP1 F3: app.decide_text_check restated from the 0080 body (C2a, which restated 0076) + one
-- branch: on a 'tender_bid' / 'guarantee' / 'company_qualification' check, the caller who asked it ->
-- forbidden_role, except the owner under app._owner_may_self_approve() (then shown as selfApproved by
-- checks.get, as for bills). The worker_identity test is nested (IF type THEN IF ...) so the
-- worker_proposals query is planned only for that subject; same behaviour as 0080. The
-- 'supplier_invoice' and 'worker_identity' branches and the other subjects unchanged.
CREATE OR REPLACE FUNCTION app.decide_text_check(p_check_id uuid, p_approve boolean, p_note text DEFAULT NULL) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_status app.check_status;
    v_type text;
    v_subject uuid;
    v_requested_by uuid;
    v_me uuid;
  BEGIN
    PERFORM app.require_permission('text.check');
    SELECT c.status, c.subject_type, c.subject_id, c.requested_by INTO v_status, v_type, v_subject, v_requested_by
      FROM public.text_checks c
     WHERE c.company_id = app.current_company_id() AND c.id = p_check_id
       FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status <> 'waiting' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF p_approve IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_me := app.current_user_id();
    IF v_type = 'supplier_invoice'
       AND (v_requested_by = v_me
            OR EXISTS (SELECT 1 FROM public.supplier_invoices s
                        WHERE s.company_id = app.current_company_id() AND s.id = v_subject AND s.proposed_by = v_me))
       AND NOT (app.is_owner() AND app._owner_may_self_approve()) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF v_type = 'worker_identity' THEN
      IF (v_requested_by = v_me
          OR EXISTS (SELECT 1 FROM public.worker_proposals w
                      WHERE w.company_id = app.current_company_id() AND w.employee_id = v_subject AND w.proposed_by = v_me))
         AND NOT (app.is_owner() AND app._owner_may_self_approve()) THEN
        RAISE EXCEPTION 'forbidden_role';
      END IF;
    END IF;
    IF v_type IN ('tender_bid', 'guarantee', 'company_qualification') AND v_requested_by = v_me
       AND NOT (app.is_owner() AND app._owner_may_self_approve()) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    UPDATE public.text_checks
       SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END::app.check_status,
           decided_by = v_me, decided_at = now(), note = nullif(btrim(p_note), '')
     WHERE id = p_check_id;
  END
  $$;
