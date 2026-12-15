-- 1524. Owner's live weekly money brief. Pilot rollout by company. Only email preferences and delivery state are writable.
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS weekly_money_brief boolean NOT NULL DEFAULT false;

-- Like 1450, exclude the whole subject when any line is hidden. Also check the
-- locations of linked deliveries, receipts and movements. Called only inside
-- the owner's read with c = app.current_company_id() and the caller's hidden sites.
CREATE OR REPLACE FUNCTION app._weekly_document_visible(c uuid, invoice uuid, bill uuid, hidden uuid[])
  RETURNS boolean LANGUAGE sql STABLE
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
    SELECT CASE WHEN invoice IS NOT NULL THEN
      EXISTS (SELECT 1 FROM public.invoices i
               WHERE i.company_id = c AND i.id = invoice
                 AND (i.project_id IS NULL OR app.can_see_project(i.project_id)))
      AND NOT EXISTS (
        SELECT 1 FROM public.invoice_lines l
        JOIN public.delivery_note_lines dl ON dl.company_id = c AND dl.id = l.delivery_note_line_id
        JOIN public.delivery_notes dn ON dn.company_id = c AND dn.id = dl.delivery_note_id
        WHERE l.company_id = c AND l.invoice_id = invoice
          AND (dn.location_id = ANY(hidden) OR
               (dn.project_id IS NOT NULL AND NOT app.can_see_project(dn.project_id)))
      )
    ELSE
      EXISTS (SELECT 1 FROM public.supplier_invoices b WHERE b.company_id = c AND b.id = bill)
      AND NOT EXISTS (
        SELECT 1 FROM public.supplier_invoice_lines l
        LEFT JOIN public.receipt_lines rl ON rl.company_id = c AND rl.id = l.receipt_line_id
        LEFT JOIN public.receipts r ON r.company_id = c AND r.id = rl.receipt_id
        LEFT JOIN public.stock_movements m ON m.company_id = c AND m.id = l.stock_movement_id
        WHERE l.company_id = c AND l.supplier_invoice_id = bill
          AND ((l.project_id IS NOT NULL AND NOT app.can_see_project(l.project_id))
               OR r.location_id = ANY(hidden) OR m.location_id = ANY(hidden)
               OR (m.project_id IS NOT NULL AND NOT app.can_see_project(m.project_id)))
      )
    END
  $$;

CREATE OR REPLACE FUNCTION app._weekly_payment_visible(c uuid, payment uuid, hidden uuid[])
  RETURNS boolean LANGUAGE sql STABLE
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
    SELECT NOT EXISTS (
      SELECT 1 FROM public.payment_allocations a
       WHERE a.company_id = c AND a.payment_id = payment AND a.released_at IS NULL
         AND NOT app._weekly_document_visible(c, a.invoice_id, a.supplier_invoice_id, hidden)
    )
  $$;

