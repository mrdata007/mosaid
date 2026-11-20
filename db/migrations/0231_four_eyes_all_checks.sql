-- 0231: Four-eyes enforcement on ALL text_checks subject types (T15-002).
-- Restates app.decide_text_check from 0130_contracts.sql:
-- Any non-owner who requested the check (for ANY subject_type, including 'customer', 'supplier',
-- 'invoice', and 'company_legal') cannot decide it -> forbidden_role.
-- Also keeps the subject-specific creator/proposer/recorder checks (supplier_invoices.proposed_by,
-- worker_proposals.proposed_by, decomptes.recorded_by) and adds invoices.created_by for 'invoice'.
-- Solo-owner self-approval remains governed by (app.is_owner() AND app._owner_may_self_approve()).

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
    v_is_self boolean;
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
    v_is_self := (v_requested_by = v_me);
    IF NOT v_is_self AND v_type = 'supplier_invoice' THEN
      v_is_self := EXISTS (SELECT 1 FROM public.supplier_invoices s
                            WHERE s.company_id = app.current_company_id() AND s.id = v_subject AND s.proposed_by = v_me);
    ELSIF NOT v_is_self AND v_type = 'worker_identity' THEN
      v_is_self := EXISTS (SELECT 1 FROM public.worker_proposals w
                            WHERE w.company_id = app.current_company_id() AND w.employee_id = v_subject AND w.proposed_by = v_me);
    ELSIF NOT v_is_self AND v_type = 'decompte_approved' THEN
      v_is_self := EXISTS (SELECT 1 FROM public.decomptes d
                            WHERE d.company_id = app.current_company_id() AND d.id = v_subject AND d.recorded_by = v_me);
    ELSIF NOT v_is_self AND v_type = 'invoice' THEN
      v_is_self := EXISTS (SELECT 1 FROM public.invoices i
                            WHERE i.company_id = app.current_company_id() AND i.id = v_subject AND i.created_by = v_me);
    END IF;
    IF v_is_self AND NOT (app.is_owner() AND app._owner_may_self_approve()) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    UPDATE public.text_checks
       SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END::app.check_status,
           decided_by = v_me, decided_at = now(), note = nullif(btrim(p_note), '')
     WHERE id = p_check_id;
  END
  $$;

ALTER FUNCTION app.decide_text_check(uuid, boolean, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.decide_text_check(uuid, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.decide_text_check(uuid, boolean, text) TO app_user;
