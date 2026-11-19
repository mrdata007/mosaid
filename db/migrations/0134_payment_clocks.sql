-- 0134: Marchés step MP3b — the payment clock of public décomptes (décret 2-16-344) and the
-- moratory interest estimate. Spec docs/superpowers/specs/2026-11-19-mp3-contracts-decomptes.md.
-- Interest is SHOWN, never booked. No rate lives here: moratory_rates is typed each quarter by the
-- admin CLI (app.admin_set_moratory_rate, not granted to app_user).
--
-- 1. payment_clocks (one per décompte: filed_on, service_fait_on typed or NULL) +
--    payment_clock_suspensions (from_on, to_on NULL = still running, reason). Written by
--    app.payment_clock_save (contracts.manage), public contracts with payment_decree only (else
--    invalid_event), an invoiced décompte (else invalid_transition) of an open contract
--    (already_decided); overlapping suspensions -> invalid_date.
-- 2. moratory_rates (quarter 'YYYY-Qn', rate_bp, source_note): no company (national rate), RLS on,
--    read by any signed-in member of a company, no app_user write.
-- 3. app.payment_delay(décompte) (contracts.view):
--      service_fait = typed, else filed_on + 31 days ("deemed the 31st day", art. 5-6)
--      due_on = service_fait + payment_days, then each suspension (by from_on) that starts before
--               the current due date adds (to_on, or today, - from_on) days
--      paid_on = the latest live allocation date once the invoice is covered: allocations (payments
--               not bounced / cancelled, not released) + posted credit notes >= invoice TTC - the
--               invoice's holdbacks (the buyer pays the net)
--      days_late = max(0, (paid_on, else today Casablanca) - due_on)
--      base = buyer period TTC - buyer period retenue (art. 10; penalties not deducted)
--      interest = sum over calendar quarters of the late days (due_on + 1 .. end) of
--                 round(base x days_in_quarter x rate_bp / (10000 x 365)); a quarter without a rate
--                 -> interest NULL + missing_quarters. Hand-checked: base 8 640 000, due 2026-03-20,
--                 paid 2026-04-19: 11 days at 350 bp = 9 113 + 19 days at 360 bp = 16 191 -> 25 304.
--    Private contract or payment_decree false: due_on = the invoice's due date, no interest (NULL).
-- 4. app.public_payments() (contracts.view): app.payment_delay for every invoiced décompte.
-- 5. Ownership, grants.

CREATE TABLE public.payment_clocks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies (id),
  contract_id     uuid NOT NULL,
  decompte_id     uuid NOT NULL,
  filed_on        date NOT NULL,
  service_fait_on date,
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (decompte_id),
  CHECK (service_fait_on IS NULL OR service_fait_on >= filed_on),
  FOREIGN KEY (company_id, contract_id, decompte_id) REFERENCES public.decomptes (company_id, contract_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);

CREATE TABLE public.payment_clock_suspensions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies (id),
  clock_id   uuid NOT NULL,
  from_on    date NOT NULL,
  to_on      date,
  reason     text NOT NULL CHECK (reason = btrim(reason) AND length(reason) BETWEEN 1 AND 500),
  UNIQUE (company_id, id),
  CHECK (to_on IS NULL OR to_on >= from_on),
  FOREIGN KEY (company_id, clock_id) REFERENCES public.payment_clocks (company_id, id)
);

CREATE TABLE public.moratory_rates (
  quarter     text PRIMARY KEY CHECK (quarter ~ '^[0-9]{4}-Q[1-4]$'),
  rate_bp     integer NOT NULL CHECK (rate_bp BETWEEN 1 AND 10000),
  source_note text CHECK (source_note IS NULL OR length(source_note) BETWEEN 1 AND 500),
  set_at      timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.payment_clocks OWNER TO app_owner;
ALTER TABLE public.payment_clock_suspensions OWNER TO app_owner;
ALTER TABLE public.moratory_rates OWNER TO app_owner;

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.payment_clocks FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.payment_clock_suspensions FOR EACH ROW EXECUTE FUNCTION app.audit_row();

ALTER TABLE public.payment_clocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_clock_suspensions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.moratory_rates ENABLE ROW LEVEL SECURITY;

CREATE POLICY payment_clocks_select ON public.payment_clocks FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('contracts.view')));
CREATE POLICY payment_clock_suspensions_select ON public.payment_clock_suspensions FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('contracts.view')));
CREATE POLICY moratory_rates_select ON public.moratory_rates FOR SELECT TO app_user
  USING ((SELECT app.current_company_id()) IS NOT NULL);

