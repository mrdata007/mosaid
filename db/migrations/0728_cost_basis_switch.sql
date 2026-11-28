-- 0728 (W3-A5, GA-01 phase 2, spec specs/w3a-money-2026-11-27.md section 1 + addendum B & C; money, REVIEW STOP):
-- Controlled tool that switches a company whose stock was valued VAT-included ('ttc') to 'ht'.
--
-- Rules (docs/reviews/reponses-comptable-2026-11-27.md §1.3 & §1.4, lead decisions 2026-11-27):
-- 1. Actual VAT per item and per receipt (never an average): for each item with stock on hand, attribute its
--    quantity on hand to its non-reversed inbound movements ('opening', 'receipt'), newest first, and remove
--    round(vat_centimes * qty_attributed / qty_received). Exempt / 0 % receipts remove 0.
-- 2. Stored justification report (cost_basis_switches + cost_basis_switch_lines + cost_basis_switch_project_adjustments):
--    every attributed receipt line with receipt reference/date, qty attributed, observed rate matched to the
--    company's rate list, VAT removed, and fiscal year; totals per item, per rate, per fiscal year; open-project
--    313 restatements.
-- 3. Up to two value-only revaluation movements per item (app._post_revaluation, 0026):
--      reason 'cost_basis_switch'             (current fiscal year -> 6114 / 6124)
--      reason 'cost_basis_switch_prior_year'  (closed / prior fiscal year -> 6588, routed in 0730)
--    Past movements and documents are never altered.
-- 4. Owner answer to "Votre comptable a-t-il déjà récupéré la TVA de ces achats ?" stored on the switch row
--    ('yes' | 'no' | 'unknown'). Under 'no' / 'unknown', stock is still brought to HT, the report is flagged for
--    the accountant's stamp, and Mosaid posts no VAT regularisation entry.
-- 5. Guards & lock order: owner only (forbidden_role); company row FOR UPDATE first (same order as 0017 / 0727 /
--    0730 ledger_activate, and compatible with _post_stock_movement's FOR SHARE on companies); already 'ht' ->
--    already_decided; ledger ever switched on (live or paused) -> ledger_live_basis. Dry run (p_dry_run = true)
--    runs pure reads with no locks and writes nothing, so preview works even in READ ONLY transactions.
-- 6. Replay safety: app.switch_cost_basis_to_ht_once wraps the write in client_events (kind 'cost_basis_switch').

-- ---------------------------------------------------------------------------------------------
-- 1. Tables, immutability, RLS and audit privacy
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.cost_basis_switches (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id             uuid NOT NULL REFERENCES public.companies (id),
  from_basis             app.cost_basis NOT NULL CHECK (from_basis = 'ttc'),
  to_basis               app.cost_basis NOT NULL CHECK (to_basis = 'ht'),
  vat_already_recovered  text NOT NULL CHECK (vat_already_recovered IN ('yes', 'no', 'unknown')),
  switched_at            timestamptz NOT NULL DEFAULT clock_timestamp(),
  switched_on            date NOT NULL,
  switched_by            uuid NOT NULL,
  -- Highest stock_movements.seq of the company before the switch's own revaluations (race-safe boundary).
  last_movement_seq      bigint NOT NULL DEFAULT 0 CHECK (last_movement_seq >= 0),
  -- Tie-breakers for sub-millisecond clocks (e.g. PGlite tests where a write shares switched_at).
  tied_cost_ids          uuid[] NOT NULL DEFAULT '{}',
  tied_project_ids       uuid[] NOT NULL DEFAULT '{}',
  items_revalued         integer NOT NULL DEFAULT 0 CHECK (items_revalued >= 0),
  delta_centimes         bigint NOT NULL DEFAULT 0 CHECK (delta_centimes <= 0),
  projects_restated      integer NOT NULL DEFAULT 0 CHECK (projects_restated >= 0),
  project_delta_centimes bigint NOT NULL DEFAULT 0,
  report                 jsonb NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, switched_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX cost_basis_switches_company_at_idx ON public.cost_basis_switches (company_id, switched_at);

CREATE TABLE public.cost_basis_switch_lines (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id              uuid NOT NULL REFERENCES public.companies (id),
  switch_id               uuid NOT NULL,
  line_no                 integer NOT NULL CHECK (line_no >= 1),
  item_id                 uuid NOT NULL,
  stock_movement_id       uuid NOT NULL REFERENCES public.stock_movements (id),
  movement_type           app.movement_type NOT NULL CHECK (movement_type IN ('opening', 'receipt')),
  receipt_ref             text,
  receipt_date            date NOT NULL,
  qty_attributed          numeric(14,3) NOT NULL CHECK (qty_attributed > 0),
  qty_received            numeric(14,3) NOT NULL CHECK (qty_received > 0),
  movement_value_centimes bigint NOT NULL CHECK (movement_value_centimes >= 0),
  movement_vat_centimes   bigint NOT NULL CHECK (movement_vat_centimes >= 0),
  observed_rate_bp        integer NOT NULL CHECK (observed_rate_bp BETWEEN 0 AND 10000),
  vat_removed_centimes    bigint NOT NULL CHECK (vat_removed_centimes >= 0),
  fiscal_year             integer NOT NULL CHECK (fiscal_year BETWEEN 1900 AND 2200),
  is_prior_year           boolean NOT NULL,
  revaluation_movement_id uuid REFERENCES public.stock_movements (id),
  UNIQUE (company_id, id),
  UNIQUE (switch_id, line_no),
  FOREIGN KEY (company_id, switch_id) REFERENCES public.cost_basis_switches (company_id, id),
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id)
);
CREATE INDEX cost_basis_switch_lines_switch_idx ON public.cost_basis_switch_lines (company_id, switch_id, line_no);
CREATE INDEX cost_basis_switch_lines_item_idx ON public.cost_basis_switch_lines (company_id, item_id);

CREATE TABLE public.cost_basis_switch_project_adjustments (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id             uuid NOT NULL REFERENCES public.companies (id),
  switch_id              uuid NOT NULL,
  project_id             uuid NOT NULL,
  materials_vat_centimes bigint NOT NULL DEFAULT 0 CHECK (materials_vat_centimes >= 0),
  other_vat_centimes     bigint NOT NULL DEFAULT 0,
  switched_on            date NOT NULL,
  UNIQUE (company_id, id),
  UNIQUE (switch_id, project_id),
  FOREIGN KEY (company_id, switch_id) REFERENCES public.cost_basis_switches (company_id, id),
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id)
);
CREATE INDEX cost_basis_switch_proj_adj_proj_idx ON public.cost_basis_switch_project_adjustments (company_id, project_id);

