-- 0737 W3-A4 (spec specs/w3a-money-2026-11-27.md Addendum A, decision 6):
-- Credit notes follow the vat_rounding of the invoice they correct ('line' stays on 0717 maths;
-- 'rate' computes primary line amounts cumulatively per line and VAT cumulatively per rate,
-- allocated onto the credit lines so full or multi-note credits net the invoice to zero at every rate).
--
-- Every restated function below is copied from its latest definition:
--   - app.create_credit_note (0717:202)
--   - app.tg_credit_note_cancel_reprice (0717:300)
--   - app.post_credit_note (0666:167)

-- ---------------------------------------------------------------------------------------------
-- 1. Internal per-rate VAT allocator for a 'rate' credit note (not granted)
-- ---------------------------------------------------------------------------------------------

-- Allocates cumulative per-rate VAT onto the lines of draft credit note p_cn_id correcting p_inv_id.
-- When p_before_at IS NULL (create_credit_note): prior credits = all other draft/posted notes on p_inv_id.
-- When p_before_at IS NOT NULL (cancel reprice): prior credits = posted notes + drafts strictly older
-- than (p_before_at, p_before_id) on p_inv_id.
-- Returns true if at least one line changed.
CREATE FUNCTION app._credit_note_vat_allocate(
  p_company uuid,
  p_cn_id uuid,
  p_inv_id uuid,
  p_include_vat boolean,
  p_before_at timestamptz DEFAULT NULL,
  p_before_id uuid DEFAULT NULL
) RETURNS boolean
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_changed boolean := false;
    v_rate integer;
    v_inv_ht bigint;
    v_inv_vat bigint;
    v_inv_ttc bigint;
    v_prev_ht bigint;
    v_prev_vat bigint;
    v_prev_ttc bigint;
    v_this_ht bigint;
    v_this_ttc bigint;
    v_init_sum bigint;
    v_target_vat bigint;
    v_diff bigint;
    v_step bigint;
    v_rem bigint;
    v_ids uuid[];
    v_prim bigint[];
    v_vats bigint[];
    v_old_ht bigint[];
    v_old_vat bigint[];
    v_old_ttc bigint[];
    v_n integer;
    v_k integer;
    v_new_ht bigint;
    v_new_ttc bigint;
  BEGIN
    FOR v_rate IN
      SELECT DISTINCT l.vat_rate_bp
        FROM public.invoice_lines l
       WHERE l.company_id = p_company AND l.invoice_id = p_cn_id
       ORDER BY l.vat_rate_bp
    LOOP
      SELECT coalesce(sum(l.ht_centimes), 0)::bigint,
             coalesce(sum(l.vat_centimes), 0)::bigint,
             coalesce(sum(l.ttc_centimes), 0)::bigint
        INTO v_inv_ht, v_inv_vat, v_inv_ttc
        FROM public.invoice_lines l
       WHERE l.company_id = p_company AND l.invoice_id = p_inv_id AND l.vat_rate_bp = v_rate;

      SELECT coalesce(sum(l.ht_centimes), 0)::bigint,
             coalesce(sum(l.vat_centimes), 0)::bigint,
             coalesce(sum(l.ttc_centimes), 0)::bigint
        INTO v_prev_ht, v_prev_vat, v_prev_ttc
        FROM public.invoice_lines l
        JOIN public.invoices c ON c.company_id = l.company_id AND c.id = l.invoice_id
       WHERE l.company_id = p_company AND c.corrects_invoice_id = p_inv_id
         AND c.kind = 'credit_note' AND c.id <> p_cn_id AND l.vat_rate_bp = v_rate
         AND (CASE WHEN p_before_at IS NULL
                   THEN c.status IN ('draft', 'posted')
                   ELSE c.status = 'posted'
                        OR (c.status = 'draft' AND (c.created_at, c.id) < (p_before_at, p_before_id))
              END);

      -- Load lines of this credit note for this rate, ordered by largest primary amount, ties by position.
      SELECT array_agg(x.id ORDER BY x.prim DESC, x.position ASC),
             array_agg(x.prim ORDER BY x.prim DESC, x.position ASC),
             array_agg(x.init_vat ORDER BY x.prim DESC, x.position ASC),
             array_agg(x.ht_centimes ORDER BY x.prim DESC, x.position ASC),
             array_agg(x.vat_centimes ORDER BY x.prim DESC, x.position ASC),
             array_agg(x.ttc_centimes ORDER BY x.prim DESC, x.position ASC),
             coalesce(sum(x.ht_centimes), 0)::bigint,
             coalesce(sum(x.ttc_centimes), 0)::bigint,
             coalesce(sum(x.init_vat), 0)::bigint
        INTO v_ids, v_prim, v_vats, v_old_ht, v_old_vat, v_old_ttc, v_this_ht, v_this_ttc, v_init_sum
        FROM (
          SELECT l.id, l.position, l.ht_centimes, l.vat_centimes, l.ttc_centimes,
                 CASE WHEN p_include_vat THEN l.ttc_centimes ELSE l.ht_centimes END AS prim,
                 CASE WHEN p_include_vat
                      THEN round(l.ttc_centimes::numeric * v_rate / (10000 + v_rate))::bigint
                      ELSE round(l.ht_centimes::numeric * v_rate / 10000)::bigint END AS init_vat
            FROM public.invoice_lines l
           WHERE l.company_id = p_company AND l.invoice_id = p_cn_id AND l.vat_rate_bp = v_rate
        ) x;

      v_n := coalesce(cardinality(v_ids), 0);
      CONTINUE WHEN v_n = 0;

      IF p_include_vat THEN
        v_target_vat := round((v_prev_ttc + v_this_ttc)::numeric * v_rate / (10000 + v_rate))::bigint - v_prev_vat;
        v_target_vat := greatest(0::bigint, least(v_target_vat, v_inv_vat - v_prev_vat, v_this_ttc));
      ELSE
        v_target_vat := round((v_prev_ht + v_this_ht)::numeric * v_rate / 10000)::bigint - v_prev_vat;
        v_target_vat := greatest(0::bigint, least(v_target_vat, v_inv_vat - v_prev_vat));
      END IF;

      v_diff := v_target_vat - v_init_sum;
      IF v_diff <> 0 THEN
        v_step := CASE WHEN v_diff > 0 THEN 1 ELSE -1 END;
        v_rem := abs(v_diff);
        -- Single pass: move at most 1 centime per line; never silently drop unplaced centimes.
        FOR v_k IN 1 .. v_n LOOP
          EXIT WHEN v_rem = 0;
          IF v_step < 0 AND v_vats[v_k] <= 0 THEN
            CONTINUE;
          END IF;
          IF v_step > 0 AND p_include_vat AND v_prim[v_k] - v_vats[v_k] <= 0 THEN
            CONTINUE;
          END IF;
          v_vats[v_k] := v_vats[v_k] + v_step;
          v_rem := v_rem - 1;
        END LOOP;
        IF v_rem > 0 THEN
          RAISE EXCEPTION 'totals_mismatch';
        END IF;
      END IF;

      FOR v_k IN 1 .. v_n LOOP
        IF p_include_vat THEN
          v_new_ttc := v_prim[v_k];
          v_new_ht := v_new_ttc - v_vats[v_k];
        ELSE
          v_new_ht := v_prim[v_k];
          v_new_ttc := v_new_ht + v_vats[v_k];
        END IF;
        IF (v_new_ht, v_vats[v_k], v_new_ttc) IS DISTINCT FROM (v_old_ht[v_k], v_old_vat[v_k], v_old_ttc[v_k]) THEN
          UPDATE public.invoice_lines
             SET ht_centimes = v_new_ht, vat_centimes = v_vats[v_k], ttc_centimes = v_new_ttc
           WHERE company_id = p_company AND id = v_ids[v_k];
          v_changed := true;
        END IF;
      END LOOP;
    END LOOP;
    RETURN v_changed;
  END
  $$;
