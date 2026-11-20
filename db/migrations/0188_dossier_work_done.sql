-- 0188: Dossier du marché, margin on WORK DONE (Ali 2026-11-20). app.contract_dossier restated from its only
-- body (0185); everything else unchanged.
--   billing  + attachementCount; workDoneHtCentimes = every attachement of the contract (any status: typed work
--            counts before it is filed, turned into a décompte or invoiced), per prix line the cumulative
--            quantity (sum of qty_period) x the contract unit price, rounded per line like a décompte
--            (0132 _decompte_cum), summed, + the price revision (Ali 2026-11-20): the cumulative revision HT
--            of the latest décompte as app._decompte_cum reads it (buyer side, else ours; frozen figures once
--            invoiced) = workDoneRevisionHtCentimes; NULL when no attachement exists.
--            workNotBilledHtCentimes = max(work done - billed HT, 0) ("Travaux réalisés non facturés");
--            billedAheadHtCentimes = max(billed HT - work done, 0) ("Facturé en avance"); both NULL without
--            an attachement. These are not costs: every contracts.view reader sees them.
--   costs    (costs.view only, as before) marginBase 'work_done' | 'billed' (fallback when no attachement
--            exists), marginBaseHtCentimes = work done HT, else billed HT; marginTodayCentimes = base - total
--            costs; marginTodayBp on the base (NULL on a 0 base). billedHtCentimes leaves the costs object
--            (it is in billing). Expected margin at the end unchanged (current HT - budget lines; NULL
--            without budget).