ALTER TABLE public.cost_basis_switches OWNER TO app_owner;
ALTER TABLE public.cost_basis_switch_lines OWNER TO app_owner;
ALTER TABLE public.cost_basis_switch_project_adjustments OWNER TO app_owner;

ALTER TABLE public.cost_basis_switches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cost_basis_switch_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cost_basis_switch_project_adjustments ENABLE ROW LEVEL SECURITY;

CREATE POLICY cost_basis_switches_select ON public.cost_basis_switches FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('costs.view')));
CREATE POLICY cost_basis_switch_lines_select ON public.cost_basis_switch_lines FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('costs.view')));
CREATE POLICY cost_basis_switch_project_adjustments_select ON public.cost_basis_switch_project_adjustments FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('costs.view')));

GRANT SELECT ON public.cost_basis_switches, public.cost_basis_switch_lines, public.cost_basis_switch_project_adjustments TO app_user;

CREATE FUNCTION app.tg_cost_basis_switch_immutable() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    RAISE EXCEPTION 'immutable_row';
  END
  $$;

CREATE TRIGGER cost_basis_switches_immutable BEFORE UPDATE OR DELETE ON public.cost_basis_switches
  FOR EACH ROW EXECUTE FUNCTION app.tg_cost_basis_switch_immutable();
CREATE TRIGGER cost_basis_switch_lines_immutable BEFORE UPDATE OR DELETE ON public.cost_basis_switch_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_cost_basis_switch_immutable();
CREATE TRIGGER cost_basis_switch_project_adjustments_immutable BEFORE UPDATE OR DELETE ON public.cost_basis_switch_project_adjustments
  FOR EACH ROW EXECUTE FUNCTION app.tg_cost_basis_switch_immutable();

CREATE TRIGGER audit_row AFTER INSERT ON public.cost_basis_switches
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

INSERT INTO public.audit_read_rules (table_name, permission_code) VALUES
  ('cost_basis_switches',                   'costs.view'),
  ('cost_basis_switch_lines',               'costs.view'),
  ('cost_basis_switch_project_adjustments', 'costs.view')
ON CONFLICT (table_name) DO UPDATE SET permission_code = EXCLUDED.permission_code;

-- ---------------------------------------------------------------------------------------------
-- 2. Historical basis helpers (internal, not granted)
-- ---------------------------------------------------------------------------------------------

-- The cost basis in force for p_company at timestamp p_at.
CREATE FUNCTION app._cost_basis_at(p_company uuid, p_at timestamptz) RETURNS app.cost_basis
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(
      (SELECT s.from_basis
         FROM public.cost_basis_switches s
        WHERE s.company_id = p_company
          AND p_at IS NOT NULL
          AND s.switched_at > p_at
        ORDER BY s.switched_at ASC
        LIMIT 1),
      (SELECT c.cost_basis FROM public.companies c WHERE c.id = p_company)
    )
  $$;

