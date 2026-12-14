-- 1519: follow-up of #646 (review of the merged 1518). The staff reads show the transfer reference the activation will record.
--
-- A legacy monthly row (written before 1392) can take no payment (1518, monthly_closed): staff first record a quarterly or yearly
-- choice, by hand or through « Activer un virement », and record_plan_choice_once gives it app._subscription_next_ref(company),
-- the reference the owner page (app.subscription_status) and the billing e-mails already show. The two staff reads still returned
-- the STORED s.payment_ref: across a month boundary an unpaid legacy trial showed MOS-xxxx-2611 to staff (drawer, company page,
-- « Laissez vide pour utiliser … ») while the activation with an empty reference recorded MOS-xxxx-2612.
--
-- Here, the two reads restated from 1518 with only the VALUE of paymentRef changed (the owner page's expression: stored ref for
-- quarterly / yearly, next ref for a legacy row). Their key sets stay EXACTLY those of 1518 (review of #653: the admin API parses
-- them strictly, so a new key would make the API version before this one answer 500 after a rollback):
--   staff.subscription_get   staff.tenant_overview
-- And one NEW read, called only by the admin API of this version (an older API never calls it, so a rollback is safe):
--   staff.activation_ref_get(token, company)   what « Activer un virement » needs beside the overview: the stored and the next
--                                               reference, and the recorded discount (list price and reason)
-- No amount, no fee rule, no write path, no table changes. CREATE OR REPLACE keeps owner, rights and SECURITY DEFINER; they are
-- restated below anyway (as 1391 / 1492 wrote them). The file can be replayed by hand.

CREATE OR REPLACE FUNCTION staff.subscription_get(p_token_hash text, p_company uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
    c public.companies;
    s app.company_subscriptions;
    t public.plan_tiers;
    v_has boolean;
    today date := app._casablanca_day(now());
    v_setup bigint;
    v_vat bigint;
  BEGIN
    SELECT * INTO c FROM public.companies x WHERE x.id = p_company;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO s FROM app.company_subscriptions x WHERE x.company_id = p_company;
    v_has := FOUND;
    IF v_has THEN
      SELECT * INTO t FROM public.plan_tiers x WHERE x.code = s.plan_tier;
      v_setup := app._subscription_due_setup(p_company);
      v_vat := app._vat_centimes(s.amount_ht_centimes + v_setup, app._platform_vat_bp());
    END IF;
    RETURN jsonb_build_object(
      'companyId', c.id,
      'planState', c.plan_state::text,
      'access', app._plan_access(c.plan_state, c.trial_ends_on, today, c.grace_until),
      'paidUntil', c.paid_until,
      'graceUntil', c.grace_until,
      'billing', staff._billing(c.plan_state, c.paid_until, today),
      'phase', app._subscription_phase(c.plan_state, c.trial_ends_on, today, c.paid_until, c.grace_until, v_has),
      'buyerHasIce', EXISTS (SELECT 1 FROM public.company_legal_details d WHERE d.company_id = p_company AND nullif(btrim(d.ice), '') IS NOT NULL),
      'testCompany', EXISTS (SELECT 1 FROM app.test_companies tc WHERE tc.company_id = p_company),
      'setupDue', app._subscription_setup_due_centimes(p_company, 'atelier', 'quarterly') > 0,
      'priceGrid', (SELECT jsonb_agg(jsonb_build_object('planTier', g.code, 'quarterlyHtCentimes', app._subscription_price_centimes(g.code, 'quarterly'),
                                                         'yearlyHtCentimes', app._subscription_price_centimes(g.code, 'yearly'),
                                                         'setupHtCentimes', g.setup_fee_dh::bigint * 100) ORDER BY g.sort_order)
                      FROM public.plan_tiers g),
      'subscription', CASE WHEN v_has THEN jsonb_build_object(
          'planTier', s.plan_tier, 'planLabel', t.label_fr, 'period', s.period, 'status', s.status,
          'listHtCentimes', s.list_ht_centimes, 'discountReason', s.discount_reason,
          'amountHtCentimes', s.amount_ht_centimes, 'setupHtCentimes', v_setup, 'vatBp', app._platform_vat_bp(), 'vatCentimes', v_vat,
          'amountTtcCentimes', s.amount_ht_centimes + v_setup + v_vat,
          -- 1519: a legacy monthly row shows the reference its next plan choice (and so the activation) records, as the owner page
          'paymentRef', CASE WHEN s.period IN ('quarterly', 'yearly') THEN s.payment_ref ELSE app._subscription_next_ref(p_company) END,
          'chosenAt', s.chosen_at,
          -- review C: an old monthly row takes no payment; its next payment is one of these
          'monthlyClosed', s.period NOT IN ('quarterly', 'yearly'), 'nextOptions', app._subscription_next_options(p_company)) END,
      'payments', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
                 'id', p.id, 'receivedOn', p.received_on, 'reference', p.reference, 'planTier', p.plan_tier, 'planLabel', p.plan_label,
                 'period', p.period, 'periodStart', p.period_start, 'periodEnd', p.period_end,
                 'listHtCentimes', p.list_ht_centimes, 'discountReason', p.discount_reason, 'setupHtCentimes', p.setup_ht_centimes,
                 'htCentimes', p.ht_centimes, 'vatCentimes', p.vat_centimes, 'ttcCentimes', p.ttc_centimes,
                 'invoiceNumber', p.invoice_number, 'invoiceDate', p.invoice_date, 'recordedAt', p.recorded_at)
               ORDER BY p.received_on DESC, p.recorded_at DESC, p.id)
          FROM (SELECT * FROM app.subscription_payments y WHERE y.company_id = p_company
                 ORDER BY y.received_on DESC, y.recorded_at DESC, y.id LIMIT 100) p), '[]'::jsonb)
    );
  END
  $$;

