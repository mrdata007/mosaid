-- 1492: staff admin panel, tenants and billing operations (new functions only; no table, column or older function is changed).
--   staff.tenants_list        directory with search / filters / sort / paging (lecture)
--   staff.tenants_filters     the cities seen in the directory (lecture)
--   staff.tenants_search      command palette: top 8 companies for a few typed letters (lecture)
--   staff.renewals_list       accounts that end within N days or are overdue, oldest first (lecture)
--   staff.tenant_overview     one company: profile, seats, modules, billing timeline, price grid (lecture)
--   staff.executive_kpis      MRR, paying companies, trials, expiring, weekly activity, with the previous period (lecture)
--   staff.activate_virement_once  one-click manual transfer activation: plan choice + payment + renewal date, one transaction (admin)
-- Every function starts with staff._require (session + role). Only metadata: an e-mail is returned masked, an ICE as a yes / no.

-- ---------------------------------------------------------------------------------------------
-- Helpers (not granted to app_staff: called by the functions below only)
-- ---------------------------------------------------------------------------------------------

-- a***@example.ma
CREATE FUNCTION staff._mask_email(p_email text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog
  AS $$
    SELECT CASE WHEN p_email IS NULL OR position('@' IN p_email) < 2 THEN NULL
                ELSE left(p_email, 1) || '***' || substr(p_email, position('@' IN p_email)) END
  $$;
ALTER FUNCTION staff._mask_email(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff._mask_email(text) FROM PUBLIC;

-- Tenant status shown to staff: trial, active, expired (read-only or blocked), suspended (locked).
CREATE FUNCTION staff._tenant_status(p_company_status text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog
  AS $$
    SELECT CASE p_company_status WHEN 'trial' THEN 'trial' WHEN 'active' THEN 'active' WHEN 'locked' THEN 'suspended' ELSE 'expired' END
  $$;
ALTER FUNCTION staff._tenant_status(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff._tenant_status(text) FROM PUBLIC;

-- The owner of a company (name and e-mail as stored on his login). One row, or none.
CREATE FUNCTION staff._tenant_owner(p_company uuid)
  RETURNS TABLE (owner_name text, owner_email text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
    SELECT u.display_name, cr.email
      FROM public.memberships m
      JOIN public.users u ON u.id = m.user_id
      JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
      LEFT JOIN auth.credentials cr ON cr.user_id = u.id
     WHERE m.company_id = p_company AND m.active AND u.active AND NOT u.is_shop_account AND r.is_owner
     ORDER BY m.created_at, u.id
     LIMIT 1
  $$;
ALTER FUNCTION staff._tenant_owner(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff._tenant_owner(uuid) FROM PUBLIC;

-- Which field of a company a typed text matches: 'name' or 'city' (part of the text, case-insensitive, strpos, never LIKE),
-- 'ice' (the FULL ICE, spaces ignored) or 'email' (the FULL owner e-mail, case-insensitive), else NULL. An ICE or an e-mail
-- is never found by a fragment: staff cannot probe for identity data letter by letter.
CREATE FUNCTION staff._tenant_match(p_company uuid, p_name text, p_q text) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    q text := lower(btrim(coalesce(p_q, '')));
    qn text := regexp_replace(q, '\s', '', 'g');
    d public.company_legal_details;
    o record;
  BEGIN
    IF q = '' THEN
      RETURN 'name';
    END IF;
    IF strpos(lower(p_name), q) > 0 THEN
      RETURN 'name';
    END IF;
    SELECT * INTO d FROM public.company_legal_details x WHERE x.company_id = p_company;
    IF FOUND AND qn <> '' AND regexp_replace(lower(coalesce(d.ice, '')), '\s', '', 'g') = qn THEN
      RETURN 'ice';
    END IF;
    SELECT * INTO o FROM staff._tenant_owner(p_company);
    IF FOUND AND o.owner_email IS NOT NULL AND lower(btrim(o.owner_email)) = q THEN
      RETURN 'email';
    END IF;
    IF d.city IS NOT NULL AND strpos(lower(d.city), q) > 0 THEN
      RETURN 'city';
    END IF;
    RETURN NULL;
  END
  $$;
ALTER FUNCTION staff._tenant_match(uuid, text, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff._tenant_match(uuid, text, text) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- Directory
-- p_status: trial | active | expired | suspended | dormant (no login for 30 days, suspended companies excluded)
-- p_plan: a plan tier code; p_sector: a company_sectors value; p_city: exact city (case-insensitive)
-- p_sort: name | plan | status | paid_until | users | activity | created ; p_dir: asc | desc
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION staff.tenants_list(p_token_hash text, p_search text, p_plan text, p_status text, p_sector text, p_city text,
                                   p_sort text, p_dir text, p_page integer)
  RETURNS TABLE (id uuid, name text, plan_state text, plan_tier text, status text, access text, trial_ends_on date, paid_until date,
                 grace_until date, billing text, sectors text[], city text, has_ice boolean, owner_name text, owner_email_masked text,
                 active_users integer, max_logins integer, active_logins integer, last_activity_day date, created_at timestamptz,
                 test_company boolean, dormant boolean, total bigint)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
    pg integer := coalesce(p_page, 1);
    q text := nullif(btrim(coalesce(p_search, '')), '');
    srt text := coalesce(nullif(p_sort, ''), 'created');
    dir text := coalesce(nullif(p_dir, ''), 'desc');
    cty text := nullif(lower(btrim(coalesce(p_city, ''))), '');
    today date := app._casablanca_day(now());
  BEGIN
    IF pg < 1 OR pg > 10000 OR length(coalesce(q, '')) > 100 OR length(coalesce(p_city, '')) > 100
       OR srt NOT IN ('name', 'plan', 'status', 'paid_until', 'users', 'activity', 'created') OR dir NOT IN ('asc', 'desc')
       OR (p_status IS NOT NULL AND p_status NOT IN ('trial', 'active', 'expired', 'suspended', 'dormant'))
       OR (p_plan IS NOT NULL AND p_plan NOT IN ('atelier', 'pro', 'marches'))
       OR (p_sector IS NOT NULL AND p_sector NOT IN ('btp', 'amenagement', 'negoce', 'fabrication')) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN QUERY
      WITH base AS (
        SELECT c.id, c.name, c.plan_state, c.plan_tier, t.max_logins, c.trial_ends_on, c.created_at, c.paid_until, c.grace_until,
               staff._tenant_status(staff._company_status(c.plan_state, c.trial_ends_on, c.grace_until)) AS tstatus,
               app._plan_access(c.plan_state, c.trial_ends_on, today, c.grace_until) AS access,
               staff._billing(c.plan_state, c.paid_until, today) AS billing,
               coalesce((SELECT array_agg(s.sector ORDER BY s.sector) FROM public.company_sectors s WHERE s.company_id = c.id), ARRAY[]::text[]) AS sectors,
               nullif(btrim(d.city), '') AS city,
               (nullif(btrim(d.ice), '') IS NOT NULL) AS has_ice,
               (SELECT count(*)::integer FROM public.memberships m JOIN public.users u ON u.id = m.user_id
                 WHERE m.company_id = c.id AND m.active AND u.active) AS active_users,
               (SELECT app._casablanca_day(max(x.created_at)) FROM auth.sessions x WHERE x.company_id = c.id) AS last_activity_day,
               EXISTS (SELECT 1 FROM app.test_companies tc WHERE tc.company_id = c.id) AS test_company
          FROM public.companies c
          JOIN public.plan_tiers t ON t.code = c.plan_tier
          LEFT JOIN public.company_legal_details d ON d.company_id = c.id
         WHERE (p_plan IS NULL OR c.plan_tier = p_plan)
           AND (p_sector IS NULL OR EXISTS (SELECT 1 FROM public.company_sectors s WHERE s.company_id = c.id AND s.sector = p_sector))
           AND (cty IS NULL OR lower(btrim(coalesce(d.city, ''))) = cty)
           AND (q IS NULL OR staff._tenant_match(c.id, c.name, q) IS NOT NULL)
      ), shown AS (
        SELECT b.*, (b.tstatus <> 'suspended' AND coalesce(b.last_activity_day, app._casablanca_day(b.created_at)) < today - 30) AS dormant
          FROM base b
         WHERE p_status IS NULL OR (p_status = 'dormant' AND b.tstatus <> 'suspended'
                                    AND coalesce(b.last_activity_day, app._casablanca_day(b.created_at)) < today - 30)
            OR (p_status <> 'dormant' AND b.tstatus = p_status)
      )
      SELECT s.id, s.name, s.plan_state::text, s.plan_tier, s.tstatus, s.access, s.trial_ends_on, s.paid_until, s.grace_until, s.billing,
             s.sectors, s.city, s.has_ice,
             (SELECT o.owner_name FROM staff._tenant_owner(s.id) o), staff._mask_email((SELECT o.owner_email FROM staff._tenant_owner(s.id) o)),
             s.active_users, s.max_logins, app._plan_active_logins(s.id), s.last_activity_day, s.created_at, s.test_company, s.dormant,
             count(*) OVER ()
        FROM shown s
       ORDER BY
         CASE WHEN srt = 'name' AND dir = 'asc' THEN lower(s.name) END ASC,
         CASE WHEN srt = 'name' AND dir = 'desc' THEN lower(s.name) END DESC,
         CASE WHEN srt = 'plan' AND dir = 'asc' THEN s.plan_tier END ASC,
         CASE WHEN srt = 'plan' AND dir = 'desc' THEN s.plan_tier END DESC,
         CASE WHEN srt = 'status' AND dir = 'asc' THEN s.tstatus END ASC,
         CASE WHEN srt = 'status' AND dir = 'desc' THEN s.tstatus END DESC,
         CASE WHEN srt = 'paid_until' AND dir = 'asc' THEN s.paid_until END ASC NULLS LAST,
         CASE WHEN srt = 'paid_until' AND dir = 'desc' THEN s.paid_until END DESC NULLS LAST,
         CASE WHEN srt = 'users' AND dir = 'asc' THEN s.active_users END ASC,
         CASE WHEN srt = 'users' AND dir = 'desc' THEN s.active_users END DESC,
         CASE WHEN srt = 'activity' AND dir = 'asc' THEN s.last_activity_day END ASC NULLS LAST,
         CASE WHEN srt = 'activity' AND dir = 'desc' THEN s.last_activity_day END DESC NULLS LAST,
         CASE WHEN srt = 'created' AND dir = 'asc' THEN s.created_at END ASC,
         s.created_at DESC, s.id
       LIMIT 50 OFFSET (pg - 1) * 50;
  END
  $$;
ALTER FUNCTION staff.tenants_list(text, text, text, text, text, text, text, text, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.tenants_list(text, text, text, text, text, text, text, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.tenants_list(text, text, text, text, text, text, text, text, integer) TO app_staff;

CREATE FUNCTION staff.tenants_filters(p_token_hash text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
  BEGIN
    RETURN jsonb_build_object('cities', coalesce((
      SELECT jsonb_agg(x.city ORDER BY lower(x.city))
        FROM (SELECT min(btrim(d.city)) AS city
                FROM public.company_legal_details d
               WHERE nullif(btrim(d.city), '') IS NOT NULL
               GROUP BY lower(btrim(d.city))
               ORDER BY lower(btrim(d.city)) LIMIT 200) x), '[]'::jsonb));
  END
  $$;
ALTER FUNCTION staff.tenants_filters(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.tenants_filters(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.tenants_filters(text) TO app_staff;

-- Command palette: at most 8 companies, names that start with the text first.
CREATE FUNCTION staff.tenants_search(p_token_hash text, p_search text)
  RETURNS TABLE (id uuid, name text, city text, status text, matched text, owner_email_masked text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
    q text := nullif(btrim(coalesce(p_search, '')), '');
  BEGIN
    IF q IS NULL OR length(q) > 100 THEN
      IF q IS NULL THEN
        RETURN;
      END IF;
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN QUERY
      SELECT c.id, c.name, nullif(btrim(d.city), ''),
             staff._tenant_status(staff._company_status(c.plan_state, c.trial_ends_on, c.grace_until)),
             m.field, staff._mask_email((SELECT o.owner_email FROM staff._tenant_owner(c.id) o))
        FROM public.companies c
        LEFT JOIN public.company_legal_details d ON d.company_id = c.id
        CROSS JOIN LATERAL (SELECT staff._tenant_match(c.id, c.name, q) AS field) m
       WHERE m.field IS NOT NULL
       ORDER BY (lower(c.name) LIKE replace(replace(replace(lower(q), '\', '\\'), '%', '\%'), '_', '\_') || '%') DESC,
                (m.field = 'name') DESC, lower(c.name), c.id
       LIMIT 8;
  END
  $$;
ALTER FUNCTION staff.tenants_search(text, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.tenants_search(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.tenants_search(text, text) TO app_staff;

-- ---------------------------------------------------------------------------------------------
-- Renewals: an active company whose paid_until is within p_days (or past), a trial that ends within p_days (or ended
-- in the last 90 days). Suspended companies and test copies are left out. Most overdue first.
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION staff.renewals_list(p_token_hash text, p_days integer)
  RETURNS TABLE (id uuid, name text, kind text, due_on date, days_left integer, grace_until date, status text, plan_tier text, city text,
                 owner_name text, owner_email_masked text, period text, amount_ttc_centimes bigint, last_payment_on date, total bigint)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
    n integer := coalesce(p_days, 14);
    today date := app._casablanca_day(now());
  BEGIN
    IF n < 1 OR n > 90 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN QUERY
      WITH due AS (
        SELECT c.id, c.name,
               CASE WHEN c.plan_state = 'active' THEN 'paid' ELSE 'trial' END AS kind,
               CASE WHEN c.plan_state = 'active' THEN c.paid_until ELSE c.trial_ends_on END AS due_on,
               c.grace_until, c.plan_tier, c.plan_state, c.trial_ends_on
          FROM public.companies c
         WHERE NOT EXISTS (SELECT 1 FROM app.test_companies tc WHERE tc.company_id = c.id)
           AND ((c.plan_state = 'active' AND c.paid_until IS NOT NULL AND c.paid_until <= today + n)
             OR (c.plan_state = 'trial' AND c.trial_ends_on IS NOT NULL AND c.trial_ends_on <= today + n AND c.trial_ends_on >= today - 90))
      )
      SELECT x.id, x.name, x.kind, x.due_on, (x.due_on - today)::integer, x.grace_until,
             staff._tenant_status(staff._company_status(x.plan_state, x.trial_ends_on, x.grace_until)),
             x.plan_tier, nullif(btrim(d.city), ''), (SELECT o.owner_name FROM staff._tenant_owner(x.id) o),
             staff._mask_email((SELECT o.owner_email FROM staff._tenant_owner(x.id) o)),
             s.period, CASE WHEN s.company_id IS NULL THEN NULL
                            ELSE s.amount_ht_centimes + app._vat_centimes(s.amount_ht_centimes, app._platform_vat_bp()) END,
             (SELECT max(p.received_on) FROM app.subscription_payments p WHERE p.company_id = x.id),
             count(*) OVER ()
        FROM due x
        LEFT JOIN public.company_legal_details d ON d.company_id = x.id
        LEFT JOIN app.company_subscriptions s ON s.company_id = x.id
       WHERE x.plan_state <> 'locked'
       ORDER BY x.due_on, lower(x.name), x.id
       LIMIT 200;
  END
  $$;
ALTER FUNCTION staff.renewals_list(text, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.renewals_list(text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.renewals_list(text, integer) TO app_staff;

-- ---------------------------------------------------------------------------------------------
-- One company, for the slide-over: profile, seats, modules, billing. Counts only for people (no employee name).
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION staff.tenant_overview(p_token_hash text, p_company uuid) RETURNS jsonb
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
  BEGIN
    SELECT * INTO c FROM public.companies x WHERE x.id = p_company;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO t FROM public.plan_tiers x WHERE x.code = c.plan_tier;
    SELECT * INTO d FROM public.company_legal_details x WHERE x.company_id = c.id;
    SELECT * INTO o FROM staff._tenant_owner(c.id);
    SELECT * INTO s FROM app.company_subscriptions x WHERE x.company_id = c.id;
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
        'planTier', s.plan_tier, 'period', s.period, 'status', s.status, 'paymentRef', s.payment_ref,
        'amountHtCentimes', s.amount_ht_centimes,
        'amountTtcCentimes', s.amount_ht_centimes + app._vat_centimes(s.amount_ht_centimes, app._platform_vat_bp())) END,
      'priceGrid', coalesce((
        SELECT jsonb_agg(jsonb_build_object('planTier', g.code, 'label', g.label_fr,
                                            'quarterlyHtCentimes', app._subscription_price_centimes(g.code, 'quarterly'),
                                            'yearlyHtCentimes', app._subscription_price_centimes(g.code, 'yearly')) ORDER BY g.sort_order)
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

-- ---------------------------------------------------------------------------------------------
-- Executive KPIs. "Previous" = the same figure computed for a date one month back (MRR, paying) or seven days back (the rest).
--   MRR / paying  see staff._mrr_at (the grace counts as paying; never before the period starts)
--   trials   trial companies whose trial has not ended (a trial that was extended since is counted with its present end date)
--   expiring paid companies ending in 14 days (inclusive) + trials ending in 14 days
--   weekly   share of non-suspended companies that had a login in the 7 days up to the date
-- Suspended companies and test copies are never counted.
-- ---------------------------------------------------------------------------------------------
-- A company is PAYING on a day when it has a payment whose period has started (period_start <= day, received on or before the day)
-- and it is still inside its paid time plus the grace: TODAY that is plan_state = 'active' AND paid_until + grace days >= today (the
-- company row, so a corrected paid-until counts); a PAST day uses the payment: period_end + grace days >= day. The grace counts as
-- paying. A payment is never counted before its period starts (a payment made during a trial counts from the end of the trial).
-- MRR = those companies' latest started payment, HT per month (quarterly / 3, yearly / 12). Test copies and suspended companies are left out.
CREATE FUNCTION staff._mrr_at(p_day date) RETURNS TABLE (mrr bigint, payers integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
    SELECT coalesce(sum(round(x.ht::numeric / x.months)), 0)::bigint, count(*)::integer
      FROM (SELECT DISTINCT ON (p.company_id) p.company_id, p.ht_centimes AS ht,
                   CASE p.period WHEN 'monthly' THEN 1 WHEN 'quarterly' THEN 3 ELSE 12 END AS months
              FROM app.subscription_payments p
              JOIN public.companies c ON c.id = p.company_id
             WHERE p.period_start <= p_day AND p.received_on <= p_day
               AND c.plan_state <> 'locked'
               AND CASE WHEN p_day >= app._casablanca_day(now())
                        THEN c.plan_state = 'active' AND c.paid_until IS NOT NULL AND c.paid_until + app._subscription_grace_days() >= p_day
                        ELSE p.period_end + app._subscription_grace_days() >= p_day END
               AND NOT EXISTS (SELECT 1 FROM app.test_companies tc WHERE tc.company_id = p.company_id)
             ORDER BY p.company_id, p.period_start DESC, p.received_on DESC, p.recorded_at DESC) x
  $$;
ALTER FUNCTION staff._mrr_at(date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff._mrr_at(date) FROM PUBLIC;

CREATE FUNCTION staff._trials_at(p_day date) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
    SELECT count(*)::integer FROM public.companies c
     WHERE c.plan_state <> 'locked' AND c.trial_ends_on IS NOT NULL AND c.trial_ends_on >= p_day
       AND app._casablanca_day(c.created_at) <= p_day
       AND NOT EXISTS (SELECT 1 FROM app.subscription_payments p WHERE p.company_id = c.id AND p.received_on <= p_day)
       AND NOT EXISTS (SELECT 1 FROM app.test_companies tc WHERE tc.company_id = c.id)
  $$;
ALTER FUNCTION staff._trials_at(date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff._trials_at(date) FROM PUBLIC;

CREATE FUNCTION staff._expiring_at(p_day date, p_current boolean) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
    SELECT (
      -- paid: today's figure from the company row; an earlier day from the payments known then
      SELECT count(*)::integer FROM public.companies c
       WHERE c.plan_state <> 'locked'
         AND NOT EXISTS (SELECT 1 FROM app.test_companies tc WHERE tc.company_id = c.id)
         AND CASE WHEN p_current
                  THEN c.plan_state = 'active' AND c.paid_until BETWEEN p_day AND p_day + 14
                  ELSE (SELECT max(p.period_end) FROM app.subscription_payments p WHERE p.company_id = c.id AND p.received_on <= p_day)
                       BETWEEN p_day AND p_day + 14 END
    ) + (
      SELECT count(*)::integer FROM public.companies c
       WHERE c.plan_state <> 'locked' AND c.trial_ends_on BETWEEN p_day AND p_day + 14
         AND app._casablanca_day(c.created_at) <= p_day
         AND NOT EXISTS (SELECT 1 FROM app.subscription_payments p WHERE p.company_id = c.id AND p.received_on <= p_day)
         AND NOT EXISTS (SELECT 1 FROM app.test_companies tc WHERE tc.company_id = c.id)
    )
  $$;
ALTER FUNCTION staff._expiring_at(date, boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff._expiring_at(date, boolean) FROM PUBLIC;

-- Share (in tenths of a percent, 0..1000) of companies with a login in [p_day - 6, p_day].
CREATE FUNCTION staff._weekly_active_at(p_day date) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
    SELECT CASE WHEN count(*) = 0 THEN 0
                ELSE round(1000.0 * count(*) FILTER (WHERE EXISTS (
                       SELECT 1 FROM auth.sessions x
                        WHERE x.company_id = c.id AND app._casablanca_day(x.created_at) BETWEEN p_day - 6 AND p_day)) / count(*))::integer END
      FROM public.companies c
     WHERE c.plan_state <> 'locked' AND app._casablanca_day(c.created_at) <= p_day
       AND NOT EXISTS (SELECT 1 FROM app.test_companies tc WHERE tc.company_id = c.id)
  $$;
ALTER FUNCTION staff._weekly_active_at(date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff._weekly_active_at(date) FROM PUBLIC;

CREATE FUNCTION staff.executive_kpis(p_token_hash text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
    today date := app._casablanca_day(now());
    m_now record;
    m_prev record;
  BEGIN
    SELECT * INTO m_now FROM staff._mrr_at(today);
    SELECT * INTO m_prev FROM staff._mrr_at((today - interval '1 month')::date);
    RETURN jsonb_build_object(
      'asOf', today,
      'mrrCentimes', m_now.mrr, 'mrrPrevCentimes', m_prev.mrr,
      'payingCompanies', m_now.payers, 'payingCompaniesPrev', m_prev.payers,
      'activeTrials', staff._trials_at(today), 'activeTrialsPrev', staff._trials_at(today - 7),
      'expiring14', staff._expiring_at(today, true), 'expiring14Prev', staff._expiring_at(today - 7, false),
      'weeklyActiveTenths', staff._weekly_active_at(today), 'weeklyActivePrevTenths', staff._weekly_active_at(today - 7)
    );
  END
  $$;
ALTER FUNCTION staff.executive_kpis(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.executive_kpis(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.executive_kpis(text) TO app_staff;

-- ---------------------------------------------------------------------------------------------
-- One-click manual transfer activation (admin: it records money). In ONE transaction it reuses the existing functions:
--   1. staff.record_plan_choice_once  when the company has no plan yet or another tier / period (the grid price)
--   2. staff.record_payment_once      the payment, its RISMA invoice, the plan state and tier, paid_until and the grace
-- No date is typed: the period starts and ends where record_payment_once decides (right after the old period, the end of a trial,
-- else the day received), so this form can never give free days. A correction of paid-until is the separate, reasoned action
-- staff.set_paid_until_once. The company row is locked first (the same lock order as the reused functions) and the recorded payment
-- must carry the tier and period asked for. Replay of the same event: the first answer. Each step has its own event id derived
-- from p_event, so a retry never double-records.
CREATE FUNCTION staff.activate_virement_once(p_token_hash text, p_event uuid, p_company uuid, p_tier text, p_period text, p_received_on date,
                                             p_amount_ttc_centimes bigint, p_reference text, p_seller jsonb, p_note text)
  RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'admin');
    h text := staff._sha256(jsonb_build_object('company', p_company, 'tier', p_tier, 'period', p_period, 'on', p_received_on,
                                               'amount', p_amount_ttc_centimes, 'ref', p_reference,
                                               'seller', p_seller, 'note', p_note)::text);
    r jsonb;
    pay jsonb;
    c public.companies;
    s app.company_subscriptions;
    v_note text := nullif(btrim(coalesce(p_note, '')), '');
    v_reason text;
    v_ttc bigint;
    v_choice uuid := md5(p_event::text || ':choice')::uuid;
    v_pay uuid := md5(p_event::text || ':pay')::uuid;
  BEGIN
    r := staff._event_begin(p_event, 'activate_virement', h, v);
    IF r IS NOT NULL THEN
      RETURN r;
    END IF;
    IF p_company IS NULL OR p_tier IS NULL OR p_period IS NULL OR p_period NOT IN ('quarterly', 'yearly') OR p_received_on IS NULL
       OR length(coalesce(v_note, '')) > 300 OR v_note ~ '[[:cntrl:]]' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO c FROM public.companies x WHERE x.id = p_company FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_reason := 'Activation par virement' || coalesce(' : ' || v_note, '');
    SELECT * INTO s FROM app.company_subscriptions x WHERE x.company_id = p_company FOR UPDATE;
    IF NOT FOUND OR s.plan_tier <> p_tier OR s.period <> p_period THEN
      PERFORM staff.record_plan_choice_once(p_token_hash, v_choice, p_company, p_tier, p_period, NULL, NULL, v_reason);
      SELECT * INTO s FROM app.company_subscriptions x WHERE x.company_id = p_company;
    END IF;
    v_ttc := s.amount_ht_centimes + app._vat_centimes(s.amount_ht_centimes, app._platform_vat_bp());
    pay := staff.record_payment_once(p_token_hash, v_pay, p_company, p_received_on, coalesce(p_amount_ttc_centimes, v_ttc), p_reference, p_seller, v_reason);
    IF pay->>'planTier' IS DISTINCT FROM p_tier OR pay->>'period' IS DISTINCT FROM p_period THEN
      RAISE EXCEPTION 'invalid_input'; -- the payment must be for the plan asked for: all rolled back
    END IF;
    r := pay;
    -- one summary line for the whole activation (each reused step journals itself too)
    PERFORM staff._audit('staff', v, 'company.activate_virement', p_company, pay->>'invoiceNumber', v_reason, NULL,
                         jsonb_build_object('planTier', p_tier, 'period', p_period, 'paidUntil', pay->>'paidUntil', 'invoiceNumber', pay->>'invoiceNumber',
                                            'reference', pay->>'reference', 'ttcCentimes', (pay->>'ttcCentimes')::bigint), p_event);
    RETURN staff._event_done(p_event, 'activate_virement', h, v, r);
  END
  $$;
ALTER FUNCTION staff.activate_virement_once(text, uuid, uuid, text, text, date, bigint, text, jsonb, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.activate_virement_once(text, uuid, uuid, text, text, date, bigint, text, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.activate_virement_once(text, uuid, uuid, text, text, date, bigint, text, jsonb, text) TO app_staff;