GRANT SELECT ON public.payment_clocks, public.payment_clock_suspensions, public.moratory_rates TO app_user;

-- ---------------------------------------------------------------------------------------------
-- Rates (admin CLI)
-- ---------------------------------------------------------------------------------------------

-- Admin login only (not granted to app_user): the rate of a quarter, as published.
CREATE FUNCTION app.admin_set_moratory_rate(p_quarter text, p_rate_bp integer, p_source_note text) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_quarter IS NULL OR p_quarter !~ '^[0-9]{4}-Q[1-4]$' OR p_rate_bp IS NULL OR p_rate_bp NOT BETWEEN 1 AND 10000
       OR length(btrim(p_source_note)) > 500 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    INSERT INTO public.moratory_rates (quarter, rate_bp, source_note)
    VALUES (p_quarter, p_rate_bp, nullif(btrim(p_source_note), ''))
    ON CONFLICT (quarter) DO UPDATE SET rate_bp = EXCLUDED.rate_bp, source_note = EXCLUDED.source_note, set_at = now();
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- The clock
-- ---------------------------------------------------------------------------------------------

-- contracts.manage. The clock of a décompte of a public contract under the decree. Keys: filed_on
-- (required, not in the future), service_fait_on (NULL = deemed), suspensions [{from_on, to_on,
-- reason}] (replace them all; from_on >= filed_on). Returns the clock id.
CREATE FUNCTION app.payment_clock_save(p_decompte uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    d public.decomptes%ROWTYPE;
    k public.contracts%ROWTYPE;
    v uuid;
    v_filed date;
    v_sf date;
    l jsonb;
    v_from date;
    v_to date;
    v_reason text;
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    c := app.current_company_id();
    d := app._decompte_locked(p_decompte);
    SELECT * INTO k FROM public.contracts x WHERE x.id = d.contract_id;
    IF k.client_kind <> 'public' OR k.payment_decree IS NOT TRUE THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- QA fix (LOW 9): an invoiced décompte of an open contract only.
    PERFORM app._contract_require_open(k.status);
    IF d.status <> 'facture' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    PERFORM app._json_keys(p_fields, ARRAY['filed_on', 'service_fait_on', 'suspensions']);
    SELECT x.id, x.filed_on, x.service_fait_on INTO v, v_filed, v_sf FROM public.payment_clocks x WHERE x.decompte_id = d.id FOR UPDATE;
    IF p_fields ? 'filed_on' THEN v_filed := app._j_date(p_fields, 'filed_on'); END IF;
    IF p_fields ? 'service_fait_on' THEN v_sf := app._j_date(p_fields, 'service_fait_on'); END IF;
    IF v_filed IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_filed > app._casablanca_day(now()) OR v_sf < v_filed OR v_sf > app._casablanca_day(now()) THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF v IS NULL THEN
      INSERT INTO public.payment_clocks (company_id, contract_id, decompte_id, filed_on, service_fait_on, created_by)
      VALUES (c, d.contract_id, d.id, v_filed, v_sf, app.current_user_id())
      RETURNING id INTO v;
    ELSE
      UPDATE public.payment_clocks SET filed_on = v_filed, service_fait_on = v_sf
       WHERE id = v AND (filed_on, service_fait_on) IS DISTINCT FROM (v_filed, v_sf);
    END IF;
    IF p_fields ? 'suspensions' THEN
      PERFORM app._json_array(p_fields -> 'suspensions');
      DELETE FROM public.payment_clock_suspensions s WHERE s.clock_id = v;
      FOR l IN SELECT e FROM jsonb_array_elements(p_fields -> 'suspensions') e LOOP
        IF jsonb_typeof(l) <> 'object' THEN RAISE EXCEPTION 'invalid_event'; END IF;
        PERFORM app._json_keys(l, ARRAY['from_on', 'to_on', 'reason']);
        v_from := app._j_date(l, 'from_on');
        v_to := app._j_date(l, 'to_on');
        v_reason := app._j_text(l, 'reason');
        IF v_from IS NULL OR v_reason IS NULL OR length(v_reason) > 500 THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        IF v_from < v_filed OR v_to < v_from OR v_from > app._casablanca_day(now()) OR v_to > app._casablanca_day(now()) THEN
          RAISE EXCEPTION 'invalid_date';
        END IF;
        INSERT INTO public.payment_clock_suspensions (company_id, clock_id, from_on, to_on, reason) VALUES (c, v, v_from, v_to, v_reason);
      END LOOP;
      -- QA fix (LOW 8): suspensions may touch, never overlap ([from, to), an open one runs on).
      IF EXISTS (SELECT 1 FROM public.payment_clock_suspensions a JOIN public.payment_clock_suspensions b
                   ON a.clock_id = b.clock_id AND a.id < b.id
                  WHERE a.clock_id = v AND daterange(a.from_on, a.to_on, '[)') && daterange(b.from_on, b.to_on, '[)')) THEN
        RAISE EXCEPTION 'invalid_date';
      END IF;
    END IF;
    RETURN v;
  END
  $$;

-- Internal. Interest of p_base for the late days p_due + 1 .. p_end, quarter by quarter (header 3).
-- No late day -> 0. Any quarter without a rate -> interest NULL and that quarter listed.
CREATE FUNCTION app._moratory_interest(p_base bigint, p_due date, p_end date, OUT interest_centimes bigint, OUT missing_quarters text[])
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_from date;
    v_q_end date;
    v_to date;
    v_key text;
    v_rate integer;
    v_sum bigint := 0;
  BEGIN
    missing_quarters := '{}';
    IF p_base IS NULL OR p_due IS NULL OR p_end IS NULL THEN
      interest_centimes := NULL;
      RETURN;
    END IF;
    v_from := p_due + 1;
    WHILE v_from <= p_end LOOP
      v_q_end := (date_trunc('quarter', v_from) + interval '3 months' - interval '1 day')::date;
      v_to := least(v_q_end, p_end);
      v_key := extract(year FROM v_from)::int || '-Q' || extract(quarter FROM v_from)::int;
      SELECT r.rate_bp INTO v_rate FROM public.moratory_rates r WHERE r.quarter = v_key;
      IF v_rate IS NULL THEN
        missing_quarters := missing_quarters || v_key;
      ELSE
        v_sum := v_sum + round(p_base::numeric * (v_to - v_from + 1) * v_rate / (10000 * 365))::bigint;
      END IF;
      v_rate := NULL;
      v_from := v_to + 1;
    END LOOP;
    interest_centimes := CASE WHEN cardinality(missing_quarters) > 0 THEN NULL ELSE v_sum END;
  END
  $$;

-- Internal. The day the invoice became fully paid (header 3), else NULL.
CREATE FUNCTION app._invoice_paid_on(p_invoice uuid) RETURNS date
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH i AS (
      SELECT x.id, x.ttc_centimes FROM public.invoices x WHERE x.id = p_invoice AND x.status = 'posted'
    ),
    a AS (
      SELECT coalesce(sum(al.amount_centimes), 0)::bigint AS paid, max(p.paid_on) AS last_on
        FROM public.payment_allocations al
        JOIN public.payments p ON p.id = al.payment_id
       WHERE al.invoice_id = p_invoice AND al.released_at IS NULL AND p.status NOT IN ('bounced', 'cancelled')
    ),
    cr AS (
      SELECT coalesce(sum(x.ttc_centimes), 0)::bigint AS amt FROM public.invoices x
       WHERE x.corrects_invoice_id = p_invoice AND x.kind = 'credit_note' AND x.status = 'posted'
    ),
    hb AS (
      SELECT coalesce(sum(h.amount_centimes), 0)::bigint AS amt FROM public.invoice_holdbacks h WHERE h.invoice_id = p_invoice
    )
    SELECT CASE WHEN a.paid > 0 AND a.paid + cr.amt >= i.ttc_centimes - hb.amt THEN a.last_on END
      FROM i, a, cr, hb
  $$;

-- Internal. One row of app.payment_delay (no permission).
CREATE FUNCTION app._payment_delay(p_decompte uuid)
  RETURNS TABLE (decompte_id uuid, contract_id uuid, invoice_id uuid, under_decree boolean, filed_on date, service_fait_on date,
                 service_fait_deemed boolean, due_on date, suspended_days integer, paid_on date, days_late integer,
                 base_centimes bigint, interest_centimes bigint, missing_quarters text[])
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.decomptes%ROWTYPE;
    k public.contracts%ROWTYPE;
    ck public.payment_clocks%ROWTYPE;
    s record;
    v_today date := app._casablanca_day(now());
    per jsonb;
    v_add integer;
    mi record;
  BEGIN
    SELECT * INTO d FROM public.decomptes x WHERE x.id = p_decompte;
    SELECT * INTO k FROM public.contracts x WHERE x.id = d.contract_id;
    decompte_id := d.id;
    contract_id := k.id;
    invoice_id := CASE WHEN d.status = 'facture' THEN d.invoice_id END;
    under_decree := k.client_kind = 'public' AND k.payment_decree IS TRUE;
    suspended_days := 0;
    missing_quarters := '{}';
    paid_on := app._invoice_paid_on(invoice_id);
    IF d.status IN ('approuve', 'facture') THEN
      per := app._decompte_compute(d.id, 'buyer') -> 'period';
      base_centimes := (per ->> 'ttc')::bigint - (per ->> 'retenue')::bigint;
    END IF;
    IF under_decree THEN
      SELECT * INTO ck FROM public.payment_clocks x WHERE x.decompte_id = d.id;
      IF ck.id IS NOT NULL THEN
        filed_on := ck.filed_on;
        service_fait_deemed := ck.service_fait_on IS NULL;
        service_fait_on := coalesce(ck.service_fait_on, ck.filed_on + 31);
        due_on := service_fait_on + k.payment_days;
        FOR s IN SELECT x.from_on, x.to_on FROM public.payment_clock_suspensions x WHERE x.clock_id = ck.id ORDER BY x.from_on, x.id LOOP
          IF s.from_on < due_on THEN
            v_add := greatest(coalesce(s.to_on, v_today) - s.from_on, 0);
            suspended_days := suspended_days + v_add;
            due_on := due_on + v_add;
          END IF;
        END LOOP;
      END IF;
    ELSE
      SELECT i.due_date INTO due_on FROM public.invoices i WHERE i.id = invoice_id;
    END IF;
    IF due_on IS NOT NULL THEN
      days_late := greatest(0, coalesce(paid_on, v_today) - due_on);
    END IF;
    IF under_decree AND due_on IS NOT NULL AND base_centimes IS NOT NULL THEN
      SELECT * INTO mi FROM app._moratory_interest(base_centimes, due_on, coalesce(paid_on, v_today));
      interest_centimes := mi.interest_centimes;
      missing_quarters := mi.missing_quarters;
    END IF;
    RETURN NEXT;
  END
  $$;

-- contracts.view. The payment clock of one décompte (header 3). Unknown / another company's ->
-- not_found.
CREATE FUNCTION app.payment_delay(p_decompte uuid)
  RETURNS TABLE (decompte_id uuid, contract_id uuid, invoice_id uuid, under_decree boolean, filed_on date, service_fait_on date,
                 service_fait_deemed boolean, due_on date, suspended_days integer, paid_on date, days_late integer,
                 base_centimes bigint, interest_centimes bigint, missing_quarters text[])
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('contracts.view');
    IF NOT EXISTS (SELECT 1 FROM public.decomptes x WHERE x.company_id = app.current_company_id() AND x.id = p_decompte) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN QUERY SELECT * FROM app._payment_delay(p_decompte);
  END
  $$;

-- contracts.view. Every invoiced décompte of the company with its clock (M-MP-50).
CREATE FUNCTION app.public_payments()
  RETURNS TABLE (decompte_id uuid, decompte_number integer, contract_id uuid, contract_number text, customer_id uuid, invoice_id uuid,
                 under_decree boolean, filed_on date, service_fait_on date, service_fait_deemed boolean, due_on date, suspended_days integer,
                 paid_on date, days_late integer, base_centimes bigint, interest_centimes bigint, missing_quarters text[])
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('contracts.view');
    RETURN QUERY
      SELECT d.id, d.number, k.id, k.number, k.customer_id, p.invoice_id, p.under_decree, p.filed_on, p.service_fait_on,
             p.service_fait_deemed, p.due_on, p.suspended_days, p.paid_on, p.days_late, p.base_centimes, p.interest_centimes,
             p.missing_quarters
        FROM public.decomptes d
        JOIN public.contracts k ON k.id = d.contract_id
        CROSS JOIN LATERAL app._payment_delay(d.id) p
       WHERE d.company_id = app.current_company_id() AND d.status = 'facture'
       ORDER BY p.days_late DESC NULLS LAST, k.number, d.number;
  END
  $$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['app.admin_set_moratory_rate(text, integer, text)', 'app._moratory_interest(bigint, date, date)',
                           'app._invoice_paid_on(uuid)', 'app._payment_delay(uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['app.payment_clock_save(uuid, jsonb)', 'app.payment_delay(uuid)', 'app.public_payments()'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;