-- Both reads use the same snapshot, permissions, gate and proof predicates per call.
-- NULL key is private to the summary. Detail rechecks the selected list, including
-- the revision of every row, before returning any page.
CREATE OR REPLACE FUNCTION app._money_weekly(p_key text, p_revision text, p_cursor text)
  RETURNS jsonb LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    u uuid := app.current_user_id();
    d date := app.today();
    mon date := d - (extract(isodow FROM d)::int - 1);
    hidden uuid[];
    enabled boolean;
    portfolio boolean;
    can_in boolean;
    can_out boolean;
    allowed text[];
    history boolean;
    summary jsonb := jsonb_build_object('today', d, 'monday', mon, 'state', 'off', 'facts', '[]'::jsonb);
    stale jsonb := '{"stale":true,"nextCursor":null,"rows":[]}'::jsonb;
    result jsonb;
  BEGIN
    PERFORM app.require_member();
    IF app._payroll_ai_channel()
       OR EXISTS (SELECT 1 FROM public.enrolled_devices e WHERE e.id = app.current_device_id() AND e.kind = 'shop')
       OR EXISTS (SELECT 1 FROM public.users usr WHERE usr.id = u AND usr.is_shop_account) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF NOT app.is_owner() THEN
      IF p_key IS NOT NULL THEN RAISE EXCEPTION 'forbidden_role'; END IF;
      RETURN summary;
    END IF;

    SELECT co.weekly_money_brief, co.plan_tier IN ('pro', 'marches')
      INTO enabled, portfolio FROM public.companies co WHERE co.id = c;
    IF enabled IS NOT TRUE THEN
      RETURN CASE WHEN p_key IS NULL THEN summary ELSE stale END;
    END IF;

    -- accounting.dashboard permissions and the instruments.* portfolio tier.
    can_in := app.has_permission('payments.view');
    can_out := app.has_permission('supplier_payments.view');
    allowed := array_remove(ARRAY[
      CASE WHEN can_in AND app.has_permission('sales.view') THEN 'late' END,
      CASE WHEN can_out AND app.has_permission('purchases.view') THEN 'bills' END,
      CASE WHEN can_in AND portfolio THEN 'incoming' END,
      CASE WHEN can_out AND portfolio THEN 'outgoing' END
    ], NULL);
    IF p_key IS NOT NULL AND NOT (p_key = ANY(allowed)) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF cardinality(allowed) = 0 THEN RETURN summary; END IF;
    hidden := app.hidden_stock_locations();

    -- One row per primary key. Stop at the threshold, even on large paid histories.
    SELECT ('late' = ANY(allowed) AND EXISTS (
      SELECT 1 FROM public.invoices i
       WHERE i.company_id = c AND i.kind = 'invoice' AND i.status = 'posted' AND i.invoice_date <= d
         AND app._weekly_document_visible(c, i.id, NULL, hidden)
       OFFSET 4
    )) OR (portfolio AND EXISTS (
      SELECT 1 FROM public.payments p
       WHERE p.company_id = c AND p.method IN ('cheque','lcn') AND p.status <> 'cancelled' AND p.paid_on <= d
         AND ((p.direction = 'in' AND can_in) OR (p.direction = 'out' AND can_out))
         AND app._weekly_payment_visible(c, p.id, hidden)
       OFFSET 1
    )) INTO history;
    IF NOT history THEN
      RETURN CASE WHEN p_key IS NULL THEN summary || '{"state":"learning"}'::jsonb ELSE stale END;
    END IF;

    -- document_open already subtracts linked credits and gross allocations (including
    -- pending instruments). Use the actual due date, never its invoice_date fallback.
    WITH proof(k, source, id, partner, ref, party, due, status, amount) AS (
      SELECT 'late', 'invoice', i.id, o.partner_id, coalesce(i.display_number, i.opening_ref, ''),
             cu.name, i.due_date, i.status::text, o.open_centimes
        FROM app.document_open('in', NULL, d) o
        JOIN public.invoices i ON i.company_id = c AND i.id = o.document_id
        JOIN public.customers cu ON cu.company_id = c AND cu.id = i.customer_id
       WHERE 'late' = ANY(allowed) AND (p_key IS NULL OR p_key = 'late')
         AND o.open_centimes > 0 AND i.due_date < d - 45
         AND app._weekly_document_visible(c, i.id, NULL, hidden)
      UNION ALL
      SELECT 'bills', 'bill', b.id, o.partner_id, coalesce(b.supplier_ref, b.opening_ref, ''),
             s.name, b.due_date, b.status::text, o.open_centimes
        FROM app.document_open('out', NULL, d) o
        JOIN public.supplier_invoices b ON b.company_id = c AND b.id = o.document_id
        JOIN public.suppliers s ON s.company_id = c AND s.id = b.supplier_id
       WHERE 'bills' = ANY(allowed) AND (p_key IS NULL OR p_key = 'bills')
         AND o.open_centimes > 0 AND b.due_date BETWEEN mon AND mon + 6
         AND app._weekly_document_visible(c, NULL, b.id, hidden)
      UNION ALL
      SELECT 'incoming', 'payment', p.id, p.customer_id, p.instrument_number,
             cu.name, p.due_date, p.status::text, p.amount_centimes
        FROM public.payments p
        JOIN public.customers cu ON cu.company_id = c AND cu.id = p.customer_id
       WHERE 'incoming' = ANY(allowed) AND (p_key IS NULL OR p_key = 'incoming')
         AND p.company_id = c AND p.direction = 'in' AND p.method IN ('cheque','lcn')
         AND p.status IN ('recorded','deposited') AND p.due_date BETWEEN mon AND mon + 6
         AND app._weekly_payment_visible(c, p.id, hidden)
      UNION ALL
      SELECT 'outgoing', 'payment', p.id, p.supplier_id, p.instrument_number,
             s.name, p.due_date, p.status::text, p.amount_centimes
        FROM public.payments p
        JOIN public.suppliers s ON s.company_id = c AND s.id = p.supplier_id
       WHERE 'outgoing' = ANY(allowed) AND (p_key IS NULL OR p_key = 'outgoing')
         AND p.company_id = c AND p.direction = 'out' AND p.method = 'lcn'
         AND p.status IN ('recorded','deposited') AND p.due_date BETWEEN mon AND mon + 6
         AND app._weekly_payment_visible(c, p.id, hidden)
      UNION ALL
      SELECT 'outgoing', 'issued', x.id, x.supplier_id, coalesce(l.number, ''),
             x.payee_name, x.due_date, x.state, x.amount_centimes
        FROM public.issued_instruments x
        LEFT JOIN public.instrument_leaves l ON l.company_id = c AND l.id = x.leaf_id
        LEFT JOIN public.expenses e ON e.company_id = c AND e.id = x.expense_id
       WHERE 'outgoing' = ANY(allowed) AND (p_key IS NULL OR p_key = 'outgoing')
         AND x.company_id = c AND x.kind = 'lcn' AND x.state = 'given'
         AND x.payment_id IS NULL AND x.outcome IS NULL AND x.due_date BETWEEN mon AND mon + 6
         AND app._cheque_payroll_allowed(x.non_supplier_category, false)
         AND (e.project_id IS NULL OR app.can_see_project(e.project_id))
    ), numbered AS MATERIALIZED (
      SELECT p.*, row_number() OVER (PARTITION BY k ORDER BY due, source, id) AS n FROM proof p
    ), facts AS MATERIALIZED (
      SELECT k, count(*) AS size,
             CASE WHEN k = 'late' THEN count(DISTINCT partner) ELSE count(*) END AS units,
             sum(amount)::text AS total,
             encode(sha256(convert_to(jsonb_build_array(c, u, d, allowed, k,
               jsonb_agg(jsonb_build_array(source, id, partner, ref, party, due, status, amount) ORDER BY n)
             )::text, 'UTF8')), 'hex') AS revision
        FROM numbered GROUP BY k
    ), pages AS (
      -- Only actual page boundaries have tokens. The revision binds each to the
      -- company, owner, day, allowed keys and complete ordered list above.
      SELECT pos, CASE WHEN pos > 0 THEN
               encode(sha256(convert_to(f.revision || ':' || pos::text, 'UTF8')), 'hex') END AS token
        FROM facts f CROSS JOIN LATERAL generate_series(0::bigint, f.size - 1, 50) pos
       WHERE f.k = p_key AND f.revision = p_revision
    )
    SELECT CASE WHEN p_key IS NULL THEN
      (SELECT summary || jsonb_build_object(
        'state', CASE WHEN count(*) > 0 THEN 'ready' ELSE 'quiet' END,
        'facts', coalesce(jsonb_agg(jsonb_build_object('key', k, 'count', units, 'centimes', total,
                             'revision', revision) ORDER BY array_position(allowed, k)), '[]'::jsonb))
       FROM facts)
    ELSE
      (SELECT jsonb_build_object('stale', false, 'nextCursor', nxt.token,
                'rows', (SELECT jsonb_agg(jsonb_build_object('id', id, 'source', source, 'reference', ref,
                  'party', party, 'dueDate', due, 'status', status, 'centimes', amount::text) ORDER BY n)
                  FROM numbered WHERE n > cur.pos AND n <= cur.pos + 50))
         FROM pages cur LEFT JOIN pages nxt ON nxt.pos = cur.pos + 50
        WHERE cur.token IS NOT DISTINCT FROM p_cursor)
    END INTO result;
    RETURN coalesce(result, stale);
  END
  $$;

