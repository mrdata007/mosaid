-- 0131: Marchés step MP3a — what happens on a contract: orders of service, avenants, receptions, the
-- deadline, the current amount, the contract's guarantees (rule + release), status moves. Spec
-- docs/superpowers/specs/2026-11-19-mp3-contracts-decomptes.md. REVIEW STOP: deadline maths, guarantees.
--
-- 1. service_orders (number per contract given by the server): kind approbation | commencement |
--    arret | reprise | prolongation (days > 0) | travaux_supplementaires | augmentation_masse | autre.
--    commencement / arret / reprise need effective_on; arret / reprise need a commencement effective
--    on or before them (invalid_date). The status follows the orders (app._contract_status_from_orders,
--    while notifie / en_cours / ajourne): no commencement -> notifie; the latest of arret / reprise
--    (by effective_on, then number) an arret -> ajourne; else en_cours. Delete recomputes it.
-- 2. contract_amendments (avenants): amount_change_ht (signed), VAT = round(change_ht x rate / 10000)
--    with the avenant's own vat_rate_bp when typed, else the contract's revision_vat_rate_bp (none ->
--    terms_incomplete); ttc = ht + vat; days_change (signed). projet | signe editable; approuve
--    (app.amendment_approve, contracts.manage) frozen. Only approuve counts.
-- 3. app.contract_current_amount(contract) = initial + approved avenants (HT, VAT, TTC).
-- 4. app.contract_deadline(contract, as_of): start = the first commencement's effective_on (day 1);
--    stopped days = sum over arret -> next reprise of (reprise - arret); an arret without reprise
--    counts to as_of (default today, Casablanca); extension = prolongation days + approved avenant
--    days; planned_end = start + execution_days - 1 + stopped + extension; end_on = provisional
--    reception date, else as_of; days_late = max(0, end_on - planned_end). Hand-checked: start
--    2026-01-15, 90 days -> 2026-04-14; arret 02-01 / reprise 02-11 (+10); prolongation 15 ->
--    2026-05-09.
-- 5. contract_receptions: one per kind; definitive needs provisoire (invalid_transition), dates in
--    order (invalid_date): provisoire >= start (when known) and >= approval; definitive >= provisoire;
--    nothing in the future. Provisoire -> recu_provisoire; definitive -> recu_definitif and the
--    contract's ACTIVE définitive / retenue guarantees -> a_liberer + activity "Demander la mainlevée"
--    on the contract. (Retenue holdbacks learn the date in 0133.)
-- 6. Guarantees of a contract: app.contract_guarantee_save (contracts.manage; kinds definitive |
--    retenue | avance | autre). Machine check: amount = the rule (définitive: app._definitive_rule;
--    retenue: the retenue cap round(current amount in the retenue basis x retenue_cap_bp / 10000))
--    or a typed reason (invalid_amount). Status moves (mainlevée, released, called) use the 0068
--    guarantee_* functions (tenders.manage) through app._guarantee_locked (0130).
--    app._contract_sync_guarantees restated (0130 body + the retenue guarantee when
--    retenue_replaced_by_caution). Trigger: a contract's définitive going active -> the tender's
--    ACTIVE provisoires go a_liberer + activity "Récupérer la caution provisoire" on the tender.
-- 7. client_events kinds service_order_save, amendment_save, contract_guarantee_save (db/README.md).

