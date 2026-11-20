-- 0214: real-tenders test fixes (25 portal notices typed by hand, 2026-11-20).
--
-- 1. app.tender_set_buyer (tenders.set_buyer): the buyer CUSTOMER of a tender (the maître d'ouvrage the contract
--    is made with). Until now the link could only be set in "Nouveau" (tenders.update refuses it after filing),
--    and the picker listed public-buyer customers only, which no screen could mark. So a tender won normally
--    could never become a contract (contracts.create_from_tender -> invalid_event, no customer).
--    Now: any stage, until a contract exists for the tender (then already_decided: the contract holds its own
--    customer). The customer is marked a public buyer (is_public_buyer, its type left as it is) when the caller
--    also holds partners.edit (the flag is a customer-card change, as public_buyers.set). The bid revision
--    does not move: the buyer customer is our own record, not what the Checker approved or what was filed.
--    NULL unlinks.
-- 2. app.service_order_save restated from 0131: a commencement / arrêt / reprise with no effective date takes
--    the notification day (the screen and the contract said so; the database refused it with invalid_event).
--    Everything else unchanged.

-- ---------------------------------------------------------------------------------------------
-- 1. The buyer customer of a tender
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.tender_set_buyer(p_tender uuid, p_customer uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    t public.tenders%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    c := app.current_company_id();
    t := app._tender_locked(p_tender);
    IF EXISTS (SELECT 1 FROM public.contracts k WHERE k.company_id = c AND k.tender_id = t.id) THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF p_customer IS NOT NULL THEN
      PERFORM 1 FROM public.customers x WHERE x.company_id = c AND x.id = p_customer AND x.active FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      -- The flag is a customer-card change: only for someone who may edit customers (as public_buyers.set).
      -- Without it the link still works (a contract from a tender is public either way).
      IF app.has_permission('partners.edit') THEN
        UPDATE public.customers SET is_public_buyer = true WHERE company_id = c AND id = p_customer AND NOT is_public_buyer;
      END IF;
    END IF;
    UPDATE public.tenders SET buyer_customer_id = p_customer, updated_at = now()
     WHERE id = t.id AND buyer_customer_id IS DISTINCT FROM p_customer;
  END
  $$;

ALTER FUNCTION app.tender_set_buyer(uuid, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tender_set_buyer(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.tender_set_buyer(uuid, uuid) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. Orders of service: an empty effective date = the notification day
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.service_order_save(p_contract uuid, p_id uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    k public.contracts%ROWTYPE;
    s public.service_orders%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    c := app.current_company_id();
    k := app._contract_locked(p_contract);
    IF k.status NOT IN ('notifie', 'en_cours', 'ajourne') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    PERFORM app._json_keys(p_fields, ARRAY['kind', 'notified_on', 'effective_on', 'days', 'note', 'document_id']);
    IF p_id IS NULL THEN
      s.id := gen_random_uuid();
    ELSE
      SELECT * INTO s FROM public.service_orders x WHERE x.company_id = c AND x.contract_id = k.id AND x.id = p_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    IF p_fields ? 'kind' THEN s.kind := app._j_text(p_fields, 'kind'); END IF;
    IF p_fields ? 'notified_on' THEN s.notified_on := app._j_date(p_fields, 'notified_on'); END IF;
    IF p_fields ? 'effective_on' THEN s.effective_on := app._j_date(p_fields, 'effective_on'); END IF;
    IF p_fields ? 'days' THEN s.days := app._j_int(p_fields, 'days'); END IF;
    IF p_fields ? 'note' THEN s.note := app._j_text(p_fields, 'note'); END IF;
    IF p_fields ? 'document_id' THEN
      s.document_id := app._j_uuid(p_fields, 'document_id');
      PERFORM app._readable_document(s.document_id);
    END IF;
    -- 0214: no effective date on an order that starts, stops or resumes the works = the notification day.
    IF s.kind IN ('commencement', 'arret', 'reprise') AND s.effective_on IS NULL THEN
      s.effective_on := s.notified_on;
    END IF;
    IF s.kind IS NULL OR s.kind NOT IN ('approbation', 'commencement', 'arret', 'reprise', 'prolongation', 'travaux_supplementaires',
                                        'augmentation_masse', 'autre')
       OR s.notified_on IS NULL OR length(s.note) > 1000
       OR (s.kind = 'prolongation') <> (s.days IS NOT NULL) OR s.days NOT BETWEEN 1 AND 36500
       OR (s.kind IN ('commencement', 'arret', 'reprise') AND s.effective_on IS NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF s.notified_on > app._casablanca_day(now()) OR s.notified_on < k.approval_notified_on THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF s.kind IN ('arret', 'reprise') AND NOT EXISTS (
         SELECT 1 FROM public.service_orders x WHERE x.contract_id = k.id AND x.kind = 'commencement' AND x.id <> s.id
            AND x.effective_on <= s.effective_on) THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF p_id IS NULL THEN
      INSERT INTO public.service_orders (id, company_id, contract_id, number, kind, notified_on, effective_on, days, note, document_id, created_by)
      VALUES (s.id, c, k.id, coalesce((SELECT max(x.number) FROM public.service_orders x WHERE x.contract_id = k.id), 0) + 1,
              s.kind, s.notified_on, s.effective_on, s.days, s.note, s.document_id, app.current_user_id());
    ELSE
      UPDATE public.service_orders
         SET kind = s.kind, notified_on = s.notified_on, effective_on = s.effective_on, days = s.days, note = s.note, document_id = s.document_id
       WHERE id = s.id;
    END IF;
    PERFORM app._contract_status_from_orders(k.id);
    PERFORM app._decompte_refresh_days(k.id);
    RETURN s.id;
  END
  $$;
