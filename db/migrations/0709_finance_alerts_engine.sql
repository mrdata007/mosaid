-- 0709: Finance agent V1 nightly alert rules (A1-A5 + A6 CGI art. 193) and worker scheduler
-- (spec §5, §6, §8, §11; audit B4, SHOULD 1, 2, 5, 6, 7, builder fixes #1, #2, #3; accountant answers).
--
-- Common rules enforced across A1-A6:
--   - Only subjects created AFTER finance_agent_settings.enabled_at (history before is baseline only).
--   - Excluded: openings (invoices.kind = 'opening', supplier_invoices.kind = 'opening',
--     stock_movements.movement_type = 'opening', cash_movements.kind = 'opening'),
--     imported rows (app._finance_is_imported via import_refs / import_job_rows),
--     cancelled / rejected documents, credit notes.
--   - Dedupe key per rule + sha256 facts_hash: re-opens only when facts_hash changes.
--   - Cap: at most 10 NEW alerts per rule per night; overflow stored in finance_alert_overflow ("et N autres").
--   - Active per-supplier / per-item mutes in finance_mutes suppress new alerts for that (rule, target).
--   - subject_actors stores all creators and confirmers (including anonymous clone actor uuids).

-- ---------------------------------------------------------------------------------------------
-- 1. Alert upsert helper (respects mutes, dedupe + facts_hash re-open, and nightly cap of 10)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION finance._record_alert(
  p_company uuid,
  p_day date,
  p_rule text,
  p_dedupe_key text,
  p_subject_type text,
  p_subject_ids uuid[],
  p_subject_actors uuid[],
  p_location_id uuid,
  p_project_id uuid,
  p_supplier_id uuid,
  p_item_id uuid,
  p_facts jsonb,
  p_severity text
) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = finance, app, public, pg_temp
  AS $$
  DECLARE
    v_hash      text := encode(sha256(convert_to(p_facts::text, 'UTF8')), 'hex');
    v_existing  public.finance_alerts%ROWTYPE;
    v_new_today integer;
    v_qty_inc   integer;
  BEGIN
    -- Muted for this supplier or item?
    IF p_supplier_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.finance_mutes m
       WHERE m.company_id = p_company AND m.rule = p_rule AND m.supplier_id = p_supplier_id AND m.lifted_at IS NULL
    ) THEN
      RETURN 'muted';
    END IF;
    IF p_item_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.finance_mutes m
       WHERE m.company_id = p_company AND m.rule = p_rule AND m.item_id = p_item_id AND m.lifted_at IS NULL
    ) THEN
      RETURN 'muted';
    END IF;

    SELECT * INTO v_existing FROM public.finance_alerts a
     WHERE a.company_id = p_company AND a.rule = p_rule AND a.dedupe_key = p_dedupe_key FOR UPDATE;
    IF FOUND THEN
      IF v_existing.facts_hash = v_hash THEN
        RETURN 'unchanged';
      END IF;
      -- Facts changed -> re-open (keep first_detected_day unchanged so reopened rows NEVER count toward p_day's cap)
      UPDATE public.finance_alerts
         SET facts = p_facts,
             facts_hash = v_hash,
             subject_ids = p_subject_ids,
             subject_actors = p_subject_actors,
             location_id = p_location_id,
             project_id = p_project_id,
             supplier_id = p_supplier_id,
             item_id = p_item_id,
             severity = p_severity,
             status = 'nouveau',
             decided_by = NULL,
             decided_at = NULL,
             detected_day = p_day,
             updated_at = now()
       WHERE id = v_existing.id;
      RETURN 'reopened';
    END IF;

    -- Cap: at most 10 NEW alerts per rule per night (B-2: counts first_detected_day only, never reopened rows)
    SELECT count(*)::integer INTO v_new_today
      FROM public.finance_alerts a
     WHERE a.company_id = p_company AND a.rule = p_rule AND a.first_detected_day = p_day;
    IF v_new_today >= 10 THEN
      -- S-8: for A4_stock, only increment qty_extra_count for qty-triggered non-site-store losses
      v_qty_inc := CASE
        WHEN p_rule <> 'A4_stock' THEN 1
        WHEN coalesce((p_facts ->> 'qty_triggered')::boolean, false)
             AND NOT EXISTS (SELECT 1 FROM public.locations l WHERE l.company_id = p_company AND l.id = p_location_id AND l.kind = 'site')
          THEN 1
        ELSE 0
      END;
      INSERT INTO public.finance_alert_overflow (company_id, detected_day, rule, extra_count, qty_extra_count, updated_at)
      VALUES (p_company, p_day, p_rule, 1, v_qty_inc, now())
      ON CONFLICT (company_id, detected_day, rule) DO UPDATE
        SET extra_count = public.finance_alert_overflow.extra_count + 1,
            qty_extra_count = public.finance_alert_overflow.qty_extra_count + v_qty_inc,
            updated_at = now();
      RETURN 'capped';
    END IF;

    INSERT INTO public.finance_alerts (
      company_id, rule, dedupe_key, facts_hash, subject_type, subject_ids, subject_actors,
      location_id, project_id, supplier_id, item_id, facts, severity, status, first_detected_day, detected_day
    ) VALUES (
      p_company, p_rule, p_dedupe_key, v_hash, p_subject_type, p_subject_ids, p_subject_actors,
      p_location_id, p_project_id, p_supplier_id, p_item_id, p_facts, p_severity, 'nouveau', p_day, p_day
    );
    RETURN 'created';
  END
  $$;

-- Normalized supplier reference for A2 duplicate check: strip spaces, dashes, case, and leading zeros in numbers.
CREATE FUNCTION finance._norm_ref(p_ref text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog
  AS $$
    SELECT nullif(
      regexp_replace(
        regexp_replace(lower(coalesce(p_ref, '')), '[\s\-_/]+', '', 'g'),
        '(^|[^0-9])0+([0-9])', '\1\2', 'g'
      ),
      ''
    )
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Nightly alert rules evaluation for closed day D-1 (p_day)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION finance._run_alert_rules(p_company uuid, p_day date, p_enabled_at timestamptz) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = finance, app, public, pg_temp
  AS $$
  DECLARE
    v_cost_basis text;
    v_created    integer := 0;
    v_reopened   integer := 0;
    v_capped     integer := 0;
    v_res        text;
    r            record;
    v_month_start date := date_trunc('month', p_day)::date;
    v_month_end   date := (date_trunc('month', p_day)::date + interval '1 month')::date - 1;
    v_cfg         public.ledger_vat_settings_history;
  BEGIN
    SELECT c.cost_basis::text INTO v_cost_basis FROM public.companies c WHERE c.id = p_company;

    -- Reset today's overflow counters before re-evaluating (idempotent on retry)
    DELETE FROM public.finance_alert_overflow WHERE company_id = p_company AND detected_day = p_day;

    -- ===========================================================================================
    -- A1_purchase: confirmed bill line, HT price per base unit vs 180d median (>= 3 prior lines):
    --   abs(pct_diff) >= 30 % AND abs(line diff) >= 5000 centimes (50 DH per line; S-6 no per-unit floor).
    -- ===========================================================================================
    FOR r IN
      WITH cur AS (
        SELECT l.id AS line_id, s.id AS bill_id, s.supplier_id, s.supplier_ref, s.invoice_date,
               s.proposed_by, s.decided_by, l.item_id, l.project_id,
               app.to_base_qty(l.item_id, coalesce(l.unit_id, i.base_unit_id), l.qty) AS qty_base,
               (l.line_total_centimes - coalesce(l.vat_centimes, 0))::numeric AS ht_centimes
          FROM public.supplier_invoice_lines l
          JOIN public.supplier_invoices s ON s.company_id = l.company_id AND s.id = l.supplier_invoice_id
          JOIN public.items i ON i.company_id = l.company_id AND i.id = l.item_id
         WHERE l.company_id = p_company
           AND s.kind = 'invoice' AND s.status = 'confirmed'
           AND l.item_id IS NOT NULL AND l.qty > 0 AND l.line_total_centimes IS NOT NULL
           AND coalesce(s.decided_at, s.proposed_at) > p_enabled_at
           AND app._casablanca_day(coalesce(s.decided_at, s.proposed_at)) = p_day
           AND NOT app._finance_is_imported(p_company, 'supplier_bill', s.id)
      ),
      hist AS (
        SELECT c.line_id, c.bill_id, c.supplier_id, c.supplier_ref, c.item_id, c.project_id,
               c.proposed_by, c.decided_by, c.qty_base, c.ht_centimes,
               (c.ht_centimes / nullif(c.qty_base, 0)) AS unit_ht_num,
               round(c.ht_centimes / nullif(c.qty_base, 0))::bigint AS unit_ht,
               (SELECT count(*)::integer FROM public.supplier_invoice_lines hl
                  JOIN public.supplier_invoices hs ON hs.company_id = hl.company_id AND hs.id = hl.supplier_invoice_id
                  JOIN public.items hi ON hi.company_id = hl.company_id AND hi.id = hl.item_id
                 WHERE hl.company_id = p_company AND hs.kind = 'invoice' AND hs.status = 'confirmed'
                   AND hs.supplier_id = c.supplier_id AND hl.item_id = c.item_id AND hl.id <> c.line_id
                   AND hl.qty > 0 AND hl.line_total_centimes IS NOT NULL
                   AND hs.invoice_date BETWEEN p_day - 180 AND p_day
                   AND NOT app._finance_is_imported(p_company, 'supplier_bill', hs.id)) AS sample_cnt,
               (SELECT (percentile_cont(0.5) WITHIN GROUP (
                         ORDER BY (hl.line_total_centimes - coalesce(hl.vat_centimes, 0))::numeric
                                  / nullif(app.to_base_qty(hl.item_id, coalesce(hl.unit_id, hi.base_unit_id), hl.qty), 0)
                       ))::numeric
                  FROM public.supplier_invoice_lines hl
                  JOIN public.supplier_invoices hs ON hs.company_id = hl.company_id AND hs.id = hl.supplier_invoice_id
                  JOIN public.items hi ON hi.company_id = hl.company_id AND hi.id = hl.item_id
                 WHERE hl.company_id = p_company AND hs.kind = 'invoice' AND hs.status = 'confirmed'
                   AND hs.supplier_id = c.supplier_id AND hl.item_id = c.item_id AND hl.id <> c.line_id
                   AND hl.qty > 0 AND hl.line_total_centimes IS NOT NULL
                   AND hs.invoice_date BETWEEN p_day - 180 AND p_day
                   AND NOT app._finance_is_imported(p_company, 'supplier_bill', hs.id)) AS med_ht_num
          FROM cur c
      )
      SELECT h.*,
             round(h.med_ht_num)::bigint AS med_ht,
             round((h.unit_ht_num - h.med_ht_num) * h.qty_base)::bigint AS line_diff,
             round(((h.unit_ht_num - h.med_ht_num) / nullif(h.med_ht_num, 0)) * 100)::integer AS pct_diff
        FROM hist h
       WHERE h.sample_cnt >= 3 AND h.med_ht_num > 0
         AND abs((h.unit_ht_num - h.med_ht_num) / h.med_ht_num) >= 0.30
         AND abs(round((h.unit_ht_num - h.med_ht_num) * h.qty_base)) >= 5000
       ORDER BY abs(round((h.unit_ht_num - h.med_ht_num) * h.qty_base)) DESC, h.line_id
    LOOP
      v_res := finance._record_alert(
        p_company, p_day, 'A1_purchase', 'line:' || r.line_id::text,
        'supplier_invoice_line', ARRAY[r.line_id],
        array_remove(ARRAY[r.proposed_by, r.decided_by], NULL),
        NULL, r.project_id, r.supplier_id, r.item_id,
        jsonb_build_object(
          'unit_price_centimes', r.unit_ht, 'median_price_centimes', r.med_ht,
          'pct_diff', r.pct_diff, 'diff_centimes', r.line_diff,
          'sample_count', r.sample_cnt, 'doc_ref', r.supplier_ref
        ),
        CASE WHEN abs(r.pct_diff) >= 50 THEN 'high' ELSE 'warning' END
      );
      IF v_res = 'created' THEN v_created := v_created + 1;
      ELSIF v_res = 'reopened' THEN v_reopened := v_reopened + 1;
      ELSIF v_res = 'capped' THEN v_capped := v_capped + 1; END IF;
    END LOOP;

    -- ===========================================================================================
    -- A1_sale: posted invoice line, HT price per base unit <= -30 % vs 180d item median (>= 3 lines)
    --   and abs(line diff) >= 50 DH per line (S-6: no per-unit floor).
    -- ===========================================================================================
    FOR r IN
      WITH cur AS (
        SELECT l.id AS line_id, i.id AS inv_id, coalesce(i.display_number, i.number::text) AS doc_ref,
               i.project_id, i.created_by, i.posted_by, l.item_id, l.qty_base, l.ht_centimes
          FROM public.invoice_lines l
          JOIN public.invoices i ON i.company_id = l.company_id AND i.id = l.invoice_id
         WHERE l.company_id = p_company AND i.kind = 'invoice' AND i.status = 'posted'
           AND l.item_id IS NOT NULL AND l.qty_base > 0
           AND coalesce(i.posted_at, i.created_at) > p_enabled_at
           AND app._casablanca_day(coalesce(i.posted_at, i.created_at)) = p_day
           AND NOT app._finance_is_imported(p_company, 'customer_invoice', i.id)
      ),
      hist AS (
        SELECT c.*,
               (c.ht_centimes::numeric / nullif(c.qty_base, 0)) AS unit_ht_num,
               round(c.ht_centimes::numeric / nullif(c.qty_base, 0))::bigint AS unit_ht,
               (SELECT count(*)::integer FROM public.invoice_lines hl
                  JOIN public.invoices hi ON hi.company_id = hl.company_id AND hi.id = hl.invoice_id
                 WHERE hl.company_id = p_company AND hi.kind = 'invoice' AND hi.status = 'posted'
                   AND hl.item_id = c.item_id AND hl.id <> c.line_id AND hl.qty_base > 0
                   AND hi.invoice_date BETWEEN p_day - 180 AND p_day
                   AND NOT app._finance_is_imported(p_company, 'customer_invoice', hi.id)) AS sample_cnt,
               (SELECT (percentile_cont(0.5) WITHIN GROUP (ORDER BY hl.ht_centimes::numeric / nullif(hl.qty_base, 0)))::numeric
                  FROM public.invoice_lines hl
                  JOIN public.invoices hi ON hi.company_id = hl.company_id AND hi.id = hl.invoice_id
                 WHERE hl.company_id = p_company AND hi.kind = 'invoice' AND hi.status = 'posted'
                   AND hl.item_id = c.item_id AND hl.id <> c.line_id AND hl.qty_base > 0
                   AND hi.invoice_date BETWEEN p_day - 180 AND p_day
                   AND NOT app._finance_is_imported(p_company, 'customer_invoice', hi.id)) AS med_ht_num
          FROM cur c
      )
      SELECT h.*,
             round(h.med_ht_num)::bigint AS med_ht,
             round((h.unit_ht_num - h.med_ht_num) * h.qty_base)::bigint AS line_diff,
             round(((h.unit_ht_num - h.med_ht_num) / nullif(h.med_ht_num, 0)) * 100)::integer AS pct_diff
        FROM hist h
       WHERE h.sample_cnt >= 3 AND h.med_ht_num > 0
         AND ((h.unit_ht_num - h.med_ht_num) / h.med_ht_num) <= -0.30
         AND abs(round((h.unit_ht_num - h.med_ht_num) * h.qty_base)) >= 5000
       ORDER BY abs(round((h.unit_ht_num - h.med_ht_num) * h.qty_base)) DESC, h.line_id
    LOOP
      v_res := finance._record_alert(
        p_company, p_day, 'A1_sale', 'line:' || r.line_id::text,
        'invoice_line', ARRAY[r.line_id],
        array_remove(ARRAY[r.created_by, r.posted_by], NULL),
        NULL, r.project_id, NULL, r.item_id,
        jsonb_build_object(
          'unit_price_centimes', r.unit_ht, 'median_price_centimes', r.med_ht,
          'pct_diff', r.pct_diff, 'diff_centimes', r.line_diff,
          'sample_count', r.sample_cnt, 'doc_ref', r.doc_ref
        ),
        'warning'
      );
      IF v_res = 'created' THEN v_created := v_created + 1;
      ELSIF v_res = 'reopened' THEN v_reopened := v_reopened + 1;
      ELSIF v_res = 'capped' THEN v_capped := v_capped + 1; END IF;
    END LOOP;

    -- ===========================================================================================
    -- A2_bill: possible duplicate supplier bill:
    --   same supplier, confirmed, not opening/credit_note/import, newer bill created after enabled_at on p_day,
    --   EITHER (same total_centimes, <= 10 days apart, different ref, AND same lines [item, qty])
    --   OR (normalized supplier_ref equal). Dedupe key = ordered pair of bill ids.
    -- ===========================================================================================
    FOR r IN
      WITH bills AS (
        SELECT s.id, s.supplier_id, s.supplier_ref, finance._norm_ref(s.supplier_ref) AS nref,
               s.invoice_date, s.total_centimes, s.proposed_by, s.decided_by,
               coalesce(s.decided_at, s.proposed_at) AS ts,
               (SELECT coalesce(jsonb_agg(jsonb_build_object(
                         'i', coalesce(l.item_id::text, lower(btrim(coalesce(l.description, '')))),
                         'q', l.qty
                       ) ORDER BY coalesce(l.item_id::text, lower(btrim(coalesce(l.description, '')))), l.qty), '[]'::jsonb)
                  FROM public.supplier_invoice_lines l
                 WHERE l.company_id = s.company_id AND l.supplier_invoice_id = s.id) AS line_sig
          FROM public.supplier_invoices s
         WHERE s.company_id = p_company AND s.kind = 'invoice' AND s.status = 'confirmed'
           AND NOT app._finance_is_imported(p_company, 'supplier_bill', s.id)
      )
      SELECT least(a.id, b.id) AS id_a, greatest(a.id, b.id) AS id_b,
             a.supplier_id, a.total_centimes,
             abs(a.invoice_date - b.invoice_date)::integer AS days_apart,
             CASE WHEN a.nref IS NOT NULL AND a.nref = b.nref THEN 'same_ref' ELSE 'same_lines' END AS match_kind,
             a.supplier_ref AS ref_a, b.supplier_ref AS ref_b,
             array_remove(ARRAY[a.proposed_by, a.decided_by, b.proposed_by, b.decided_by], NULL) AS actors
        FROM bills a
        JOIN bills b ON b.supplier_id = a.supplier_id AND b.id <> a.id
       WHERE a.ts > p_enabled_at AND app._casablanca_day(a.ts) = p_day
         AND (b.ts < a.ts OR (b.ts = a.ts AND b.id < a.id))
         AND (
           (a.nref IS NOT NULL AND a.nref = b.nref)
           OR (a.total_centimes = b.total_centimes AND a.total_centimes > 0
               AND abs(a.invoice_date - b.invoice_date) <= 10
               AND a.line_sig <> '[]'::jsonb AND a.line_sig = b.line_sig)
         )
       ORDER BY a.total_centimes DESC, id_a, id_b
    LOOP
      v_res := finance._record_alert(
        p_company, p_day, 'A2_bill', 'pair:' || r.id_a::text || ':' || r.id_b::text,
        'supplier_invoice', ARRAY[r.id_a, r.id_b], r.actors,
        NULL, NULL, r.supplier_id, NULL,
        jsonb_build_object(
          'amount_centimes', r.total_centimes, 'days_apart', r.days_apart,
          'match_kind', r.match_kind, 'ref_a', r.ref_a, 'ref_b', r.ref_b
        ),
        'high'
      );
      IF v_res = 'created' THEN v_created := v_created + 1;
      ELSIF v_res = 'reopened' THEN v_reopened := v_reopened + 1;
      ELSIF v_res = 'capped' THEN v_capped := v_capped + 1; END IF;
    END LOOP;

    -- ===========================================================================================
    -- A2_expense: possible duplicate expense: same amount >= 100 DH, same day, same category, same person.
    --   S-5: compare each expense confirmed on p_day against ALL earlier confirmed expenses (no uuid < bias).
    -- ===========================================================================================
    FOR r IN
      SELECT least(a.id, b.id) AS id_a, greatest(a.id, b.id) AS id_b,
             a.total_centimes, a.supplier_id, a.project_id,
             array_remove(ARRAY[a.proposed_by, a.decided_by, b.proposed_by, b.decided_by], NULL) AS actors
        FROM public.expenses a
        JOIN public.expenses b
          ON b.company_id = a.company_id AND b.id <> a.id
         AND b.status = 'confirmed'
         AND b.total_centimes = a.total_centimes
         AND b.expense_date = a.expense_date
         AND b.category_id IS NOT DISTINCT FROM a.category_id
         AND b.proposed_by = a.proposed_by
         AND (
           coalesce(b.decided_at, b.proposed_at) < coalesce(a.decided_at, a.proposed_at)
           OR (coalesce(b.decided_at, b.proposed_at) = coalesce(a.decided_at, a.proposed_at) AND b.id < a.id)
         )
       WHERE a.company_id = p_company AND a.status = 'confirmed'
         AND a.total_centimes >= 10000
         AND coalesce(a.decided_at, a.proposed_at) > p_enabled_at
         AND app._casablanca_day(coalesce(a.decided_at, a.proposed_at)) = p_day
         AND NOT app._finance_is_imported(p_company, NULL, a.id)
         AND NOT app._finance_is_imported(p_company, NULL, b.id)
       ORDER BY a.total_centimes DESC, id_a, id_b
    LOOP
      v_res := finance._record_alert(
        p_company, p_day, 'A2_expense', 'pair:' || r.id_a::text || ':' || r.id_b::text,
        'expense', ARRAY[r.id_a, r.id_b], r.actors,
        NULL, r.project_id, r.supplier_id, NULL,
        jsonb_build_object('amount_centimes', r.total_centimes, 'days_apart', 0, 'match_kind', 'same_expense'),
        'warning'
      );
      IF v_res = 'created' THEN v_created := v_created + 1;
      ELSIF v_res = 'reopened' THEN v_reopened := v_reopened + 1;
      ELSIF v_res = 'capped' THEN v_capped := v_capped + 1; END IF;
    END LOOP;

    -- ===========================================================================================
    -- A3_cash_nodoc: cash payment_out or expense with no linked bill, expense, or payment allocation.
    -- ===========================================================================================
    FOR r IN
      SELECT m.id, abs(m.amount_centimes)::bigint AS amt, m.occurred_on, m.created_by, m.kind, m.source_type, m.source_id
        FROM public.cash_movements m
       WHERE m.company_id = p_company
         AND m.kind IN ('payment_out', 'expense')
         AND m.created_at > p_enabled_at
         AND app._casablanca_day(m.created_at) = p_day
         AND NOT app._finance_is_imported(p_company, NULL, m.id)
         AND (
           m.source_id IS NULL
           OR (m.kind = 'expense' AND NOT EXISTS (
                SELECT 1 FROM public.expenses e WHERE e.company_id = m.company_id AND e.id = m.source_id AND e.status = 'confirmed'))
           OR (m.kind = 'payment_out' AND NOT EXISTS (
                SELECT 1 FROM public.payment_allocations pa
                 WHERE pa.company_id = m.company_id AND pa.payment_id = m.source_id AND pa.released_at IS NULL))
         )
       ORDER BY abs(m.amount_centimes) DESC, m.id
    LOOP
      v_res := finance._record_alert(
        p_company, p_day, 'A3_cash_nodoc', 'move:' || r.id::text,
        'cash_movement', ARRAY[r.id], ARRAY[r.created_by],
        NULL, NULL, NULL, NULL,
        jsonb_build_object('amount_centimes', r.amt, 'occurred_on', r.occurred_on, 'kind', r.kind),
        'warning'
      );
      IF v_res = 'created' THEN v_created := v_created + 1;
      ELSIF v_res = 'reopened' THEN v_reopened := v_reopened + 1;
      ELSIF v_res = 'capped' THEN v_capped := v_capped + 1; END IF;
    END LOOP;

    -- ===========================================================================================
    -- A3_cash_count: count_adjustment with abs(amount_centimes) >= 20000 (200 DH).
    -- ===========================================================================================
    FOR r IN
      SELECT m.id, abs(m.amount_centimes)::bigint AS amt, m.amount_centimes AS signed_amt, m.occurred_on, m.created_by
        FROM public.cash_movements m
       WHERE m.company_id = p_company
         AND m.kind = 'count_adjustment'
         AND abs(m.amount_centimes) >= 20000
         AND m.created_at > p_enabled_at
         AND app._casablanca_day(m.created_at) = p_day
         AND NOT app._finance_is_imported(p_company, NULL, m.id)
       ORDER BY abs(m.amount_centimes) DESC, m.id
    LOOP
      v_res := finance._record_alert(
        p_company, p_day, 'A3_cash_count', 'move:' || r.id::text,
        'cash_movement', ARRAY[r.id], ARRAY[r.created_by],
        NULL, NULL, NULL, NULL,
        jsonb_build_object('amount_centimes', r.amt, 'signed_centimes', r.signed_amt, 'occurred_on', r.occurred_on),
        'high'
      );
      IF v_res = 'created' THEN v_created := v_created + 1;
      ELSIF v_res = 'reopened' THEN v_reopened := v_reopened + 1;
      ELSIF v_res = 'capped' THEN v_capped := v_capped + 1; END IF;
    END LOOP;

    -- ===========================================================================================
    -- A3_cash_limit: cash to one supplier (TTC, all cash boxes, cancelled excluded) over day or month
    --   limit using 0311 app._ledger_vat_cash_over; silent when cash_deduction_mode = 'off'.
    --   B-1: aggregate amounts per payment/expense first; collect actors separately (never 2x).
    --   S-4: evaluate payments/expenses ENTERED on night p_day against their own paid_on day & month.
    --   Builder fix #2: works for both non-live (test companies) and live ledger companies.
    -- ===========================================================================================
    -- Daily limit check per (supplier, paid_on) touched on night p_day
    FOR r IN
      WITH touched AS (
        SELECT DISTINCT p.supplier_id, p.paid_on AS target_day
          FROM public.payments p
         WHERE p.company_id = p_company AND p.direction = 'out' AND p.method = 'cash'
           AND p.status = 'cleared' AND p.supplier_id IS NOT NULL
           AND p.created_at > p_enabled_at AND app._casablanca_day(p.created_at) = p_day
           AND NOT app._finance_is_imported(p_company, NULL, p.id)
        UNION
        SELECT DISTINCT e.supplier_id, e.expense_date AS target_day
          FROM public.expenses e
         WHERE e.company_id = p_company AND e.paid_from = 'cash' AND e.status = 'confirmed'
           AND e.supplier_id IS NOT NULL
           AND coalesce(e.decided_at, e.proposed_at) > p_enabled_at
           AND app._casablanca_day(coalesce(e.decided_at, e.proposed_at)) = p_day
           AND NOT app._finance_is_imported(p_company, NULL, e.id)
      ),
      cash_ev AS (
        SELECT t.supplier_id, t.target_day, p.id AS doc_id, p.amount_centimes AS amt,
               p.created_at AS ts, p.created_by AS actor_a, NULL::uuid AS actor_b,
               app._ledger_vat_cash_over(p.company_id, p.supplier_id, p.paid_on, p.created_at, p.id, p.amount_centimes, greatest(p_day, t.target_day)) AS over_amt
          FROM touched t
          JOIN public.payments p
            ON p.company_id = p_company AND p.supplier_id = t.supplier_id
           AND p.direction = 'out' AND p.method = 'cash' AND p.status = 'cleared'
           AND p.paid_on = t.target_day
           AND NOT app._finance_is_imported(p_company, NULL, p.id)
        UNION ALL
        SELECT t.supplier_id, t.target_day, e.id, e.total_centimes,
               coalesce(e.decided_at, e.proposed_at), e.proposed_by, e.decided_by,
               app._ledger_vat_cash_over(e.company_id, e.supplier_id, e.expense_date, coalesce(e.decided_at, e.proposed_at), e.id, e.total_centimes, greatest(p_day, t.target_day))
          FROM touched t
          JOIN public.expenses e
            ON e.company_id = p_company AND e.supplier_id = t.supplier_id
           AND e.paid_from = 'cash' AND e.status = 'confirmed'
           AND e.expense_date = t.target_day
           AND NOT app._finance_is_imported(p_company, NULL, e.id)
      ),
      day_agg AS (
        SELECT c.supplier_id, c.target_day,
               sum(c.amt)::bigint AS day_total,
               sum(c.over_amt)::bigint AS over_total
          FROM cash_ev c
         GROUP BY c.supplier_id, c.target_day
      ),
      day_actors AS (
        SELECT c.supplier_id, c.target_day,
               array_remove(array_agg(DISTINCT a.u), NULL) AS actors
          FROM cash_ev c
          CROSS JOIN LATERAL unnest(ARRAY[c.actor_a, c.actor_b]) AS a (u)
         GROUP BY c.supplier_id, c.target_day
      )
      SELECT d.supplier_id, d.target_day, d.day_total, d.over_total, da.actors,
             coalesce(cfg.cash_deduction_mode, 'excess') AS cash_mode,
             cfg.cash_deduction_day_limit_centimes AS day_limit
        FROM day_agg d
        JOIN day_actors da ON da.supplier_id = d.supplier_id AND da.target_day = d.target_day
        CROSS JOIN LATERAL (SELECT * FROM app._ledger_vat_cfg(p_company, d.target_day)) cfg
       WHERE coalesce(cfg.cash_deduction_mode, 'excess') <> 'off'
         AND d.day_total > cfg.cash_deduction_day_limit_centimes
         AND d.over_total > 0
       ORDER BY d.over_total DESC, d.supplier_id, d.target_day
    LOOP
      v_res := finance._record_alert(
        p_company, p_day, 'A3_cash_limit', 'sup:' || r.supplier_id::text || ':day:' || to_char(r.target_day, 'YYYY-MM-DD'),
        'supplier', ARRAY[r.supplier_id], r.actors,
        NULL, NULL, r.supplier_id, NULL,
        jsonb_build_object(
          'amount_centimes', r.day_total,
          'excess_centimes', r.day_total - r.day_limit,
          'limit_centimes', r.day_limit,
          'period_kind', 'day', 'occurred_on', r.target_day,
          'cash_deduction_mode', r.cash_mode
        ),
        'high'
      );
      IF v_res = 'created' THEN v_created := v_created + 1;
      ELSIF v_res = 'reopened' THEN v_reopened := v_reopened + 1;
      ELSIF v_res = 'capped' THEN v_capped := v_capped + 1; END IF;
    END LOOP;

    -- Monthly limit check per (supplier, paid_on calendar month) touched on night p_day
    FOR r IN
      WITH touched_m AS (
        SELECT DISTINCT p.supplier_id, date_trunc('month', p.paid_on)::date AS m_start,
               ((date_trunc('month', p.paid_on)::date + interval '1 month')::date - 1) AS m_end
          FROM public.payments p
         WHERE p.company_id = p_company AND p.direction = 'out' AND p.method = 'cash'
           AND p.status = 'cleared' AND p.supplier_id IS NOT NULL
           AND p.created_at > p_enabled_at AND app._casablanca_day(p.created_at) = p_day
           AND NOT app._finance_is_imported(p_company, NULL, p.id)
        UNION
        SELECT DISTINCT e.supplier_id, date_trunc('month', e.expense_date)::date AS m_start,
               ((date_trunc('month', e.expense_date)::date + interval '1 month')::date - 1) AS m_end
          FROM public.expenses e
         WHERE e.company_id = p_company AND e.paid_from = 'cash' AND e.status = 'confirmed'
           AND e.supplier_id IS NOT NULL
           AND coalesce(e.decided_at, e.proposed_at) > p_enabled_at
           AND app._casablanca_day(coalesce(e.decided_at, e.proposed_at)) = p_day
           AND NOT app._finance_is_imported(p_company, NULL, e.id)
      ),
      cash_m AS (
        SELECT t.supplier_id, t.m_start, t.m_end, p.id AS doc_id, p.amount_centimes AS amt,
               p.paid_on AS d, p.created_by AS actor_a, NULL::uuid AS actor_b,
               app._ledger_vat_cash_over(p.company_id, p.supplier_id, p.paid_on, p.created_at, p.id, p.amount_centimes, greatest(p_day, t.m_end)) AS over_amt
          FROM touched_m t
          JOIN public.payments p
            ON p.company_id = p_company AND p.supplier_id = t.supplier_id
           AND p.direction = 'out' AND p.method = 'cash' AND p.status = 'cleared'
           AND p.paid_on BETWEEN t.m_start AND t.m_end
           AND NOT app._finance_is_imported(p_company, NULL, p.id)
        UNION ALL
        SELECT t.supplier_id, t.m_start, t.m_end, e.id, e.total_centimes,
               e.expense_date, e.proposed_by, e.decided_by,
               app._ledger_vat_cash_over(e.company_id, e.supplier_id, e.expense_date, coalesce(e.decided_at, e.proposed_at), e.id, e.total_centimes, greatest(p_day, t.m_end))
          FROM touched_m t
          JOIN public.expenses e
            ON e.company_id = p_company AND e.supplier_id = t.supplier_id
           AND e.paid_from = 'cash' AND e.status = 'confirmed'
           AND e.expense_date BETWEEN t.m_start AND t.m_end
           AND NOT app._finance_is_imported(p_company, NULL, e.id)
      ),
      month_agg AS (
        SELECT c.supplier_id, c.m_start, c.m_end,
               sum(c.amt)::bigint AS month_total,
               sum(c.over_amt)::bigint AS over_total,
               max(c.d) AS last_day
          FROM cash_m c
         GROUP BY c.supplier_id, c.m_start, c.m_end
      ),
      month_actors AS (
        SELECT c.supplier_id, c.m_start,
               array_remove(array_agg(DISTINCT a.u), NULL) AS actors
          FROM cash_m c
          CROSS JOIN LATERAL unnest(ARRAY[c.actor_a, c.actor_b]) AS a (u)
         GROUP BY c.supplier_id, c.m_start
      )
      SELECT m.supplier_id, m.m_start, m.m_end, m.month_total, m.over_total, m.last_day, ma.actors,
             coalesce(cfg.cash_deduction_mode, 'excess') AS cash_mode,
             cfg.cash_deduction_month_limit_centimes AS month_limit
        FROM month_agg m
        JOIN month_actors ma ON ma.supplier_id = m.supplier_id AND ma.m_start = m.m_start
        CROSS JOIN LATERAL (SELECT * FROM app._ledger_vat_cfg(p_company, m.m_end)) cfg
       WHERE coalesce(cfg.cash_deduction_mode, 'excess') <> 'off'
         AND m.month_total > cfg.cash_deduction_month_limit_centimes
         AND m.over_total > 0
       ORDER BY m.month_total DESC, m.supplier_id, m.m_start
    LOOP
      v_res := finance._record_alert(
        p_company, p_day, 'A3_cash_limit', 'sup:' || r.supplier_id::text || ':month:' || to_char(r.m_start, 'YYYY-MM'),
        'supplier', ARRAY[r.supplier_id], r.actors,
        NULL, NULL, r.supplier_id, NULL,
        jsonb_build_object(
          'amount_centimes', r.month_total,
          'excess_centimes', r.month_total - r.month_limit,
          'limit_centimes', r.month_limit,
          'period_kind', 'month', 'occurred_on', r.last_day,
          'cash_deduction_mode', r.cash_mode
        ),
        'high'
      );
      IF v_res = 'created' THEN v_created := v_created + 1;
      ELSIF v_res = 'reopened' THEN v_reopened := v_reopened + 1;
      ELSIF v_res = 'capped' THEN v_capped := v_capped + 1; END IF;
    END LOOP;

    -- ===========================================================================================
    -- A4_stock: negative count adjustments or non-production scrap (to_damaged out) in calendar month
    --   > 10 % of on-hand BEFORE the loss, OR >= 1000 DH (100000 centimes, under 'ht' only).
    --   Under cost_basis = 'ttc': quantity trigger only.
    --   Ignores opening movements, receipt movements, production scrap, and imports.
    --   Dedupe key: item + location + calendar month.
    -- ===========================================================================================
    FOR r IN
      WITH month_losses AS (
        SELECT m.item_id, m.location_id,
               sum(abs(m.qty_base))::numeric AS loss_qty,
               sum(abs(m.value_centimes))::bigint AS loss_val,
               array_agg(m.id ORDER BY m.seq) AS move_ids,
               array_agg(DISTINCT m.created_by) AS actors,
               bool_or(m.created_at > p_enabled_at AND app._casablanca_day(m.created_at) = p_day) AS has_new_today
          FROM public.stock_movements m
         WHERE m.company_id = p_company
           AND m.qty_base < 0
           AND m.movement_type IN ('adjustment', 'to_damaged')
           AND m.source_type NOT IN ('production_run', 'material_usage')
           AND app._casablanca_day(m.occurred_at) BETWEEN v_month_start AND v_month_end
           AND m.created_at > p_enabled_at
           AND NOT app._finance_is_imported(p_company, 'stock_opening', m.id)
         GROUP BY m.item_id, m.location_id
      ),
      eval AS (
        SELECT ml.*,
               u.code AS unit_code,
               -- On-hand BEFORE the month's losses = ending qty up to p_day + abs(month losses).
               greatest(
                 coalesce((SELECT sum(sm.qty_base) FROM public.stock_movements sm
                            WHERE sm.company_id = p_company AND sm.item_id = ml.item_id AND sm.location_id = ml.location_id
                              AND app._casablanca_day(sm.occurred_at) <= p_day), 0) + ml.loss_qty,
                 ml.loss_qty
               ) AS on_hand_before
          FROM month_losses ml
          JOIN public.items it ON it.company_id = p_company AND it.id = ml.item_id
          JOIN public.units u ON u.company_id = p_company AND u.id = it.base_unit_id
         WHERE ml.has_new_today
      ),
      flagged AS (
        SELECT e.*,
               round((e.loss_qty / nullif(e.on_hand_before, 0)) * 100)::integer AS pct_loss,
               ((e.loss_qty / nullif(e.on_hand_before, 0)) > 0.10) AS qty_triggered,
               (v_cost_basis = 'ht' AND e.loss_val >= 100000) AS val_triggered
          FROM eval e
      )
      SELECT * FROM flagged
       WHERE qty_triggered OR val_triggered
       ORDER BY loss_val DESC, loss_qty DESC, item_id, location_id
    LOOP
      v_res := finance._record_alert(
        p_company, p_day, 'A4_stock',
        'stock:' || r.item_id::text || ':' || r.location_id::text || ':' || to_char(v_month_start, 'YYYY-MM'),
        'stock_movement', r.move_ids, r.actors,
        r.location_id, NULL, NULL, r.item_id,
        jsonb_build_object(
          'month', to_char(v_month_start, 'YYYY-MM'),
          'loss_qty_base', r.loss_qty,
          'on_hand_before_base', r.on_hand_before,
          'pct_loss', r.pct_loss,
          'unit_code', r.unit_code,
          'loss_value_centimes', CASE WHEN v_cost_basis = 'ht' THEN r.loss_val ELSE NULL END,
          'qty_triggered', r.qty_triggered,
          'val_triggered', r.val_triggered,
          'trigger_mode', CASE
            WHEN r.qty_triggered AND r.val_triggered THEN 'both'
            WHEN r.qty_triggered THEN 'qty'
            ELSE 'value'
          END
        ),
        CASE WHEN r.pct_loss >= 25 OR r.val_triggered THEN 'high' ELSE 'warning' END
      );
      IF v_res = 'created' THEN v_created := v_created + 1;
      ELSIF v_res = 'reopened' THEN v_reopened := v_reopened + 1;
      ELSIF v_res = 'capped' THEN v_capped := v_capped + 1; END IF;
    END LOOP;

    -- ===========================================================================================
    -- A5_customer: customer payment unallocated > 0 for >= 7 days, excluding advances (acomptes).
    --   B-2: keep day count OUT of hashed facts (store paid_on; compute daysUnallocated at read time)
    --        and only create on the night the payment reaches 7 days unallocated or is entered (>= 7d old).
    --   S-10: exclude advance payments via ledger_document_options or explicit advance note keywords.
    -- ===========================================================================================
    FOR r IN
      SELECT p.id, p.amount_centimes, p.paid_on, p.created_by,
             p.number::text || '/' || p.year::text AS doc_ref,
             c.name AS customer_name,
             (p.amount_centimes - coalesce((
               SELECT sum(a.amount_centimes) FROM public.payment_allocations a
                WHERE a.company_id = p.company_id AND a.payment_id = p.id AND a.released_at IS NULL
             ), 0))::bigint AS unalloc
        FROM public.payments p
        LEFT JOIN public.customers c ON c.company_id = p.company_id AND c.id = p.customer_id
       WHERE p.company_id = p_company AND p.direction = 'in' AND p.status = 'cleared'
         AND p.created_at > p_enabled_at
         AND p.paid_on <= p_day - 7
         AND (p.paid_on = p_day - 7 OR app._casablanca_day(p.created_at) = p_day)
         AND NOT app._finance_is_imported(p_company, NULL, p.id)
         AND NOT EXISTS (
           SELECT 1 FROM public.ledger_document_options o
            WHERE o.company_id = p.company_id AND o.target_type = 'payment' AND o.target_id = p.id
              AND o.advance_vat_rate_bp IS NOT NULL
         )
         AND coalesce(lower(p.note), '') !~ '(acompte|avance|advance|تسبيق)'
         AND (p.amount_centimes - coalesce((
               SELECT sum(a.amount_centimes) FROM public.payment_allocations a
                WHERE a.company_id = p.company_id AND a.payment_id = p.id AND a.released_at IS NULL
             ), 0)) > 0
       ORDER BY unalloc DESC, p.id
    LOOP
      v_res := finance._record_alert(
        p_company, p_day, 'A5_customer', 'pay:' || r.id::text,
        'payment', ARRAY[r.id], ARRAY[r.created_by],
        NULL, NULL, NULL, NULL,
        jsonb_build_object(
          'unallocated_centimes', r.unalloc,
          'payment_amount_centimes', r.amount_centimes,
          'paid_on', r.paid_on,
          'partner_name', r.customer_name,
          'doc_ref', r.doc_ref
        ),
        'info'
      );
      IF v_res = 'created' THEN v_created := v_created + 1;
      ELSIF v_res = 'reopened' THEN v_reopened := v_reopened + 1;
      ELSIF v_res = 'capped' THEN v_capped := v_capped + 1; END IF;
    END LOOP;

    -- ===========================================================================================
    -- A5_supplier: supplier payment whose unallocated amount is LARGER than the supplier's remaining
    --   open bills it could cover (S-10), excluding explicit advances.
    -- ===========================================================================================
    FOR r IN
      WITH open_by_sup AS (
        SELECT o.partner_id AS supplier_id, sum(o.open_centimes)::bigint AS open_bills
          FROM app.document_open('out', NULL, p_day) o
         WHERE o.open_centimes > 0
         GROUP BY o.partner_id
      ),
      sup_pays AS (
        SELECT p.id, p.supplier_id, p.amount_centimes, p.paid_on, p.created_by,
               p.number::text || '/' || p.year::text AS doc_ref,
               s.name AS supplier_name,
               (p.amount_centimes - coalesce((
                 SELECT sum(a.amount_centimes) FROM public.payment_allocations a
                  WHERE a.company_id = p.company_id AND a.payment_id = p.id AND a.released_at IS NULL
               ), 0))::bigint AS unalloc,
               coalesce(ob.open_bills, 0)::bigint AS open_bills
          FROM public.payments p
          LEFT JOIN public.suppliers s ON s.company_id = p.company_id AND s.id = p.supplier_id
          LEFT JOIN open_by_sup ob ON ob.supplier_id = p.supplier_id
         WHERE p.company_id = p_company AND p.direction = 'out' AND p.status = 'cleared'
           AND p.created_at > p_enabled_at
           AND app._casablanca_day(p.created_at) = p_day
           AND NOT app._finance_is_imported(p_company, NULL, p.id)
           AND coalesce(lower(p.note), '') !~ '(acompte|avance|advance|تسبيق)'
      )
      SELECT sp.*
        FROM sup_pays sp
       WHERE sp.unalloc > 0
         AND sp.unalloc > sp.open_bills
       ORDER BY (sp.unalloc - sp.open_bills) DESC, sp.id
    LOOP
      v_res := finance._record_alert(
        p_company, p_day, 'A5_supplier', 'pay:' || r.id::text,
        'payment', ARRAY[r.id], ARRAY[r.created_by],
        NULL, NULL, r.supplier_id, NULL,
        jsonb_build_object(
          'unallocated_centimes', r.unalloc,
          'payment_amount_centimes', r.amount_centimes,
          'open_bills_centimes', r.open_bills,
          'excess_centimes', r.unalloc - r.open_bills,
          'paid_on', r.paid_on,
          'partner_name', r.supplier_name,
          'doc_ref', r.doc_ref
        ),
        'warning'
      );
      IF v_res = 'created' THEN v_created := v_created + 1;
      ELSIF v_res = 'reopened' THEN v_reopened := v_reopened + 1;
      ELSIF v_res = 'capped' THEN v_capped := v_capped + 1; END IF;
    END LOOP;

    -- ===========================================================================================
    -- A6_cash_sale: customer sale cashed in espèces >= 20 000 DH per transaction (CGI art. 193,
    --   6 % fine for the seller, respecting listed exceptions via app._cgi_art193).
    -- ===========================================================================================
    FOR r IN
      SELECT p.id, p.amount_centimes, p.paid_on, p.created_by,
             p.number::text || '/' || p.year::text AS doc_ref,
             c.name AS customer_name,
             (SELECT a.fiscal_evidence FROM public.payment_allocations a
               WHERE a.company_id = p.company_id AND a.payment_id = p.id AND a.released_at IS NULL
                 AND a.fiscal_evidence IS NOT NULL
               ORDER BY a.created_at LIMIT 1) AS proof
        FROM public.payments p
        LEFT JOIN public.customers c ON c.company_id = p.company_id AND c.id = p.customer_id
       WHERE p.company_id = p_company AND p.direction = 'in' AND p.method = 'cash' AND p.status = 'cleared'
         AND p.amount_centimes >= 2000000
         AND p.created_at > p_enabled_at
         AND app._casablanca_day(p.created_at) = p_day
         AND NOT app._finance_is_imported(p_company, NULL, p.id)
       ORDER BY p.amount_centimes DESC, p.id
    LOOP
      -- 0328 stores cash_exception / exception_reference / between_traders under fiscal_evidence -> 'terms'
      IF app._cgi_art193('cash', r.amount_centimes, coalesce(r.proof -> 'terms', r.proof, '{}'::jsonb)) THEN
        v_res := finance._record_alert(
          p_company, p_day, 'A6_cash_sale', 'pay:' || r.id::text,
          'payment', ARRAY[r.id], ARRAY[r.created_by],
          NULL, NULL, NULL, NULL,
          jsonb_build_object(
            'amount_centimes', r.amount_centimes,
            'paid_on', r.paid_on,
            'partner_name', r.customer_name,
            'doc_ref', r.doc_ref
          ),
          'high'
        );
        IF v_res = 'created' THEN v_created := v_created + 1;
        ELSIF v_res = 'reopened' THEN v_reopened := v_reopened + 1;
        ELSIF v_res = 'capped' THEN v_capped := v_capped + 1; END IF;
      END IF;
    END LOOP;

    RETURN jsonb_build_object('created', v_created, 'reopened', v_reopened, 'capped', v_capped);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Worker entry points: finance.run_alerts & finance.next_runs (app_auth only)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION finance.run_alerts(p_company uuid, p_day date DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = finance, app, public, pg_temp
  AS $$
  DECLARE
    v_day    date := coalesce(p_day, app.today() - 1);
    v_key    text := 'day:' || to_char(v_day, 'YYYY-MM-DD');
    v_actor  uuid;
    v_s      public.finance_agent_settings%ROWTYPE;
    v_run    public.finance_agent_runs%ROWTYPE;
    v_counts jsonb;
  BEGIN
    v_actor := finance._as_owner(p_company);
    IF v_actor IS NULL THEN
      RETURN jsonb_build_object('status', 'paused');
    END IF;
    SELECT * INTO v_s FROM public.finance_agent_settings s WHERE s.company_id = p_company;

    SELECT * INTO v_run FROM public.finance_agent_runs r
     WHERE r.company_id = p_company AND r.kind = 'alerts' AND r.period_key = v_key FOR UPDATE;
    IF FOUND THEN
      IF v_run.status = 'ok' THEN
        RETURN jsonb_build_object('status', 'already_done', 'runId', v_run.id);
      END IF;
      IF v_run.attempts >= 2 THEN
        RETURN jsonb_build_object('status', 'max_attempts', 'runId', v_run.id);
      END IF;
      UPDATE public.finance_agent_runs
         SET attempts = v_run.attempts + 1, status = 'running', started_at = now(), finished_at = NULL, error_code = NULL, acting_for = v_actor
       WHERE id = v_run.id
      RETURNING * INTO v_run;
    ELSE
      INSERT INTO public.finance_agent_runs (company_id, kind, period_key, attempts, status, acting_for)
      VALUES (p_company, 'alerts', v_key, 1, 'running', v_actor)
      RETURNING * INTO v_run;
    END IF;

    BEGIN
      v_counts := finance._run_alert_rules(p_company, v_day, v_s.enabled_at);
      UPDATE public.finance_agent_runs SET status = 'ok', finished_at = now(), error_code = NULL WHERE id = v_run.id;
      RETURN jsonb_build_object('status', 'ok', 'runId', v_run.id, 'periodKey', v_key) || v_counts;
    EXCEPTION WHEN OTHERS THEN
      UPDATE public.finance_agent_runs
         SET status = 'failed', finished_at = now(), error_code = left(regexp_replace(lower(SQLSTATE), '[^a-z0-9_]', '_', 'g'), 60)
       WHERE id = v_run.id;
      RETURN jsonb_build_object('status', 'failed', 'runId', v_run.id, 'errorCode', SQLSTATE);
    END;
  END
  $$;

-- Lists companies due for a scheduled letter or alerts run (respects server_mode, missed-week and
-- missed-night catch-up up to 7 nights [S-3], retry <= 2).
CREATE FUNCTION finance.next_runs(p_kind text, p_server_mode text DEFAULT 'off', p_limit integer DEFAULT 50)
  RETURNS TABLE (company_id uuid, period_key text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = finance, app, public, pg_temp
  AS $$
  DECLARE
    v_today   date := app.today();
    v_iso_dow integer := extract(isodow FROM v_today)::integer;
    v_key     text;
    v_lim     integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  BEGIN
    IF p_kind NOT IN ('letter', 'alerts') OR coalesce(p_server_mode, 'off') = 'off' THEN
      RETURN;
    END IF;
    IF p_kind = 'letter' THEN
      SELECT w.period_key INTO v_key FROM finance._last_closed_week(v_today) w;
      RETURN QUERY
        SELECT s.company_id, v_key
          FROM public.finance_agent_settings s
          LEFT JOIN public.finance_agent_runs r
            ON r.company_id = s.company_id AND r.kind = 'letter' AND r.period_key = v_key
         WHERE s.enabled
           AND s.paused_at IS NULL
           AND app._finance_company_allowed(s.company_id, p_server_mode, false)
           -- Letter runs on or after the company's configured weekday (catch-up if worker was down Monday -> runs Tuesday)
           AND v_iso_dow >= s.letter_weekday
           AND (r.id IS NULL OR (r.status = 'failed' AND r.attempts < 2))
         ORDER BY s.company_id
         LIMIT v_lim;
    ELSE
      -- S-3: catch up every missed night since last ok run (or enabled_at day), capped at 7 nights
      RETURN QUERY
        WITH eligible AS (
          SELECT s.company_id,
                 greatest(
                   v_today - 7,
                   coalesce(
                     (SELECT max(substring(r.period_key FROM 5)::date) + 1
                        FROM public.finance_agent_runs r
                       WHERE r.company_id = s.company_id AND r.kind = 'alerts'
                         AND r.status = 'ok' AND r.period_key ~ '^day:[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
                     app._casablanca_day(s.enabled_at)
                   )
                 ) AS start_day
            FROM public.finance_agent_settings s
           WHERE s.enabled
             AND s.paused_at IS NULL
             AND app._finance_company_allowed(s.company_id, p_server_mode, false)
        ),
        days AS (
          SELECT e.company_id, gs::date AS d, 'day:' || to_char(gs::date, 'YYYY-MM-DD') AS pkey
            FROM eligible e
            CROSS JOIN LATERAL generate_series(e.start_day, v_today - 1, interval '1 day') AS gs
           WHERE e.start_day <= v_today - 1
        )
        SELECT d.company_id, d.pkey
          FROM days d
          LEFT JOIN public.finance_agent_runs r
            ON r.company_id = d.company_id AND r.kind = 'alerts' AND r.period_key = d.pkey
         WHERE r.id IS NULL OR (r.status = 'failed' AND r.attempts < 2)
         ORDER BY d.company_id, d.d ASC
         LIMIT v_lim;
    END IF;
  END
  $$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'finance._record_alert(uuid,date,text,text,text,uuid[],uuid[],uuid,uuid,uuid,uuid,jsonb,text)',
    'finance._norm_ref(text)',
    'finance._run_alert_rules(uuid,date,timestamptz)',
    'finance.run_alerts(uuid,date)',
    'finance.next_runs(text,text,integer)'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  GRANT EXECUTE ON FUNCTION finance.run_alerts(uuid, date) TO app_auth;
  GRANT EXECUTE ON FUNCTION finance.next_runs(text, text, integer) TO app_auth;
END $$;