-- ---------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.service_orders (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL REFERENCES public.companies (id),
  contract_id  uuid NOT NULL,
  number       integer NOT NULL CHECK (number BETWEEN 1 AND 100000),
  kind         text NOT NULL CHECK (kind IN ('approbation', 'commencement', 'arret', 'reprise', 'prolongation',
                                             'travaux_supplementaires', 'augmentation_masse', 'autre')),
  notified_on  date NOT NULL,
  effective_on date,
  days         integer CHECK (days BETWEEN 1 AND 36500),
  note         text CHECK (note IS NULL OR length(note) BETWEEN 1 AND 1000),
  document_id  uuid,
  created_by   uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (contract_id, number),
  CHECK ((kind = 'prolongation') = (days IS NOT NULL)),
  CHECK (kind NOT IN ('commencement', 'arret', 'reprise') OR effective_on IS NOT NULL),
  FOREIGN KEY (company_id, contract_id) REFERENCES public.contracts (company_id, id),
  FOREIGN KEY (company_id, document_id) REFERENCES public.drive_documents (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);

CREATE TABLE public.contract_amendments (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id                 uuid NOT NULL REFERENCES public.companies (id),
  contract_id                uuid NOT NULL,
  number                     integer NOT NULL CHECK (number BETWEEN 1 AND 1000),
  reason                     text NOT NULL CHECK (reason = btrim(reason) AND length(reason) BETWEEN 1 AND 2000),
  amount_change_ht_centimes  bigint NOT NULL DEFAULT 0 CHECK (amount_change_ht_centimes BETWEEN -100000000000000 AND 100000000000000),
  vat_rate_bp                integer CHECK (vat_rate_bp BETWEEN 0 AND 10000),
  amount_change_vat_centimes bigint NOT NULL DEFAULT 0,
  amount_change_ttc_centimes bigint NOT NULL DEFAULT 0,
  days_change                integer NOT NULL DEFAULT 0 CHECK (days_change BETWEEN -36500 AND 36500),
  status                     text NOT NULL DEFAULT 'projet' CHECK (status IN ('projet', 'signe', 'approuve')),
  approved_on                date,
  document_id                uuid,
  created_by                 uuid NOT NULL,
  created_at                 timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (contract_id, number),
  CHECK (amount_change_ht_centimes + amount_change_vat_centimes = amount_change_ttc_centimes),
  CHECK ((status = 'approuve') = (approved_on IS NOT NULL)),
  FOREIGN KEY (company_id, contract_id) REFERENCES public.contracts (company_id, id),
  FOREIGN KEY (company_id, document_id) REFERENCES public.drive_documents (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);

ALTER TABLE public.contract_price_lines
  ADD CONSTRAINT contract_price_lines_amendment_fk FOREIGN KEY (company_id, amendment_id) REFERENCES public.contract_amendments (company_id, id);

CREATE TABLE public.contract_receptions (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id            uuid NOT NULL REFERENCES public.companies (id),
  contract_id           uuid NOT NULL,
  kind                  text NOT NULL CHECK (kind IN ('provisoire', 'definitive')),
  reception_on          date NOT NULL,
  reservations          text CHECK (reservations IS NULL OR length(reservations) BETWEEN 1 AND 4000),
  reservations_deadline date,
  lifted_on             date,
  document_id           uuid,
  created_by            uuid NOT NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (contract_id, kind),
  CHECK (reservations_deadline IS NULL OR reservations_deadline >= reception_on),
  CHECK (lifted_on IS NULL OR lifted_on >= reception_on),
  FOREIGN KEY (company_id, contract_id) REFERENCES public.contracts (company_id, id),
  FOREIGN KEY (company_id, document_id) REFERENCES public.drive_documents (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);

ALTER TABLE public.service_orders OWNER TO app_owner;
ALTER TABLE public.contract_amendments OWNER TO app_owner;
ALTER TABLE public.contract_receptions OWNER TO app_owner;

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.service_orders FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.contract_amendments FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.contract_receptions FOR EACH ROW EXECUTE FUNCTION app.audit_row();

ALTER TABLE public.service_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contract_amendments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contract_receptions ENABLE ROW LEVEL SECURITY;

CREATE POLICY service_orders_select ON public.service_orders FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('contracts.view')));
CREATE POLICY contract_amendments_select ON public.contract_amendments FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('contracts.view')));
CREATE POLICY contract_receptions_select ON public.contract_receptions FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('contracts.view')));

GRANT SELECT ON public.service_orders, public.contract_amendments, public.contract_receptions TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. Current amount and deadline
-- ---------------------------------------------------------------------------------------------

-- Internal: initial + approved avenants.
CREATE FUNCTION app._contract_amount_now(p_contract uuid, OUT ht_centimes bigint, OUT vat_centimes bigint, OUT ttc_centimes bigint)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT k.initial_ht_centimes + coalesce(sum(a.amount_change_ht_centimes), 0)::bigint,
           k.initial_vat_centimes + coalesce(sum(a.amount_change_vat_centimes), 0)::bigint,
           k.initial_ttc_centimes + coalesce(sum(a.amount_change_ttc_centimes), 0)::bigint
      FROM public.contracts k
      LEFT JOIN public.contract_amendments a ON a.contract_id = k.id AND a.status = 'approuve'
     WHERE k.id = p_contract
     GROUP BY k.id
  $$;