CREATE OR REPLACE FUNCTION app.contract_dossier(p_contract uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    k public.contracts%ROWTYPE;
    v_customer text;
    am record;
    dl record;
    v_today date := app.today();
    v_avenants bigint;
    v_billing jsonb;
    v_billed_ttc bigint;
    v_billed_ht bigint;
    v_retenue bigint;
    v_cautions jsonb;
    v_caution_total bigint;
    v_costs jsonb := NULL;
    a app.project_actuals;
    v_sub bigint;
    v_planned bigint;
    v_events jsonb;
    v_att_count integer;
    v_work_ht bigint;
    v_rev_ht bigint;
    ld public.decomptes%ROWTYPE;
    v_base text;
    v_base_ht bigint;
  BEGIN
    PERFORM app.require_permission('contracts.view');
    c := app.current_company_id();
    SELECT * INTO k FROM public.contracts x WHERE x.company_id = c AND x.id = p_contract;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT cu.name INTO v_customer FROM public.customers cu WHERE cu.company_id = c AND cu.id = k.customer_id;
    SELECT * INTO am FROM app._contract_amount_now(k.id);
    SELECT * INTO dl FROM app._contract_deadline(k.id, NULL);
    SELECT coalesce(sum(x.amount_change_ttc_centimes), 0)::bigint INTO v_avenants
      FROM public.contract_amendments x WHERE x.contract_id = k.id AND x.status = 'approuve';

    -- billing: one row per décompte invoice (not cancelled)
    WITH inv AS MATERIALIZED (
      SELECT i.id, i.status::text AS status, i.ht_centimes AS ht, i.ttc_centimes AS ttc
        FROM public.decomptes d
        JOIN public.invoices i ON i.company_id = d.company_id AND i.id = d.invoice_id
       WHERE d.company_id = c AND d.contract_id = k.id AND i.status <> 'cancelled'
    ),
    per AS (
      SELECT inv.*,
             coalesce((SELECT sum(cn.ht_centimes) FROM public.invoices cn
                        WHERE cn.company_id = c AND cn.corrects_invoice_id = inv.id AND cn.kind = 'credit_note' AND cn.status = 'posted'), 0)::bigint AS cn_ht,
             coalesce((SELECT sum(cn.ttc_centimes) FROM public.invoices cn
                        WHERE cn.company_id = c AND cn.corrects_invoice_id = inv.id AND cn.kind = 'credit_note' AND cn.status = 'posted'), 0)::bigint AS cn_ttc,
             coalesce((SELECT sum(al.amount_centimes) FROM public.payment_allocations al
                         JOIN public.payments p ON p.id = al.payment_id
                        WHERE al.invoice_id = inv.id AND al.released_at IS NULL AND p.status NOT IN ('bounced', 'cancelled')), 0)::bigint AS paid,
             coalesce((SELECT sum(h.amount_centimes) FROM public.invoice_holdbacks h WHERE h.invoice_id = inv.id), 0)::bigint AS held
        FROM inv
    )
    SELECT coalesce(sum(per.ht - per.cn_ht) FILTER (WHERE per.status = 'posted'), 0)::bigint,
           coalesce(sum(per.ttc - per.cn_ttc) FILTER (WHERE per.status = 'posted'), 0)::bigint,
           jsonb_build_object(
             'draftTtcCentimes', coalesce(sum(per.ttc) FILTER (WHERE per.status = 'draft'), 0)::bigint,
             'paidCentimes', coalesce(sum(per.paid) FILTER (WHERE per.status = 'posted'), 0)::bigint,
             'outstandingCentimes', coalesce(sum(greatest(per.ttc - per.held - per.cn_ttc - per.paid, 0)) FILTER (WHERE per.status = 'posted'), 0)::bigint,
             'invoiceCount', (count(*) FILTER (WHERE per.status = 'posted'))::int)
      INTO v_billed_ht, v_billed_ttc, v_billing
      FROM per;

    -- work done: every attachement of the contract (any status), per prix line the cumulative quantity
    -- x the contract price, rounded per line as a décompte rounds it (0132 _decompte_cum)
    SELECT count(*)::int INTO v_att_count FROM public.attachements x WHERE x.company_id = c AND x.contract_id = k.id;
    IF v_att_count > 0 THEN
      SELECT coalesce(sum(round(q.qty * pl.unit_price_centimes)), 0)::bigint INTO v_work_ht
        FROM (SELECT l.price_line_id, sum(l.qty_period) AS qty
                FROM public.attachement_lines l
               WHERE l.company_id = c AND l.contract_id = k.id
               GROUP BY l.price_line_id) q
        JOIN public.contract_price_lines pl ON pl.company_id = c AND pl.contract_id = k.id AND pl.id = q.price_line_id;
      -- + the price revision (Ali 2026-11-20 "yes include revision"): the cumulative revision HT of the
      -- latest décompte, read as app._decompte_cum reads it (buyer side, falling back to ours; an invoiced
      -- décompte answers its frozen figures), so work done and billed compare like for like.
      SELECT * INTO ld FROM public.decomptes x WHERE x.company_id = c AND x.contract_id = k.id ORDER BY x.number DESC LIMIT 1;
      IF FOUND THEN
        IF ld.status = 'facture' AND ld.frozen_figures IS NOT NULL THEN
          v_rev_ht := coalesce((ld.frozen_figures -> 'buyer' ->> 'revision_ht')::bigint, 0);
        ELSE
          SELECT coalesce(sum(adj.sign * coalesce(adj.amount_cum_buyer_centimes, adj.amount_cum_ours_centimes)), 0)::bigint INTO v_rev_ht
            FROM public.decompte_adjustments adj
           WHERE adj.company_id = c AND adj.decompte_id = ld.id AND adj.code = 'revision_prix';
        END IF;
      END IF;
      v_rev_ht := coalesce(v_rev_ht, 0);
      v_work_ht := v_work_ht + v_rev_ht;
    END IF;
    v_billing := v_billing || jsonb_build_object(
      'attachementCount', v_att_count,
      'workDoneHtCentimes', v_work_ht,
      'workDoneRevisionHtCentimes', v_rev_ht,
      'workNotBilledHtCentimes', CASE WHEN v_work_ht IS NOT NULL THEN greatest(v_work_ht - v_billed_ht, 0) END,
      'billedAheadHtCentimes', CASE WHEN v_work_ht IS NOT NULL THEN greatest(v_billed_ht - v_work_ht, 0) END);

    SELECT coalesce(sum(h.amount_centimes), 0)::bigint INTO v_retenue
      FROM public.invoice_holdbacks h
      JOIN public.invoices i ON i.company_id = h.company_id AND i.id = h.invoice_id
     WHERE h.company_id = c AND h.contract_id = k.id AND h.kind = 'retenue_garantie' AND h.released_on IS NULL AND i.status = 'posted';

    SELECT coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'kind', g.kind, 'form', g.form, 'bank', g.bank, 'reference', g.reference,
                                                 'status', g.status, 'amountCentimes', g.amount_centimes,
                                                 'expectedReleaseOn', g.expected_release_on)
                              ORDER BY g.expected_release_on NULLS LAST, g.kind, g.id), '[]'::jsonb),
           coalesce(sum(g.amount_centimes), 0)::bigint
      INTO v_cautions, v_caution_total
      FROM public.guarantees g
     WHERE g.company_id = c AND g.status IN ('active', 'a_liberer', 'mainlevee_demandee')
       AND (g.contract_id = k.id OR (g.contract_id IS NULL AND k.tender_id IS NOT NULL AND g.tender_id = k.tender_id));

    -- the guarantees themselves are a tenders.view read (0068): without it, the total only
    IF NOT app.has_permission('tenders.view') THEN
      v_cautions := '[]'::jsonb;
    END IF;

    IF app.has_permission('costs.view') THEN
      a := app.project_actuals(k.project_id);
      SELECT coalesce(sum(o.amount_centimes) FILTER (WHERE o.kind = 'subcontracting'), 0)::bigint INTO v_sub
        FROM app.project_other_by_kind(k.project_id) o;
      SELECT CASE WHEN count(*) = 0 THEN NULL ELSE sum(l.planned_centimes) END::bigint INTO v_planned
        FROM public.project_budget_lines l WHERE l.company_id = c AND l.project_id = k.project_id;
      v_base := CASE WHEN v_work_ht IS NOT NULL THEN 'work_done' ELSE 'billed' END;
      v_base_ht := coalesce(v_work_ht, v_billed_ht);
      v_costs := jsonb_build_object(
        'costBasis', (SELECT co.cost_basis FROM public.companies co WHERE co.id = c),
        'labourCentimes', a.labour_centimes,
        'materialsCentimes', a.materials_centimes,
        'subcontractingCentimes', v_sub,
        'supplierBillsCentimes', a.other_centimes - v_sub,
        'totalCentimes', a.total_cost_centimes,
        'marginBase', v_base,
        'marginBaseHtCentimes', v_base_ht,
        'marginTodayCentimes', v_base_ht - a.total_cost_centimes,
        'marginTodayBp', CASE WHEN v_base_ht > 0 THEN round((v_base_ht - a.total_cost_centimes)::numeric * 10000 / v_base_ht)::int END,
        'contractHtCentimes', am.ht_centimes,
        'plannedCostCentimes', v_planned,
        'expectedMarginCentimes', am.ht_centimes - v_planned,
        'expectedMarginBp', CASE WHEN am.ht_centimes > 0 AND v_planned IS NOT NULL
                                 THEN round((am.ht_centimes - v_planned)::numeric * 10000 / am.ht_centimes)::int END);
    END IF;

    WITH ev AS (
      SELECT 'works_end'::text AS kind, dl.planned_end AS on_date, NULL::uuid AS ref_id, NULL::integer AS decompte_number, NULL::bigint AS amount
       WHERE dl.planned_end IS NOT NULL AND k.status IN ('notifie', 'en_cours', 'ajourne')
      UNION ALL
      SELECT 'payment_due', coalesce(pd.due_on, i.due_date), d.id, d.number, r.left_centimes
        FROM public.decomptes d
        JOIN public.invoices i ON i.company_id = d.company_id AND i.id = d.invoice_id AND i.status = 'posted'
        CROSS JOIN LATERAL (
          SELECT greatest(i.ttc_centimes
                          - coalesce((SELECT sum(h.amount_centimes) FROM public.invoice_holdbacks h WHERE h.invoice_id = i.id), 0)
                          - coalesce((SELECT sum(cn.ttc_centimes) FROM public.invoices cn
                                       WHERE cn.company_id = c AND cn.corrects_invoice_id = i.id AND cn.kind = 'credit_note' AND cn.status = 'posted'), 0)
                          - coalesce((SELECT sum(al.amount_centimes) FROM public.payment_allocations al
                                        JOIN public.payments p ON p.id = al.payment_id
                                       WHERE al.invoice_id = i.id AND al.released_at IS NULL AND p.status NOT IN ('bounced', 'cancelled')), 0),
                          0)::bigint AS left_centimes) r
        LEFT JOIN LATERAL app._payment_delay(d.id) pd ON k.client_kind = 'public'
       WHERE d.company_id = c AND d.contract_id = k.id AND r.left_centimes > 0
         AND coalesce(pd.due_on, i.due_date) IS NOT NULL
      UNION ALL
      SELECT 'retenue_release', h.expected_release_on, h.decompte_id, d.number, h.amount_centimes
        FROM public.invoice_holdbacks h
        JOIN public.invoices i ON i.company_id = h.company_id AND i.id = h.invoice_id AND i.status = 'posted'
        JOIN public.decomptes d ON d.id = h.decompte_id
       WHERE h.company_id = c AND h.contract_id = k.id AND h.kind = 'retenue_garantie' AND h.released_on IS NULL
         AND h.expected_release_on IS NOT NULL
      UNION ALL
      SELECT CASE WHEN g.status = 'a_constituer' THEN 'caution_setup' ELSE 'caution_release' END,
             CASE WHEN g.status = 'a_constituer' THEN g.expected_setup_on ELSE g.expected_release_on END,
             g.id, NULL, g.amount_centimes
        FROM public.guarantees g
       WHERE g.company_id = c AND g.status IN ('a_constituer', 'active', 'a_liberer', 'mainlevee_demandee')
         AND (g.contract_id = k.id OR (g.contract_id IS NULL AND k.tender_id IS NOT NULL AND g.tender_id = k.tender_id))
         AND CASE WHEN g.status = 'a_constituer' THEN g.expected_setup_on ELSE g.expected_release_on END IS NOT NULL
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object('kind', e.kind, 'on', e.on_date, 'late', e.on_date < v_today, 'refId', e.ref_id,
                                                 'decompteNumber', e.decompte_number, 'amountCentimes', e.amount)
                              ORDER BY e.on_date, e.kind, e.ref_id), '[]'::jsonb)
      INTO v_events
      FROM (SELECT * FROM ev ORDER BY on_date, kind, ref_id LIMIT 20) e;

    RETURN jsonb_build_object(
      'contract', jsonb_build_object('id', k.id, 'number', k.number, 'object', k.object, 'clientKind', k.client_kind, 'status', k.status,
                                     'customerId', k.customer_id, 'customerName', coalesce(v_customer, ''), 'projectId', k.project_id,
                                     'tenderId', k.tender_id, 'plannedEndOn', dl.planned_end, 'daysLate', coalesce(dl.days_late, 0)),
      'amount', jsonb_build_object('initialHtCentimes', k.initial_ht_centimes, 'initialVatCentimes', k.initial_vat_centimes,
                                   'initialTtcCentimes', k.initial_ttc_centimes, 'avenantsTtcCentimes', v_avenants,
                                   'currentHtCentimes', am.ht_centimes, 'currentVatCentimes', am.vat_centimes, 'currentTtcCentimes', am.ttc_centimes),
      'billing', v_billing || jsonb_build_object(
                   'billedHtCentimes', v_billed_ht, 'billedTtcCentimes', v_billed_ttc,
                   'billedBp', CASE WHEN am.ttc_centimes > 0 THEN round(v_billed_ttc::numeric * 10000 / am.ttc_centimes)::int END),
      'blocked', jsonb_build_object('retenueHeldCentimes', v_retenue, 'cautionsCentimes', v_caution_total,
                                    'totalCentimes', v_retenue + v_caution_total, 'cautions', v_cautions),
      'costs', v_costs,
      'events', v_events);
  END
  $$;

ALTER FUNCTION app.contract_dossier(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.contract_dossier(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.contract_dossier(uuid) TO app_user;