ALTER FUNCTION app._credit_note_vat_allocate(uuid, uuid, uuid, boolean, timestamptz, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._credit_note_vat_allocate(uuid, uuid, uuid, boolean, timestamptz, uuid) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 2. app.create_credit_note (restated from 0717:202, latest)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.create_credit_note(p_invoice_id uuid, p_lines jsonb, p_date date DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    i public.invoices%ROWTYPE;
    il public.invoice_lines%ROWTYPE;
    l jsonb;
    pos integer := 0;
    v_line uuid;
    v_qty numeric;
    v_ret text;
    v_seen uuid[] := '{}';
    cr record;
    a record;
    v_ht bigint;
    v_vat bigint;
    v_ttc bigint;
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    SELECT * INTO i FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_invoice_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF i.kind <> 'invoice' OR i.status <> 'posted' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    PERFORM app._json_array(p_lines);
    IF jsonb_array_length(p_lines) = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    INSERT INTO public.invoices (company_id, kind, customer_id, project_id, sales_order_id, corrects_invoice_id, invoice_date,
                                 prices_include_vat, vat_rounding, created_by)
    VALUES (v_company, 'credit_note', i.customer_id, i.project_id, i.sales_order_id, i.id, p_date, i.prices_include_vat,
            i.vat_rounding, app.current_user_id()) -- 0737: follow the corrected invoice's vat_rounding
    RETURNING id INTO v_id;

    FOR l IN SELECT e FROM jsonb_array_elements(p_lines) AS e LOOP
      pos := pos + 1;
      PERFORM app._json_keys(l, ARRAY['invoice_line_id', 'qty', 'return_to']);
      v_line := app._j_uuid(l, 'invoice_line_id');
      v_qty := app._j_num(l, 'qty');
      v_ret := app._j_text(l, 'return_to');
      SELECT * INTO il FROM public.invoice_lines x WHERE x.company_id = v_company AND x.id = v_line AND x.invoice_id = i.id;
      IF NOT FOUND OR v_line = ANY (v_seen) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_seen := v_seen || v_line;
      IF v_ret IS NOT NULL AND (v_ret NOT IN ('stock', 'damaged') OR il.item_id IS NULL) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF v_qty IS NULL OR v_qty <= 0 OR v_qty::numeric(14,3) <= 0 THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      v_qty := v_qty::numeric(14,3);
      SELECT * INTO cr FROM app._credited(il.id, ARRAY['draft', 'posted']::app.invoice_status[]);
      IF cr.qty + v_qty > il.qty THEN
        RAISE EXCEPTION 'over_credit';
      END IF;
      IF i.vat_rounding = 'rate' THEN
        -- 0737: cumulative primary amount per line; per-rate VAT is allocated right after the loop.
        IF cr.qty + v_qty = il.qty THEN
          IF i.prices_include_vat THEN
            v_ttc := il.ttc_centimes - cr.ttc;
            v_vat := round(v_ttc::numeric * il.vat_rate_bp / (10000 + il.vat_rate_bp))::bigint;
            v_ht := v_ttc - v_vat;
          ELSE
            v_ht := il.ht_centimes - cr.ht;
            v_vat := round(v_ht::numeric * il.vat_rate_bp / 10000)::bigint;
            v_ttc := v_ht + v_vat;
          END IF;
        ELSE
          SELECT * INTO a FROM app._line_amounts(cr.qty + v_qty, il.unit_price_centimes, il.vat_rate_bp, i.prices_include_vat,
                                                 il.list_price_centimes, il.discount_bp);
          IF i.prices_include_vat THEN
            v_ttc := a.ttc - cr.ttc;
            v_vat := round(v_ttc::numeric * il.vat_rate_bp / (10000 + il.vat_rate_bp))::bigint;
            v_ht := v_ttc - v_vat;
          ELSE
            v_ht := a.ht - cr.ht;
            v_vat := round(v_ht::numeric * il.vat_rate_bp / 10000)::bigint;
            v_ttc := v_ht + v_vat;
          END IF;
        END IF;
      ELSE
        IF cr.qty + v_qty = il.qty THEN
          v_ht := il.ht_centimes - cr.ht;
          v_vat := il.vat_centimes - cr.vat;
          v_ttc := il.ttc_centimes - cr.ttc;
        ELSE
          -- Cumulative: what (credited + this) is worth, minus what was already credited.
          -- 0717: with the corrected line's own list price / discount (NULL on an old line = the old rule).
          SELECT * INTO a FROM app._line_amounts(cr.qty + v_qty, il.unit_price_centimes, il.vat_rate_bp, i.prices_include_vat,
                                                 il.list_price_centimes, il.discount_bp);
          v_ht := a.ht - cr.ht;
          v_vat := a.vat - cr.vat;
          v_ttc := a.ttc - cr.ttc;
        END IF;
      END IF;
      IF v_ht < 0 OR v_vat < 0 OR v_ttc < 0 THEN
        RAISE EXCEPTION 'over_credit';
      END IF;
      INSERT INTO public.invoice_lines (company_id, invoice_id, position, item_id, description, unit_id, qty, qty_base,
                                        unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes,
                                        sales_order_line_id, corrects_line_id, return_to, vat_exemption_note,
                                        list_price_centimes, discount_bp)
      VALUES (v_company, v_id, pos, il.item_id, il.description, il.unit_id, v_qty,
              CASE WHEN il.item_id IS NOT NULL THEN app.to_base_qty(il.item_id, il.unit_id, v_qty) END,
              il.unit_price_centimes, il.vat_rate_bp, v_ht, v_vat, v_ttc,
              il.sales_order_line_id, il.id, v_ret, il.vat_exemption_note,
              il.list_price_centimes, il.discount_bp); -- 0717
    END LOOP;
    IF i.vat_rounding = 'rate' THEN
      PERFORM app._credit_note_vat_allocate(v_company, v_id, i.id, i.prices_include_vat, NULL, NULL);
    END IF;
    UPDATE public.invoices x
       SET ht_centimes = s.ht, vat_centimes = s.vat, ttc_centimes = s.ttc
      FROM (SELECT sum(l2.ht_centimes)::bigint AS ht, sum(l2.vat_centimes)::bigint AS vat, sum(l2.ttc_centimes)::bigint AS ttc
              FROM public.invoice_lines l2 WHERE l2.invoice_id = v_id) s
     WHERE x.id = v_id;
    RETURN v_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. app.tg_credit_note_cancel_reprice (restated from 0717:300, latest)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.tg_credit_note_cancel_reprice() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    inv public.invoices%ROWTYPE;
    cn record;
    d record;
    il public.invoice_lines%ROWTYPE;
    prev record;
    a record;
    v_incl boolean;
    v_ht bigint;
    v_vat bigint;
    v_ttc bigint;
    v_touched uuid[] := '{}';
    v_cn_changed boolean;
  BEGIN
    SELECT * INTO inv FROM public.invoices x
     WHERE x.company_id = NEW.company_id AND x.id = NEW.corrects_invoice_id;
    IF FOUND AND inv.vat_rounding = 'rate' THEN
      -- 0737: for a 'rate' invoice, cancelling a draft affects per-rate cumulative VAT on every
      -- remaining draft credit note of that invoice (even on different lines of the same rate).
      FOR cn IN
        SELECT i.id, i.created_at, i.ht_centimes, i.vat_centimes, i.ttc_centimes
          FROM public.invoices i
         WHERE i.company_id = NEW.company_id AND i.corrects_invoice_id = inv.id
           AND i.kind = 'credit_note' AND i.status = 'draft' AND i.id <> NEW.id
         ORDER BY i.created_at, i.id
      LOOP
        v_cn_changed := false;
        FOR d IN
          SELECT l.id, l.corrects_line_id, l.qty, l.ht_centimes, l.vat_centimes, l.ttc_centimes
            FROM public.invoice_lines l
           WHERE l.company_id = NEW.company_id AND l.invoice_id = cn.id AND l.corrects_line_id IS NOT NULL
           ORDER BY l.position
        LOOP
          SELECT * INTO il FROM public.invoice_lines x WHERE x.company_id = NEW.company_id AND x.id = d.corrects_line_id;
          SELECT coalesce(sum(l.qty), 0) AS qty, coalesce(sum(l.ht_centimes), 0)::bigint AS ht,
                 coalesce(sum(l.vat_centimes), 0)::bigint AS vat, coalesce(sum(l.ttc_centimes), 0)::bigint AS ttc
            INTO prev
            FROM public.invoice_lines l
            JOIN public.invoices i ON i.company_id = l.company_id AND i.id = l.invoice_id
           WHERE l.company_id = NEW.company_id AND l.corrects_line_id = d.corrects_line_id
             AND i.kind = 'credit_note' AND i.id <> cn.id
             AND (i.status = 'posted' OR (i.status = 'draft' AND (i.created_at, i.id) < (cn.created_at, cn.id)));
          IF prev.qty + d.qty = il.qty THEN
            IF inv.prices_include_vat THEN
              v_ttc := il.ttc_centimes - prev.ttc;
              v_vat := round(v_ttc::numeric * il.vat_rate_bp / (10000 + il.vat_rate_bp))::bigint;
              v_ht := v_ttc - v_vat;
            ELSE
              v_ht := il.ht_centimes - prev.ht;
              v_vat := round(v_ht::numeric * il.vat_rate_bp / 10000)::bigint;
              v_ttc := v_ht + v_vat;
            END IF;
          ELSE
            SELECT * INTO a FROM app._line_amounts(prev.qty + d.qty, il.unit_price_centimes, il.vat_rate_bp, inv.prices_include_vat,
                                                   il.list_price_centimes, il.discount_bp);
            IF inv.prices_include_vat THEN
              v_ttc := a.ttc - prev.ttc;
              v_vat := round(v_ttc::numeric * il.vat_rate_bp / (10000 + il.vat_rate_bp))::bigint;
              v_ht := v_ttc - v_vat;
            ELSE
              v_ht := a.ht - prev.ht;
              v_vat := round(v_ht::numeric * il.vat_rate_bp / 10000)::bigint;
              v_ttc := v_ht + v_vat;
            END IF;
          END IF;
          IF v_ht >= 0 AND v_vat >= 0 AND v_ttc >= 0
             AND ((NOT inv.prices_include_vat AND v_ht IS DISTINCT FROM d.ht_centimes)
                  OR (inv.prices_include_vat AND v_ttc IS DISTINCT FROM d.ttc_centimes)) THEN
            UPDATE public.invoice_lines SET ht_centimes = v_ht, vat_centimes = v_vat, ttc_centimes = v_ttc
             WHERE company_id = NEW.company_id AND id = d.id;
            v_cn_changed := true;
          END IF;
        END LOOP;
        IF app._credit_note_vat_allocate(NEW.company_id, cn.id, inv.id, inv.prices_include_vat, cn.created_at, cn.id) THEN
          v_cn_changed := true;
        END IF;
        IF v_cn_changed THEN
          v_touched := v_touched || cn.id;
        END IF;
      END LOOP;
      IF cardinality(v_touched) > 0 THEN
        UPDATE public.invoices x
           SET ht_centimes = s.ht, vat_centimes = s.vat, ttc_centimes = s.ttc
          FROM (SELECT l.invoice_id, sum(l.ht_centimes)::bigint AS ht, sum(l.vat_centimes)::bigint AS vat, sum(l.ttc_centimes)::bigint AS ttc
                  FROM public.invoice_lines l
                 WHERE l.company_id = NEW.company_id AND l.invoice_id = ANY (v_touched)
                 GROUP BY l.invoice_id) s
         WHERE x.company_id = NEW.company_id AND x.id = s.invoice_id
           AND (x.ht_centimes, x.vat_centimes, x.ttc_centimes) IS DISTINCT FROM (s.ht, s.vat, s.ttc);
      END IF;
      RETURN NULL;
    END IF;

    -- Existing 0717 path for 'line' invoices (unchanged).
    FOR d IN
      SELECT l.id, l.invoice_id, l.corrects_line_id, l.qty, l.ht_centimes, l.vat_centimes, l.ttc_centimes, i.created_at
        FROM public.invoice_lines l
        JOIN public.invoices i ON i.company_id = l.company_id AND i.id = l.invoice_id
       WHERE l.company_id = NEW.company_id AND i.kind = 'credit_note' AND i.status = 'draft' AND i.id <> NEW.id
         AND l.corrects_line_id IN (SELECT x.corrects_line_id FROM public.invoice_lines x
                                     WHERE x.company_id = NEW.company_id AND x.invoice_id = NEW.id AND x.corrects_line_id IS NOT NULL)
       ORDER BY i.created_at, i.id, l.position
    LOOP
      SELECT * INTO il FROM public.invoice_lines x WHERE x.company_id = NEW.company_id AND x.id = d.corrects_line_id;
      SELECT x.prices_include_vat INTO v_incl FROM public.invoices x WHERE x.company_id = NEW.company_id AND x.id = il.invoice_id;
      -- What create_credit_note counted for this draft, without the cancelled ones (values already re-priced above).
      SELECT coalesce(sum(l.qty), 0) AS qty, coalesce(sum(l.ht_centimes), 0)::bigint AS ht,
             coalesce(sum(l.vat_centimes), 0)::bigint AS vat, coalesce(sum(l.ttc_centimes), 0)::bigint AS ttc
        INTO prev
        FROM public.invoice_lines l
        JOIN public.invoices i ON i.company_id = l.company_id AND i.id = l.invoice_id
       WHERE l.company_id = NEW.company_id AND l.corrects_line_id = d.corrects_line_id
         AND i.kind = 'credit_note' AND i.status IN ('draft', 'posted')
         AND (i.created_at, i.id) < (d.created_at, d.invoice_id);
      IF prev.qty + d.qty = il.qty THEN
        v_ht := il.ht_centimes - prev.ht;
        v_vat := il.vat_centimes - prev.vat;
        v_ttc := il.ttc_centimes - prev.ttc;
      ELSE
        -- 0717: with the corrected line's own list price / discount (NULL = the old rule).
        SELECT * INTO a FROM app._line_amounts(prev.qty + d.qty, il.unit_price_centimes, il.vat_rate_bp, v_incl,
                                               il.list_price_centimes, il.discount_bp);
        v_ht := a.ht - prev.ht;
        v_vat := a.vat - prev.vat;
        v_ttc := a.ttc - prev.ttc;
      END IF;
      -- Never below zero (cannot happen: the amounts grow with the quantity); then the draft is kept as it was.
      IF v_ht >= 0 AND v_vat >= 0 AND v_ttc >= 0
         AND (v_ht, v_vat, v_ttc) IS DISTINCT FROM (d.ht_centimes, d.vat_centimes, d.ttc_centimes) THEN
        UPDATE public.invoice_lines SET ht_centimes = v_ht, vat_centimes = v_vat, ttc_centimes = v_ttc
         WHERE company_id = NEW.company_id AND id = d.id;
        v_touched := v_touched || d.invoice_id;
      END IF;
    END LOOP;
    IF cardinality(v_touched) > 0 THEN
      UPDATE public.invoices x
         SET ht_centimes = s.ht, vat_centimes = s.vat, ttc_centimes = s.ttc
        FROM (SELECT l.invoice_id, sum(l.ht_centimes)::bigint AS ht, sum(l.vat_centimes)::bigint AS vat, sum(l.ttc_centimes)::bigint AS ttc
                FROM public.invoice_lines l
               WHERE l.company_id = NEW.company_id AND l.invoice_id = ANY (v_touched)
               GROUP BY l.invoice_id) s
       WHERE x.company_id = NEW.company_id AND x.id = s.invoice_id;
    END IF;
    RETURN NULL;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. app.post_credit_note (restated from 0666:167, latest)
-- ---------------------------------------------------------------------------------------------

-- Changed: for a 'rate' invoice, line VAT is a per-rate allocation so a single line's credited
-- VAT can differ by 1 centime from its allocated VAT on the invoice; enforce per-line qty +
-- primary amount (HT in HT mode, TTC in TTC mode) AND per-rate (HT, VAT, TTC) ceilings against
-- the invoice. For a 'line' invoice, keep the exact 0666 per-line check.
CREATE OR REPLACE FUNCTION app.post_credit_note(p_credit_note_id uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    cn public.invoices%ROWTYPE;
    inv public.invoices%ROWTYPE;
    l public.invoice_lines%ROWTYPE;
    il public.invoice_lines%ROWTYPE;
    cr record;
    ol_ret record;
    v_posted_ret numeric;
    v_n integer;
    v_date date;
    v_seller jsonb;
    v_buyer jsonb;
    v_stock uuid;
    v_damaged uuid;
    v_loc uuid;
    v_year integer;
    v_number integer;
    v_tracks boolean;
    v_left numeric(14,3);
    v_take numeric(14,3);
    db record;
  BEGIN
    PERFORM app.require_permission('sales.post');
    v_company := app.current_company_id();
    SELECT * INTO cn FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_credit_note_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF cn.kind <> 'credit_note' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF cn.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    PERFORM app._require_invoicing_live();
    SELECT count(*) INTO v_n FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id;
    IF v_n = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    IF EXISTS (
         SELECT 1 FROM (SELECT sum(x.ht_centimes) AS ht, sum(x.vat_centimes) AS vat, sum(x.ttc_centimes) AS ttc
                          FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id) s
          WHERE (s.ht, s.vat, s.ttc) IS DISTINCT FROM (cn.ht_centimes::numeric, cn.vat_centimes::numeric, cn.ttc_centimes::numeric)) THEN
      RAISE EXCEPTION 'totals_mismatch';
    END IF;

    -- The corrected invoice, locked: credit notes on one invoice post one at a time.
    SELECT * INTO inv FROM public.invoices x WHERE x.company_id = v_company AND x.id = cn.corrects_invoice_id FOR UPDATE;
    IF inv.vat_rounding = 'rate' THEN
      -- 0737: per-line qty + primary amount (HT in HT mode, TTC in TTC mode).
      FOR l IN SELECT * FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id ORDER BY x.position LOOP
        SELECT * INTO il FROM public.invoice_lines x WHERE x.id = l.corrects_line_id;
        SELECT * INTO cr FROM app._credited(il.id, ARRAY['posted']::app.invoice_status[]);
        IF cr.qty + l.qty > il.qty
           OR (NOT inv.prices_include_vat AND cr.ht + l.ht_centimes > il.ht_centimes)
           OR (inv.prices_include_vat AND cr.ttc + l.ttc_centimes > il.ttc_centimes) THEN
          RAISE EXCEPTION 'over_credit';
        END IF;
      END LOOP;
      -- 0737: per-rate ceiling across all posted credit notes + this note against the invoice.
      IF EXISTS (
           SELECT 1
             FROM (SELECT x.vat_rate_bp, sum(x.ht_centimes)::bigint AS ht, sum(x.vat_centimes)::bigint AS vat,
                          sum(x.ttc_centimes)::bigint AS ttc
                     FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id
                    GROUP BY x.vat_rate_bp) c
             JOIN (SELECT x.vat_rate_bp, sum(x.ht_centimes)::bigint AS ht, sum(x.vat_centimes)::bigint AS vat,
                          sum(x.ttc_centimes)::bigint AS ttc
                     FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = inv.id
                    GROUP BY x.vat_rate_bp) iv ON iv.vat_rate_bp = c.vat_rate_bp
             LEFT JOIN (SELECT x.vat_rate_bp, sum(x.ht_centimes)::bigint AS ht, sum(x.vat_centimes)::bigint AS vat,
                               sum(x.ttc_centimes)::bigint AS ttc
                          FROM public.invoice_lines x
                          JOIN public.invoices p ON p.company_id = x.company_id AND p.id = x.invoice_id
                         WHERE x.company_id = v_company AND p.corrects_invoice_id = inv.id
                           AND p.kind = 'credit_note' AND p.status = 'posted'
                         GROUP BY x.vat_rate_bp) pr ON pr.vat_rate_bp = c.vat_rate_bp
            WHERE coalesce(pr.ht, 0) + c.ht > iv.ht
               OR coalesce(pr.vat, 0) + c.vat > iv.vat
               OR coalesce(pr.ttc, 0) + c.ttc > iv.ttc) THEN
        RAISE EXCEPTION 'over_credit';
      END IF;
    ELSE
      FOR l IN SELECT * FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id ORDER BY x.position LOOP
        SELECT * INTO il FROM public.invoice_lines x WHERE x.id = l.corrects_line_id;
        SELECT * INTO cr FROM app._credited(il.id, ARRAY['posted']::app.invoice_status[]);
        IF cr.qty + l.qty > il.qty OR cr.ht + l.ht_centimes > il.ht_centimes OR cr.vat + l.vat_centimes > il.vat_centimes
           OR cr.ttc + l.ttc_centimes > il.ttc_centimes THEN
          RAISE EXCEPTION 'over_credit';
        END IF;
      END LOOP;
    END IF;

    -- Lock order lines touched by stock-returning lines and enforce delivered ceiling at post time.
    PERFORM 1 FROM public.sales_order_lines ol
     WHERE ol.company_id = v_company
       AND ol.id IN (SELECT x.sales_order_line_id
                       FROM public.invoice_lines x
                      WHERE x.company_id = v_company AND x.invoice_id = cn.id
                        AND x.sales_order_line_id IS NOT NULL AND x.return_to IN ('stock', 'damaged'))
     ORDER BY ol.id FOR NO KEY UPDATE;
    FOR ol_ret IN
      SELECT x.sales_order_line_id AS ol_id, sum(coalesce(x.qty_base, x.qty)) AS q
        FROM public.invoice_lines x
       WHERE x.company_id = v_company AND x.invoice_id = cn.id
         AND x.sales_order_line_id IS NOT NULL AND x.return_to IN ('stock', 'damaged')
       GROUP BY x.sales_order_line_id
       ORDER BY x.sales_order_line_id
    LOOP
      SELECT coalesce(sum(coalesce(x.qty_base, x.qty)), 0) INTO v_posted_ret
        FROM public.invoice_lines x
        JOIN public.invoices i ON i.company_id = x.company_id AND i.id = x.invoice_id
       WHERE x.company_id = v_company AND x.sales_order_line_id = ol_ret.ol_id
         AND i.kind = 'credit_note' AND i.status = 'posted' AND x.return_to IN ('stock', 'damaged');
      IF app._order_line_returned(ol_ret.ol_id) + v_posted_ret + ol_ret.q
         > app._order_line_delivered(ol_ret.ol_id) THEN
        RAISE EXCEPTION 'over_credit';
      END IF;
    END LOOP;

    v_date := coalesce(cn.invoice_date, app.today());
    IF v_date > app.today() OR v_date < inv.invoice_date THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    v_seller := app._seller_legal();
    v_buyer := app._buyer_legal(cn.customer_id);
    IF cardinality(app._missing_mentions('credit_note', v_seller, v_buyer, '{}'::jsonb)) > 0 THEN
      RAISE EXCEPTION 'missing_mentions';
    END IF;
    PERFORM app._require_legal_approved(cn.customer_id);

    IF EXISTS (SELECT 1 FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id AND x.return_to IS NOT NULL) THEN
      SELECT x.id INTO v_stock FROM public.locations x WHERE x.company_id = v_company AND x.is_default;
      SELECT x.id INTO v_damaged FROM public.locations x WHERE x.company_id = v_company AND x.kind = 'damaged' AND x.active
       ORDER BY x.created_at LIMIT 1;
      IF EXISTS (SELECT 1 FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id
                    AND ((x.return_to = 'stock' AND v_stock IS NULL) OR (x.return_to = 'damaged' AND v_damaged IS NULL))) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      -- 0666: a lot-tracked line goes back into its chosen lot (return_batch_id), else into the lots this
      -- invoice line delivered (what is left of them after earlier returns); nothing to cover it -> batch_required.
      IF EXISTS (SELECT 1 FROM public.invoice_lines x JOIN public.items it ON it.company_id = x.company_id AND it.id = x.item_id
                  WHERE x.company_id = v_company AND x.invoice_id = cn.id AND x.return_to IS NOT NULL AND it.tracks_batches
                    AND x.return_batch_id IS NULL
                    AND coalesce((SELECT sum(d.qty_base) FROM app._credit_delivered_batches(x.corrects_line_id) d), 0) < x.qty_base) THEN
        RAISE EXCEPTION 'batch_required';
      END IF;
    END IF;

    PERFORM app._date_guard('sales_credit_note', v_date);
    v_year := extract(year FROM v_date)::integer;
    v_number := app.next_document_number(v_company, 'sales_credit_note', v_year);

    FOR l IN SELECT * FROM public.invoice_lines x
              WHERE x.company_id = v_company AND x.invoice_id = cn.id AND x.return_to IS NOT NULL ORDER BY x.position LOOP
      v_loc := CASE l.return_to WHEN 'stock' THEN v_stock ELSE v_damaged END;
      SELECT it.tracks_batches INTO v_tracks FROM public.items it WHERE it.company_id = v_company AND it.id = l.item_id;
      IF NOT v_tracks THEN
        PERFORM app._post_stock_movement(
          l.item_id, v_loc, NULL, 'customer_return', l.qty_base, NULL, 'invoice_line', l.id,
          CASE WHEN app._is_made_item(l.item_id) THEN NULL ELSE cn.project_id END, now(), 0);
      ELSIF l.return_batch_id IS NOT NULL THEN
        PERFORM app._post_stock_movement(
          l.item_id, v_loc, l.return_batch_id, 'customer_return', l.qty_base, NULL, 'invoice_line', l.id,
          CASE WHEN app._is_made_item(l.item_id) THEN NULL ELSE cn.project_id END, now(), 0);
      ELSE
        v_left := l.qty_base;
        FOR db IN SELECT * FROM app._credit_delivered_batches(l.corrects_line_id) d
                   ORDER BY d.expiry_date DESC NULLS FIRST, d.batch_number, d.batch_id LOOP
          EXIT WHEN v_left <= 0;
          v_take := least(v_left, db.qty_base);
          PERFORM app._post_stock_movement(
            l.item_id, v_loc, db.batch_id, 'customer_return', v_take, NULL, 'invoice_line', l.id,
            CASE WHEN app._is_made_item(l.item_id) THEN NULL ELSE cn.project_id END, now(), 0);
          v_left := v_left - v_take;
        END LOOP;
        IF v_left > 0 THEN
          RAISE EXCEPTION 'batch_required';
        END IF;
      END IF;
    END LOOP;

    UPDATE public.invoices
       SET status = 'posted', number = v_number, year = v_year,
           display_number = app._company_display_number('credit_note', v_year, v_number), invoice_date = v_date,
           seller_legal = v_seller, buyer_legal = v_buyer, posted_by = app.current_user_id(), posted_at = now()
     WHERE id = cn.id;
    RETURN v_number;
  END
  $$;
