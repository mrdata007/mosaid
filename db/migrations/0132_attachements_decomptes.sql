-- 0132: Marchés step MP3b — attachements and décomptes (cumulative, ours vs the buyer's) and THE
-- décompte calculation. Spec docs/superpowers/specs/2026-11-19-mp3-contracts-decomptes.md. REVIEW
-- STOP: money (every figure computed here).
--
-- 1. attachements (number per contract, period, brouillon -> remis (filed_on) -> accepte (signed_on))
--    + attachement_lines (a prix line of the contract, qty_period >= 0). Editable in brouillon only.
-- 2. decomptes (number per contract; kind provisoire | dernier_provisoire | definitif; brouillon ->
--    propose -> approuve -> facture). One not-invoiced décompte per contract (unique index): n+1 needs
--    n facture; definitif needs a provisional reception; nothing after a definitif. Creation needs
--    complete terms (terms_incomplete). decompte_lines: one per prix line, qty_cum_ours (pre-filled:
--    previous décompte's buyer quantity, else ours, + the attachement's qty_period), qty_cum_buyer.
--    decompte_adjustments: one row per code. retenue_garantie and penalite are basis 'rule' (sign
--    -1; amount_cum_ours = the computed figure, refreshed at every write); the others 'manual' with
--    typed cumulative amounts (revision_prix and autre sign +1 / -1, the others -1), carried over
--    from the previous décompte (its buyer figure, else ours) at creation.
-- 3. THE calculation (app._decompte_cum, internal; app.decompte_compute, contracts.view). All figures
--    cumulative; "previous" = the previous décompte's BUYER figures (recursion; buyer falls back to
--    ours where not typed):
--      works HT per VAT rate = sum over prix lines of round(qty_cum x unit price)
--      revision HT = sign x revision_prix amount, at revision_vat_rate_bp (none -> terms_incomplete)
--      VAT per rate on the running total: cum_vat = round(cum_ht x rate / 10000) (Ali 2026-11-19: the
--      buyer and the TGR work out VAT on the cumulative HT; period VAT = cum_vat - previous cum_vat)
--      ttc = ht + vat
--      retenue = 0 when replaced by a caution, else min(round(basis x retenue_bp / 10000),
--                round(cap base x retenue_cap_bp / 10000)); basis / cap base = ttc or ht
--                (retenue_basis), cap base = contract amount now (initial + approved avenants)
--      penalty = min(round(current ttc x penalty_per_day_millionths x penalty_days_ours / 1 000 000),
--                round(current ttc x penalty_cap_bp / 10000)); current ttc = the contract amount now
--                (initial + approved avenants, TTC), never the décompte's; days late from the contract
--                deadline. Cumulative, so each instalment takes off only the penalty not taken yet.
--      penalty_days_ours follows the deadline (app._decompte_refresh_days) on brouillon décomptes
--                until typed (penalty_days_typed): stops, extensions and the provisional reception
--                recount it, so the last décompte after the reception carries the exact number.
--      buyer side of retenue / penalty: the typed buyer amount, else the rule on the buyer figures
--      net = ttc - retenue - penalty - avance - retenue_source + (sign x autre)
--      period = cumulative - previous, per figure and per rate; this instalment = period net.
-- 4. Writes (contracts.manage): decompte_create(_once) / decompte_save (brouillon only; a cumulative
--    quantity below the previous décompte's -> cumulative_decrease; only prix lines of the contract)
--    / decompte_propose (terms complete) / decompte_record_approved (the buyer's figures; typed buyer
--    net <> computed buyer net -> totals_mismatch, nothing written) / decompte_request_check
--    (Checker subject decompte_approved at rev; status approuve). Every save / record bumps rev and
--    supersedes the waiting check.
-- 5. attachement_save(_once) / attachement_file / attachement_accept (contracts.manage).
-- 6. Chatter tracked field: decompte status. client_events kinds attachement_save, decompte_create.

-- ---------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.attachements (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.companies (id),
  contract_id uuid NOT NULL,
  number      integer NOT NULL CHECK (number BETWEEN 1 AND 10000),
  period_from date NOT NULL,
  period_to   date NOT NULL,
  status      text NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon', 'remis', 'accepte')),
  filed_on    date,
  signed_on   date,
  document_id uuid,
  created_by  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, contract_id, id),
  UNIQUE (contract_id, number),
  CHECK (period_to >= period_from),
  CHECK ((status IN ('remis', 'accepte')) = (filed_on IS NOT NULL)),
  CHECK ((status = 'accepte') = (signed_on IS NOT NULL)),
  CHECK (signed_on IS NULL OR signed_on >= filed_on),
  FOREIGN KEY (company_id, contract_id) REFERENCES public.contracts (company_id, id),
  FOREIGN KEY (company_id, document_id) REFERENCES public.drive_documents (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);

CREATE TABLE public.attachement_lines (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL REFERENCES public.companies (id),
  contract_id    uuid NOT NULL,
  attachement_id uuid NOT NULL,
  price_line_id  uuid NOT NULL,
  qty_period     numeric(14,3) NOT NULL CHECK (qty_period >= 0),
  UNIQUE (company_id, id),
  UNIQUE (attachement_id, price_line_id),
  FOREIGN KEY (company_id, contract_id, attachement_id) REFERENCES public.attachements (company_id, contract_id, id),
  FOREIGN KEY (company_id, contract_id, price_line_id) REFERENCES public.contract_price_lines (company_id, contract_id, id)
);

CREATE TABLE public.decomptes (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id             uuid NOT NULL REFERENCES public.companies (id),
  contract_id            uuid NOT NULL,
  number                 integer NOT NULL CHECK (number BETWEEN 1 AND 10000),
  kind                   text NOT NULL CHECK (kind IN ('provisoire', 'dernier_provisoire', 'definitif')),
  attachement_id         uuid,
  period_to              date NOT NULL,
  status                 text NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon', 'propose', 'approuve', 'facture')),
  penalty_days_ours      integer NOT NULL DEFAULT 0 CHECK (penalty_days_ours BETWEEN 0 AND 36500),
  penalty_days_typed     boolean NOT NULL DEFAULT false,
  approved_on            date,
  buyer_net_cum_centimes bigint CHECK (buyer_net_cum_centimes BETWEEN -100000000000000 AND 100000000000000),
  buyer_document_id      uuid,
  rev                    integer NOT NULL DEFAULT 1 CHECK (rev >= 1),
  invoice_id             uuid,
  -- QA fix (MEDIUM 5): who recorded the buyer's figures (cannot approve their check).
  recorded_by            uuid,
  -- QA fix (HIGH 1): the figures frozen when invoiced: {"ours": cum, "buyer": cum} as app._decompte_cum.
  frozen_figures         jsonb,
  created_by             uuid NOT NULL,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, contract_id, id),
  UNIQUE (contract_id, number),
  CHECK ((status IN ('approuve', 'facture')) = (approved_on IS NOT NULL AND buyer_net_cum_centimes IS NOT NULL)),
  CHECK ((status = 'facture') = (invoice_id IS NOT NULL)),
  CHECK ((status = 'facture') = (frozen_figures IS NOT NULL)),
  CHECK (status IN ('brouillon', 'propose') OR recorded_by IS NOT NULL),
  FOREIGN KEY (company_id, contract_id) REFERENCES public.contracts (company_id, id),
  FOREIGN KEY (company_id, contract_id, attachement_id) REFERENCES public.attachements (company_id, contract_id, id),
  FOREIGN KEY (company_id, buyer_document_id) REFERENCES public.drive_documents (company_id, id),
  FOREIGN KEY (company_id, invoice_id) REFERENCES public.invoices (company_id, id),
  FOREIGN KEY (company_id, recorded_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
-- One décompte not invoiced yet per contract.
CREATE UNIQUE INDEX decomptes_open_uq ON public.decomptes (contract_id) WHERE status <> 'facture';

CREATE TABLE public.decompte_lines (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES public.companies (id),
  contract_id   uuid NOT NULL,
  decompte_id   uuid NOT NULL,
  price_line_id uuid NOT NULL,
  qty_cum_ours  numeric(14,3) NOT NULL CHECK (qty_cum_ours >= 0),
  qty_cum_buyer numeric(14,3) CHECK (qty_cum_buyer >= 0),
  UNIQUE (company_id, id),
  UNIQUE (decompte_id, price_line_id),
  FOREIGN KEY (company_id, contract_id, decompte_id) REFERENCES public.decomptes (company_id, contract_id, id),
  FOREIGN KEY (company_id, contract_id, price_line_id) REFERENCES public.contract_price_lines (company_id, contract_id, id)
);

CREATE TABLE public.decompte_adjustments (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id                uuid NOT NULL REFERENCES public.companies (id),
  contract_id               uuid NOT NULL,
  decompte_id               uuid NOT NULL,
  code                      text NOT NULL CHECK (code IN ('retenue_garantie', 'penalite', 'avance_remboursement', 'revision_prix',
                                                          'retenue_source', 'autre')),
  label                     text NOT NULL CHECK (label = btrim(label) AND length(label) BETWEEN 1 AND 200),
  sign                      smallint NOT NULL CHECK (sign IN (-1, 1)),
  basis                     text NOT NULL CHECK (basis IN ('rule', 'manual')),
  amount_cum_ours_centimes  bigint NOT NULL DEFAULT 0 CHECK (amount_cum_ours_centimes BETWEEN 0 AND 100000000000000),
  amount_cum_buyer_centimes bigint CHECK (amount_cum_buyer_centimes BETWEEN 0 AND 100000000000000),
  UNIQUE (company_id, id),
  UNIQUE (decompte_id, code),
  CHECK ((basis = 'rule') = (code IN ('retenue_garantie', 'penalite'))),
  CHECK (code IN ('revision_prix', 'autre') OR sign = -1),
  FOREIGN KEY (company_id, contract_id, decompte_id) REFERENCES public.decomptes (company_id, contract_id, id)
);

ALTER TABLE public.attachements OWNER TO app_owner;
ALTER TABLE public.attachement_lines OWNER TO app_owner;
ALTER TABLE public.decomptes OWNER TO app_owner;
ALTER TABLE public.decompte_lines OWNER TO app_owner;
ALTER TABLE public.decompte_adjustments OWNER TO app_owner;

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.attachements FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.attachement_lines FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.decomptes FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.decompte_lines FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.decompte_adjustments FOR EACH ROW EXECUTE FUNCTION app.audit_row();

ALTER TABLE public.attachements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attachement_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.decomptes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.decompte_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.decompte_adjustments ENABLE ROW LEVEL SECURITY;

CREATE POLICY attachements_select ON public.attachements FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('contracts.view')));
CREATE POLICY attachement_lines_select ON public.attachement_lines FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('contracts.view')));
CREATE POLICY decomptes_select ON public.decomptes FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('contracts.view')));
CREATE POLICY decompte_lines_select ON public.decompte_lines FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('contracts.view')));
CREATE POLICY decompte_adjustments_select ON public.decompte_adjustments FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('contracts.view')));

