-- 1578: the « lecture seule dans 7 jours » trial e-mail (billing kind 'trial_7d') only for a trial of 14 days or more
-- (Ali 2026-12-18: the trial is 7 days since 1560/1574; staff may still give a pilot 30 days).
--
-- Before (1455, 1457, 1518): trial_7d was due when trial_ends_on - today IN (6, 7) and trial_ends_on - (Casablanca day of
-- companies.created_at) > 7. Two holes with 7-day trials:
--   * a trial set by staff (app.admin_set_plan, `npm run set-plan`, the admin console; default 7 days since PR #820) on a
--     company created earlier: trial_ends_on - created day is large, so the « 7 jours » e-mail went out THE DAY staff set
--     the trial (and the next day by catch-up), right next to the plan change;
--   * a trial of 8 to 13 days got a « 7 jours » e-mail on its day 1 to 6, when it had barely started.
-- After: the trial's length is trial_ends_on minus the day THE CURRENT TRIAL STARTED, and trial_7d needs >= 14 days.
--   The start day = the Casablanca day of the company's latest public.company_plan_events row to 'trial' (written by
--   app.admin_set_plan, the only function that sets a trial end on an existing company) when that row set the current
--   trial_ends_on; otherwise (no such row: a company born on its trial, or an end date changed outside admin_set_plan) the
--   Casablanca day of companies.created_at, as before.
--   So: a 7-day sign-up trial never gets it (it already did not), a 7..13-day trial set by staff never gets it, a 30-day
--   pilot set by staff still gets it on its day 23 (and 24 by catch-up).
-- Unchanged: every other kind (trial_1d on the last full day, trial_readonly, trial_lock_7d, renewals, overdue, grace) and
-- the result shape. Restated from 1518_setup_fee_first_invoice.sql:813-880 (its latest definition); the ONLY change is the
-- trial_7d condition, marked "1578". CREATE OR REPLACE (same arguments, same result): app.billing_mail_due and
-- app.billing_mail_claim call it by name and are not touched; owner and rights restated as in 1518.
-- No row is written, rewritten or deleted: billing_mail_log rows already there stay as they are (an e-mail already sent is
-- not sent again, one already claimed is not re-offered). Safe to run twice. Not pinned by
-- api/test/ai-ledger-payroll-scan.test.ts.
-- Rollback: a new migration restating 1518's function (its lines 814-880, with CREATE OR REPLACE).

