-- 0728 (W3-A5, GA-01 phase 2, spec specs/w3a-money-2026-11-27.md section 1 + addendum B & C; money, REVIEW STOP):
-- Controlled tool that switches a company whose stock was valued VAT-included ('ttc') to 'ht'.
--
-- Rules (docs/reviews/reponses-comptable-2026-11-27.md §1.3 & §1.4, lead decisions 2026-11-27, Fable review fixes):
-- 1. Actual VAT per item and per receipt (never an average): for each item with stock on hand, attribute its
--    quantity on hand to its non-reversed positive inbound movements, newest first:
--    - 'receipt' and VAT-carrying 'opening' (vat_centimes > 0): remove round(vat_centimes * qty_attributed / qty_received)
--      (basis_kind = 'actual'). Exempt / 0 % receipts remove 0.
--    - Stock with no VAT info (openings posted with VAT 0, production_output, customer_return, positive adjustments,
--      or quantity on hand beyond inbound movements): estimate at the item's purchase/catalog VAT rate
--      round(value * rate / (1 + rate)) ONCE per item (basis_kind = 'estimated'); if the item has no VAT rate,
--      leave that part untouched and list it with its quantity and value (basis_kind = 'uncovered').
-- 2. Stored justification report (cost_basis_switches + cost_basis_switch_lines + cost_basis_switch_project_adjustments):
--    every attributed line with receipt reference/date, basis_kind, qty attributed, attributed value, observed/estimated
--    rate, VAT removed, and fiscal year; totals per item (incl. estimated & uncovered parts), per rate, per fiscal year;
--    open-project 313 restatements.
-- 3. Up to two value-only revaluation movements per item (app._post_revaluation, 0026):
--      reason 'cost_basis_switch'             (current fiscal year -> 6114 / 6124)
--      reason 'cost_basis_switch_prior_year'  (closed / prior fiscal year -> 6588, routed in 0730)
--    Past movements and documents are never altered.
-- 4. Owner answer to "Votre comptable a-t-il déjà récupéré la TVA de ces achats ?" stored on the switch row
--    ('yes' | 'no' | 'unknown'). Under 'no' / 'unknown', stock is still brought to HT, the report is flagged for
--    the accountant's stamp, and Mosaid posts no VAT regularisation entry.
-- 5. Guards & lock order: owner only (forbidden_role); company row FOR NO KEY UPDATE first (serializes with
--    set_company_cost_basis_once, switch_cost_basis_to_ht, ledger_activate, and _post_stock_movement's FOR SHARE
--    without blocking FK FOR KEY SHARE inserts); already 'ht' -> already_decided; ledger ever switched on (live
--    or paused) -> ledger_live_basis. Dry run (p_dry_run = true) runs pure reads with no locks and writes nothing,
--    so preview works even in READ ONLY transactions.
-- 6. Post-switch safety for pre-switch movements:
--    - app._reverse_stock_movement (restated from 0020:254): reverses pre-switch receipts/openings net of their
--      vat_removed_centimes, and other pre-switch movements scaled by (valueAfter / valueBefore) rounded half away
--      from zero once.
--    - app._last_purchase_price (restated from 0020:70): returns pre-switch receipts/openings net of their
--      vat_removed share when the company is now on 'ht'.
-- 7. Replay safety & company copy: app.switch_cost_basis_to_ht_once wraps the write in client_events (kind
--    'cost_basis_switch'); switched_by references app.company_record_actors so company clones copy the switch graph.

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
  FOREIGN KEY (company_id, switched_by) REFERENCES app.company_record_actors (company_id, user_id)
);
CREATE INDEX cost_basis_switches_company_at_idx ON public.cost_basis_switches (company_id, switched_at);

