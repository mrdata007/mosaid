-- 0238: prevent double-counting provisional guarantees when following a notice that has its own caution
-- AND partial per-lot cautions (T07-002).
--
-- In 0218, when only some lots carry a caution (v_lot_caution = false), app.tender_create_from_notice_once
-- kept the notice's own caution on tenders.caution_centimes (so a stated total is never lost), but still
-- copied the partial lot cautions into tender_lots.caution_centimes. app._tender_sync_provisoire then
-- created BOTH the tender-level provisoire guarantee AND per-lot provisoire guarantees, over-counting
-- blocked/required cautions.
--
-- Fix (restated from 0218): when the notice's own positive caution is kept on the tender (NOT v_lot_caution
-- AND coalesce(n.caution_centimes, 0) > 0), copy NULL into tender_lots.caution_centimes so only the
-- tender-level provisional guarantee is created. When the notice has no caution of its own, partial lot
-- cautions are still copied so nothing is lost.

CREATE OR REPLACE FUNCTION app.tender_create_from_notice_once(p_event uuid, p_notice uuid, p_nature text, OUT tender_id uuid, OUT created boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    n public.tender_notices%ROWTYPE;
    h text;
    v uuid;
    f jsonb;
    v_lot_caution boolean;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_notice, p_nature)::text);
    v := app._event_begin(p_event, 'tender_from_notice', h);
    IF v IS NOT NULL THEN
      tender_id := v;
      created := false;
      RETURN;
    END IF;
    SELECT * INTO n FROM public.tender_notices x WHERE x.id = p_notice;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- One follow per company and notice: two clicks at once wait here.
    PERFORM pg_advisory_xact_lock(hashtextextended(c::text || ':notice:' || p_notice::text, 135));
    SELECT t.id INTO v FROM public.tenders t
     WHERE t.company_id = c AND (t.notice_id = p_notice OR (t.portal_org = n.portal_org AND t.portal_ref = n.portal_ref))
     ORDER BY (t.notice_id = p_notice) DESC NULLS LAST, t.created_at
     LIMIT 1;
    IF v IS NOT NULL THEN
      UPDATE public.tenders SET notice_id = p_notice WHERE id = v AND notice_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM public.tenders y WHERE y.company_id = c AND y.notice_id = p_notice);
      tender_id := app._event_end(p_event, 'tender_from_notice', h, v);
      created := false;
      RETURN;
    END IF;
    IF n.parse_status = 'illisible' THEN
      RAISE EXCEPTION 'notice_unreadable';
    END IF;
    IF n.submission_deadline IS NOT NULL AND n.submission_deadline <= now() THEN
      RAISE EXCEPTION 'deadline_passed';
    END IF;
    IF coalesce(n.nature, p_nature) IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- 0218: when the lots carry the cautions, they are the provisional guarantees (one per lot); the
    -- notice-level caution is not copied, so nothing is counted twice. "Carry" = the notice's caution is
    -- their sum, or every lot has a caution above 0; otherwise the notice's own caution is kept (a stated
    -- total is never lost because one lot happens to show a figure).
    v_lot_caution := n.caution_from_lots
                     OR (EXISTS (SELECT 1 FROM public.tender_notice_lots l WHERE l.notice_id = p_notice)
                         AND NOT EXISTS (SELECT 1 FROM public.tender_notice_lots l
                                          WHERE l.notice_id = p_notice AND coalesce(l.caution_centimes, 0) = 0));
    f := jsonb_strip_nulls(jsonb_build_object(
      'reference', n.reference, 'buyer_name', n.buyer_name, 'object', n.object, 'nature', coalesce(n.nature, p_nature),
      'procedure', n.procedure, 'portal_url', n.official_url, 'estimate_centimes', n.estimate_centimes,
      'caution_centimes', CASE WHEN v_lot_caution THEN NULL ELSE n.caution_centimes END, 'submission_deadline', app.casablanca_local(n.submission_deadline),
      'opening_at', app.casablanca_local(n.opening_at), 'site_visit_at', app.casablanca_local(n.site_visit_at),
      'place', n.place, 'qualification_text', n.qualification_text));
    INSERT INTO public.tenders (company_id, reference, buyer_name, object, nature, responsible_user_id, created_by, notice_id)
    VALUES (c, '-', '-', '-', 'travaux', app.current_user_id(), app.current_user_id(), p_notice)
    RETURNING id INTO v;
    PERFORM app._tender_apply_fields(v, f);
    -- 0218 / 0238: the notice's lots, with their estimate and (only when the tender did not keep its own
    -- notice-level caution) their caution, so provisoires are never counted twice and never lost.
    INSERT INTO public.tender_lots (company_id, tender_id, lot_no, object, estimate_centimes, caution_centimes, we_bid)
    SELECT c, v, l.lot_no, coalesce(l.object, 'Lot ' || l.lot_no), l.estimate_centimes,
           CASE WHEN v_lot_caution OR coalesce(n.caution_centimes, 0) = 0 THEN l.caution_centimes ELSE NULL END,
           true
      FROM public.tender_notice_lots l
     WHERE l.notice_id = p_notice
     ORDER BY l.lot_no;
    PERFORM app._tender_sync_provisoire(v);
    PERFORM app._tender_apply_template(v);
    UPDATE public.tenders SET drive_folder_id = app._tender_make_folder(v), bid_rev = 1 WHERE id = v;
    tender_id := app._event_end(p_event, 'tender_from_notice', h, v);
    created := true;
  END
  $$;

ALTER FUNCTION app.tender_create_from_notice_once(uuid, uuid, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tender_create_from_notice_once(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.tender_create_from_notice_once(uuid, uuid, text) TO app_user;