CREATE OR REPLACE FUNCTION app.money_weekly() RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$ SELECT app._money_weekly(NULL, NULL, NULL) $$;

CREATE OR REPLACE FUNCTION app.money_weekly_rows(p_key text, p_revision text, p_cursor text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  BEGIN
    IF p_key IS NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
    RETURN app._money_weekly(p_key, p_revision, p_cursor);
  END
  $$;

ALTER FUNCTION app._weekly_document_visible(uuid, uuid, uuid, uuid[]) OWNER TO app_owner;
ALTER FUNCTION app._weekly_payment_visible(uuid, uuid, uuid[]) OWNER TO app_owner;
ALTER FUNCTION app._money_weekly(text, text, text) OWNER TO app_owner;
ALTER FUNCTION app.money_weekly() OWNER TO app_owner;
ALTER FUNCTION app.money_weekly_rows(text, text, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._weekly_document_visible(uuid, uuid, uuid, uuid[]),
  app._weekly_payment_visible(uuid, uuid, uuid[]), app._money_weekly(text, text, text),
  app.money_weekly(), app.money_weekly_rows(text, text, text) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.money_weekly(), app.money_weekly_rows(text, text, text) TO app_user;

-- Optional Monday notification. No amounts, names or sign-in tokens leave the application.
-- The private subscription is tied to one verified mailbox and is never copied with business data.
CREATE TABLE IF NOT EXISTS app.weekly_money_subscriptions (
  company_id uuid NOT NULL,
  user_id uuid NOT NULL,
  address_hash bytea NOT NULL,
  verified_at timestamptz NOT NULL,
  opted_in_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  next_check timestamp,
  PRIMARY KEY (company_id, user_id),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships(company_id, user_id) ON DELETE CASCADE
);
-- Bind pending mail to this particular consent, even if the same owner opts back in before claim.
ALTER TABLE app.weekly_money_subscriptions ADD COLUMN IF NOT EXISTS queued_event_id uuid;
CREATE INDEX IF NOT EXISTS weekly_money_subscriptions_user_idx ON app.weekly_money_subscriptions (user_id);
ALTER TABLE app.weekly_money_subscriptions OWNER TO app_owner;
REVOKE ALL ON app.weekly_money_subscriptions FROM PUBLIC, app_user, app_auth, app_staff, app_mailer;
ALTER TABLE app.weekly_money_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.weekly_money_subscriptions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS weekly_money_subscriptions_owner ON app.weekly_money_subscriptions;
CREATE POLICY weekly_money_subscriptions_owner ON app.weekly_money_subscriptions FOR ALL TO app_owner USING (true) WITH CHECK (true);

-- Invalidate consent in the transaction that ends the ownership period or changes
-- the verified identity. Comparing only the current values misses A -> B -> A.
-- Membership deletion already cascades. Credentials are shared across companies.
CREATE OR REPLACE FUNCTION app._revoke_weekly_money_consent() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  BEGIN
    IF TG_TABLE_NAME = 'memberships' THEN
      DELETE FROM app.weekly_money_subscriptions WHERE company_id = OLD.company_id AND user_id = OLD.user_id;
    ELSIF TG_TABLE_NAME = 'credentials' THEN
      DELETE FROM app.weekly_money_subscriptions WHERE user_id = OLD.user_id;
    ELSE
      DELETE FROM app.weekly_money_subscriptions WHERE user_id = OLD.id;
    END IF;
    RETURN NULL;
  END
  $$;
ALTER FUNCTION app._revoke_weekly_money_consent() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._revoke_weekly_money_consent() FROM PUBLIC, app_user, app_auth, app_staff, app_mailer;

CREATE OR REPLACE TRIGGER weekly_money_membership_changed AFTER UPDATE ON public.memberships
  FOR EACH ROW WHEN ((OLD.company_id, OLD.user_id, OLD.role_id, OLD.active)
                 IS DISTINCT FROM (NEW.company_id, NEW.user_id, NEW.role_id, NEW.active))
  EXECUTE FUNCTION app._revoke_weekly_money_consent();
CREATE OR REPLACE TRIGGER weekly_money_address_changed AFTER UPDATE ON auth.credentials
  FOR EACH ROW WHEN ((OLD.user_id, OLD.email, OLD.email_verified_at)
                 IS DISTINCT FROM (NEW.user_id, NEW.email, NEW.email_verified_at))
  EXECUTE FUNCTION app._revoke_weekly_money_consent();
CREATE OR REPLACE TRIGGER weekly_money_credentials_deleted AFTER DELETE ON auth.credentials
  FOR EACH ROW EXECUTE FUNCTION app._revoke_weekly_money_consent();
CREATE OR REPLACE TRIGGER weekly_money_user_changed AFTER UPDATE ON public.users
  FOR EACH ROW WHEN ((OLD.active, OLD.is_shop_account) IS DISTINCT FROM (NEW.active, NEW.is_shop_account))
  EXECUTE FUNCTION app._revoke_weekly_money_consent();

-- Only the API supplies availability. The sender independently checks its deployment switch.
CREATE OR REPLACE FUNCTION app.money_weekly_email(p_available boolean) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.require_owner();
    u uuid := app.current_user_id();
  BEGIN
    IF app._payroll_ai_channel()
       OR EXISTS (SELECT 1 FROM public.enrolled_devices WHERE id = app.current_device_id() AND kind = 'shop')
       OR EXISTS (SELECT 1 FROM public.users WHERE id = u AND is_shop_account) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_available IS NOT TRUE
       OR NOT EXISTS (SELECT 1 FROM public.companies WHERE id = c AND weekly_money_brief)
       OR EXISTS (SELECT 1 FROM app.test_companies WHERE company_id = c)
       OR NOT app._job_access_ok(c) THEN
      RETURN '{"state":"unavailable"}'::jsonb;
    END IF;
    IF app._lifecycle_owner(c) IS DISTINCT FROM u THEN
      RETURN '{"state":"unverified"}'::jsonb;
    END IF;
    IF EXISTS (
      SELECT 1 FROM app.weekly_money_subscriptions s
      JOIN auth.credentials cr ON cr.user_id = s.user_id
       WHERE s.company_id = c AND s.user_id = u
         AND s.verified_at = cr.email_verified_at AND s.address_hash = sha256(convert_to(cr.email, 'UTF8'))
    ) THEN RETURN '{"state":"on"}'::jsonb; END IF;
    RETURN '{"state":"off"}'::jsonb;
  END
  $$;

CREATE OR REPLACE FUNCTION app.money_set_weekly_email(p_enabled boolean, p_available boolean) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.require_owner();
    u uuid := app.current_user_id();
  BEGIN
    IF p_enabled IS NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
    IF p_enabled THEN
      -- Serialize a new opt-in with transfer and verification changes. Recheck
      -- eligibility after any wait, before inserting a row the triggers must see.
      PERFORM 1 FROM public.memberships m
        JOIN public.users usr ON usr.id = m.user_id
        JOIN auth.credentials cr ON cr.user_id = m.user_id
       WHERE m.company_id = c AND m.user_id = u FOR SHARE OF m, usr, cr;
      IF NOT FOUND OR app.money_weekly_email(p_available)->>'state' NOT IN ('off', 'on') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      INSERT INTO app.weekly_money_subscriptions AS s (company_id, user_id, address_hash, verified_at)
        SELECT c, u, sha256(convert_to(cr.email, 'UTF8')), cr.email_verified_at
          FROM auth.credentials cr WHERE cr.user_id = u AND cr.email_verified_at IS NOT NULL AND cr.email IS NOT NULL
      ON CONFLICT (company_id, user_id) DO UPDATE
         SET address_hash = excluded.address_hash, verified_at = excluded.verified_at,
             opted_in_at = excluded.opted_in_at, next_check = NULL, queued_event_id = NULL
       WHERE s.address_hash <> excluded.address_hash OR s.verified_at <> excluded.verified_at;
    ELSE
      PERFORM app.money_weekly_email(p_available);
      DELETE FROM app.weekly_money_subscriptions WHERE company_id = c AND user_id = u;
    END IF;
    RETURN app.money_weekly_email(p_available);
  END
  $$;

ALTER FUNCTION app.money_weekly_email(boolean) OWNER TO app_owner;
ALTER FUNCTION app.money_set_weekly_email(boolean, boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.money_weekly_email(boolean), app.money_set_weekly_email(boolean, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.money_weekly_email(boolean), app.money_set_weekly_email(boolean, boolean) TO app_user;

-- Extend only the event check from 1480. The existing empty parameter allowlist is intentional.
ALTER TABLE app.lifecycle_event_outbox DROP CONSTRAINT IF EXISTS lifecycle_event_outbox_event_check;
ALTER TABLE app.lifecycle_event_outbox ADD CONSTRAINT lifecycle_event_outbox_event_check
  CHECK (event IN ('welcome_first_login', 'trial_started', 'team_invite', 'payment_received', 'plan_changed',
                   'plan_chosen_transfer', 'new_device_login', 'pin_locked', 'trial_lock_7d', 'demo_lead',
                   'signup_verify', 'self_signup', 'weekly_money_brief'));

CREATE OR REPLACE FUNCTION app._weekly_money_now() RETURNS timestamp
  LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
    SELECT now() AT TIME ZONE 'Africa/Casablanca'
  $$;

-- Restore the caller's context after _mail_act_as_member (0204). Keep these transaction-local
-- settings out of the function attributes, which the restricted migration role cannot set.
CREATE OR REPLACE FUNCTION app._weekly_money_recipient(c uuid, u uuid) RETURNS text
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  DECLARE
    prior_user text := coalesce(current_setting('app.user_id', true), '');
    prior_company text := coalesce(current_setting('app.company_id', true), '');
    prior_device text := coalesce(current_setting('app.device_id', true), '');
    address text;
  BEGIN
    IF app._mail_act_as_member(c, u) THEN
      IF app.is_owner() AND app.money_weekly_email(true)->>'state' = 'on' THEN
        IF app.money_weekly()->>'state' = 'ready' THEN
          SELECT cr.email INTO address FROM auth.credentials cr WHERE cr.user_id = u;
        END IF;
      END IF;
    END IF;
    -- An exception rolls the settings back with the caller's per-recipient exception block.
    PERFORM set_config('app.user_id', prior_user, true),
            set_config('app.company_id', prior_company, true),
            set_config('app.device_id', prior_device, true);
    RETURN address;
  END
  $$;

-- Called by the existing lifecycle timer. Bounded work even for quiet companies.
CREATE OR REPLACE FUNCTION app.lifecycle_enqueue_weekly_money() RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  DECLARE
    local_now timestamp := app._weekly_money_now();
    subscriber record;
    dedupe text;
    queued_id uuid;
    queued integer := 0;
  BEGIN
    IF extract(isodow FROM local_now) <> 1 OR local_now::time < time '08:00' THEN RETURN 0; END IF;
    FOR subscriber IN
      SELECT s.company_id, s.user_id
        FROM app.weekly_money_subscriptions s
        JOIN public.companies c ON c.id = s.company_id AND c.weekly_money_brief
       WHERE s.next_check IS NULL OR s.next_check <= local_now
       ORDER BY s.next_check NULLS FIRST, s.company_id, s.user_id LIMIT 25
       -- The outbox FK needs this company lock. Skip a concurrent transfer (1086)
       -- instead of waiting for it while holding the subscription it must revoke.
       FOR KEY SHARE OF c SKIP LOCKED FOR UPDATE OF s SKIP LOCKED
    LOOP
      BEGIN
        UPDATE app.weekly_money_subscriptions SET next_check = local_now::date + 7
         WHERE company_id = subscriber.company_id AND user_id = subscriber.user_id;
        IF app._weekly_money_recipient(subscriber.company_id, subscriber.user_id) IS NULL THEN CONTINUE; END IF;
        dedupe := concat_ws(':', 'weekly_money_brief', subscriber.company_id, subscriber.user_id, local_now::date);
        IF app._lifecycle_enqueue(subscriber.company_id, subscriber.user_id, 'weekly_money_brief', dedupe, '{}') THEN
          UPDATE app.lifecycle_event_outbox SET lang = 'fr', recipient_name = ''
           WHERE dedupe_key = dedupe RETURNING id INTO queued_id;
          UPDATE app.weekly_money_subscriptions SET queued_event_id = queued_id
           WHERE company_id = subscriber.company_id AND user_id = subscriber.user_id;
          queued := queued + 1;
        END IF;
      EXCEPTION WHEN OTHERS THEN
        -- One failed brief must not starve the rest of the queue. Never log the exception body.
        UPDATE app.weekly_money_subscriptions SET next_check = local_now + interval '10 minutes'
         WHERE company_id = subscriber.company_id AND user_id = subscriber.user_id;
        RAISE WARNING 'weekly_money_enqueue_failed %', SQLSTATE;
      END;
    END LOOP;
    RETURN queued;
  END
  $$;

ALTER FUNCTION app._weekly_money_now() OWNER TO app_owner;
ALTER FUNCTION app._weekly_money_recipient(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.lifecycle_enqueue_weekly_money() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._weekly_money_now(), app._weekly_money_recipient(uuid, uuid), app.lifecycle_enqueue_weekly_money() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lifecycle_enqueue_weekly_money() TO app_mailer;

-- Keep 1457's expiry, retry and SKIP LOCKED implementation private. Before a claimed row
-- can reach the mailer, re-evaluate the current brief and consent, including on retries.
DO $$
BEGIN
  IF to_regprocedure('app._lifecycle_claim_batch(integer, text[])') IS NULL THEN
    ALTER FUNCTION app.lifecycle_claim(integer, text[]) RENAME TO _lifecycle_claim_batch;
  END IF;
END
$$;
REVOKE ALL ON FUNCTION app._lifecycle_claim_batch(integer, text[]) FROM PUBLIC, app_mailer;

CREATE OR REPLACE FUNCTION app.lifecycle_claim(p_limit integer DEFAULT 20, p_events text[] DEFAULT NULL) RETURNS TABLE (
    id uuid, event text, recipient text, recipient_name text, lang text, params jsonb, attempts integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  DECLARE
    item record;
    target record;
    local_now timestamp := app._weekly_money_now();
    monday date := date_trunc('week', local_now)::date;
  BEGIN
    FOR item IN SELECT * FROM app._lifecycle_claim_batch(p_limit, p_events) LOOP
      IF item.event = 'weekly_money_brief' THEN
        BEGIN
          SELECT o.company_id, o.user_id, o.dedupe_key INTO target
            FROM app.lifecycle_event_outbox o
            JOIN app.weekly_money_subscriptions s ON s.company_id = o.company_id AND s.user_id = o.user_id
                                                AND s.queued_event_id = o.id
           WHERE o.id = item.id FOR SHARE OF s;
          IF NOT FOUND
             OR target.dedupe_key IS DISTINCT FROM concat_ws(':', item.event, target.company_id, target.user_id, monday)
             OR app._weekly_money_recipient(target.company_id, target.user_id) IS DISTINCT FROM item.recipient THEN
            UPDATE app.lifecycle_event_outbox o SET status = 'expired', updated_at = clock_timestamp() WHERE o.id = item.id;
            CONTINUE;
          END IF;
        EXCEPTION WHEN OTHERS THEN
          PERFORM app.lifecycle_finish(item.id, false, 'weekly_check_failed', true);
          CONTINUE;
        END;
        RETURN QUERY SELECT item.id, item.event, item.recipient, ''::text, 'fr'::text, '{}'::jsonb, item.attempts;
        CONTINUE;
      END IF;
      RETURN QUERY SELECT item.id, item.event, item.recipient, item.recipient_name, item.lang, item.params, item.attempts;
    END LOOP;
  END
  $$;
ALTER FUNCTION app.lifecycle_claim(integer, text[]) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.lifecycle_claim(integer, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lifecycle_claim(integer, text[]) TO app_mailer;