CREATE OR REPLACE FUNCTION app._billing_mail_candidates(p_day date, p_company uuid) RETURNS TABLE (
    company_id uuid, kind text, anchor date, company_name text, owner_name text, owner_email text, lang text,
    plan_label text, trial_ends_on date, paid_until date, grace_until date,
    ht_centimes bigint, vat_centimes bigint, ttc_centimes bigint, payment_ref text,
    rib text, holder text, bank text,
    period text, monthly_closed boolean, yearly_ht_centimes bigint, yearly_vat_centimes bigint, yearly_ttc_centimes bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    WITH base AS (
      SELECT c.id, c.name, c.plan_state, c.trial_ends_on AS tend, c.paid_until, c.grace_until, c.created_at,
             app._plan_access(c.plan_state, c.trial_ends_on, p_day, c.grace_until) AS access
        FROM public.companies c
       WHERE (p_company IS NULL OR c.id = p_company)
         AND NOT EXISTS (SELECT 1 FROM app.test_companies tc WHERE tc.company_id = c.id)
    ), ev AS (
      SELECT b.id AS cid, k.kind, k.anchor
        FROM base b
        CROSS JOIN LATERAL (VALUES
          -- 1578: only for a trial of 14 days or more, counted from the day the current trial started (header)
          ('trial_7d', b.tend, b.plan_state = 'trial' AND b.access = 'full' AND b.tend - p_day IN (6, 7)
                               AND b.tend - coalesce((SELECT CASE WHEN e.trial_ends_on = b.tend THEN app._casablanca_day(e.at) END
                                                        FROM public.company_plan_events e
                                                       WHERE e.company_id = b.id AND e.to_state = 'trial'
                                                       ORDER BY e.at DESC, e.id DESC LIMIT 1),
                                                     app._casablanca_day(b.created_at)) >= 14),
          ('trial_1d', b.tend, b.plan_state = 'trial' AND b.access = 'full' AND b.tend - p_day = 1),
          ('trial_readonly', b.tend, b.plan_state = 'trial' AND b.access = 'read_only' AND p_day - b.tend IN (0, 1)),
          ('trial_lock_7d', b.tend, b.plan_state = 'trial' AND b.access = 'read_only' AND p_day - b.tend IN (23, 24)),
          ('renewal_10', b.paid_until, b.plan_state = 'active' AND b.access = 'full' AND b.paid_until - p_day IN (9, 10)),
          ('renewal_3', b.paid_until, b.plan_state = 'active' AND b.access = 'full' AND b.paid_until - p_day IN (2, 3)),
          ('overdue_3', b.paid_until, b.plan_state = 'active' AND b.access = 'full' AND p_day - b.paid_until IN (3, 4)),
          ('grace_end', b.grace_until, b.plan_state = 'active' AND b.access = 'full' AND b.paid_until IS NOT NULL
                                       AND p_day - b.paid_until > 4 AND b.grace_until - p_day IN (0, 1))
        ) AS k (kind, anchor, due)
       WHERE k.due AND k.anchor IS NOT NULL
    ), owner AS (
      SELECT DISTINCT ON (m.company_id) m.company_id AS cid, u.display_name AS name, cr.email, coalesce(u.preferred_language, 'fr') AS lang
        FROM public.memberships m
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
        JOIN public.users u ON u.id = m.user_id
        JOIN auth.credentials cr ON cr.user_id = m.user_id
       WHERE m.active AND r.active AND r.is_owner AND u.active AND NOT u.is_shop_account
         AND cr.email IS NOT NULL AND cr.email_verified_at IS NOT NULL
       ORDER BY m.company_id, m.user_id
    )
    SELECT b.id, ev.kind, ev.anchor, b.name, o.name, o.email, o.lang,
           t.label_fr, b.tend, b.paid_until, b.grace_until,
           dh.ht, dh.vat, dh.ttc,
           CASE WHEN nx.opts IS NULL THEN s.payment_ref ELSE app._subscription_next_ref(s.company_id) END,
           pa.rib, pa.account_holder, pa.bank_name,
           CASE WHEN nx.opts IS NULL THEN s.period ELSE nx.opts->0->>'period' END,
           nx.opts IS NOT NULL,
           (nx.opts->1->>'amountHtCentimes')::bigint + (nx.opts->1->>'setupHtCentimes')::bigint,
           (nx.opts->1->>'vatCentimes')::bigint,
           (nx.opts->1->>'amountTtcCentimes')::bigint
      FROM ev
      JOIN base b ON b.id = ev.cid
      JOIN owner o ON o.cid = ev.cid
      LEFT JOIN app.company_subscriptions s ON s.company_id = ev.cid
      LEFT JOIN LATERAL (SELECT app._subscription_next_options(s.company_id) AS opts) nx ON true
      LEFT JOIN LATERAL (SELECT CASE WHEN nx.opts IS NULL THEN app._subscription_due_ht(s.company_id)
                                     ELSE (nx.opts->0->>'amountHtCentimes')::bigint + (nx.opts->0->>'setupHtCentimes')::bigint END AS ht) h ON true
      LEFT JOIN LATERAL (SELECT h.ht, app._vat_centimes(h.ht, app._platform_vat_bp()) AS vat,
                                h.ht + app._vat_centimes(h.ht, app._platform_vat_bp()) AS ttc) dh ON true
      LEFT JOIN public.plan_tiers t ON t.code = s.plan_tier
      LEFT JOIN app.platform_payment_account pa ON true
     -- the paid e-mails state an amount and a reference: no plan choice recorded, no e-mail
     WHERE ev.kind LIKE 'trial\_%' OR s.company_id IS NOT NULL
  $$;
ALTER FUNCTION app._billing_mail_candidates(date, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._billing_mail_candidates(date, uuid) FROM PUBLIC;