GRANT SELECT ON public.attachements, public.attachement_lines, public.decomptes, public.decompte_lines, public.decompte_adjustments TO app_user;

INSERT INTO public.chatter_tracked_fields (record_type, column_name, label_key, value_kind, needs_permission) VALUES
  ('decompte', 'status', 'status', 'status', NULL);

-- ---------------------------------------------------------------------------------------------
-- 2. Attachements
-- ---------------------------------------------------------------------------------------------

-- contracts.manage. New attachement (p_id NULL, next number) or change while brouillon. Keys:
-- period_from, period_to (required), document_id, lines [{price_line_id, qty_period}] (replace the
-- lines given; a qty_period of 0 removes it). A line not a prix line of the contract -> not_found /
-- invalid_event.
CREATE FUNCTION app.attachement_save(p_contract uuid, p_id uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    k public.contracts%ROWTYPE;
    a public.attachements%ROWTYPE;
    l jsonb;
    v_line uuid;
    v_qty numeric;
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    c := app.current_company_id();
    k := app._contract_locked(p_contract);
    PERFORM app._contract_require_open(k.status);
    PERFORM app._json_keys(p_fields, ARRAY['period_from', 'period_to', 'document_id', 'lines']);
    IF p_id IS NULL THEN
      a.id := gen_random_uuid();
    ELSE
      SELECT * INTO a FROM public.attachements x WHERE x.company_id = c AND x.contract_id = k.id AND x.id = p_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF a.status <> 'brouillon' THEN
        RAISE EXCEPTION 'already_decided';
      END IF;
    END IF;
    IF p_fields ? 'period_from' THEN a.period_from := app._j_date(p_fields, 'period_from'); END IF;
    IF p_fields ? 'period_to' THEN a.period_to := app._j_date(p_fields, 'period_to'); END IF;
    IF p_fields ? 'document_id' THEN
      a.document_id := app._j_uuid(p_fields, 'document_id');
      PERFORM app._readable_document(a.document_id);
    END IF;
    IF a.period_from IS NULL OR a.period_to IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF a.period_to < a.period_from THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF p_id IS NULL THEN
      INSERT INTO public.attachements (id, company_id, contract_id, number, period_from, period_to, document_id, created_by)
      VALUES (a.id, c, k.id, coalesce((SELECT max(x.number) FROM public.attachements x WHERE x.contract_id = k.id), 0) + 1,
              a.period_from, a.period_to, a.document_id, app.current_user_id());
    ELSE
      UPDATE public.attachements SET period_from = a.period_from, period_to = a.period_to, document_id = a.document_id
       WHERE id = a.id AND (period_from, period_to, document_id) IS DISTINCT FROM (a.period_from, a.period_to, a.document_id);
    END IF;
    IF p_fields ? 'lines' THEN
      PERFORM app._json_array(p_fields -> 'lines');
      FOR l IN SELECT e FROM jsonb_array_elements(p_fields -> 'lines') e LOOP
        IF jsonb_typeof(l) <> 'object' THEN RAISE EXCEPTION 'invalid_event'; END IF;
        PERFORM app._json_keys(l, ARRAY['price_line_id', 'qty_period']);
        v_line := app._j_uuid(l, 'price_line_id');
        v_qty := app._j_num(l, 'qty_period');
        IF v_line IS NULL OR v_qty IS NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
        IF v_qty < 0 OR v_qty >= 100000000000 THEN RAISE EXCEPTION 'invalid_quantity'; END IF;
        PERFORM app._decompte_prix_line(k.id, v_line);
        IF v_qty = 0 THEN
          DELETE FROM public.attachement_lines x WHERE x.attachement_id = a.id AND x.price_line_id = v_line;
        ELSE
          INSERT INTO public.attachement_lines (company_id, contract_id, attachement_id, price_line_id, qty_period)
          VALUES (c, k.id, a.id, v_line, v_qty::numeric(14,3))
          ON CONFLICT (attachement_id, price_line_id) DO UPDATE SET qty_period = EXCLUDED.qty_period
            WHERE attachement_lines.qty_period IS DISTINCT FROM EXCLUDED.qty_period;
        END IF;
      END LOOP;
    END IF;
    RETURN a.id;
  END
  $$;

CREATE FUNCTION app.attachement_save_once(p_event uuid, p_contract uuid, p_id uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    h := md5(jsonb_build_array(p_contract, p_id, p_fields)::text);
    v := app._event_begin(p_event, 'attachement_save', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.attachement_save(p_contract, p_id, p_fields);
    RETURN app._event_end(p_event, 'attachement_save', h, v);
  END
  $$;

-- Internal: the attachement of the company, its contract locked first.
CREATE FUNCTION app._attachement_locked(p_id uuid) RETURNS public.attachements
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_contract uuid;
    a public.attachements%ROWTYPE;
  BEGIN
    SELECT x.contract_id INTO v_contract FROM public.attachements x WHERE x.company_id = app.current_company_id() AND x.id = p_id;
    IF v_contract IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._contract_locked(v_contract);
    SELECT * INTO a FROM public.attachements x WHERE x.id = p_id FOR UPDATE;
    RETURN a;
  END
  $$;

-- contracts.manage. brouillon -> remis (filed with the buyer on p_on; NULL = today, never later).
CREATE FUNCTION app.attachement_file(p_id uuid, p_on date) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    a public.attachements%ROWTYPE;
    v_on date := coalesce(p_on, app._casablanca_day(now()));
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    a := app._attachement_locked(p_id);
    IF a.status <> 'brouillon' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF v_on > app._casablanca_day(now()) OR v_on < a.period_from THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    UPDATE public.attachements SET status = 'remis', filed_on = v_on WHERE id = a.id;
  END
  $$;

-- contracts.manage. remis -> accepte (signed on p_on; NULL = today; not before the filing).
CREATE FUNCTION app.attachement_accept(p_id uuid, p_on date) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    a public.attachements%ROWTYPE;
    v_on date := coalesce(p_on, app._casablanca_day(now()));
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    a := app._attachement_locked(p_id);
    IF a.status <> 'remis' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF v_on > app._casablanca_day(now()) OR v_on < a.filed_on THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    UPDATE public.attachements SET status = 'accepte', signed_on = v_on WHERE id = a.id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. The calculation
-- ---------------------------------------------------------------------------------------------

-- Internal: p_line is a price line of the contract (not_found) of kind prix (invalid_event).
CREATE FUNCTION app._decompte_prix_line(p_contract uuid, p_line uuid) RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_kind text;
  BEGIN
    SELECT x.kind INTO v_kind FROM public.contract_price_lines x WHERE x.contract_id = p_contract AND x.id = p_line;
    IF v_kind IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_kind <> 'prix' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
  END
  $$;

-- Internal: the previous décompte of the same contract (number - 1), or NULL.
CREATE FUNCTION app._decompte_previous(p_decompte uuid) RETURNS uuid
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT p.id FROM public.decomptes d JOIN public.decomptes p ON p.contract_id = d.contract_id AND p.number = d.number - 1
     WHERE d.id = p_decompte
  $$;

-- Internal. The CUMULATIVE figures of one side (ours | buyer) of a décompte. See the header (3).
-- jsonb: rates [{rate_bp, ht, vat}], works_ht, revision_ht, ht, vat, ttc, retenue, retenue_uncapped,
-- retenue_cap, retenue_capped, penalty, penalty_uncapped, penalty_cap, penalty_capped, avance,
-- retenue_source, autre (signed, as added to the net), net.
CREATE FUNCTION app._decompte_cum(p_decompte uuid, p_side text) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.decomptes%ROWTYPE;
    k public.contracts%ROWTYPE;
    v_prev uuid;
    prev jsonb;
    cur record;
    v_buyer boolean := p_side = 'buyer';
    v_rev bigint;
    v_works bigint;
    v_rates jsonb;
    v_ht bigint;
    v_vat bigint;
    v_ttc bigint;
    v_basis bigint;
    v_ret_unc bigint;
    v_ret_cap bigint;
    v_ret bigint;
    v_pen_unc bigint;
    v_pen_cap bigint;
    v_pen bigint;
    v_typed bigint;
    v_avance bigint;
    v_rs bigint;
    v_autre bigint;
  BEGIN
    IF p_side IS NULL OR p_side NOT IN ('ours', 'buyer') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO d FROM public.decomptes x WHERE x.id = p_decompte;
    -- QA fix (HIGH 1): an invoiced décompte answers its frozen figures (a later terms or avenant
    -- change never rewrites what was invoiced and held back).
    IF d.status = 'facture' AND d.frozen_figures IS NOT NULL THEN
      RETURN d.frozen_figures -> p_side;
    END IF;
    SELECT * INTO k FROM public.contracts x WHERE x.id = d.contract_id;
    v_prev := app._decompte_previous(d.id);
    IF v_prev IS NOT NULL THEN
      prev := app._decompte_cum(v_prev, 'buyer');
    END IF;
    SELECT * INTO cur FROM app._contract_amount_now(k.id);

    -- Manual adjustments of this side (buyer falls back to ours).
    SELECT coalesce(sum(a.sign * CASE WHEN v_buyer THEN coalesce(a.amount_cum_buyer_centimes, a.amount_cum_ours_centimes)
                                      ELSE a.amount_cum_ours_centimes END) FILTER (WHERE a.code = 'revision_prix'), 0)::bigint,
           coalesce(sum(CASE WHEN v_buyer THEN coalesce(a.amount_cum_buyer_centimes, a.amount_cum_ours_centimes)
                             ELSE a.amount_cum_ours_centimes END) FILTER (WHERE a.code = 'avance_remboursement'), 0)::bigint,
           coalesce(sum(CASE WHEN v_buyer THEN coalesce(a.amount_cum_buyer_centimes, a.amount_cum_ours_centimes)
                             ELSE a.amount_cum_ours_centimes END) FILTER (WHERE a.code = 'retenue_source'), 0)::bigint,
           coalesce(sum(a.sign * CASE WHEN v_buyer THEN coalesce(a.amount_cum_buyer_centimes, a.amount_cum_ours_centimes)
                                      ELSE a.amount_cum_ours_centimes END) FILTER (WHERE a.code = 'autre'), 0)::bigint
      INTO v_rev, v_avance, v_rs, v_autre
      FROM public.decompte_adjustments a WHERE a.decompte_id = d.id;
    IF v_rev <> 0 AND k.revision_vat_rate_bp IS NULL THEN
      RAISE EXCEPTION 'terms_incomplete';
    END IF;

    -- HT per rate (works + revision), VAT on the cumulative HT of each rate.
    WITH w AS (
      SELECT pl.vat_rate_bp AS rate,
             sum(round(CASE WHEN v_buyer THEN coalesce(l.qty_cum_buyer, l.qty_cum_ours) ELSE l.qty_cum_ours END * pl.unit_price_centimes))::bigint AS ht
        FROM public.decompte_lines l
        JOIN public.contract_price_lines pl ON pl.id = l.price_line_id
       WHERE l.decompte_id = d.id
       GROUP BY pl.vat_rate_bp
    ),
    p AS (
      SELECT (e ->> 'rate_bp')::int AS rate, (e ->> 'ht')::bigint AS ht, (e ->> 'vat')::bigint AS vat
        FROM jsonb_array_elements(coalesce(prev -> 'rates', '[]'::jsonb)) e
    ),
    r AS (
      SELECT u.rate, sum(u.ht)::bigint AS ht
        FROM (SELECT w.rate, w.ht FROM w
              UNION ALL SELECT k.revision_vat_rate_bp, v_rev WHERE v_rev <> 0
              UNION ALL SELECT p.rate, 0 FROM p) u
       GROUP BY u.rate
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object(
                      'rate_bp', r.rate, 'ht', r.ht,
                      'vat', round(r.ht::numeric * r.rate / 10000)::bigint)
                    ORDER BY r.rate), '[]'::jsonb),
           (SELECT coalesce(sum(w.ht), 0)::bigint FROM w)
      INTO v_rates, v_works
      FROM r LEFT JOIN p ON p.rate = r.rate;
    SELECT coalesce(sum((e ->> 'ht')::bigint), 0)::bigint, coalesce(sum((e ->> 'vat')::bigint), 0)::bigint INTO v_ht, v_vat
      FROM jsonb_array_elements(v_rates) e;
    v_ttc := v_ht + v_vat;

    -- Retenue de garantie.
    IF k.retenue_replaced_by_caution THEN
      v_ret_unc := 0;
      v_ret_cap := 0;
    ELSIF k.retenue_bp IS NULL OR k.retenue_cap_bp IS NULL OR k.retenue_basis IS NULL OR k.retenue_replaced_by_caution IS NULL THEN
      RAISE EXCEPTION 'terms_incomplete';
    ELSE
      v_basis := CASE WHEN k.retenue_basis = 'ht' THEN v_ht ELSE v_ttc END;
      v_ret_unc := round(v_basis::numeric * k.retenue_bp / 10000)::bigint;
      v_ret_cap := round((CASE WHEN k.retenue_basis = 'ht' THEN cur.ht_centimes ELSE cur.ttc_centimes END)::numeric * k.retenue_cap_bp / 10000)::bigint;
    END IF;
    v_ret := least(v_ret_unc, v_ret_cap);
    IF v_buyer THEN
      SELECT a.amount_cum_buyer_centimes INTO v_typed FROM public.decompte_adjustments a WHERE a.decompte_id = d.id AND a.code = 'retenue_garantie';
      v_ret := coalesce(v_typed, v_ret);
    END IF;

    -- Pénalités de retard (base: initial + approved avenants, TTC).
    IF d.penalty_days_ours > 0 AND (k.penalty_per_day_millionths IS NULL OR k.penalty_cap_bp IS NULL) THEN
      RAISE EXCEPTION 'terms_incomplete';
    END IF;
    v_pen_unc := round(cur.ttc_centimes::numeric * coalesce(k.penalty_per_day_millionths, 0) * d.penalty_days_ours / 1000000)::bigint;
    v_pen_cap := round(cur.ttc_centimes::numeric * coalesce(k.penalty_cap_bp, 0) / 10000)::bigint;
    v_pen := least(v_pen_unc, v_pen_cap);
    IF v_buyer THEN
      v_typed := NULL;
      SELECT a.amount_cum_buyer_centimes INTO v_typed FROM public.decompte_adjustments a WHERE a.decompte_id = d.id AND a.code = 'penalite';
      v_pen := coalesce(v_typed, v_pen);
    END IF;

    RETURN jsonb_build_object(
      'rates', v_rates, 'works_ht', v_works, 'revision_ht', v_rev, 'ht', v_ht, 'vat', v_vat, 'ttc', v_ttc,
      'retenue', v_ret, 'retenue_uncapped', v_ret_unc, 'retenue_cap', v_ret_cap, 'retenue_capped', v_ret_unc > v_ret_cap,
      'penalty', v_pen, 'penalty_uncapped', v_pen_unc, 'penalty_cap', v_pen_cap, 'penalty_capped', v_pen_unc > v_pen_cap,
      'avance', v_avance, 'retenue_source', v_rs, 'autre', v_autre,
      'net', v_ttc - v_ret - v_pen - v_avance - v_rs + v_autre);
  END
  $$;

-- Internal. cum - previous for every money figure and per rate.
CREATE FUNCTION app._decompte_period(p_cum jsonb, p_prev jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT jsonb_build_object(
      'rates', coalesce((SELECT jsonb_agg(jsonb_build_object('rate_bp', x.rate, 'ht', x.ht, 'vat', x.vat) ORDER BY x.rate)
                           FROM (SELECT u.rate, sum(u.ht)::bigint AS ht, sum(u.vat)::bigint AS vat
                                   FROM (SELECT (e ->> 'rate_bp')::int AS rate, (e ->> 'ht')::bigint AS ht, (e ->> 'vat')::bigint AS vat
                                           FROM jsonb_array_elements(p_cum -> 'rates') e
                                         UNION ALL
                                         SELECT (e ->> 'rate_bp')::int, -(e ->> 'ht')::bigint, -(e ->> 'vat')::bigint
                                           FROM jsonb_array_elements(coalesce(p_prev -> 'rates', '[]'::jsonb)) e) u
                                  GROUP BY u.rate) x), '[]'::jsonb))
      || (SELECT jsonb_object_agg(f, (p_cum ->> f)::bigint - coalesce((p_prev ->> f)::bigint, 0))
            FROM unnest(ARRAY['works_ht', 'revision_ht', 'ht', 'vat', 'ttc', 'retenue', 'penalty', 'avance', 'retenue_source', 'autre', 'net']) f)
  $$;

-- Internal. The full answer of app.decompte_compute (no permission).
CREATE FUNCTION app._decompte_compute(p_decompte uuid, p_side text) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.decomptes%ROWTYPE;
    v_prev uuid;
    prev jsonb;
    cum jsonb;
    ours jsonb;
    buyer jsonb;
  BEGIN
    SELECT * INTO d FROM public.decomptes x WHERE x.id = p_decompte;
    v_prev := app._decompte_previous(d.id);
    IF v_prev IS NOT NULL THEN
      prev := app._decompte_cum(v_prev, 'buyer');
    END IF;
    ours := app._decompte_cum(d.id, 'ours');
    buyer := app._decompte_cum(d.id, 'buyer');
    cum := CASE WHEN p_side = 'ours' THEN ours ELSE buyer END;
    RETURN jsonb_build_object(
      'decompte_id', d.id, 'number', d.number, 'kind', d.kind, 'status', d.status, 'side', p_side, 'rev', d.rev,
      'lines', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
                 'price_line_id', pl.id, 'price_no', pl.price_no, 'designation', pl.designation, 'unit', pl.unit,
                 'quantity', pl.quantity, 'unit_price_centimes', pl.unit_price_centimes, 'vat_rate_bp', pl.vat_rate_bp,
                 'qty_prev', coalesce(pq.q, 0), 'qty_cum_ours', l.qty_cum_ours, 'qty_cum_buyer', l.qty_cum_buyer,
                 'ht_ours', round(l.qty_cum_ours * pl.unit_price_centimes)::bigint,
                 'ht_buyer', round(coalesce(l.qty_cum_buyer, l.qty_cum_ours) * pl.unit_price_centimes)::bigint,
                 'gap', l.qty_cum_buyer IS NOT NULL AND l.qty_cum_buyer <> l.qty_cum_ours)
               ORDER BY pl.position)
          FROM public.decompte_lines l
          JOIN public.contract_price_lines pl ON pl.id = l.price_line_id
          LEFT JOIN LATERAL (SELECT coalesce(x.qty_cum_buyer, x.qty_cum_ours) AS q FROM public.decompte_lines x
                              WHERE x.decompte_id = v_prev AND x.price_line_id = l.price_line_id) pq ON true
         WHERE l.decompte_id = d.id), '[]'::jsonb),
      'adjustments', coalesce((
        SELECT jsonb_agg(jsonb_build_object('code', a.code, 'label', a.label, 'sign', a.sign, 'basis', a.basis,
                                            'amount_cum_ours', CASE a.code WHEN 'retenue_garantie' THEN (ours ->> 'retenue')::bigint
                                                                           WHEN 'penalite' THEN (ours ->> 'penalty')::bigint
                                                                           ELSE a.amount_cum_ours_centimes END,
                                            'amount_cum_buyer', CASE a.code WHEN 'retenue_garantie' THEN (buyer ->> 'retenue')::bigint
                                                                            WHEN 'penalite' THEN (buyer ->> 'penalty')::bigint
                                                                            ELSE coalesce(a.amount_cum_buyer_centimes, a.amount_cum_ours_centimes) END,
                                            'buyer_typed', a.amount_cum_buyer_centimes IS NOT NULL)
                         ORDER BY a.code)
          FROM public.decompte_adjustments a WHERE a.decompte_id = d.id), '[]'::jsonb),
      'cum', cum,
      'previous', prev,
      'period', app._decompte_period(cum, prev),
      'ours_net_cum', (ours ->> 'net')::bigint,
      'buyer_net_cum', (buyer ->> 'net')::bigint,
      'buyer_net_cum_typed', d.buyer_net_cum_centimes,
      'buyer_net_matches', CASE WHEN d.buyer_net_cum_centimes IS NULL THEN NULL ELSE d.buyer_net_cum_centimes = (buyer ->> 'net')::bigint END);
  END
  $$;