-- contracts.view. Initial + approved avenants (no row for an unknown / another company's contract).
CREATE FUNCTION app.contract_current_amount(p_contract uuid)
  RETURNS TABLE (ht_centimes bigint, vat_centimes bigint, ttc_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('contracts.view');
    IF NOT EXISTS (SELECT 1 FROM public.contracts x WHERE x.company_id = app.current_company_id() AND x.id = p_contract) THEN
      RETURN;
    END IF;
    RETURN QUERY SELECT a.ht_centimes, a.vat_centimes, a.ttc_centimes FROM app._contract_amount_now(p_contract) a;
  END
  $$;

-- Internal. See the header (4).
CREATE FUNCTION app._contract_deadline(p_contract uuid, p_as_of date)
  RETURNS TABLE (start_on date, execution_days integer, stopped_days integer, extension_days integer, planned_end date,
                 stopped_now boolean, end_on date, days_late integer)
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_as_of date := coalesce(p_as_of, app._casablanca_day(now()));
    v_since date;
    o record;
  BEGIN
    SELECT k.execution_days INTO execution_days FROM public.contracts k WHERE k.id = p_contract;
    SELECT min(s.effective_on) INTO start_on FROM public.service_orders s WHERE s.contract_id = p_contract AND s.kind = 'commencement';
    stopped_days := 0;
    FOR o IN SELECT s.kind, s.effective_on FROM public.service_orders s
              WHERE s.contract_id = p_contract AND s.kind IN ('arret', 'reprise') ORDER BY s.effective_on, s.number LOOP
      IF o.kind = 'arret' AND v_since IS NULL THEN
        v_since := o.effective_on;
      ELSIF o.kind = 'reprise' AND v_since IS NOT NULL THEN
        stopped_days := stopped_days + (o.effective_on - v_since);
        v_since := NULL;
      END IF;
    END LOOP;
    stopped_now := v_since IS NOT NULL;
    IF v_since IS NOT NULL AND v_as_of > v_since THEN
      stopped_days := stopped_days + (v_as_of - v_since);
    END IF;
    extension_days := coalesce((SELECT sum(s.days) FROM public.service_orders s WHERE s.contract_id = p_contract AND s.kind = 'prolongation'), 0)::int
                    + coalesce((SELECT sum(a.days_change) FROM public.contract_amendments a WHERE a.contract_id = p_contract AND a.status = 'approuve'), 0)::int;
    IF start_on IS NOT NULL THEN
      planned_end := start_on + execution_days - 1 + stopped_days + extension_days;
    END IF;
    -- QA fix (LOW 7): the provisional reception ends the clock only once it has happened by as_of.
    end_on := coalesce((SELECT r.reception_on FROM public.contract_receptions r
                         WHERE r.contract_id = p_contract AND r.kind = 'provisoire' AND r.reception_on <= v_as_of), v_as_of);
    days_late := CASE WHEN planned_end IS NULL THEN NULL ELSE greatest(0, end_on - planned_end) END;
    RETURN NEXT;
  END
  $$;

-- contracts.view. The deadline of a contract as of p_as_of (NULL = today, Casablanca). No row for an
-- unknown / another company's contract. start_on / planned_end / days_late NULL before commencement.
CREATE FUNCTION app.contract_deadline(p_contract uuid, p_as_of date DEFAULT NULL)
  RETURNS TABLE (start_on date, execution_days integer, stopped_days integer, extension_days integer, planned_end date,
                 stopped_now boolean, end_on date, days_late integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('contracts.view');
    IF NOT EXISTS (SELECT 1 FROM public.contracts x WHERE x.company_id = app.current_company_id() AND x.id = p_contract) THEN
      RETURN;
    END IF;
    RETURN QUERY SELECT * FROM app._contract_deadline(p_contract, p_as_of);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Status from the orders of service
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._contract_status_from_orders(p_contract uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_status text;
    v_new text;
    v_last text;
  BEGIN
    SELECT k.status INTO v_status FROM public.contracts k WHERE k.id = p_contract;
    IF v_status NOT IN ('notifie', 'en_cours', 'ajourne') THEN
      RETURN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.service_orders s WHERE s.contract_id = p_contract AND s.kind = 'commencement') THEN
      v_new := 'notifie';
    ELSE
      SELECT s.kind INTO v_last FROM public.service_orders s
       WHERE s.contract_id = p_contract AND s.kind IN ('arret', 'reprise') ORDER BY s.effective_on DESC, s.number DESC LIMIT 1;
      v_new := CASE WHEN v_last = 'arret' THEN 'ajourne' ELSE 'en_cours' END;
    END IF;
    UPDATE public.contracts SET status = v_new, updated_at = now() WHERE id = p_contract AND status <> v_new;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Orders of service
-- ---------------------------------------------------------------------------------------------

-- contracts.manage. New order (p_id NULL, next number) or change. Keys: kind, notified_on (required,
-- not in the future), effective_on, days (prolongation only), note, document_id (readable by the
-- caller). Contract notifie / en_cours / ajourne only (else already_decided).
CREATE FUNCTION app.service_order_save(p_contract uuid, p_id uuid, p_fields jsonb) RETURNS uuid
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

-- contracts.manage. Same as service_order_save with a client event (create replayed safely).
CREATE FUNCTION app.service_order_save_once(p_event uuid, p_contract uuid, p_id uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    h := md5(jsonb_build_array(p_contract, p_id, p_fields)::text);
    v := app._event_begin(p_event, 'service_order_save', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.service_order_save(p_contract, p_id, p_fields);
    RETURN app._event_end(p_event, 'service_order_save', h, v);
  END
  $$;

-- contracts.manage. Removes an order (status recomputed). Contract notifie / en_cours / ajourne only.
CREATE FUNCTION app.service_order_delete(p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_contract uuid;
    k public.contracts%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    SELECT x.contract_id INTO v_contract FROM public.service_orders x WHERE x.company_id = app.current_company_id() AND x.id = p_id;
    IF v_contract IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    k := app._contract_locked(v_contract);
    IF k.status NOT IN ('notifie', 'en_cours', 'ajourne') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    DELETE FROM public.service_orders WHERE id = p_id;
    PERFORM app._contract_status_from_orders(k.id);
    PERFORM app._decompte_refresh_days(k.id);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Avenants
-- ---------------------------------------------------------------------------------------------

-- contracts.manage. New avenant (p_id NULL, next number) or change while projet / signe. Keys:
-- reason, amount_change_ht_centimes, vat_rate_bp (else the contract's revision rate), days_change,
-- status (projet | signe), document_id. VAT computed (header 2). Approved -> already_decided.
CREATE FUNCTION app.amendment_save(p_contract uuid, p_id uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    k public.contracts%ROWTYPE;
    a public.contract_amendments%ROWTYPE;
    v_rate integer;
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    c := app.current_company_id();
    k := app._contract_locked(p_contract);
    PERFORM app._contract_require_open(k.status);
    PERFORM app._json_keys(p_fields, ARRAY['reason', 'amount_change_ht_centimes', 'vat_rate_bp', 'days_change', 'status', 'document_id']);
    IF p_id IS NULL THEN
      a.id := gen_random_uuid();
      a.status := 'projet';
      a.amount_change_ht_centimes := 0;
      a.days_change := 0;
    ELSE
      SELECT * INTO a FROM public.contract_amendments x WHERE x.company_id = c AND x.contract_id = k.id AND x.id = p_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF a.status = 'approuve' THEN
        RAISE EXCEPTION 'already_decided';
      END IF;
    END IF;
    IF p_fields ? 'reason' THEN a.reason := app._j_text(p_fields, 'reason'); END IF;
    IF p_fields ? 'amount_change_ht_centimes' THEN a.amount_change_ht_centimes := app._j_bigint(p_fields, 'amount_change_ht_centimes'); END IF;
    IF p_fields ? 'vat_rate_bp' THEN
      a.vat_rate_bp := app._j_int(p_fields, 'vat_rate_bp');
      IF a.vat_rate_bp IS NOT NULL AND NOT app._rate_active(a.vat_rate_bp) THEN RAISE EXCEPTION 'invalid_rate'; END IF;
    END IF;
    IF p_fields ? 'days_change' THEN a.days_change := app._j_int(p_fields, 'days_change'); END IF;
    IF p_fields ? 'status' THEN a.status := app._j_text(p_fields, 'status'); END IF;
    IF p_fields ? 'document_id' THEN
      a.document_id := app._j_uuid(p_fields, 'document_id');
      PERFORM app._readable_document(a.document_id);
    END IF;
    IF a.reason IS NULL OR length(a.reason) > 2000 OR a.days_change IS NULL OR a.days_change NOT BETWEEN -36500 AND 36500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF a.status IS NULL OR a.status NOT IN ('projet', 'signe') THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF a.amount_change_ht_centimes IS NULL OR a.amount_change_ht_centimes NOT BETWEEN -100000000000000 AND 100000000000000 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    v_rate := coalesce(a.vat_rate_bp, k.revision_vat_rate_bp);
    IF v_rate IS NULL THEN
      RAISE EXCEPTION 'terms_incomplete';
    END IF;
    a.amount_change_vat_centimes := round(a.amount_change_ht_centimes::numeric * v_rate / 10000)::bigint;
    a.amount_change_ttc_centimes := a.amount_change_ht_centimes + a.amount_change_vat_centimes;
    IF p_id IS NULL THEN
      INSERT INTO public.contract_amendments (id, company_id, contract_id, number, reason, amount_change_ht_centimes, vat_rate_bp,
                                              amount_change_vat_centimes, amount_change_ttc_centimes, days_change, status, document_id,
                                              created_by)
      VALUES (a.id, c, k.id, coalesce((SELECT max(x.number) FROM public.contract_amendments x WHERE x.contract_id = k.id), 0) + 1,
              a.reason, a.amount_change_ht_centimes, a.vat_rate_bp, a.amount_change_vat_centimes, a.amount_change_ttc_centimes,
              a.days_change, a.status, a.document_id, app.current_user_id());
    ELSE
      UPDATE public.contract_amendments
         SET reason = a.reason, amount_change_ht_centimes = a.amount_change_ht_centimes, vat_rate_bp = a.vat_rate_bp,
             amount_change_vat_centimes = a.amount_change_vat_centimes, amount_change_ttc_centimes = a.amount_change_ttc_centimes,
             days_change = a.days_change, status = a.status, document_id = a.document_id
       WHERE id = a.id;
    END IF;
    RETURN a.id;
  END
  $$;

CREATE FUNCTION app.amendment_save_once(p_event uuid, p_contract uuid, p_id uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    h := md5(jsonb_build_array(p_contract, p_id, p_fields)::text);
    v := app._event_begin(p_event, 'amendment_save', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.amendment_save(p_contract, p_id, p_fields);
    RETURN app._event_end(p_event, 'amendment_save', h, v);
  END
  $$;

-- contracts.manage. Approved on p_on (NULL = today; never in the future): it now counts in the
-- current amount and the deadline; the retenue guarantee follows the new cap.
CREATE FUNCTION app.amendment_approve(p_id uuid, p_on date) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_contract uuid;
    k public.contracts%ROWTYPE;
    a public.contract_amendments%ROWTYPE;
    v_on date := coalesce(p_on, app._casablanca_day(now()));
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    SELECT x.contract_id INTO v_contract FROM public.contract_amendments x WHERE x.company_id = app.current_company_id() AND x.id = p_id;
    IF v_contract IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    k := app._contract_locked(v_contract);
    PERFORM app._contract_require_open(k.status);
    SELECT * INTO a FROM public.contract_amendments x WHERE x.id = p_id FOR UPDATE;
    IF a.status = 'approuve' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF v_on > app._casablanca_day(now()) OR v_on < k.approval_notified_on THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    UPDATE public.contract_amendments SET status = 'approuve', approved_on = v_on WHERE id = a.id;
    UPDATE public.contracts SET updated_at = now() WHERE id = k.id;
    PERFORM app._contract_sync_guarantees(k.id);
    -- QA fix (HIGH 2): the caps of the décomptes not invoiced yet move: new rev, check superseded.
    PERFORM app._contract_touch_decomptes(k.id);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Guarantees of a contract
-- ---------------------------------------------------------------------------------------------

-- The retenue cap: round(current amount in the retenue basis x retenue_cap_bp / 10000). NULL when not
-- filled.
CREATE FUNCTION app._retenue_cap(p_contract uuid) RETURNS bigint
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT round((CASE WHEN k.retenue_basis = 'ht' THEN a.ht_centimes ELSE a.ttc_centimes END)::numeric * k.retenue_cap_bp / 10000)::bigint
      FROM public.contracts k, app._contract_amount_now(k.id) a
     WHERE k.id = p_contract AND k.retenue_cap_bp IS NOT NULL AND k.retenue_basis IS NOT NULL
  $$;

-- The amount the rule asks for a contract guarantee of that kind (NULL = no rule: a reason is typed).
CREATE FUNCTION app._contract_guarantee_rule(p_contract uuid, p_kind text) RETURNS bigint
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE p_kind
             WHEN 'definitive' THEN (SELECT app._definitive_rule(k) FROM public.contracts k WHERE k.id = p_contract)
             WHEN 'retenue' THEN nullif(app._retenue_cap(p_contract), 0)
           END
  $$;

-- Internal (0130 body + the retenue guarantee). See the 0130 header (5).
CREATE OR REPLACE FUNCTION app._contract_sync_guarantees(p_contract uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    k public.contracts%ROWTYPE;
    v_kind text;
    v_amt bigint;
    v_setup date;
  BEGIN
    SELECT * INTO k FROM public.contracts x WHERE x.id = p_contract;
    IF k.status IN ('recu_definitif', 'solde', 'resilie') THEN
      RETURN;
    END IF;
    v_setup := k.approval_notified_on + k.caution_definitive_days;
    FOREACH v_kind IN ARRAY ARRAY['definitive', 'retenue'] LOOP
      v_amt := CASE WHEN v_kind = 'definitive' THEN app._definitive_rule(k)
                    WHEN k.retenue_replaced_by_caution THEN app._contract_guarantee_rule(k.id, 'retenue') END;
      IF v_amt IS NULL THEN
        DELETE FROM public.guarantees g WHERE g.contract_id = k.id AND g.kind = v_kind AND g.status = 'a_constituer';
      ELSIF EXISTS (SELECT 1 FROM public.guarantees g WHERE g.contract_id = k.id AND g.kind = v_kind AND g.status IN ('a_constituer', 'active')) THEN
        UPDATE public.guarantees g
           SET amount_centimes = v_amt, expected_setup_on = CASE WHEN v_kind = 'definitive' THEN v_setup ELSE g.expected_setup_on END,
               rev = g.rev + 1
         WHERE g.contract_id = k.id AND g.kind = v_kind AND g.status = 'a_constituer' AND g.amount_reason IS NULL
           AND (g.amount_centimes, g.expected_setup_on)
               IS DISTINCT FROM (v_amt, CASE WHEN v_kind = 'definitive' THEN v_setup ELSE g.expected_setup_on END);
      ELSE
        INSERT INTO public.guarantees (company_id, contract_id, kind, amount_centimes, expected_setup_on, created_by)
        VALUES (k.company_id, k.id, v_kind, v_amt, CASE WHEN v_kind = 'definitive' THEN v_setup END, app.current_user_id());
      END IF;
    END LOOP;
  END
  $$;

-- contracts.manage. A contract guarantee: new (p_id NULL; key kind definitive | retenue | avance |
-- autre) or change while a_constituer / active. Keys: kind (new only), form, bank, reference,
-- amount_centimes, amount_reason, issued_on, expected_release_on, expected_setup_on, document_id,
-- status (a_constituer | active). Machine check as 0068: amount = the rule or a typed reason
-- (invalid_amount); active needs issued_on (+ bank and reference for a bank guarantee). A change of
-- form / bank / reference / amount / issue date is a new revision for the Checker.
CREATE FUNCTION app.contract_guarantee_save(p_contract uuid, p_id uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    k public.contracts%ROWTYPE;
    g public.guarantees%ROWTYPE;
    o public.guarantees%ROWTYPE;
    v_rule bigint;
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    c := app.current_company_id();
    k := app._contract_locked(p_contract);
    PERFORM app._contract_require_open(k.status);
    PERFORM app._json_keys(p_fields, ARRAY['kind', 'form', 'bank', 'reference', 'amount_centimes', 'amount_reason', 'issued_on',
                                           'expected_release_on', 'expected_setup_on', 'document_id', 'status']);
    IF p_id IS NULL THEN
      g.id := gen_random_uuid();
      g.kind := app._j_text(p_fields, 'kind');
      IF g.kind IS NULL OR g.kind NOT IN ('definitive', 'retenue', 'avance', 'autre') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      g.form := 'caution_bancaire';
      g.status := 'a_constituer';
    ELSE
      IF p_fields ? 'kind' THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      SELECT * INTO g FROM public.guarantees x WHERE x.company_id = c AND x.contract_id = k.id AND x.id = p_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF g.status NOT IN ('a_constituer', 'active') THEN
        RAISE EXCEPTION 'already_decided';
      END IF;
    END IF;
    o := g;
    IF p_fields ? 'form' THEN g.form := app._j_text(p_fields, 'form'); END IF;
    IF p_fields ? 'bank' THEN g.bank := app._j_text(p_fields, 'bank'); END IF;
    IF p_fields ? 'reference' THEN g.reference := app._j_text(p_fields, 'reference'); END IF;
    IF p_fields ? 'amount_centimes' THEN g.amount_centimes := app._j_bigint(p_fields, 'amount_centimes'); END IF;
    IF p_fields ? 'amount_reason' THEN g.amount_reason := app._j_text(p_fields, 'amount_reason'); END IF;
    IF p_fields ? 'issued_on' THEN g.issued_on := app._j_date(p_fields, 'issued_on'); END IF;
    IF p_fields ? 'expected_release_on' THEN g.expected_release_on := app._j_date(p_fields, 'expected_release_on'); END IF;
    IF p_fields ? 'expected_setup_on' THEN g.expected_setup_on := app._j_date(p_fields, 'expected_setup_on'); END IF;
    IF p_fields ? 'document_id' THEN
      g.document_id := app._j_uuid(p_fields, 'document_id');
      PERFORM app._readable_document(g.document_id);
    END IF;
    IF p_fields ? 'status' THEN
      g.status := app._j_text(p_fields, 'status');
      IF g.status IS NULL OR g.status NOT IN ('a_constituer', 'active') THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
    END IF;
    IF g.form IS NULL OR g.form NOT IN ('caution_bancaire', 'depot', 'retenue_sur_acomptes')
       OR length(g.bank) > 120 OR length(g.reference) > 120 OR length(g.amount_reason) > 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF g.amount_centimes IS NULL OR g.amount_centimes NOT BETWEEN 1 AND 100000000000000 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    v_rule := app._contract_guarantee_rule(k.id, g.kind);
    IF (v_rule IS NULL OR g.amount_centimes <> v_rule) AND g.amount_reason IS NULL THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF g.status = 'active' AND (g.issued_on IS NULL OR (g.form = 'caution_bancaire' AND (g.bank IS NULL OR g.reference IS NULL))) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF g.issued_on > app._casablanca_day(now()) THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    BEGIN
      IF p_id IS NULL THEN
        INSERT INTO public.guarantees (id, company_id, contract_id, kind, form, bank, reference, amount_centimes, amount_reason, issued_on,
                                       expected_release_on, expected_setup_on, status, document_id, created_by)
        VALUES (g.id, c, k.id, g.kind, g.form, g.bank, g.reference, g.amount_centimes, g.amount_reason, g.issued_on,
                g.expected_release_on, g.expected_setup_on, g.status, g.document_id, app.current_user_id());
      ELSE
        UPDATE public.guarantees
           SET form = g.form, bank = g.bank, reference = g.reference, amount_centimes = g.amount_centimes, amount_reason = g.amount_reason,
               issued_on = g.issued_on, expected_release_on = g.expected_release_on, expected_setup_on = g.expected_setup_on,
               status = g.status, document_id = g.document_id
         WHERE id = g.id
           AND (form, bank, reference, amount_centimes, amount_reason, issued_on, expected_release_on, expected_setup_on, status, document_id)
               IS DISTINCT FROM (g.form, g.bank, g.reference, g.amount_centimes, g.amount_reason, g.issued_on, g.expected_release_on,
                                 g.expected_setup_on, g.status, g.document_id);
        IF (g.form, g.bank, g.reference, g.amount_centimes, g.issued_on) IS DISTINCT FROM (o.form, o.bank, o.reference, o.amount_centimes, o.issued_on) THEN
          PERFORM app._check_touch('guarantee', g.id);
        END IF;
      END IF;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'duplicate_document';
    END;
    RETURN g.id;
  END
  $$;

CREATE FUNCTION app.contract_guarantee_save_once(p_event uuid, p_contract uuid, p_id uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    h := md5(jsonb_build_array(p_contract, p_id, p_fields)::text);
    v := app._event_begin(p_event, 'contract_guarantee_save', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.contract_guarantee_save(p_contract, p_id, p_fields);
    RETURN app._event_end(p_event, 'contract_guarantee_save', h, v);
  END
  $$;

-- A planned "todo" activity on a record, for p_user (else the caller), due today (Casablanca).
CREATE FUNCTION app._marches_todo(p_type text, p_id uuid, p_summary text, p_user uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_type uuid;
  BEGIN
    SELECT a.id INTO v_type FROM public.activity_types a WHERE a.company_id = c AND a.key = 'todo';
    IF v_type IS NOT NULL THEN
      INSERT INTO public.record_activities (company_id, record_type, record_id, activity_type_id, summary, due_date, assigned_user_id, created_by)
      VALUES (c, p_type::app.chatter_record_type, p_id, v_type, p_summary, app._casablanca_day(now()), coalesce(p_user, app.current_user_id()), app.current_user_id());
    END IF;
  END
  $$;

-- Trigger: a contract's définitive set up (active) -> the tender's active provisoires to release.
CREATE FUNCTION app.tg_guarantee_definitive_active() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_tender uuid;
    v_n integer;
    v_user uuid;
  BEGIN
    IF NEW.kind <> 'definitive' OR NEW.contract_id IS NULL OR NEW.status <> 'active'
       OR (TG_OP = 'UPDATE' AND OLD.status = 'active') THEN
      RETURN NULL;
    END IF;
    SELECT k.tender_id INTO v_tender FROM public.contracts k WHERE k.id = NEW.contract_id;
    IF v_tender IS NULL THEN
      RETURN NULL;
    END IF;
    UPDATE public.guarantees g SET status = 'a_liberer'
     WHERE g.company_id = NEW.company_id AND g.tender_id = v_tender AND g.kind = 'provisoire' AND g.status = 'active';
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n > 0 THEN
      SELECT t.responsible_user_id INTO v_user FROM public.tenders t
        JOIN public.memberships m ON m.company_id = t.company_id AND m.user_id = t.responsible_user_id AND m.active
       WHERE t.id = v_tender;
      PERFORM app._marches_todo('tender', v_tender, 'Récupérer la caution provisoire', v_user);
    END IF;
    RETURN NULL;
  END
  $$;
CREATE TRIGGER guarantees_definitive_active AFTER INSERT OR UPDATE OF status ON public.guarantees
  FOR EACH ROW EXECUTE FUNCTION app.tg_guarantee_definitive_active();

-- ---------------------------------------------------------------------------------------------
-- 7. Receptions
-- ---------------------------------------------------------------------------------------------

-- contracts.manage. The provisional / final reception (one per kind; a second save changes it).
-- Keys: reception_on (required), reservations, reservations_deadline, lifted_on, document_id. See the
-- header (5). Returns the reception id.
CREATE FUNCTION app.reception_save(p_contract uuid, p_kind text, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    k public.contracts%ROWTYPE;
    r public.contract_receptions%ROWTYPE;
    v_new boolean;
    v_prov date;
    v_def date;
    v_start date;
    v_n integer;
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    c := app.current_company_id();
    k := app._contract_locked(p_contract);
    PERFORM app._contract_require_open(k.status);
    IF p_kind IS NULL OR p_kind NOT IN ('provisoire', 'definitive') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._json_keys(p_fields, ARRAY['reception_on', 'reservations', 'reservations_deadline', 'lifted_on', 'document_id']);
    SELECT * INTO r FROM public.contract_receptions x WHERE x.contract_id = k.id AND x.kind = p_kind FOR UPDATE;
    v_new := NOT FOUND;
    IF v_new THEN
      r.id := gen_random_uuid();
    END IF;
    IF p_fields ? 'reception_on' THEN r.reception_on := app._j_date(p_fields, 'reception_on'); END IF;
    IF p_fields ? 'reservations' THEN r.reservations := app._j_text(p_fields, 'reservations'); END IF;
    IF p_fields ? 'reservations_deadline' THEN r.reservations_deadline := app._j_date(p_fields, 'reservations_deadline'); END IF;
    IF p_fields ? 'lifted_on' THEN r.lifted_on := app._j_date(p_fields, 'lifted_on'); END IF;
    IF p_fields ? 'document_id' THEN
      r.document_id := app._j_uuid(p_fields, 'document_id');
      PERFORM app._readable_document(r.document_id);
    END IF;
    IF r.reception_on IS NULL OR length(r.reservations) > 4000 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT x.reception_on INTO v_prov FROM public.contract_receptions x WHERE x.contract_id = k.id AND x.kind = 'provisoire';
    SELECT x.reception_on INTO v_def FROM public.contract_receptions x WHERE x.contract_id = k.id AND x.kind = 'definitive';
    IF p_kind = 'definitive' AND v_prov IS NULL THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    SELECT min(s.effective_on) INTO v_start FROM public.service_orders s WHERE s.contract_id = k.id AND s.kind = 'commencement';
    IF r.reception_on > app._casablanca_day(now()) OR r.lifted_on > app._casablanca_day(now())
       OR r.reservations_deadline < r.reception_on OR r.lifted_on < r.reception_on
       OR (p_kind = 'provisoire' AND (r.reception_on < v_start OR r.reception_on < k.approval_notified_on OR r.reception_on > v_def))
       OR (p_kind = 'definitive' AND r.reception_on < v_prov) THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF v_new THEN
      INSERT INTO public.contract_receptions (id, company_id, contract_id, kind, reception_on, reservations, reservations_deadline, lifted_on,
                                              document_id, created_by)
      VALUES (r.id, c, k.id, p_kind, r.reception_on, r.reservations, r.reservations_deadline, r.lifted_on, r.document_id, app.current_user_id());
    ELSE
      UPDATE public.contract_receptions
         SET reception_on = r.reception_on, reservations = r.reservations, reservations_deadline = r.reservations_deadline,
             lifted_on = r.lifted_on, document_id = r.document_id
       WHERE id = r.id;
    END IF;
    IF p_kind = 'provisoire' AND k.status IN ('notifie', 'en_cours', 'ajourne') THEN
      UPDATE public.contracts SET status = 'recu_provisoire', updated_at = now() WHERE id = k.id;
    ELSIF p_kind = 'definitive' AND v_new THEN
      UPDATE public.contracts SET status = 'recu_definitif', updated_at = now() WHERE id = k.id;
      UPDATE public.guarantees g SET status = 'a_liberer', expected_release_on = r.reception_on
       WHERE g.company_id = c AND g.contract_id = k.id AND g.kind IN ('definitive', 'retenue') AND g.status = 'active';
      GET DIAGNOSTICS v_n = ROW_COUNT;
      IF v_n > 0 THEN
        PERFORM app._marches_todo('public_contract', k.id, 'Demander la mainlevée', NULL);
      END IF;
    END IF;
    PERFORM app._decompte_refresh_days(k.id);
    RETURN r.id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8. Ownership and EXECUTE grants
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app._contract_amount_now(uuid)',
    'app._contract_deadline(uuid, date)',
    'app._contract_status_from_orders(uuid)',
    'app._retenue_cap(uuid)',
    'app._contract_guarantee_rule(uuid, text)',
    'app._marches_todo(text, uuid, text, uuid)',
    'app.tg_guarantee_definitive_active()'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app.contract_current_amount(uuid)',
    'app.contract_deadline(uuid, date)',
    'app.service_order_save(uuid, uuid, jsonb)',
    'app.service_order_save_once(uuid, uuid, uuid, jsonb)',
    'app.service_order_delete(uuid)',
    'app.amendment_save(uuid, uuid, jsonb)',
    'app.amendment_save_once(uuid, uuid, uuid, jsonb)',
    'app.amendment_approve(uuid, date)',
    'app.contract_guarantee_save(uuid, uuid, jsonb)',
    'app.contract_guarantee_save_once(uuid, uuid, uuid, jsonb)',
    'app.reception_save(uuid, text, jsonb)'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;