-- The cost basis in force when a stock movement was written (uses monotonic seq first so concurrent
-- transactions and sub-millisecond clocks never misclassify a receipt).
CREATE FUNCTION app._cost_basis_at_movement(p_company uuid, p_seq bigint, p_at timestamptz) RETURNS app.cost_basis
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(
      (SELECT s.from_basis
         FROM public.cost_basis_switches s
        WHERE s.company_id = p_company
          AND (
            (p_seq IS NOT NULL AND p_seq <= s.last_movement_seq)
            OR (p_seq IS NULL AND p_at IS NOT NULL AND s.switched_at > p_at)
          )
        ORDER BY s.switched_at ASC
        LIMIT 1),
      (SELECT c.cost_basis FROM public.companies c WHERE c.id = p_company)
    )
  $$;

-- The cost basis in force for a project cost document (confirmed supplier bill line or expense).
CREATE FUNCTION app._cost_basis_at_project_doc(
  p_company uuid,
  p_doc_id uuid,
  p_decided_at timestamptz,
  p_doc_date date
) RETURNS app.cost_basis
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(
      (SELECT s.from_basis
         FROM public.cost_basis_switches s
        WHERE s.company_id = p_company
          AND (
            (p_decided_at IS NOT NULL
             AND (p_decided_at < s.switched_at
                  OR (p_decided_at = s.switched_at AND p_doc_id = ANY (s.tied_cost_ids))))
            OR (p_decided_at IS NULL AND p_doc_date IS NOT NULL AND p_doc_date < s.switched_on)
          )
        ORDER BY s.switched_at ASC
        LIMIT 1),
      (SELECT c.cost_basis FROM public.companies c WHERE c.id = p_company)
    )
  $$;

-- Observed VAT rate in basis points from a TTC movement value and its VAT part, matched to the company's rate list.
CREATE FUNCTION app._observed_vat_rate_bp(p_company uuid, p_value_centimes bigint, p_vat_centimes bigint) RETURNS integer
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_ht      bigint;
    v_raw     integer;
    v_matched integer;
  BEGIN
    IF p_vat_centimes IS NULL OR p_vat_centimes <= 0 THEN
      RETURN 0;
    END IF;
    v_ht := coalesce(p_value_centimes, 0) - p_vat_centimes;
    IF v_ht <= 0 THEN
      RETURN 10000;
    END IF;
    v_raw := least(10000, greatest(0, round(p_vat_centimes::numeric * 10000 / v_ht)::integer));
    SELECT vr.rate_bp INTO v_matched
      FROM public.vat_rates vr
     WHERE vr.company_id = p_company
       AND abs(vr.rate_bp - v_raw) <= 50
     ORDER BY abs(vr.rate_bp - v_raw) ASC, vr.active DESC, vr.rate_bp DESC
     LIMIT 1;
    RETURN coalesce(v_matched, v_raw);
  END
  $$;

-- Attributes p_qty_needed of p_item_id to its non-reversed inbound movements ('opening', 'receipt'), newest first.
-- Caps cumulative VAT removed at p_max_value so revaluation can never drive item value negative.
CREATE FUNCTION app._cost_basis_switch_item_lines(
  p_company uuid,
  p_item_id uuid,
  p_qty_needed numeric,
  p_max_value bigint,
  p_max_seq bigint DEFAULT NULL
) RETURNS TABLE (
  stock_movement_id       uuid,
  movement_type           app.movement_type,
  receipt_ref             text,
  receipt_date            date,
  qty_attributed          numeric(14,3),
  qty_received            numeric(14,3),
  movement_value_centimes bigint,
  movement_vat_centimes   bigint,
  observed_rate_bp        integer,
  vat_removed_centimes    bigint,
  fiscal_year             integer,
  is_prior_year           boolean
)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_rem_qty      numeric(14,3) := coalesce(p_qty_needed, 0);
    v_rem_val      bigint := greatest(coalesce(p_max_value, 0), 0);
    v_fy_month     integer;
    v_cur_fy_start date;
    v_rec_fy_start date;
    r              record;
    v_attr         numeric(14,3);
    v_vat          bigint;
  BEGIN
    IF v_rem_qty <= 0 THEN
      RETURN;
    END IF;
    v_fy_month := coalesce((SELECT s.fiscal_start_month FROM public.ledger_settings s WHERE s.company_id = p_company), 1);
    v_cur_fy_start := app._ledger_year_start(v_fy_month, app.today());

    FOR r IN
      SELECT m.id,
             m.movement_type,
             m.qty_base,
             m.value_centimes,
             m.vat_centimes,
             m.occurred_at,
             m.seq,
             coalesce(rc.receipt_date, app._casablanca_day(m.occurred_at)) AS rdate,
             CASE
               WHEN rc.year IS NOT NULL AND rc.number IS NOT NULL
                 THEN 'BRF-' || rc.year::text || '-' || lpad(rc.number::text, 4, '0')
                      || CASE WHEN rc.supplier_ref IS NOT NULL THEN ' (' || rc.supplier_ref || ')' ELSE '' END
               WHEN rc.supplier_ref IS NOT NULL
                 THEN rc.supplier_ref
               ELSE NULL
             END AS rref
        FROM public.stock_movements m
        LEFT JOIN public.receipt_lines rl
          ON rl.company_id = m.company_id AND rl.stock_movement_id = m.id
        LEFT JOIN public.receipts rc
          ON rc.company_id = rl.company_id AND rc.id = rl.receipt_id
       WHERE m.company_id = p_company
         AND m.item_id = p_item_id
         AND m.movement_type IN ('opening', 'receipt')
         AND m.qty_base > 0
         AND (p_max_seq IS NULL OR m.seq <= p_max_seq)
         AND NOT EXISTS (
           SELECT 1 FROM public.stock_movements rev
            WHERE rev.company_id = m.company_id AND rev.reverses_id = m.id
         )
       ORDER BY coalesce(rc.receipt_date, app._casablanca_day(m.occurred_at)) DESC, m.occurred_at DESC, m.seq DESC
    LOOP
      EXIT WHEN v_rem_qty <= 0;
      v_attr := least(v_rem_qty, r.qty_base);
      v_vat := least(round(r.vat_centimes::numeric * v_attr / r.qty_base)::bigint, v_rem_val);
      v_rem_qty := v_rem_qty - v_attr;
      v_rem_val := v_rem_val - v_vat;
      v_rec_fy_start := app._ledger_year_start(v_fy_month, r.rdate);

      stock_movement_id := r.id;
      movement_type := r.movement_type;
      receipt_ref := r.rref;
      receipt_date := r.rdate;
      qty_attributed := v_attr;
      qty_received := r.qty_base;
      movement_value_centimes := r.value_centimes;
      movement_vat_centimes := r.vat_centimes;
      observed_rate_bp := app._observed_vat_rate_bp(p_company, r.value_centimes, r.vat_centimes);
      vat_removed_centimes := v_vat;
      fiscal_year := extract(year FROM v_rec_fy_start)::integer;
      is_prior_year := (v_rec_fy_start < v_cur_fy_start)
                       OR EXISTS (SELECT 1 FROM public.fiscal_years fy
                                   WHERE fy.company_id = p_company
                                     AND fy.start_date = v_rec_fy_start
                                     AND fy.status = 'closed');
      RETURN NEXT;
    END LOOP;
  END
  $$;

