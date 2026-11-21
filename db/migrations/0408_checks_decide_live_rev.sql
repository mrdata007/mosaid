-- 0408: Enforce live revision check on tender_bid, guarantee, and company_qualification approvals
-- even when p_expected_rev is omitted (R2-T15-001).
--
-- Problem: 0232_supplier_invoice_check_rev.sql enforced live verification for supplier_invoice
-- whenever (p_approve IS TRUE OR p_expected_rev IS NOT NULL), but for tender_bid, guarantee,
-- and company_qualification it only checked live revision when p_expected_rev IS NOT NULL.
-- Calling checks.decide({ checkId, approve: true }) without expectedRev (or calling
-- app.decide_text_check directly) could approve a stale check.
--
-- Fix:
--   1. In app.decide_text_check_at: for a waiting tender_bid / guarantee / company_qualification
--      check, whenever (p_approve IS TRUE OR p_expected_rev IS NOT NULL), lock the subject row
--      FOR SHARE, fetch its live revision v_rev, and raise 'stale' if v_rev IS NULL OR
--      (p_expected_rev IS NOT NULL AND v_rev <> p_expected_rev) OR
--      (v_asked IS NOT NULL AND v_rev <> v_asked).
--      Preserve supplier_invoice hash verification and other subject types' expected_rev check.
--      Keep delegating to app.decide_text_check (preserving 0231 four-eyes enforcement).
--      Rejecting (p_approve IS FALSE) without p_expected_rev remains allowed.
--   2. Add a BEFORE UPDATE OF status trigger on public.text_checks as a DB-level backstop so
--      direct calls to app.decide_text_check(..., true, ...) can never approve a stale
--      tender_bid, guarantee, or company_qualification check.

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
    IF FOUND AND v_status = 'waiting' THEN
      IF v_type IN ('tender_bid', 'guarantee', 'company_qualification') THEN
        IF p_approve IS TRUE OR p_expected_rev IS NOT NULL THEN
          IF v_type = 'tender_bid' THEN
            SELECT x.bid_rev INTO v_rev FROM public.tenders x WHERE x.company_id = c AND x.id = v_subject FOR SHARE;
          ELSIF v_type = 'guarantee' THEN
            SELECT x.rev INTO v_rev FROM public.guarantees x WHERE x.company_id = c AND x.id = v_subject FOR SHARE;
          ELSIF v_type = 'company_qualification' THEN
            SELECT x.rev INTO v_rev FROM public.company_qualifications x WHERE x.company_id = c AND x.id = v_subject FOR SHARE;
          END IF;
          IF v_rev IS NULL
             OR (p_expected_rev IS NOT NULL AND v_rev <> p_expected_rev)
             OR (v_asked IS NOT NULL AND v_rev <> v_asked) THEN
            RAISE EXCEPTION 'stale';
          END IF;
        END IF;
      ELSIF v_type = 'supplier_invoice' THEN
        IF p_expected_rev IS NOT NULL AND v_asked IS DISTINCT FROM p_expected_rev THEN
          RAISE EXCEPTION 'stale';
        END IF;
        IF p_approve IS TRUE OR p_expected_rev IS NOT NULL THEN
          PERFORM 1 FROM public.supplier_invoices s WHERE s.company_id = c AND s.id = v_subject FOR SHARE;
          IF v_hash IS DISTINCT FROM app._supplier_invoice_content_hash(v_subject) THEN
            RAISE EXCEPTION 'stale';
          END IF;
        END IF;
      ELSE
        IF p_expected_rev IS NOT NULL AND v_asked IS DISTINCT FROM p_expected_rev THEN
          RAISE EXCEPTION 'stale';
        END IF;
      END IF;
    END IF;
    -- Unknown / another company's / non-waiting check: app.decide_text_check answers not_found / already_decided.
    PERFORM app.decide_text_check(p_check_id, p_approve, p_note);
  END
  $$;

CREATE FUNCTION app.tg_text_checks_live_rev_stale() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_rev integer;
  BEGIN
    IF NEW.status = 'approved' AND OLD.status = 'waiting' THEN
      IF NEW.subject_type = 'tender_bid' THEN
        SELECT x.bid_rev INTO v_rev FROM public.tenders x
         WHERE x.company_id = NEW.company_id AND x.id = NEW.subject_id
         FOR SHARE;
        IF v_rev IS NULL OR (NEW.subject_rev IS NOT NULL AND v_rev <> NEW.subject_rev) THEN
          RAISE EXCEPTION 'stale';
        END IF;
      ELSIF NEW.subject_type = 'guarantee' THEN
        SELECT x.rev INTO v_rev FROM public.guarantees x
         WHERE x.company_id = NEW.company_id AND x.id = NEW.subject_id
         FOR SHARE;
        IF v_rev IS NULL OR (NEW.subject_rev IS NOT NULL AND v_rev <> NEW.subject_rev) THEN
          RAISE EXCEPTION 'stale';
        END IF;
      ELSIF NEW.subject_type = 'company_qualification' THEN
        SELECT x.rev INTO v_rev FROM public.company_qualifications x
         WHERE x.company_id = NEW.company_id AND x.id = NEW.subject_id
         FOR SHARE;
        IF v_rev IS NULL OR (NEW.subject_rev IS NOT NULL AND v_rev <> NEW.subject_rev) THEN
          RAISE EXCEPTION 'stale';
        END IF;
      END IF;
    END IF;
    RETURN NEW;
  END
  $$;

CREATE TRIGGER text_checks_live_rev_stale
  BEFORE UPDATE OF status ON public.text_checks
  FOR EACH ROW EXECUTE FUNCTION app.tg_text_checks_live_rev_stale();

ALTER FUNCTION app.decide_text_check_at(uuid, boolean, text, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.decide_text_check_at(uuid, boolean, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.decide_text_check_at(uuid, boolean, text, integer) TO app_user;

ALTER FUNCTION app.tg_text_checks_live_rev_stale() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_text_checks_live_rev_stale() FROM PUBLIC;
