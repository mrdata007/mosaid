-- 0506: from a public notice to our tender, after the real-data test (test report §5, R5 / R6, 2026-11-21).
--
-- 1. Readable buyer (R5). The portal names a buyer "MENESFC / DPK - DIRECTION PROVINCIALE …" or "M3 / ANP / ANPDPCR -
--    AGENCE NATIONALE DES PORTS/ …": a block of upper-case codes split by "/", then " - ", then the name.
--    app._notice_buyer_display keeps the part after the code block (anything else unchanged); stored on the notice as
--    buyer_display_name (generated; buyer_name stays the raw portal text). "Suivre" (tender_create_from_notice_once)
--    now copies the readable name to tenders.buyer_name and links the tender to the company's public-buyer customer
--    of that name when there is exactly one (active, is_public_buyer; names compared as app._notice_key). No customer
--    is created here (that stays tenders.set_buyer / the customer card).
-- 2. Notice fields the tender lacked (R6): tenders + published_at, notice_type, activity_domains, plans_price_centimes;
--    tender_lots + qualification_text, agrements. Copied on "Suivre" only (the header by the BEFORE INSERT trigger
--    of 0215, restated; the lots by tender_create_from_notice_once, restated from 0238); not editable through
--    tenders.update (they are what the portal said). Read in tenders.get.
-- 3. tender_create_from_notice_once restated from 0238: only the buyer (1), the customer link (1) and the lots'
--    qualification / agréments (2) change; the caution rules of 0218 / 0238 are kept as they are.

-- ---------------------------------------------------------------------------------------------
-- 1. Readable buyer
-- ---------------------------------------------------------------------------------------------

-- The name after the portal's code block: the text starts with a code (1–12 upper-case letters / digits) and a
-- "/", and everything before the first " - " is codes (upper case, digits, "/", "-", "_", ".", "&", spaces). Else
-- the text as it is. NULL for NULL.
CREATE FUNCTION app._notice_buyer_display(p text) RETURNS text
  LANGUAGE sql IMMUTABLE
  AS $$
    SELECT CASE WHEN p ~ '^[A-Z0-9]{1,12} ?/' AND pg_catalog.strpos(p, ' - ') BETWEEN 2 AND 80
                     AND pg_catalog.left(p, pg_catalog.strpos(p, ' - ') - 1) ~ '^[A-Z0-9 /_.&''-]+$'
                     AND pg_catalog.btrim(pg_catalog.substr(p, pg_catalog.strpos(p, ' - ') + 3)) <> ''
                THEN pg_catalog.btrim(pg_catalog.substr(p, pg_catalog.strpos(p, ' - ') + 3))
                ELSE p END
  $$;
ALTER FUNCTION app._notice_buyer_display(text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._notice_buyer_display(text) FROM PUBLIC;

ALTER TABLE public.tender_notices
  ADD COLUMN buyer_display_name text GENERATED ALWAYS AS (app._notice_buyer_display(buyer_name)) STORED;
GRANT SELECT (buyer_display_name) ON public.tender_notices TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. Columns
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.tenders
  ADD COLUMN published_at         timestamptz,
  ADD COLUMN notice_type          text CHECK (notice_type IS NULL OR (notice_type = btrim(notice_type) AND length(notice_type) BETWEEN 1 AND 200)),
  ADD COLUMN activity_domains     text CHECK (activity_domains IS NULL OR (activity_domains = btrim(activity_domains) AND length(activity_domains) BETWEEN 1 AND 2000)),
  ADD COLUMN plans_price_centimes bigint CHECK (plans_price_centimes BETWEEN 0 AND 100000000000000);
ALTER TABLE public.tender_lots
  ADD COLUMN qualification_text text CHECK (qualification_text IS NULL OR (qualification_text = btrim(qualification_text) AND length(qualification_text) BETWEEN 1 AND 2000)),
  ADD COLUMN agrements          text CHECK (agrements IS NULL OR (agrements = btrim(agrements) AND length(agrements) BETWEEN 1 AND 2000));

-- Restated from 0215: + published date, notice type, business areas, plans price.
CREATE OR REPLACE FUNCTION app.tg_tender_notice_details() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    n public.tender_notices%ROWTYPE;
  BEGIN
    IF NEW.notice_id IS NOT NULL THEN
      SELECT * INTO n FROM public.tender_notices x WHERE x.id = NEW.notice_id;
      IF FOUND THEN
        NEW.opening_place := coalesce(NEW.opening_place, n.opening_place);
        NEW.agrements := coalesce(NEW.agrements, n.agrements);
        NEW.variant := coalesce(NEW.variant, n.variant);
        NEW.published_at := coalesce(NEW.published_at, n.published_at);
        NEW.notice_type := coalesce(NEW.notice_type, n.notice_type);
        NEW.activity_domains := coalesce(NEW.activity_domains, n.activity_domains);
        NEW.plans_price_centimes := coalesce(NEW.plans_price_centimes, n.plans_price_centimes);
      END IF;
    END IF;
    RETURN NEW;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. "Suivre" (restated from 0238)
-- ---------------------------------------------------------------------------------------------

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
    v_customer uuid;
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
    -- 0506: the company's public-buyer customer of that name, when there is exactly one.
    SELECT min(cu.id::text)::uuid INTO v_customer
      FROM public.customers cu
     WHERE cu.company_id = c AND cu.active AND cu.is_public_buyer
       AND app._notice_key(cu.name) = app._notice_key(n.buyer_display_name)
    HAVING count(*) = 1;
    f := jsonb_strip_nulls(jsonb_build_object(
      'reference', n.reference, 'buyer_name', coalesce(n.buyer_display_name, n.buyer_name), 'object', n.object,
      'nature', coalesce(n.nature, p_nature),
      'procedure', n.procedure, 'portal_url', n.official_url, 'estimate_centimes', n.estimate_centimes,
      'caution_centimes', CASE WHEN v_lot_caution THEN NULL ELSE n.caution_centimes END, 'submission_deadline', app.casablanca_local(n.submission_deadline),
      'opening_at', app.casablanca_local(n.opening_at), 'site_visit_at', app.casablanca_local(n.site_visit_at),
      'place', n.place, 'qualification_text', n.qualification_text));
    INSERT INTO public.tenders (company_id, reference, buyer_name, object, nature, responsible_user_id, created_by, notice_id)
    VALUES (c, '-', '-', '-', 'travaux', app.current_user_id(), app.current_user_id(), p_notice)
    RETURNING id INTO v;
    PERFORM app._tender_apply_fields(v, f);
    IF v_customer IS NOT NULL THEN
      UPDATE public.tenders SET buyer_customer_id = v_customer WHERE id = v;
    END IF;
    -- 0218 / 0238: the notice's lots, with their estimate and (only when the tender did not keep its own
    -- notice-level caution) their caution, so provisoires are never counted twice and never lost.
    -- 0506: + each lot's qualification and agréments.
    INSERT INTO public.tender_lots (company_id, tender_id, lot_no, object, estimate_centimes, caution_centimes, we_bid,
                                    qualification_text, agrements)
    SELECT c, v, l.lot_no, coalesce(l.object, 'Lot ' || l.lot_no), l.estimate_centimes,
           CASE WHEN v_lot_caution OR coalesce(n.caution_centimes, 0) = 0 THEN l.caution_centimes ELSE NULL END,
           true, l.qualification_text, l.agrements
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