-- Shared pure computation for both dry-run preview and confirmed switch.
CREATE FUNCTION app._cost_basis_switch_compute(p_company uuid, p_vat_recovered text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_today          date := app.today();
    v_line_no        integer := 0;
    v_items          jsonb := '[]'::jsonb;
    v_lines          jsonb := '[]'::jsonb;
    v_by_rate        jsonb := '[]'::jsonb;
    v_by_year        jsonb := '[]'::jsonb;
    v_projects       jsonb := '[]'::jsonb;
    v_open_projects  jsonb := '[]'::jsonb;
    v_items_revalued integer := 0;
    v_total_before   bigint := 0;
    v_total_after    bigint := 0;
    v_total_cur_vat  bigint := 0;
    v_total_pri_vat  bigint := 0;
    v_proj_restated  integer := 0;
    v_proj_delta     bigint := 0;
    ic               record;
    ln               record;
    pj               record;
    pm               record;
    v_item_cur_vat   bigint;
    v_item_pri_vat   bigint;
    v_item_vat       bigint;
    v_proj_mat_vat   bigint;
    v_proj_other_vat bigint;
    v_proj_tot_vat   bigint;
  BEGIN
    FOR ic IN
      SELECT c.item_id,
             c.total_qty_base,
             c.total_value_centimes,
             i.code AS item_code,
             i.name AS item_name,
             u.code AS unit_code
        FROM public.item_costs c
        JOIN public.items i ON i.company_id = c.company_id AND i.id = c.item_id
        JOIN public.units u ON u.company_id = i.company_id AND u.id = i.base_unit_id
       WHERE c.company_id = p_company
         AND c.total_qty_base > 0
       ORDER BY i.code, c.item_id
    LOOP
      v_item_cur_vat := 0;
      v_item_pri_vat := 0;
      FOR ln IN
        SELECT * FROM app._cost_basis_switch_item_lines(p_company, ic.item_id, ic.total_qty_base, ic.total_value_centimes, NULL)
      LOOP
        v_line_no := v_line_no + 1;
        IF ln.is_prior_year THEN
          v_item_pri_vat := v_item_pri_vat + ln.vat_removed_centimes;
        ELSE
          v_item_cur_vat := v_item_cur_vat + ln.vat_removed_centimes;
        END IF;
        v_lines := v_lines || jsonb_build_array(jsonb_build_object(
          'lineNo', v_line_no,
          'itemId', ic.item_id,
          'itemCode', ic.item_code,
          'itemName', ic.item_name,
          'unitCode', ic.unit_code,
          'stockMovementId', ln.stock_movement_id,
          'movementType', ln.movement_type::text,
          'receiptRef', ln.receipt_ref,
          'receiptDate', ln.receipt_date,
          'qtyAttributed', ln.qty_attributed::text,
          'qtyReceived', ln.qty_received::text,
          'movementValueCentimes', ln.movement_value_centimes,
          'movementVatCentimes', ln.movement_vat_centimes,
          'observedRateBp', ln.observed_rate_bp,
          'vatRemovedCentimes', ln.vat_removed_centimes,
          'fiscalYear', ln.fiscal_year,
          'isPriorYear', ln.is_prior_year
        ));
      END LOOP;

      v_item_vat := v_item_cur_vat + v_item_pri_vat;
      IF v_item_vat > 0 THEN
        v_items_revalued := v_items_revalued + 1;
      END IF;
      v_total_before := v_total_before + ic.total_value_centimes;
      v_total_after := v_total_after + (ic.total_value_centimes - v_item_vat);
      v_total_cur_vat := v_total_cur_vat + v_item_cur_vat;
      v_total_pri_vat := v_total_pri_vat + v_item_pri_vat;

      v_items := v_items || jsonb_build_array(jsonb_build_object(
        'itemId', ic.item_id,
        'itemCode', ic.item_code,
        'itemName', ic.item_name,
        'unitCode', ic.unit_code,
        'qtyOnHand', ic.total_qty_base::text,
        'valueBeforeCentimes', ic.total_value_centimes,
        'valueAfterCentimes', ic.total_value_centimes - v_item_vat,
        'deltaCentimes', -v_item_vat,
        'currentYearVatCentimes', v_item_cur_vat,
        'priorYearVatCentimes', v_item_pri_vat
      ));
    END LOOP;

    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'rateBp', q.rate_bp,
             'vatRemovedCentimes', q.vat_sum
           ) ORDER BY q.rate_bp DESC), '[]'::jsonb)
      INTO v_by_rate
      FROM (
        SELECT (e ->> 'observedRateBp')::integer AS rate_bp,
               sum((e ->> 'vatRemovedCentimes')::bigint)::bigint AS vat_sum
          FROM jsonb_array_elements(v_lines) e
         GROUP BY 1
      ) q;

    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'fiscalYear', q.fy,
             'isPriorYear', q.is_prior,
             'accountHint', CASE WHEN q.is_prior THEN 'prior_year_6588' ELSE 'stock_variation' END,
             'vatRemovedCentimes', q.vat_sum
           ) ORDER BY q.fy ASC, q.is_prior DESC), '[]'::jsonb)
      INTO v_by_year
      FROM (
        SELECT (e ->> 'fiscalYear')::integer AS fy,
               (e ->> 'isPriorYear')::boolean AS is_prior,
               sum((e ->> 'vatRemovedCentimes')::bigint)::bigint AS vat_sum
          FROM jsonb_array_elements(v_lines) e
         GROUP BY 1, 2
      ) q;

    -- Open projects (313 Produits en cours): actual VAT inside past material issues + non-stock bills + expenses.
    FOR pj IN
      SELECT p.id, p.number, p.year, p.name
        FROM public.projects p
       WHERE p.company_id = p_company
         AND p.status IN ('draft', 'accepted')
       ORDER BY p.year, p.number, p.id
    LOOP
      v_proj_mat_vat := 0;
      FOR pm IN
        SELECT m.item_id,
               sum(-m.qty_base)::numeric(14,3) AS net_qty,
               sum(-m.value_centimes)::bigint AS net_val,
               coalesce(max(m.seq) FILTER (WHERE m.qty_base < 0), max(m.seq)) AS max_seq
          FROM public.stock_movements m
         WHERE m.company_id = p_company
           AND m.project_id = pj.id
         GROUP BY m.item_id
        HAVING sum(-m.qty_base) > 0 AND sum(-m.value_centimes) > 0
         ORDER BY m.item_id
      LOOP
        v_proj_mat_vat := v_proj_mat_vat + coalesce((
          SELECT sum(x.vat_removed_centimes)::bigint
            FROM app._cost_basis_switch_item_lines(p_company, pm.item_id, pm.net_qty, pm.net_val, pm.max_seq) x
        ), 0);
      END LOOP;

      v_proj_other_vat := coalesce((
        SELECT sum(CASE s.kind WHEN 'credit_note' THEN -1 ELSE 1 END * coalesce(l.vat_centimes, 0))::bigint
          FROM public.supplier_invoice_lines l
          JOIN public.supplier_invoices s ON s.id = l.supplier_invoice_id
         WHERE l.company_id = p_company
           AND l.project_id = pj.id
           AND l.item_id IS NULL
           AND s.status = 'confirmed'
           AND s.kind IN ('invoice', 'credit_note')
      ), 0) + coalesce((
        SELECT sum(coalesce(e.vat_centimes, 0))::bigint
          FROM public.expenses e
         WHERE e.company_id = p_company
           AND e.project_id = pj.id
           AND e.status = 'confirmed'
      ), 0);

      v_proj_tot_vat := v_proj_mat_vat + v_proj_other_vat;
      v_open_projects := v_open_projects || jsonb_build_array(jsonb_build_object(
        'projectId', pj.id,
        'materialsVatCentimes', v_proj_mat_vat,
        'otherVatCentimes', v_proj_other_vat
      ));
      IF v_proj_tot_vat <> 0 THEN
        v_proj_restated := v_proj_restated + 1;
        v_proj_delta := v_proj_delta - v_proj_tot_vat;
        v_projects := v_projects || jsonb_build_array(jsonb_build_object(
          'projectId', pj.id,
          'projectNumber', pj.number,
          'projectYear', pj.year,
          'projectName', pj.name,
          'materialsVatCentimes', v_proj_mat_vat,
          'otherVatCentimes', v_proj_other_vat,
          'totalVatCentimes', v_proj_tot_vat
        ));
      END IF;
    END LOOP;

    RETURN jsonb_build_object(
      'switchedOn', v_today,
      'vatAlreadyRecovered', p_vat_recovered,
      'needsAccountantVatStamp', p_vat_recovered <> 'yes',
      'itemsRevalued', v_items_revalued,
      'valueBeforeCentimes', v_total_before,
      'valueAfterCentimes', v_total_after,
      'deltaCentimes', -(v_total_cur_vat + v_total_pri_vat),
      'currentYearVatCentimes', v_total_cur_vat,
      'priorYearVatCentimes', v_total_pri_vat,
      'projectsRestated', v_proj_restated,
      'projectDeltaCentimes', v_proj_delta,
      'items', v_items,
      'byRate', v_by_rate,
      'byYear', v_by_year,
      'projects', v_projects,
      'lines', v_lines,
      '_openProjects', v_open_projects
    );
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Public RPCs: preview / execute switch, replay-safe wrapper, and read latest stored report
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.switch_cost_basis_to_ht(
  p_dry_run boolean DEFAULT true,
  p_vat_recovered text DEFAULT 'unknown'
) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company      uuid;
    v_basis        app.cost_basis;
    v_plan         jsonb;
    v_open_projs   jsonb;
    v_report       jsonb;
    v_switch_id    uuid;
    v_switched_at  timestamptz;
    v_switched_on  date;
    v_last_seq     bigint;
    v_tied_costs   uuid[];
    v_tied_projs   uuid[];
    it             jsonb;
    ln             jsonb;
    pj             jsonb;
    v_item_id      uuid;
    v_cur_vat      bigint;
    v_pri_vat      bigint;
    v_cur_move     uuid;
    v_pri_move     uuid;
  BEGIN
    PERFORM app.require_owner();
    v_company := app.current_company_id();
    IF p_dry_run IS NULL OR p_vat_recovered IS NULL OR p_vat_recovered NOT IN ('yes', 'no', 'unknown') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    IF p_dry_run THEN
      SELECT c.cost_basis INTO v_basis FROM public.companies c WHERE c.id = v_company;
      IF v_basis = 'ht' THEN
        RAISE EXCEPTION 'already_decided';
      END IF;
      IF EXISTS (SELECT 1 FROM public.ledger_activations a WHERE a.company_id = v_company)
         OR coalesce((SELECT s.live FROM public.ledger_settings s WHERE s.company_id = v_company), false) THEN
        RAISE EXCEPTION 'ledger_live_basis';
      END IF;
      v_plan := app._cost_basis_switch_compute(v_company, p_vat_recovered);
      RETURN (v_plan - '_openProjects')
        || jsonb_build_object('dryRun', true, 'switchId', NULL, 'switchedAt', NULL);
    END IF;

    -- Write path: lock order matches 0017 / 0727 / 0730 (company row FOR UPDATE first, then item_costs by item_id).
    SELECT c.cost_basis INTO v_basis FROM public.companies c WHERE c.id = v_company FOR UPDATE;
    IF v_basis = 'ht' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF EXISTS (SELECT 1 FROM public.ledger_activations a WHERE a.company_id = v_company)
       OR coalesce((SELECT s.live FROM public.ledger_settings s WHERE s.company_id = v_company), false) THEN
      RAISE EXCEPTION 'ledger_live_basis';
    END IF;

    PERFORM 1 FROM public.item_costs ic
     WHERE ic.company_id = v_company AND ic.total_qty_base > 0
     ORDER BY ic.item_id
     FOR UPDATE;

    v_switched_at := clock_timestamp();
    v_switched_on := app.today();
    SELECT coalesce(max(m.seq), 0) INTO v_last_seq FROM public.stock_movements m WHERE m.company_id = v_company;
    SELECT coalesce(array_agg(x.id), '{}') INTO v_tied_costs
      FROM (
        SELECT l.id
          FROM public.supplier_invoice_lines l
          JOIN public.supplier_invoices s ON s.id = l.supplier_invoice_id
         WHERE l.company_id = v_company AND l.item_id IS NULL AND s.status = 'confirmed' AND s.decided_at = v_switched_at
        UNION ALL
        SELECT e.id
          FROM public.expenses e
         WHERE e.company_id = v_company AND e.status = 'confirmed' AND e.decided_at = v_switched_at
      ) x;
    SELECT coalesce(array_agg(p.id), '{}') INTO v_tied_projs
      FROM public.projects p
     WHERE p.company_id = v_company AND p.created_at = v_switched_at;

    v_plan := app._cost_basis_switch_compute(v_company, p_vat_recovered);
    v_open_projs := coalesce(v_plan -> '_openProjects', '[]'::jsonb);
    v_report := (v_plan - '_openProjects' - 'lines');

    INSERT INTO public.cost_basis_switches (
      company_id, from_basis, to_basis, vat_already_recovered, switched_at, switched_on, switched_by,
      last_movement_seq, tied_cost_ids, tied_project_ids,
      items_revalued, delta_centimes, projects_restated, project_delta_centimes, report
    ) VALUES (
      v_company, 'ttc', 'ht', p_vat_recovered, v_switched_at, v_switched_on, app.current_user_id(),
      v_last_seq, v_tied_costs, v_tied_projs,
      (v_plan ->> 'itemsRevalued')::integer,
      (v_plan ->> 'deltaCentimes')::bigint,
      (v_plan ->> 'projectsRestated')::integer,
      (v_plan ->> 'projectDeltaCentimes')::bigint,
      v_report
    ) RETURNING id INTO v_switch_id;

    -- One revaluation movement per item for current year (6114/6124) and one for closed/prior years (6588).
    FOR it IN SELECT e FROM jsonb_array_elements(v_plan -> 'items') e LOOP
      v_item_id := (it ->> 'itemId')::uuid;
      v_cur_vat := (it ->> 'currentYearVatCentimes')::bigint;
      v_pri_vat := (it ->> 'priorYearVatCentimes')::bigint;
      v_cur_move := NULL;
      v_pri_move := NULL;
      IF v_cur_vat > 0 THEN
        v_cur_move := app._post_revaluation(v_item_id, -v_cur_vat, 'cost_basis_switch', v_switch_id, 'cost_basis_switch');
        IF v_cur_move IS NULL THEN
          RAISE EXCEPTION 'invalid_movement';
        END IF;
      END IF;
      IF v_pri_vat > 0 THEN
        v_pri_move := app._post_revaluation(v_item_id, -v_pri_vat, 'cost_basis_switch', v_switch_id, 'cost_basis_switch_prior_year');
        IF v_pri_move IS NULL THEN
          RAISE EXCEPTION 'invalid_movement';
        END IF;
      END IF;

      FOR ln IN
        SELECT e FROM jsonb_array_elements(v_plan -> 'lines') e
         WHERE (e ->> 'itemId')::uuid = v_item_id
         ORDER BY (e ->> 'lineNo')::integer
      LOOP
        INSERT INTO public.cost_basis_switch_lines (
          company_id, switch_id, line_no, item_id, stock_movement_id, movement_type,
          receipt_ref, receipt_date, qty_attributed, qty_received,
          movement_value_centimes, movement_vat_centimes, observed_rate_bp,
          vat_removed_centimes, fiscal_year, is_prior_year, revaluation_movement_id
        ) VALUES (
          v_company,
          v_switch_id,
          (ln ->> 'lineNo')::integer,
          v_item_id,
          (ln ->> 'stockMovementId')::uuid,
          (ln ->> 'movementType')::app.movement_type,
          ln ->> 'receiptRef',
          (ln ->> 'receiptDate')::date,
          (ln ->> 'qtyAttributed')::numeric(14,3),
          (ln ->> 'qtyReceived')::numeric(14,3),
          (ln ->> 'movementValueCentimes')::bigint,
          (ln ->> 'movementVatCentimes')::bigint,
          (ln ->> 'observedRateBp')::integer,
          (ln ->> 'vatRemovedCentimes')::bigint,
          (ln ->> 'fiscalYear')::integer,
          (ln ->> 'isPriorYear')::boolean,
          CASE
            WHEN (ln ->> 'vatRemovedCentimes')::bigint = 0 THEN NULL
            WHEN (ln ->> 'isPriorYear')::boolean THEN v_pri_move
            ELSE v_cur_move
          END
        );
      END LOOP;
    END LOOP;

    -- Record every project open at the switch so its marker stays 'restated_at_switch' even if closed later.
    FOR pj IN SELECT e FROM jsonb_array_elements(v_open_projs) e LOOP
      INSERT INTO public.cost_basis_switch_project_adjustments (
        company_id, switch_id, project_id, materials_vat_centimes, other_vat_centimes, switched_on
      ) VALUES (
        v_company,
        v_switch_id,
        (pj ->> 'projectId')::uuid,
        (pj ->> 'materialsVatCentimes')::bigint,
        (pj ->> 'otherVatCentimes')::bigint,
        v_switched_on
      );
    END LOOP;

    UPDATE public.companies SET cost_basis = 'ht' WHERE id = v_company;

    RETURN (v_plan - '_openProjects')
      || jsonb_build_object('dryRun', false, 'switchId', v_switch_id, 'switchedAt', v_switched_at);
  END
  $$;

