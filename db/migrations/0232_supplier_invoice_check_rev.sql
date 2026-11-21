-- 0232: Refuse stale supplier_invoice checks after the underlying bill was edited (T15-003).
--
-- Problem: bills.update (app.update_supplier_invoice) and attaching a file change the bill's
-- content hash (making checks.get report contentChanged = true), but do not bump text_checks.subject_rev.
-- Previously app.decide_text_check_at only checked live revisions for tender_bid / guarantee /
-- company_qualification, and app.decide_text_check had no snapshot-hash guard, allowing a stale
-- supplier_invoice check to be marked 'approved' via API even after the bill was modified.
--
-- Fix:
--   1. In app.decide_text_check_at: for a waiting supplier_invoice check, lock the bill FOR SHARE
--      and verify the check's snapshot hash still matches app._supplier_invoice_content_hash(id)
--      whenever approving (even if expectedRev is omitted) or whenever expectedRev is supplied.
--      Mismatch -> RAISE EXCEPTION 'stale' (HTTP 409 stale). Rejecting without expectedRev (used
--      by the UI Reject button when contentChanged = true) remains allowed.
--   2. Add a BEFORE UPDATE OF status trigger on public.text_checks as a DB-level backstop so direct
--      calls to app.decide_text_check(..., true, ...) can never approve a stale supplier_invoice check.
--      (Does not restate app.decide_text_check, avoiding conflicts with sibling migrations.)

CREATE OR REPLACE FUNCTION app.decide_text_check_at(p_check_id uuid, p_approve boolean, p_note text, p_expected_rev integer) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_type text;
    v_subject uuid;
    v_asked integer;
    v_rev integer;
    v_hash text;
    v_status app.check_status;
  BEGIN
    PERFORM app.require_permission('text.check');
    SELECT k.subject_type, k.subject_id, k.subject_rev, k.snapshot ->> 'hash', k.status
      INTO v_type, v_subject, v_asked, v_hash, v_status
      FROM public.text_checks k WHERE k.company_id = c AND k.id = p_check_id;
    IF FOUND THEN
      IF p_expected_rev IS NOT NULL THEN
        IF v_type = 'tender_bid' THEN
          SELECT x.bid_rev INTO v_rev FROM public.tenders x WHERE x.company_id = c AND x.id = v_subject FOR SHARE;
        ELSIF v_type = 'guarantee' THEN
          SELECT x.rev INTO v_rev FROM public.guarantees x WHERE x.company_id = c AND x.id = v_subject FOR SHARE;
        ELSIF v_type = 'company_qualification' THEN
          SELECT x.rev INTO v_rev FROM public.company_qualifications x WHERE x.company_id = c AND x.id = v_subject FOR SHARE;
        ELSE
          v_rev := v_asked;
        END IF;
        IF v_rev IS DISTINCT FROM p_expected_rev THEN
          RAISE EXCEPTION 'stale';
        END IF;
      END IF;
      IF v_type = 'supplier_invoice' AND v_status = 'waiting' AND (p_approve IS TRUE OR p_expected_rev IS NOT NULL) THEN
        PERFORM 1 FROM public.supplier_invoices s WHERE s.company_id = c AND s.id = v_subject FOR SHARE;
        IF v_hash IS DISTINCT FROM app._supplier_invoice_content_hash(v_subject) THEN
          RAISE EXCEPTION 'stale';
        END IF;
      END IF;
    END IF;
    -- Unknown / another company's check: app.decide_text_check answers not_found as before.
    PERFORM app.decide_text_check(p_check_id, p_approve, p_note);
  END
  $$;

CREATE FUNCTION app.tg_text_checks_supplier_invoice_stale() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NEW.subject_type = 'supplier_invoice'
       AND NEW.status = 'approved'
       AND OLD.status = 'waiting' THEN
      PERFORM 1 FROM public.supplier_invoices s
       WHERE s.company_id = NEW.company_id AND s.id = NEW.subject_id
       FOR SHARE;
      IF (NEW.snapshot ->> 'hash') IS DISTINCT FROM app._supplier_invoice_content_hash(NEW.subject_id) THEN
        RAISE EXCEPTION 'stale';
      END IF;
    END IF;
    RETURN NEW;
  END
  $$;

CREATE TRIGGER text_checks_supplier_invoice_stale
  BEFORE UPDATE OF status ON public.text_checks
  FOR EACH ROW EXECUTE FUNCTION app.tg_text_checks_supplier_invoice_stale();

ALTER FUNCTION app.decide_text_check_at(uuid, boolean, text, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.decide_text_check_at(uuid, boolean, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.decide_text_check_at(uuid, boolean, text, integer) TO app_user;

ALTER FUNCTION app.tg_text_checks_supplier_invoice_stale() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_text_checks_supplier_invoice_stale() FROM PUBLIC;