CREATE TABLE public.cost_basis_switch_lines (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id                uuid NOT NULL REFERENCES public.companies (id),
  switch_id                 uuid NOT NULL,
  line_no                   integer NOT NULL CHECK (line_no >= 1),
  item_id                   uuid NOT NULL,
  stock_movement_id         uuid REFERENCES public.stock_movements (id),
  movement_type             app.movement_type CHECK (
                              movement_type IS NULL
                              OR movement_type IN ('opening', 'receipt', 'production_output', 'customer_return', 'adjustment', 'return_production')
                            ),
  basis_kind                text NOT NULL DEFAULT 'actual' CHECK (basis_kind IN ('actual', 'estimated', 'uncovered')),
  receipt_ref               text,
  receipt_date              date NOT NULL,
  qty_attributed            numeric(14,3) NOT NULL CHECK (qty_attributed > 0),
  qty_received              numeric(14,3) NOT NULL CHECK (qty_received > 0),
  attributed_value_centimes bigint NOT NULL DEFAULT 0 CHECK (attributed_value_centimes >= 0),
  movement_value_centimes   bigint NOT NULL CHECK (movement_value_centimes >= 0),
  movement_vat_centimes     bigint NOT NULL CHECK (movement_vat_centimes >= 0),
  observed_rate_bp          integer CHECK (observed_rate_bp IS NULL OR observed_rate_bp BETWEEN 0 AND 10000),
  vat_removed_centimes      bigint NOT NULL CHECK (vat_removed_centimes >= 0),
  fiscal_year               integer NOT NULL CHECK (fiscal_year BETWEEN 1900 AND 2200),
  is_prior_year             boolean NOT NULL,
  revaluation_movement_id   uuid REFERENCES public.stock_movements (id),
  CHECK ((basis_kind = 'uncovered') = (observed_rate_bp IS NULL)),
  CHECK (basis_kind <> 'uncovered' OR vat_removed_centimes = 0),
  UNIQUE (company_id, id),
  UNIQUE (switch_id, line_no),
  FOREIGN KEY (company_id, switch_id) REFERENCES public.cost_basis_switches (company_id, id),
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id)
);
CREATE INDEX cost_basis_switch_lines_switch_idx ON public.cost_basis_switch_lines (company_id, switch_id, line_no);
CREATE INDEX cost_basis_switch_lines_item_idx ON public.cost_basis_switch_lines (company_id, item_id);
CREATE INDEX cost_basis_switch_lines_move_idx ON public.cost_basis_switch_lines (company_id, stock_movement_id) WHERE stock_movement_id IS NOT NULL;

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
-- 2. Historical basis helpers & VAT rate lookup (internal, not granted)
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

-- Best known VAT rate in basis points for estimating stock with no VAT info (Blocker 3):
-- 1) latest confirmed supplier invoice line for the item;
-- 2) latest sent/closed purchase order line with an explicit rate or VAT;
-- 3) latest non-reversed receipt movement with VAT > 0;
-- 4) item catalog VAT rate (item_sale_prices, then item_default_sale_vat);
-- 5) NULL -> item's no-VAT portion is left untouched and reported as "non couvert".
CREATE FUNCTION app._item_purchase_vat_rate_bp(p_company uuid, p_item_id uuid) RETURNS integer
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_rate integer;
  BEGIN
    SELECT coalesce(l.vat_rate_bp, app._observed_vat_rate_bp(p_company, l.line_total_centimes, l.vat_centimes))
      INTO v_rate
      FROM public.supplier_invoice_lines l
      JOIN public.supplier_invoices s ON s.company_id = l.company_id AND s.id = l.supplier_invoice_id
     WHERE l.company_id = p_company
       AND l.item_id = p_item_id
       AND s.status = 'confirmed'
       AND s.kind = 'invoice'
       AND (l.vat_rate_bp IS NOT NULL OR coalesce(l.vat_centimes, 0) > 0)
     ORDER BY s.invoice_date DESC NULLS LAST, s.decided_at DESC NULLS LAST, l.id DESC
     LIMIT 1;
    IF v_rate IS NOT NULL THEN
      RETURN v_rate;
    END IF;

    SELECT coalesce(l.vat_rate_bp, app._observed_vat_rate_bp(p_company, l.line_total_centimes, l.vat_centimes))
      INTO v_rate
      FROM public.purchase_order_lines l
      JOIN public.purchase_orders po ON po.company_id = l.company_id AND po.id = l.purchase_order_id
     WHERE l.company_id = p_company
       AND l.item_id = p_item_id
       AND po.status IN ('sent', 'closed')
       AND (l.vat_rate_bp IS NOT NULL OR l.vat_centimes > 0)
     ORDER BY po.order_date DESC NULLS LAST, po.created_at DESC, l.id DESC
     LIMIT 1;
    IF v_rate IS NOT NULL THEN
      RETURN v_rate;
    END IF;

    SELECT app._observed_vat_rate_bp(p_company, m.value_centimes, m.vat_centimes)
      INTO v_rate
      FROM public.stock_movements m
     WHERE m.company_id = p_company
       AND m.item_id = p_item_id
       AND m.movement_type = 'receipt'
       AND m.qty_base > 0
       AND m.vat_centimes > 0
       AND NOT EXISTS (
         SELECT 1 FROM public.stock_movements rev
          WHERE rev.company_id = m.company_id AND rev.reverses_id = m.id
       )
     ORDER BY m.occurred_at DESC, m.seq DESC
     LIMIT 1;
    IF v_rate IS NOT NULL THEN
      RETURN v_rate;
    END IF;

    SELECT sp.vat_rate_bp INTO v_rate
      FROM public.item_sale_prices sp
     WHERE sp.company_id = p_company AND sp.item_id = p_item_id;
    IF v_rate IS NOT NULL THEN
      RETURN v_rate;
    END IF;

    SELECT dv.rate_bp INTO v_rate
      FROM public.item_default_sale_vat dv
     WHERE dv.company_id = p_company AND dv.item_id = p_item_id;
    RETURN v_rate;
  END
  $$;

