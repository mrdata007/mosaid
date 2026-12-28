-- 1632: a free trial that ends without a payment is locked at once (Boss, 2026-12-28: « Fully off after 7 days »).
--
-- Before (1390): trial_ends_on = the first read-only day, 30 days read-only, then blocked.
-- After: a NEW trial is blocked from trial_ends_on. A trial of 7 days (sign-up day included) is full for 7 days, then locked.
-- Data is kept: nothing is deleted, and « Paiement reçu » (staff) opens the account again as before.
--
-- Who is new: trials that end on or after app._trial_lock_from(), a date fixed ONCE, when this migration runs: Casablanca-today
-- + 8. A sign-up up to the day of the release ends at today + 7 or before: it was promised 30 read-only days and keeps them.
-- A sign-up from the next day on ends at today + 8 or later: locked at its end. Consequence: a longer trial given by hand
-- before the release, or an old trial extended after it, that ends on or after that date is locked at its end too.
-- Paying companies are untouched: 10 days of grace, 30 days read-only, then blocked.
--
-- One rule, one place: app._plan_access keeps its arguments, so none of its callers changes.
-- E-mails: trial_1d / trial_readonly / trial_lock_7d / trial_7d speak of read-only days and stay for the old trials only; new
-- trials get trial_off_1d (last full day) and trial_off (the day it is locked, one catch-up day).
-- Rollback: CREATE OR REPLACE app._trial_lock_from() returning 'infinity' (every trial has its 30 read-only days again).

DO $do$
BEGIN
  -- safe to run twice: the date is never moved once set
  IF to_regprocedure('app._trial_lock_from()') IS NULL THEN
    EXECUTE format($f$CREATE FUNCTION app._trial_lock_from() RETURNS date
      LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$ SELECT %L::date $$$f$, app._casablanca_day(now()) + 8);
  END IF;
END
$do$;
ALTER FUNCTION app._trial_lock_from() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._trial_lock_from() FROM PUBLIC;

-- True when a trial with this end is locked at its end (no read-only days).
CREATE OR REPLACE FUNCTION app._trial_locks_at_end(p_trial_ends_on date) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
    SELECT coalesce(p_trial_ends_on >= app._trial_lock_from(), true)
  $$;
ALTER FUNCTION app._trial_locks_at_end(date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._trial_locks_at_end(date) FROM PUBLIC;

-- Restated from 1390 (its latest definition); the ONLY change is the read-only line of the trial.
CREATE OR REPLACE FUNCTION app._plan_access(p_state app.plan_state, p_trial_ends_on date, p_today date, p_grace_until date) RETURNS text
  LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
    SELECT CASE
             -- subscription: no dates = as before (full); else full to the last day of grace, 30 days read-only, then blocked
             WHEN p_state = 'active' AND p_grace_until IS NULL THEN 'full'
             WHEN p_state = 'active' AND p_today <= p_grace_until THEN 'full'
             WHEN p_state = 'active' AND p_today <= p_grace_until + 30 THEN 'read_only'
             -- trial: full before its end; 30 days read-only only for the trials from before 1632; then blocked
             WHEN p_state = 'trial' AND p_today < p_trial_ends_on THEN 'full'
             WHEN p_state = 'trial' AND NOT app._trial_locks_at_end(p_trial_ends_on) AND p_today < p_trial_ends_on + 30 THEN 'read_only'
             ELSE 'blocked' END
  $$;
ALTER FUNCTION app._plan_access(app.plan_state, date, date, date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._plan_access(app.plan_state, date, date, date) FROM PUBLIC;

ALTER TABLE app.billing_mail_log DROP CONSTRAINT billing_mail_log_kind_check;
ALTER TABLE app.billing_mail_log ADD CONSTRAINT billing_mail_log_kind_check
  CHECK (kind IN ('trial_7d', 'trial_1d', 'trial_readonly', 'trial_lock_7d', 'trial_off_1d', 'trial_off',
                  'renewal_10', 'renewal_3', 'overdue_3', 'grace_end'));

-- Restated from 1578 (its latest definition); the ONLY changes are the trial kinds marked 1632.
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
          -- 1578: only for a trial of 14 days or more, counted from the day the current trial started (header of 1578)
          -- 1632: its text speaks of read-only, so never for a trial that locks at its end
          ('trial_7d', b.tend, b.plan_state = 'trial' AND NOT app._trial_locks_at_end(b.tend) AND b.access = 'full' AND b.tend - p_day IN (6, 7)
                               AND b.tend - coalesce((SELECT CASE WHEN e.trial_ends_on = b.tend THEN app._casablanca_day(e.at) END
                                                        FROM public.company_plan_events e
                                                       WHERE e.company_id = b.id AND e.to_state = 'trial'
                                                       ORDER BY e.at DESC, e.id DESC LIMIT 1),
                                                     app._casablanca_day(b.created_at)) >= 14),
          ('trial_1d', b.tend, b.plan_state = 'trial' AND NOT app._trial_locks_at_end(b.tend) AND b.access = 'full' AND b.tend - p_day = 1),
          -- 1632: the same two moments for a trial that locks at its end (own texts: no read-only window)
          ('trial_off_1d', b.tend, b.plan_state = 'trial' AND app._trial_locks_at_end(b.tend) AND b.access = 'full' AND b.tend - p_day = 1),
          ('trial_off', b.tend, b.plan_state = 'trial' AND app._trial_locks_at_end(b.tend) AND b.access = 'blocked' AND p_day - b.tend IN (0, 1)),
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