ALTER FUNCTION staff.subscription_get(text, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.subscription_get(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.subscription_get(text, uuid) TO app_staff;

CREATE OR REPLACE FUNCTION staff.tenant_overview(p_token_hash text, p_company uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
    c public.companies;
    t public.plan_tiers;
    d public.company_legal_details;
    o record;
    s app.company_subscriptions;
    today date := app._casablanca_day(now());
    v_tstatus text;
    v_setup bigint;
  BEGIN
    SELECT * INTO c FROM public.companies x WHERE x.id = p_company;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO t FROM public.plan_tiers x WHERE x.code = c.plan_tier;
    SELECT * INTO d FROM public.company_legal_details x WHERE x.company_id = c.id;
    SELECT * INTO o FROM staff._tenant_owner(c.id);
    SELECT * INTO s FROM app.company_subscriptions x WHERE x.company_id = c.id;
    v_setup := coalesce(app._subscription_due_setup(c.id), 0);
    v_tstatus := staff._tenant_status(staff._company_status(c.plan_state, c.trial_ends_on, c.grace_until));
    RETURN jsonb_build_object(
      'id', c.id,
      'name', c.name,
      'status', v_tstatus,
      'planState', c.plan_state::text,
      'access', app._plan_access(c.plan_state, c.trial_ends_on, today, c.grace_until),
      'planTier', c.plan_tier,
      'planLabel', t.label_fr,
      'city', nullif(btrim(d.city), ''),
      'hasIce', nullif(btrim(d.ice), '') IS NOT NULL,
      'ownerName', o.owner_name,
      'ownerEmailMasked', staff._mask_email(o.owner_email),
      'createdAt', c.created_at,
      'lastActivityDay', (SELECT app._casablanca_day(max(x.created_at)) FROM auth.sessions x WHERE x.company_id = c.id),
      'testCompany', EXISTS (SELECT 1 FROM app.test_companies tc WHERE tc.company_id = c.id),
      'trialEndsOn', c.trial_ends_on,
      'paidUntil', c.paid_until,
      'graceUntil', c.grace_until,
      'billing', staff._billing(c.plan_state, c.paid_until, today),
      'seats', jsonb_build_object(
        'maxLogins', t.max_logins,
        'activeLogins', app._plan_active_logins(c.id),
        'activeUsers', (SELECT count(*)::integer FROM public.memberships m JOIN public.users u ON u.id = m.user_id
                         WHERE m.company_id = c.id AND m.active AND u.active),
        'totalUsers', (SELECT count(*)::integer FROM public.memberships m WHERE m.company_id = c.id),
        'byRole', coalesce((
          SELECT jsonb_agg(jsonb_build_object('role', z.name, 'owner', z.is_owner, 'active', z.n) ORDER BY z.is_owner DESC, z.name)
            FROM (SELECT r.name, r.is_owner, count(*)::integer AS n
                    FROM public.memberships m
                    JOIN public.users u ON u.id = m.user_id
                    JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
                   WHERE m.company_id = c.id AND m.active AND u.active
                   GROUP BY r.name, r.is_owner) z), '[]'::jsonb)),
      'modules', jsonb_build_object(
        'sectors', coalesce((SELECT jsonb_agg(x.sector ORDER BY x.sector) FROM public.company_sectors x WHERE x.company_id = c.id), '[]'::jsonb),
        'industries', coalesce((SELECT jsonb_agg(i.industry ORDER BY i.is_primary DESC, i.industry)
                                  FROM public.company_industries i WHERE i.company_id = c.id), '[]'::jsonb),
        'constructionPack', c.construction_pack,
        'extraAiDocs', app._plan_extra_ai_packs(c.id) * t.extra_pack_docs,
        'monthlyAiDocs', t.monthly_ai_docs,
        'usedAiDocs', app._plan_used_ai_docs(c.id),
        'aiSwitchesOn', (SELECT count(*)::integer FROM public.ai_doc_switches a WHERE a.company_id = c.id AND a.enabled),
        'aiSwitchesTotal', (SELECT count(*)::integer FROM public.ai_doc_switches a WHERE a.company_id = c.id)),
      'subscription', CASE WHEN s.company_id IS NULL THEN NULL ELSE jsonb_build_object(
        'planTier', s.plan_tier, 'period', s.period, 'status', s.status,
        -- 1519: as staff.subscription_get and the owner page (no new key here: see staff.activation_ref_get)
        'paymentRef', CASE WHEN s.period IN ('quarterly', 'yearly') THEN s.payment_ref ELSE app._subscription_next_ref(c.id) END,
        'amountHtCentimes', s.amount_ht_centimes,
        'setupHtCentimes', v_setup,
        'amountTtcCentimes', s.amount_ht_centimes + v_setup + app._vat_centimes(s.amount_ht_centimes + v_setup, app._platform_vat_bp()),
        'monthlyClosed', s.period NOT IN ('quarterly', 'yearly'), 'nextOptions', app._subscription_next_options(c.id)) END,
      'setupDue', app._subscription_setup_due_centimes(c.id, 'atelier', 'quarterly') > 0,
      'priceGrid', coalesce((
        SELECT jsonb_agg(jsonb_build_object('planTier', g.code, 'label', g.label_fr,
                                            'quarterlyHtCentimes', app._subscription_price_centimes(g.code, 'quarterly'),
                                            'yearlyHtCentimes', app._subscription_price_centimes(g.code, 'yearly'),
                                            'setupHtCentimes', g.setup_fee_dh::bigint * 100) ORDER BY g.sort_order)
          FROM public.plan_tiers g), '[]'::jsonb),
      'vatBp', app._platform_vat_bp(),
      'graceDays', app._subscription_grace_days(),
      'payments', coalesce((
        SELECT jsonb_agg(jsonb_build_object('id', p.id, 'receivedOn', p.received_on, 'reference', p.reference, 'planTier', p.plan_tier,
                                            'period', p.period, 'periodStart', p.period_start, 'periodEnd', p.period_end,
                                            'ttcCentimes', p.ttc_centimes, 'invoiceNumber', p.invoice_number)
                         ORDER BY p.received_on DESC, p.recorded_at DESC)
          FROM (SELECT * FROM app.subscription_payments y WHERE y.company_id = c.id ORDER BY y.received_on DESC, y.recorded_at DESC LIMIT 20) p),
        '[]'::jsonb),
      'planEvents', coalesce((
        SELECT jsonb_agg(jsonb_build_object('at', e.at, 'fromState', e.from_state::text, 'toState', e.to_state::text, 'note', e.note)
                         ORDER BY e.at DESC, e.id)
          FROM (SELECT * FROM public.company_plan_events y WHERE y.company_id = c.id ORDER BY y.at DESC, y.id LIMIT 10) e), '[]'::jsonb)
    );
  END
  $$;

ALTER FUNCTION staff.tenant_overview(text, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.tenant_overview(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.tenant_overview(text, uuid) TO app_staff;

-- The activation form's own read (new in 1519). paymentRef: what an activation keeping the plan and the period records (NULL: no
-- plan choice yet); nextPaymentRef: what an activation changing the plan or the period records (it records a new plan choice
-- first, which gets app._subscription_next_ref); listHtCentimes / discountReason: the recorded discount (amount < list price).
CREATE OR REPLACE FUNCTION staff.activation_ref_get(p_token_hash text, p_company uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
    s app.company_subscriptions;
    v_has boolean;
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.companies x WHERE x.id = p_company) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO s FROM app.company_subscriptions x WHERE x.company_id = p_company;
    v_has := FOUND;
    RETURN jsonb_build_object(
      'companyId', p_company,
      'planTier', CASE WHEN v_has THEN s.plan_tier END,
      'period', CASE WHEN v_has THEN s.period END,
      'paymentRef', CASE WHEN NOT v_has THEN NULL
                         WHEN s.period IN ('quarterly', 'yearly') THEN s.payment_ref
                         ELSE app._subscription_next_ref(p_company) END,
      'nextPaymentRef', app._subscription_next_ref(p_company),
      'amountHtCentimes', CASE WHEN v_has THEN s.amount_ht_centimes END,
      'listHtCentimes', CASE WHEN v_has THEN s.list_ht_centimes END,
      'discountReason', CASE WHEN v_has THEN s.discount_reason END);
  END
  $$;

ALTER FUNCTION staff.activation_ref_get(text, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.activation_ref_get(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.activation_ref_get(text, uuid) TO app_staff;