-- Attributes p_qty_needed of p_item_id to its non-reversed positive inbound movements, newest first:
-- - 'receipt' and VAT-carrying 'opening' (vat_centimes > 0) -> basis_kind = 'actual' (exact movement VAT share).
-- - Openings with VAT 0, production_output, customer_return, positive adjustments, return_production, and any
--   residual qty beyond inbound movements -> estimated at app._item_purchase_vat_rate_bp (value * rate / (1 + rate),
--   rounded ONCE per item, basis_kind = 'estimated'), or left untouched (basis_kind = 'uncovered') when no rate exists.
-- Caps cumulative VAT removed at p_max_value so revaluation can never drive item value negative.
CREATE FUNCTION app._cost_basis_switch_item_lines(
  p_company uuid,
  p_item_id uuid,
  p_qty_needed numeric,
  p_max_value bigint,
  p_max_seq bigint DEFAULT NULL
) RETURNS TABLE (
  stock_movement_id         uuid,
  movement_type             app.movement_type,
  basis_kind                text,
  receipt_ref               text,
  receipt_date              date,
  qty_attributed            numeric(14,3),
  qty_received              numeric(14,3),
  attributed_value_centimes bigint,
  movement_value_centimes   bigint,
  movement_vat_centimes     bigint,
  observed_rate_bp          integer,
  vat_removed_centimes      bigint,
  fiscal_year               integer,
  is_prior_year             boolean
)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_today             date := app.today();
    v_rem_qty           numeric(14,3) := coalesce(p_qty_needed, 0);
    v_rem_val           bigint := greatest(coalesce(p_max_value, 0), 0);
    v_fy_month          integer;
    v_cur_fy_start      date;
    v_rec_fy_start      date;
    v_fy_year           integer;
    v_is_prior          boolean;
    r                   record;
    v_attr              numeric(14,3);
    v_attr_val          bigint;
    v_vat               bigint;
    v_is_actual         boolean;
    v_actual_qty_sum    numeric(14,3) := 0;
    v_actual_val_sum    bigint := 0;
    v_novat_rows        jsonb := '[]'::jsonb;
    v_novat_qty_sum     numeric(14,3) := 0;
    v_novat_raw_val_sum bigint := 0;
    v_novat_total_val   bigint := 0;
    v_rate_bp           integer;
    v_est_total_vat     bigint := 0;
    v_n                 integer;
    v_i                 integer := 0;
    v_cum_weight        numeric := 0;
    v_tot_weight        numeric := 0;
    v_prev_val          bigint := 0;
    v_target_val        bigint := 0;
    v_prev_vat          bigint := 0;
    v_target_vat        bigint := 0;
    nv                  jsonb;
    v_w                 numeric;
  BEGIN
    IF v_rem_qty <= 0 THEN
      RETURN;
    END IF;
    v_fy_month := coalesce((SELECT s.fiscal_start_month FROM public.ledger_settings s WHERE s.company_id = p_company), 1);
    v_cur_fy_start := app._ledger_year_start(v_fy_month, v_today);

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
         AND m.movement_type IN ('receipt', 'opening', 'production_output', 'customer_return', 'adjustment', 'return_production')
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
      v_rem_qty := v_rem_qty - v_attr;
      v_attr_val := round(greatest(r.value_centimes, 0)::numeric * v_attr / r.qty_base)::bigint;
      v_rec_fy_start := app._ledger_year_start(v_fy_month, r.rdate);
      v_fy_year := extract(year FROM v_rec_fy_start)::integer;
      v_is_prior := (v_rec_fy_start < v_cur_fy_start)
                    OR EXISTS (SELECT 1 FROM public.fiscal_years fy
                                WHERE fy.company_id = p_company
                                  AND fy.start_date = v_rec_fy_start
                                  AND fy.status = 'closed');

      v_is_actual := (r.movement_type = 'receipt') OR (r.movement_type = 'opening' AND r.vat_centimes > 0);
      IF v_is_actual THEN
        v_vat := least(round(r.vat_centimes::numeric * v_attr / r.qty_base)::bigint, v_rem_val);
        v_rem_val := v_rem_val - v_vat;
        v_actual_qty_sum := v_actual_qty_sum + v_attr;
        v_actual_val_sum := v_actual_val_sum + v_attr_val;

        stock_movement_id := r.id;
        movement_type := r.movement_type;
        basis_kind := 'actual';
        receipt_ref := r.rref;
        receipt_date := r.rdate;
        qty_attributed := v_attr;
        qty_received := r.qty_base;
        attributed_value_centimes := v_attr_val;
        movement_value_centimes := r.value_centimes;
        movement_vat_centimes := r.vat_centimes;
        observed_rate_bp := app._observed_vat_rate_bp(p_company, r.value_centimes, r.vat_centimes);
        vat_removed_centimes := v_vat;
        fiscal_year := v_fy_year;
        is_prior_year := v_is_prior;
        RETURN NEXT;
      ELSE
        v_novat_qty_sum := v_novat_qty_sum + v_attr;
        v_novat_raw_val_sum := v_novat_raw_val_sum + v_attr_val;
        v_novat_rows := v_novat_rows || jsonb_build_array(jsonb_build_object(
          'stockMovementId', r.id,
          'movementType', r.movement_type::text,
          'receiptRef', r.rref,
          'receiptDate', r.rdate,
          'qtyAttributed', v_attr::text,
          'qtyReceived', r.qty_base::text,
          'movementValueCentimes', greatest(r.value_centimes, 0),
          'rawVal', v_attr_val,
          'fiscalYear', v_fy_year,
          'isPriorYear', v_is_prior
        ));
      END IF;
    END LOOP;

    -- Residual on-hand quantity beyond all positive inbound movements (rare edge case).
    IF v_rem_qty > 0 THEN
      v_attr_val := round(greatest(coalesce(p_max_value, 0), 0)::numeric * v_rem_qty / p_qty_needed)::bigint;
      v_novat_qty_sum := v_novat_qty_sum + v_rem_qty;
      v_novat_raw_val_sum := v_novat_raw_val_sum + v_attr_val;
      v_novat_rows := v_novat_rows || jsonb_build_array(jsonb_build_object(
        'stockMovementId', NULL,
        'movementType', NULL,
        'receiptRef', NULL,
        'receiptDate', v_today,
        'qtyAttributed', v_rem_qty::text,
        'qtyReceived', v_rem_qty::text,
        'movementValueCentimes', v_attr_val,
        'rawVal', v_attr_val,
        'fiscalYear', extract(year FROM v_cur_fy_start)::integer,
        'isPriorYear', false
      ));
    END IF;

    v_n := jsonb_array_length(v_novat_rows);
    IF v_n > 0 THEN
      -- Total TTC value of the no-VAT portion of this item.
      IF v_actual_qty_sum = 0 THEN
        v_novat_total_val := greatest(coalesce(p_max_value, 0), 0);
      ELSIF coalesce(p_max_value, 0) >= v_actual_val_sum THEN
        v_novat_total_val := p_max_value - v_actual_val_sum;
      ELSE
        v_novat_total_val := round(greatest(coalesce(p_max_value, 0), 0)::numeric * v_novat_qty_sum / p_qty_needed)::bigint;
      END IF;

      v_rate_bp := app._item_purchase_vat_rate_bp(p_company, p_item_id);
      IF v_rate_bp IS NOT NULL THEN
        -- Rounded ONCE per item: value * rate / (1 + rate), capped at remaining stock value.
        v_est_total_vat := least(round(v_novat_total_val::numeric * v_rate_bp / (10000 + v_rate_bp))::bigint, v_rem_val);
      ELSE
        v_est_total_vat := 0;
      END IF;

      v_tot_weight := CASE WHEN v_novat_raw_val_sum > 0 THEN v_novat_raw_val_sum::numeric ELSE v_novat_qty_sum::numeric END;
      v_i := 0;
      v_cum_weight := 0;
      v_prev_val := 0;
      v_prev_vat := 0;

      FOR nv IN SELECT e FROM jsonb_array_elements(v_novat_rows) e LOOP
        v_i := v_i + 1;
        v_w := CASE WHEN v_novat_raw_val_sum > 0 THEN (nv ->> 'rawVal')::numeric ELSE (nv ->> 'qtyAttributed')::numeric END;
        v_cum_weight := v_cum_weight + v_w;
        IF v_i = v_n OR v_tot_weight <= 0 THEN
          v_target_val := v_novat_total_val;
          v_target_vat := v_est_total_vat;
        ELSE
          v_target_val := round(v_novat_total_val::numeric * v_cum_weight / v_tot_weight)::bigint;
          v_target_vat := round(v_est_total_vat::numeric * v_cum_weight / v_tot_weight)::bigint;
        END IF;

        stock_movement_id := (nv ->> 'stockMovementId')::uuid;
        movement_type := (nv ->> 'movementType')::app.movement_type;
        basis_kind := CASE WHEN v_rate_bp IS NULL THEN 'uncovered' ELSE 'estimated' END;
        receipt_ref := nv ->> 'receiptRef';
        receipt_date := (nv ->> 'receiptDate')::date;
        qty_attributed := (nv ->> 'qtyAttributed')::numeric(14,3);
        qty_received := (nv ->> 'qtyReceived')::numeric(14,3);
        attributed_value_centimes := greatest(0, v_target_val - v_prev_val);
        movement_value_centimes := (nv ->> 'movementValueCentimes')::bigint;
        movement_vat_centimes := 0;
        observed_rate_bp := v_rate_bp;
        vat_removed_centimes := greatest(0, v_target_vat - v_prev_vat);
        fiscal_year := (nv ->> 'fiscalYear')::integer;
        is_prior_year := (nv ->> 'isPriorYear')::boolean;

        v_prev_val := v_target_val;
        v_prev_vat := v_target_vat;
        RETURN NEXT;
      END LOOP;
    END IF;
  END
  $$;