CREATE FUNCTION app.switch_cost_basis_to_ht_once(p_event uuid, p_vat_recovered text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v   uuid;
    h   text;
    res jsonb;
  BEGIN
    PERFORM app.require_owner();
    IF p_vat_recovered IS NULL OR p_vat_recovered NOT IN ('yes', 'no', 'unknown') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    h := md5(jsonb_build_array(p_vat_recovered)::text);
    v := app._event_begin(p_event, 'cost_basis_switch', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    res := app.switch_cost_basis_to_ht(false, p_vat_recovered);
    RETURN app._event_end(p_event, 'cost_basis_switch', h, (res ->> 'switchId')::uuid);
  END
  $$;

-- Reads the stored justification report of the company's latest switch (costs.view; NULL when never switched).
CREATE FUNCTION app.cost_basis_switch_latest() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    s         public.cost_basis_switches;
    v_lines   jsonb;
  BEGIN
    PERFORM app.require_permission('costs.view');
    v_company := app.current_company_id();
    SELECT * INTO s
      FROM public.cost_basis_switches x
     WHERE x.company_id = v_company
     ORDER BY x.switched_at DESC, x.id DESC
     LIMIT 1;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'lineNo', l.line_no,
             'itemId', l.item_id,
             'itemCode', i.code,
             'itemName', i.name,
             'unitCode', u.code,
             'stockMovementId', l.stock_movement_id,
             'movementType', l.movement_type::text,
             'receiptRef', l.receipt_ref,
             'receiptDate', l.receipt_date,
             'qtyAttributed', l.qty_attributed::text,
             'qtyReceived', l.qty_received::text,
             'movementValueCentimes', l.movement_value_centimes,
             'movementVatCentimes', l.movement_vat_centimes,
             'observedRateBp', l.observed_rate_bp,
             'vatRemovedCentimes', l.vat_removed_centimes,
             'fiscalYear', l.fiscal_year,
             'isPriorYear', l.is_prior_year
           ) ORDER BY l.line_no), '[]'::jsonb)
      INTO v_lines
      FROM public.cost_basis_switch_lines l
      JOIN public.items i ON i.company_id = l.company_id AND i.id = l.item_id
      JOIN public.units u ON u.company_id = i.company_id AND u.id = i.base_unit_id
     WHERE l.company_id = v_company AND l.switch_id = s.id;

    RETURN s.report || jsonb_build_object(
      'dryRun', false,
      'switchId', s.id,
      'switchedAt', s.switched_at,
      'switchedOn', s.switched_on,
      'vatAlreadyRecovered', s.vat_already_recovered,
      'needsAccountantVatStamp', s.vat_already_recovered <> 'yes',
      'lines', v_lines
    );
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Ownership and privileges
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app.tg_cost_basis_switch_immutable() OWNER TO app_owner;
ALTER FUNCTION app._cost_basis_at(uuid, timestamptz) OWNER TO app_owner;
ALTER FUNCTION app._cost_basis_at_movement(uuid, bigint, timestamptz) OWNER TO app_owner;
ALTER FUNCTION app._cost_basis_at_project_doc(uuid, uuid, timestamptz, date) OWNER TO app_owner;
ALTER FUNCTION app._observed_vat_rate_bp(uuid, bigint, bigint) OWNER TO app_owner;
ALTER FUNCTION app._cost_basis_switch_item_lines(uuid, uuid, numeric, bigint, bigint) OWNER TO app_owner;
ALTER FUNCTION app._cost_basis_switch_compute(uuid, text) OWNER TO app_owner;
ALTER FUNCTION app.switch_cost_basis_to_ht(boolean, text) OWNER TO app_owner;
ALTER FUNCTION app.switch_cost_basis_to_ht_once(uuid, text) OWNER TO app_owner;
ALTER FUNCTION app.cost_basis_switch_latest() OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app.tg_cost_basis_switch_immutable() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._cost_basis_at(uuid, timestamptz) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._cost_basis_at_movement(uuid, bigint, timestamptz) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._cost_basis_at_project_doc(uuid, uuid, timestamptz, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._observed_vat_rate_bp(uuid, bigint, bigint) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._cost_basis_switch_item_lines(uuid, uuid, numeric, bigint, bigint) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._cost_basis_switch_compute(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.switch_cost_basis_to_ht(boolean, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.switch_cost_basis_to_ht_once(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.cost_basis_switch_latest() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.switch_cost_basis_to_ht(boolean, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.switch_cost_basis_to_ht_once(uuid, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.cost_basis_switch_latest() TO app_user;