-- contracts.view. THE décompte figures (header 3) for side ours | buyer: lines (both sides, gap
-- flag), adjustments, cum, previous (buyer figures of the previous décompte), period, nets,
-- buyer_net_matches. Unknown / another company's -> not_found.
CREATE FUNCTION app.decompte_compute(p_decompte uuid, p_side text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('contracts.view');
    IF NOT EXISTS (SELECT 1 FROM public.decomptes x WHERE x.company_id = app.current_company_id() AND x.id = p_decompte) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_side IS NULL OR p_side NOT IN ('ours', 'buyer') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN app._decompte_compute(p_decompte, p_side);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Décompte writes
-- ---------------------------------------------------------------------------------------------

-- Internal: the décompte of the company, its contract locked first.
CREATE FUNCTION app._decompte_locked(p_id uuid) RETURNS public.decomptes
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_contract uuid;
    d public.decomptes%ROWTYPE;
  BEGIN
    SELECT x.contract_id INTO v_contract FROM public.decomptes x WHERE x.company_id = app.current_company_id() AND x.id = p_id;
    IF v_contract IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._contract_locked(v_contract);
    SELECT * INTO d FROM public.decomptes x WHERE x.id = p_id FOR UPDATE;
    RETURN d;
  END
  $$;

-- Internal: a change of what the Checker approves -> next rev, waiting check superseded; the rule
-- rows' cached ours amounts refreshed.
CREATE FUNCTION app._decompte_touch(p_decompte uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    ours jsonb;
  BEGIN
    UPDATE public.decomptes SET rev = rev + 1, updated_at = now() WHERE id = p_decompte;
    UPDATE public.text_checks SET status = 'superseded'
     WHERE company_id = app.current_company_id() AND subject_type = 'decompte_approved' AND subject_id = p_decompte AND status = 'waiting';
    ours := app._decompte_cum(p_decompte, 'ours');
    UPDATE public.decompte_adjustments a
       SET amount_cum_ours_centimes = CASE a.code WHEN 'retenue_garantie' THEN (ours ->> 'retenue')::bigint ELSE (ours ->> 'penalty')::bigint END
     WHERE a.decompte_id = p_decompte AND a.basis = 'rule'
       AND a.amount_cum_ours_centimes IS DISTINCT FROM CASE a.code WHEN 'retenue_garantie' THEN (ours ->> 'retenue')::bigint ELSE (ours ->> 'penalty')::bigint END;
  END
  $$;

-- Internal (QA fixes HIGH 1 / 2): the contract's terms or current amount changed -> every décompte
-- not invoiced yet gets a new rev and its waiting decompte_approved check is superseded (an approved
-- check is then for an older rev: check_required again). Invoiced ones keep their frozen figures.
CREATE FUNCTION app._contract_touch_decomptes(p_contract uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    UPDATE public.text_checks t SET status = 'superseded'
      FROM public.decomptes d
     WHERE d.contract_id = p_contract AND d.status <> 'facture'
       AND t.company_id = d.company_id AND t.subject_type = 'decompte_approved' AND t.subject_id = d.id AND t.status = 'waiting';
    UPDATE public.decomptes d SET rev = d.rev + 1, updated_at = now() WHERE d.contract_id = p_contract AND d.status <> 'facture';
    PERFORM app._decompte_refresh_days(p_contract);
  END
  $$;

-- Internal (Ali 2026-11-19, "recount at the provisional reception"). The brouillon décomptes of a
-- contract whose penalty days were not typed take the days late of the deadline as of their
-- period_to again (stop / restart orders, extensions, the provisional reception); a changed row gets
-- a new rev. Proposed / approved décomptes keep what was sent to the buyer.
CREATE FUNCTION app._decompte_refresh_days(p_contract uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    UPDATE public.decomptes d
       SET penalty_days_ours = x.days, rev = d.rev + 1, updated_at = now()
      FROM (SELECT y.id, coalesce((SELECT z.days_late FROM app._contract_deadline(y.contract_id, y.period_to) z), 0) AS days
              FROM public.decomptes y
             WHERE y.contract_id = p_contract AND y.status = 'brouillon' AND NOT y.penalty_days_typed) x
     WHERE d.id = x.id AND d.penalty_days_ours <> x.days;
  END
  $$;

-- Internal: writes our cumulative quantities [{price_line_id, qty_cum_ours}] (cumulative_decrease
-- against the previous décompte's buyer quantity, else ours).
CREATE FUNCTION app._decompte_write_lines(d public.decomptes, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    l jsonb;
    v_line uuid;
    v_qty numeric;
    v_prev uuid := app._decompte_previous(d.id);
  BEGIN
    PERFORM app._json_array(p_lines);
    FOR l IN SELECT e FROM jsonb_array_elements(p_lines) e LOOP
      IF jsonb_typeof(l) <> 'object' THEN RAISE EXCEPTION 'invalid_event'; END IF;
      PERFORM app._json_keys(l, ARRAY['price_line_id', 'qty_cum_ours']);
      v_line := app._j_uuid(l, 'price_line_id');
      v_qty := app._j_num(l, 'qty_cum_ours');
      IF v_line IS NULL OR v_qty IS NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
      IF v_qty < 0 OR v_qty >= 100000000000 THEN RAISE EXCEPTION 'invalid_quantity'; END IF;
      PERFORM app._decompte_prix_line(d.contract_id, v_line);
      IF v_qty::numeric(14,3) < coalesce((SELECT coalesce(x.qty_cum_buyer, x.qty_cum_ours) FROM public.decompte_lines x
                                            WHERE x.decompte_id = v_prev AND x.price_line_id = v_line), 0) THEN
        RAISE EXCEPTION 'cumulative_decrease';
      END IF;
      UPDATE public.decompte_lines SET qty_cum_ours = v_qty::numeric(14,3)
       WHERE decompte_id = d.id AND price_line_id = v_line AND qty_cum_ours IS DISTINCT FROM v_qty::numeric(14,3);
    END LOOP;
  END
  $$;

-- Internal: the manual adjustments [{code, label, sign, amount_cum_ours}] replace the décompte's.
CREATE FUNCTION app._decompte_write_adjustments(d public.decomptes, p_adj jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    l jsonb;
    v_code text;
    v_label text;
    v_sign integer;
    v_amt bigint;
  BEGIN
    PERFORM app._json_array(p_adj);
    IF (SELECT count(*) FROM jsonb_array_elements(p_adj) e) <> (SELECT count(DISTINCT e ->> 'code') FROM jsonb_array_elements(p_adj) e) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    DELETE FROM public.decompte_adjustments a WHERE a.decompte_id = d.id AND a.basis = 'manual';
    FOR l IN SELECT e FROM jsonb_array_elements(p_adj) e LOOP
      IF jsonb_typeof(l) <> 'object' THEN RAISE EXCEPTION 'invalid_event'; END IF;
      PERFORM app._json_keys(l, ARRAY['code', 'label', 'sign', 'amount_cum_ours']);
      v_code := app._j_text(l, 'code');
      IF v_code IS NULL OR v_code NOT IN ('avance_remboursement', 'revision_prix', 'retenue_source', 'autre') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_label := coalesce(app._j_text(l, 'label'), CASE v_code WHEN 'avance_remboursement' THEN 'Remboursement de l''avance'
                                                                WHEN 'revision_prix' THEN 'Révision des prix'
                                                                WHEN 'retenue_source' THEN 'Retenue à la source' ELSE 'Autre' END);
      v_sign := coalesce(app._j_int(l, 'sign'), CASE WHEN v_code = 'revision_prix' THEN 1 ELSE -1 END);
      v_amt := app._j_bigint(l, 'amount_cum_ours');
      IF length(v_label) > 200 OR v_sign NOT IN (-1, 1) OR (v_code NOT IN ('revision_prix', 'autre') AND v_sign <> -1) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF v_amt IS NULL OR v_amt NOT BETWEEN 0 AND 100000000000000 THEN
        RAISE EXCEPTION 'invalid_amount';
      END IF;
      INSERT INTO public.decompte_adjustments (company_id, contract_id, decompte_id, code, label, sign, basis, amount_cum_ours_centimes)
      VALUES (d.company_id, d.contract_id, d.id, v_code, v_label, v_sign, 'manual', v_amt);
    END LOOP;
  END
  $$;

-- contracts.manage. A new décompte (brouillon). Keys: kind (default provisoire), attachement_id (an
-- attachement of the contract, filed or accepted), period_to (required; not before the previous
-- one), penalty_days_ours (default: days late of app.contract_deadline as of period_to). See the
-- header (2) for the order rules (invalid_transition) and the pre-filled lines / adjustments.
CREATE FUNCTION app.decompte_create(p_contract uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    k public.contracts%ROWTYPE;
    v uuid;
    v_prev public.decomptes%ROWTYPE;
    v_kind text;
    v_att uuid;
    v_att_status text;
    v_to date;
    v_days integer;
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    c := app.current_company_id();
    k := app._contract_locked(p_contract);
    PERFORM app._contract_require_open(k.status);
    PERFORM app._json_keys(p_fields, ARRAY['kind', 'attachement_id', 'period_to', 'penalty_days_ours']);
    IF NOT app._contract_terms_complete(k) THEN
      RAISE EXCEPTION 'terms_incomplete';
    END IF;
    v_kind := coalesce(app._j_text(p_fields, 'kind'), 'provisoire');
    v_att := app._j_uuid(p_fields, 'attachement_id');
    v_to := app._j_date(p_fields, 'period_to');
    IF v_kind NOT IN ('provisoire', 'dernier_provisoire', 'definitif') OR v_to IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO v_prev FROM public.decomptes x WHERE x.contract_id = k.id ORDER BY x.number DESC LIMIT 1;
    -- QA fix (MEDIUM 4): n must be invoiced on a LIVE invoice (a cancelled one sends n back to
    -- approuve, 0133 trigger; checked here too).
    IF v_prev.id IS NOT NULL AND (v_prev.status <> 'facture' OR v_prev.kind = 'definitif'
                                  OR EXISTS (SELECT 1 FROM public.invoices i WHERE i.id = v_prev.invoice_id AND i.status = 'cancelled')) THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF v_kind = 'definitif' AND NOT EXISTS (SELECT 1 FROM public.contract_receptions r WHERE r.contract_id = k.id AND r.kind = 'provisoire') THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF v_to < v_prev.period_to THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF v_att IS NOT NULL THEN
      SELECT a.status INTO v_att_status FROM public.attachements a WHERE a.contract_id = k.id AND a.id = v_att;
      IF v_att_status IS NULL THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF v_att_status = 'brouillon' THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
    END IF;
    IF p_fields ? 'penalty_days_ours' THEN
      v_days := app._j_int(p_fields, 'penalty_days_ours');
      IF v_days IS NULL OR v_days NOT BETWEEN 0 AND 36500 THEN RAISE EXCEPTION 'invalid_event'; END IF;
    ELSE
      v_days := coalesce((SELECT x.days_late FROM app._contract_deadline(k.id, v_to) x), 0);
    END IF;
    INSERT INTO public.decomptes (company_id, contract_id, number, kind, attachement_id, period_to, penalty_days_ours, penalty_days_typed, created_by)
    VALUES (c, k.id, coalesce(v_prev.number, 0) + 1, v_kind, v_att, v_to, v_days, p_fields ? 'penalty_days_ours', app.current_user_id())
    RETURNING id INTO v;
    INSERT INTO public.decompte_lines (company_id, contract_id, decompte_id, price_line_id, qty_cum_ours)
    SELECT c, k.id, v, pl.id,
           coalesce((SELECT coalesce(x.qty_cum_buyer, x.qty_cum_ours) FROM public.decompte_lines x
                      WHERE x.decompte_id = v_prev.id AND x.price_line_id = pl.id), 0)
           + coalesce((SELECT a.qty_period FROM public.attachement_lines a WHERE a.attachement_id = v_att AND a.price_line_id = pl.id), 0)
      FROM public.contract_price_lines pl WHERE pl.contract_id = k.id AND pl.kind = 'prix';
    INSERT INTO public.decompte_adjustments (company_id, contract_id, decompte_id, code, label, sign, basis)
    VALUES (c, k.id, v, 'retenue_garantie', 'Retenue de garantie', -1, 'rule'),
           (c, k.id, v, 'penalite', 'Pénalités de retard', -1, 'rule');
    INSERT INTO public.decompte_adjustments (company_id, contract_id, decompte_id, code, label, sign, basis, amount_cum_ours_centimes)
    SELECT c, k.id, v, a.code, a.label, a.sign, 'manual', coalesce(a.amount_cum_buyer_centimes, a.amount_cum_ours_centimes)
      FROM public.decompte_adjustments a WHERE a.decompte_id = v_prev.id AND a.basis = 'manual';
    -- Fills the rule rows (the touch bumps rev; a new décompte starts at 1).
    PERFORM app._decompte_touch(v);
    UPDATE public.decomptes SET rev = 1 WHERE id = v;
    RETURN v;
  END
  $$;

CREATE FUNCTION app.decompte_create_once(p_event uuid, p_contract uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    h := md5(jsonb_build_array(p_contract, p_fields)::text);
    v := app._event_begin(p_event, 'decompte_create', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.decompte_create(p_contract, p_fields);
    RETURN app._event_end(p_event, 'decompte_create', h, v);
  END
  $$;

-- contracts.manage. Changes a brouillon décompte (else already_decided). Keys: period_to,
-- penalty_days_ours, lines [{price_line_id, qty_cum_ours}] (the lines given), adjustments [{code,
-- label, sign, amount_cum_ours}] (replace every manual adjustment; rule codes refused).
CREATE FUNCTION app.decompte_save(p_decompte uuid, p_fields jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.decomptes%ROWTYPE;
    v_prev_to date;
    v_days integer;
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    d := app._decompte_locked(p_decompte);
    IF d.status <> 'brouillon' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    PERFORM app._json_keys(p_fields, ARRAY['period_to', 'penalty_days_ours', 'lines', 'adjustments']);
    IF p_fields ? 'period_to' THEN
      d.period_to := app._j_date(p_fields, 'period_to');
      SELECT x.period_to INTO v_prev_to FROM public.decomptes x WHERE x.id = app._decompte_previous(d.id);
      IF d.period_to IS NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
      IF d.period_to < v_prev_to THEN RAISE EXCEPTION 'invalid_date'; END IF;
    END IF;
    IF p_fields ? 'penalty_days_ours' THEN
      v_days := app._j_int(p_fields, 'penalty_days_ours');
      IF v_days IS NULL OR v_days NOT BETWEEN 0 AND 36500 THEN RAISE EXCEPTION 'invalid_event'; END IF;
      d.penalty_days_ours := v_days;
      d.penalty_days_typed := true;
    ELSIF NOT d.penalty_days_typed THEN
      d.penalty_days_ours := coalesce((SELECT x.days_late FROM app._contract_deadline(d.contract_id, d.period_to) x), 0);
    END IF;
    UPDATE public.decomptes SET period_to = d.period_to, penalty_days_ours = d.penalty_days_ours, penalty_days_typed = d.penalty_days_typed
     WHERE id = d.id;
    IF p_fields ? 'lines' THEN
      PERFORM app._decompte_write_lines(d, p_fields -> 'lines');
    END IF;
    IF p_fields ? 'adjustments' THEN
      PERFORM app._decompte_write_adjustments(d, p_fields -> 'adjustments');
    END IF;
    PERFORM app._decompte_touch(d.id);
  END
  $$;

-- contracts.manage. brouillon -> propose (sent to the buyer). Terms complete (terms_incomplete).
CREATE FUNCTION app.decompte_propose(p_decompte uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.decomptes%ROWTYPE;
    k public.contracts%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    d := app._decompte_locked(p_decompte);
    IF d.status <> 'brouillon' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    SELECT * INTO k FROM public.contracts x WHERE x.id = d.contract_id;
    IF NOT app._contract_terms_complete(k) THEN
      RAISE EXCEPTION 'terms_incomplete';
    END IF;
    UPDATE public.decomptes SET status = 'propose', updated_at = now() WHERE id = d.id;
    PERFORM app._decompte_touch(d.id);
  END
  $$;

-- contracts.manage. The buyer's approved décompte (propose or approuve, before the invoice). Keys:
-- approved_on (required, not in the future), buyer_net_cum_centimes (required: the net printed on
-- the buyer's paper), buyer_document_id, lines [{price_line_id, qty_cum_buyer (null = same as
-- ours)}], adjustments [{code, amount_cum_buyer (null = ours / the rule)}] (codes on the décompte).
-- The typed net must equal the computed buyer net, else totals_mismatch and nothing is kept.
CREATE FUNCTION app.decompte_record_approved(p_decompte uuid, p_fields jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.decomptes%ROWTYPE;
    l jsonb;
    v_line uuid;
    v_qty numeric;
    v_code text;
    v_amt bigint;
    v_on date;
    v_net bigint;
    v_doc uuid;
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    d := app._decompte_locked(p_decompte);
    IF d.status NOT IN ('propose', 'approuve') THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    PERFORM app._json_keys(p_fields, ARRAY['approved_on', 'buyer_net_cum_centimes', 'buyer_document_id', 'lines', 'adjustments']);
    v_on := app._j_date(p_fields, 'approved_on');
    v_net := app._j_bigint(p_fields, 'buyer_net_cum_centimes');
    v_doc := app._j_uuid(p_fields, 'buyer_document_id');
    IF v_on IS NULL OR v_net IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_net NOT BETWEEN -100000000000000 AND 100000000000000 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF v_on > app._casablanca_day(now()) THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    PERFORM app._readable_document(v_doc);
    IF p_fields ? 'lines' THEN
      PERFORM app._json_array(p_fields -> 'lines');
      FOR l IN SELECT e FROM jsonb_array_elements(p_fields -> 'lines') e LOOP
        IF jsonb_typeof(l) <> 'object' THEN RAISE EXCEPTION 'invalid_event'; END IF;
        PERFORM app._json_keys(l, ARRAY['price_line_id', 'qty_cum_buyer']);
        v_line := app._j_uuid(l, 'price_line_id');
        v_qty := app._j_num(l, 'qty_cum_buyer');
        IF v_line IS NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
        IF v_qty < 0 OR v_qty >= 100000000000 THEN RAISE EXCEPTION 'invalid_quantity'; END IF;
        PERFORM app._decompte_prix_line(d.contract_id, v_line);
        UPDATE public.decompte_lines SET qty_cum_buyer = v_qty::numeric(14,3)
         WHERE decompte_id = d.id AND price_line_id = v_line AND qty_cum_buyer IS DISTINCT FROM v_qty::numeric(14,3);
      END LOOP;
    END IF;
    IF p_fields ? 'adjustments' THEN
      PERFORM app._json_array(p_fields -> 'adjustments');
      FOR l IN SELECT e FROM jsonb_array_elements(p_fields -> 'adjustments') e LOOP
        IF jsonb_typeof(l) <> 'object' THEN RAISE EXCEPTION 'invalid_event'; END IF;
        PERFORM app._json_keys(l, ARRAY['code', 'amount_cum_buyer']);
        v_code := app._j_text(l, 'code');
        v_amt := app._j_bigint(l, 'amount_cum_buyer');
        IF v_amt NOT BETWEEN 0 AND 100000000000000 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
        UPDATE public.decompte_adjustments SET amount_cum_buyer_centimes = v_amt WHERE decompte_id = d.id AND code = v_code;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
      END LOOP;
    END IF;
    UPDATE public.decomptes
       SET status = 'approuve', approved_on = v_on, buyer_net_cum_centimes = v_net, buyer_document_id = v_doc,
           recorded_by = app.current_user_id(), updated_at = now()
     WHERE id = d.id;
    IF (app._decompte_cum(d.id, 'buyer') ->> 'net')::bigint <> v_net THEN
      RAISE EXCEPTION 'totals_mismatch';
    END IF;
    PERFORM app._decompte_touch(d.id);
  END
  $$;

-- contracts.manage. Asks the Checker to compare the recorded buyer figures with the scanned
-- décompte (subject decompte_approved, rev = the décompte's rev). Status approuve only
-- (invalid_transition). Waiting at that rev -> same id; approved -> already_decided; rejected -> a
-- new revision.
CREATE FUNCTION app.decompte_request_check(p_decompte uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.decomptes%ROWTYPE;
    v uuid;
    v_snap jsonb;
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    d := app._decompte_locked(p_decompte);
    IF d.status <> 'approuve' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    v_snap := app._decompte_compute(d.id, 'buyer') || jsonb_build_object('approved_on', d.approved_on, 'buyer_document_id', d.buyer_document_id);
    v := app._open_check_at('decompte_approved', d.id, d.rev, v_snap);
    IF v IS NULL THEN
      UPDATE public.decomptes SET rev = rev + 1 WHERE id = d.id;
      v := app._open_text_check('decompte_approved', d.id, d.rev + 1, v_snap);
    END IF;
    RETURN v;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Ownership and EXECUTE grants
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app._attachement_locked(uuid)',
    'app._decompte_prix_line(uuid, uuid)',
    'app._decompte_previous(uuid)',
    'app._decompte_cum(uuid, text)',
    'app._decompte_period(jsonb, jsonb)',
    'app._decompte_compute(uuid, text)',
    'app._decompte_locked(uuid)',
    'app._decompte_touch(uuid)',
    'app._contract_touch_decomptes(uuid)',
    'app._decompte_refresh_days(uuid)',
    'app._decompte_write_lines(public.decomptes, jsonb)',
    'app._decompte_write_adjustments(public.decomptes, jsonb)'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app.attachement_save(uuid, uuid, jsonb)',
    'app.attachement_save_once(uuid, uuid, uuid, jsonb)',
    'app.attachement_file(uuid, date)',
    'app.attachement_accept(uuid, date)',
    'app.decompte_compute(uuid, text)',
    'app.decompte_create(uuid, jsonb)',
    'app.decompte_create_once(uuid, uuid, jsonb)',
    'app.decompte_save(uuid, jsonb)',
    'app.decompte_propose(uuid)',
    'app.decompte_record_approved(uuid, jsonb)',
    'app.decompte_request_check(uuid)'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;