-- Shared pure computation for both dry-run preview and confirmed switch.
CREATE FUNCTION app._cost_basis_switch_compute(p_company uuid, p_vat_recovered text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_today            date := app.today();
    v_line_no          integer := 0;
    v_items            jsonb := '[]'::jsonb;
    v_lines            jsonb := '[]'::jsonb;
    v_by_rate          jsonb := '[]'::jsonb;
    v_by_year          jsonb := '[]'::jsonb;
    v_projects         jsonb := '[]'::jsonb;
    v_open_projects    jsonb := '[]'::jsonb;
    v_items_revalued   integer := 0;
    v_total_before     bigint := 0;
    v_total_after      bigint := 0;
    v_total_cur_vat    bigint := 0;
    v_total_pri_vat    bigint := 0;
    v_total_est_val    bigint := 0;
    v_total_est_vat    bigint := 0;
    v_total_est_lines  integer := 0;
    v_total_unc_items  integer := 0;
    v_total_unc_val    bigint := 0;
    v_proj_restated    integer := 0;
    v_proj_delta       bigint := 0;
    ic                 record;
    ln                 record;
    pj                 record;
    pm                 record;
    v_item_cur_vat     bigint;
    v_item_pri_vat     bigint;
    v_item_vat         bigint;
    v_item_est_val     bigint;
    v_item_est_vat     bigint;
    v_item_est_lines   integer;
    v_item_unc_qty     numeric(14,3);
    v_item_unc_val     bigint;
    v_proj_mat_vat     bigint;
    v_proj_other_vat   bigint;
    v_proj_tot_vat     bigint;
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
      v_item_est_val := 0;
      v_item_est_vat := 0;
      v_item_est_lines := 0;
      v_item_unc_qty := 0;
      v_item_unc_val := 0;

      FOR ln IN
        SELECT * FROM app._cost_basis_switch_item_lines(p_company, ic.item_id, ic.total_qty_base, ic.total_value_centimes, NULL)
      LOOP
        v_line_no := v_line_no + 1;
        IF ln.is_prior_year THEN
          v_item_pri_vat := v_item_pri_vat + ln.vat_removed_centimes;
        ELSE
          v_item_cur_vat := v_item_cur_vat + ln.vat_removed_centimes;
        END IF;
        IF ln.basis_kind = 'estimated' THEN
          v_item_est_val := v_item_est_val + ln.attributed_value_centimes;
          v_item_est_vat := v_item_est_vat + ln.vat_removed_centimes;
          v_item_est_lines := v_item_est_lines + 1;
        ELSIF ln.basis_kind = 'uncovered' THEN
          v_item_unc_qty := v_item_unc_qty + ln.qty_attributed;
          v_item_unc_val := v_item_unc_val + ln.attributed_value_centimes;
        END IF;

        v_lines := v_lines || jsonb_build_array(jsonb_build_object(
          'lineNo', v_line_no,
          'itemId', ic.item_id,
          'itemCode', ic.item_code,
          'itemName', ic.item_name,
          'unitCode', ic.unit_code,
          'stockMovementId', ln.stock_movement_id,
          'movementType', ln.movement_type::text,
          'basisKind', ln.basis_kind,
          'receiptRef', ln.receipt_ref,
          'receiptDate', ln.receipt_date,
          'qtyAttributed', ln.qty_attributed::text,
          'qtyReceived', ln.qty_received::text,
          'attributedValueCentimes', ln.attributed_value_centimes,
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
      v_total_est_val := v_total_est_val + v_item_est_val;
      v_total_est_vat := v_total_est_vat + v_item_est_vat;
      v_total_est_lines := v_total_est_lines + v_item_est_lines;
      IF v_item_unc_qty > 0 THEN
        v_total_unc_items := v_total_unc_items + 1;
        v_total_unc_val := v_total_unc_val + v_item_unc_val;
      END IF;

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
        'priorYearVatCentimes', v_item_pri_vat,
        'basisStatus', CASE
          WHEN v_item_unc_qty > 0 THEN 'uncovered'
          WHEN v_item_est_lines > 0 THEN 'estimated'
          ELSE 'actual'
        END,
        'estimatedValueCentimes', v_item_est_val,
        'estimatedVatCentimes', v_item_est_vat,
        'uncoveredQty', v_item_unc_qty::text,
        'uncoveredValueCentimes', v_item_unc_val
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
         WHERE e ->> 'observedRateBp' IS NOT NULL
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
         WHERE (e ->> 'basisKind') <> 'uncovered'
         GROUP BY 1, 2
      ) q;

    -- Open projects (313 Produits en cours): VAT inside past material issues + non-stock bills + expenses.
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
      'estimatedValueCentimes', v_total_est_val,
      'estimatedVatCentimes', v_total_est_vat,
      'estimatedLineCount', v_total_est_lines,
      'uncoveredItemsCount', v_total_unc_items,
      'uncoveredValueCentimes', v_total_unc_val,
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

    -- Write path: company row FOR NO KEY UPDATE first (Blocker 4: serializes with set_company_cost_basis_once,
    -- ledger_activate, and _post_stock_movement's FOR SHARE without blocking FK FOR KEY SHARE inserts), then item_costs.
    SELECT c.cost_basis INTO v_basis FROM public.companies c WHERE c.id = v_company FOR NO KEY UPDATE;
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
          company_id, switch_id, line_no, item_id, stock_movement_id, movement_type, basis_kind,
          receipt_ref, receipt_date, qty_attributed, qty_received, attributed_value_centimes,
          movement_value_centimes, movement_vat_centimes, observed_rate_bp,
          vat_removed_centimes, fiscal_year, is_prior_year, revaluation_movement_id
        ) VALUES (
          v_company,
          v_switch_id,
          (ln ->> 'lineNo')::integer,
          v_item_id,
          (ln ->> 'stockMovementId')::uuid,
          (ln ->> 'movementType')::app.movement_type,
          ln ->> 'basisKind',
          ln ->> 'receiptRef',
          (ln ->> 'receiptDate')::date,
          (ln ->> 'qtyAttributed')::numeric(14,3),
          (ln ->> 'qtyReceived')::numeric(14,3),
          (ln ->> 'attributedValueCentimes')::bigint,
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
             'basisKind', l.basis_kind,
             'receiptRef', l.receipt_ref,
             'receiptDate', l.receipt_date,
             'qtyAttributed', l.qty_attributed::text,
             'qtyReceived', l.qty_received::text,
             'attributedValueCentimes', l.attributed_value_centimes,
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
-- 4. Pre-switch movement reversal & last purchase price (Fable review fixes #2 and #6)
-- ---------------------------------------------------------------------------------------------

-- Restated from 0020_stock_corrections.sql:254.
-- A movement written before a TTC -> HT switch is reversed on the post-switch HT basis:
--   - receipt / opening: value_centimes minus that movement's vat_removed_centimes in cost_basis_switch_lines;
--   - any other movement: value_centimes * (item valueAfter / item valueBefore) from the switch report,
--     rounded half away from zero once.
CREATE OR REPLACE FUNCTION app._reverse_stock_movement(p_movement_id uuid, p_reason text, p_source_type text, p_source_id uuid)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company       uuid;
    m               public.stock_movements%ROWTYPE;
    v_total_qty     numeric;
    v_total_value   bigint;
    v_level         numeric;
    v_new_qty       numeric;
    v_new_value     bigint;
    v_rev_value     bigint;
    v_switch_id     uuid;
    v_switch_report jsonb;
    v_vat_removed   bigint;
    v_item_before   bigint;
    v_item_after    bigint;
    v_id            uuid;
  BEGIN
    v_company := app.current_company_id();
    IF v_company IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF p_reason IS NULL OR btrim(p_reason) = '' OR p_source_type IS NULL OR btrim(p_source_type) = '' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO m FROM public.stock_movements sm WHERE sm.company_id = v_company AND sm.id = p_movement_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF m.movement_type IN ('reversal', 'revaluation', 'transfer_out', 'transfer_in', 'to_damaged')
       OR m.transfer_id IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;

    PERFORM 1 FROM public.companies c WHERE c.id = v_company FOR SHARE;
    SELECT o_qty, o_value INTO v_total_qty, v_total_value FROM app._lock_item_costs(v_company, m.item_id);
    IF EXISTS (SELECT 1 FROM public.stock_movements r WHERE r.reverses_id = m.id) THEN
      RAISE EXCEPTION 'already_reversed';
    END IF;
    v_level := app._lock_level(v_company, m.item_id, m.location_id, m.batch_id);

    v_rev_value := m.value_centimes;
    SELECT s.id, s.report INTO v_switch_id, v_switch_report
      FROM public.cost_basis_switches s
     WHERE s.company_id = v_company
       AND m.seq <= s.last_movement_seq
     ORDER BY s.switched_at ASC
     LIMIT 1;
    IF v_switch_id IS NOT NULL THEN
      IF m.movement_type IN ('receipt', 'opening') THEN
        SELECT coalesce(sum(l.vat_removed_centimes), 0)::bigint INTO v_vat_removed
          FROM public.cost_basis_switch_lines l
         WHERE l.company_id = v_company
           AND l.switch_id = v_switch_id
           AND l.stock_movement_id = m.id;
        v_rev_value := m.value_centimes - v_vat_removed;
      ELSE
        SELECT (e ->> 'valueBeforeCentimes')::bigint, (e ->> 'valueAfterCentimes')::bigint
          INTO v_item_before, v_item_after
          FROM jsonb_array_elements(coalesce(v_switch_report -> 'items', '[]'::jsonb)) e
         WHERE (e ->> 'itemId')::uuid = m.item_id
         LIMIT 1;
        IF v_item_before IS NOT NULL AND v_item_before > 0 THEN
          v_rev_value := round(m.value_centimes::numeric * v_item_after / v_item_before)::bigint;
        END IF;
      END IF;
    END IF;

    v_new_qty := v_total_qty - m.qty_base;
    v_new_value := v_total_value - v_rev_value;
    IF v_new_value < 0 OR (v_new_qty = 0 AND v_new_value <> 0) THEN
      RAISE EXCEPTION 'reversal_not_possible';
    END IF;
    IF m.qty_base > 0 AND v_level < m.qty_base THEN
      RAISE EXCEPTION 'insufficient_stock';
    END IF;

    UPDATE public.stock_levels
       SET qty_base = qty_base - m.qty_base
     WHERE company_id = v_company AND item_id = m.item_id AND location_id = m.location_id
       AND batch_id IS NOT DISTINCT FROM m.batch_id;
    UPDATE public.item_costs
       SET total_qty_base = v_new_qty,
           total_value_centimes = v_new_value
     WHERE company_id = v_company AND item_id = m.item_id;

    INSERT INTO public.stock_movements (
      company_id, item_id, location_id, batch_id, movement_type, qty_base, value_centimes, vat_centimes,
      source_type, source_id, project_id, reverses_id, reason, created_by
    ) VALUES (
      v_company, m.item_id, m.location_id, m.batch_id, 'reversal', -m.qty_base, -v_rev_value, 0,
      p_source_type, p_source_id, m.project_id, m.id, btrim(p_reason), app.current_user_id()
    ) RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

-- Restated from 0020_stock_corrections.sql:70.
-- When the company is now on 'ht' and the latest receipt/opening predates a TTC -> HT switch,
-- return the unit price net of that receipt's vat_removed share (falling back to vat_centimes / qty_base
-- if stock was already zero at the switch so the receipt has no switch line).
CREATE OR REPLACE FUNCTION app._last_purchase_price(p_company_id uuid, p_item_id uuid) RETURNS numeric
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE
             WHEN c.cost_basis = 'ht'
                  AND app._cost_basis_at_movement(p_company_id, m.seq, m.created_at) = 'ttc'
               THEN greatest(
                      0::numeric,
                      m.value_centimes::numeric / m.qty_base
                      - coalesce(
                          (SELECT sum(l.vat_removed_centimes)::numeric / nullif(sum(l.qty_attributed), 0)
                             FROM public.cost_basis_switch_lines l
                            WHERE l.company_id = p_company_id
                              AND l.stock_movement_id = m.id),
                          m.vat_centimes::numeric / m.qty_base
                        )
                    )
             ELSE m.value_centimes::numeric / m.qty_base
           END
      FROM public.stock_movements m
      JOIN public.companies c ON c.id = m.company_id
     WHERE m.company_id = p_company_id
       AND m.item_id = p_item_id
       AND m.movement_type IN ('receipt', 'opening')
       AND NOT EXISTS (SELECT 1 FROM public.stock_movements r WHERE r.reverses_id = m.id)
     ORDER BY (m.movement_type = 'receipt') DESC, m.seq DESC
     LIMIT 1
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Ownership and privileges
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app.tg_cost_basis_switch_immutable() OWNER TO app_owner;
ALTER FUNCTION app._cost_basis_at(uuid, timestamptz) OWNER TO app_owner;
ALTER FUNCTION app._cost_basis_at_movement(uuid, bigint, timestamptz) OWNER TO app_owner;
ALTER FUNCTION app._cost_basis_at_project_doc(uuid, uuid, timestamptz, date) OWNER TO app_owner;
ALTER FUNCTION app._observed_vat_rate_bp(uuid, bigint, bigint) OWNER TO app_owner;
ALTER FUNCTION app._item_purchase_vat_rate_bp(uuid, uuid) OWNER TO app_owner;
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
REVOKE EXECUTE ON FUNCTION app._item_purchase_vat_rate_bp(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._cost_basis_switch_item_lines(uuid, uuid, numeric, bigint, bigint) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._cost_basis_switch_compute(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.switch_cost_basis_to_ht(boolean, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.switch_cost_basis_to_ht_once(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.cost_basis_switch_latest() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.switch_cost_basis_to_ht(boolean, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.switch_cost_basis_to_ht_once(uuid, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.cost_basis_switch_latest() TO app_user;
