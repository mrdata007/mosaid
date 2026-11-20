-- 0185: "Dossier du marché", one read-only summary per contract (Marchés, after MP3 0130-0134).
-- app.contract_dossier(contract) -> jsonb. contracts.view; another company's contract or an unknown id ->
-- not_found. Nothing is written. Every figure comes from here; the web only shows it.
--
--   amount   initial HT / VAT / TTC, approved avenants (TTC), current = initial + approved avenants
--            (app._contract_amount_now, the same figure as contracts.get).
--   billing  the décompte invoices: billed = POSTED invoices minus posted credit notes on them (HT and TTC;
--            drafts are shown apart, cancelled ones count nothing); paid = live allocations of payments
--            that are not bounced / cancelled; outstanding = per posted invoice max(0, TTC - holdbacks -
--            credit notes - paid), summed; billedBp = billed TTC / current TTC (bp, NULL when current is 0).
--   blocked  retenue held = retenue_garantie holdbacks of posted invoices not yet released; cautions at
--            the bank = guarantees of this contract, or of its tender with no contract of their own, in
--            active / a_liberer / mainlevee_demandee (the "Argent bloqué en banque" statuses of 0068). The
--            caution lines (bank, reference) only for tenders.view (the guarantees' own read right); the
--            total for every contracts.view reader.
--   costs    ONLY for costs.view (NULL otherwise, nothing fetched): the project's costs as
--            app.project_actuals counts them (company cost basis): labour (step taps + validated timesheet
--            lines), materials (stock moves on the project: site-store uses, direct-site receipts, i.e.
--            project-tagged purchase lines with an item), subcontracting (bill lines / expenses of kind
--            subcontracting) and supplier bills (every other "other" cost). labour + materials +
--            subcontracting + supplierBills = total = project_actuals.total_cost_centimes.
--            marginToday = billed HT - total; expectedMargin = current HT - planned cost (the project
--            budget lines, NULL when the project has none); bp figures on the HT base, NULL on a 0 base.
--   events   the next dates, oldest first, at most 20: works end (open contracts), payment due (posted
--            décompte invoices with money still to collect, the same figure as outstanding; the public
--            clock's due date, else the invoice due date), retenue release, caution set-up / release
--            (mainlevée asked included). late = before today (Casablanca).

CREATE FUNCTION app.contract_dossier(p_contract uuid) RETURNS jsonb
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
      v_costs := jsonb_build_object(
        'costBasis', (SELECT co.cost_basis FROM public.companies co WHERE co.id = c),
        'labourCentimes', a.labour_centimes,
        'materialsCentimes', a.materials_centimes,
        'subcontractingCentimes', v_sub,
        'supplierBillsCentimes', a.other_centimes - v_sub,
        'totalCentimes', a.total_cost_centimes,
        'billedHtCentimes', v_billed_ht,
        'marginTodayCentimes', v_billed_ht - a.total_cost_centimes,
        'marginTodayBp', CASE WHEN v_billed_ht > 0 THEN round((v_billed_ht - a.total_cost_centimes)::numeric * 10000 / v_billed_ht)::int END,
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
