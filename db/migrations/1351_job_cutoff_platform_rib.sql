-- 1351 (follow-ups of PR #347, Fable review 2026-12-04)
-- A. Scheduled jobs obey the trial cutoff: a company whose access (app._plan_access) is not 'full' is
--    skipped by the automatic mail job (app.mail_companies), the automatic collection reminders
--    (app.collection_due), the inbox reading queue (intake.next_jobs: items stay queued and resume if the
--    company pays). The finance agent already pauses itself outside 'full' access (finance._as_owner, 0708:
--    plan_read_only / plan_blocked), so it needs no change here.
-- B. The payment RIB is Mosaid's own account, the same for every client: one platform setting replaces the
--    per-company table of 1350 (nothing was stored; a stored value, if any, moves to the platform row).

CREATE FUNCTION app._job_access_ok(p_company uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, app AS $$
    SELECT coalesce((SELECT app._plan_access(c.plan_state, c.trial_ends_on, app._casablanca_day(now())) = 'full'
                       FROM public.companies c WHERE c.id = p_company), false)
  $$;
ALTER FUNCTION app._job_access_ok(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._job_access_ok(uuid) FROM PUBLIC;

-- Restated from 0203 (mail_companies): + plan access.
CREATE OR REPLACE FUNCTION app.mail_companies()
  RETURNS TABLE (company_id uuid, legal_name text, reply_to text, daily_cap integer,
                 c1_on boolean, c2_on boolean, c3_on boolean, i1_on boolean, m1_on boolean, m2_on boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT s.company_id, coalesce(nullif(btrim(d.legal_name), ''), c.name), nullif(btrim(d.email), ''), s.daily_cap,
           s.c1_on, s.c2_on, s.c3_on, s.i1_on, s.m1_on, s.m2_on
      FROM public.mail_settings s
      JOIN public.companies c ON c.id = s.company_id
      LEFT JOIN public.company_legal_details d ON d.company_id = s.company_id
     WHERE s.master_on AND app._job_access_ok(s.company_id)
     ORDER BY s.company_id
  $$;

-- Restated from 1202 (collection_due): + plan access in the company loop.
CREATE OR REPLACE FUNCTION app.collection_due(p_as_of date DEFAULT NULL)
  RETURNS TABLE (
    company_id          uuid,
    legal_name          text,
    reply_to            text,
    daily_cap           integer,
    attach_pdf          boolean,
    customer_id         uuid,
    customer_name       text,
    address             text,
    preferred_language  text,
    total_open_centimes bigint,
    invoices            jsonb
  )
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_as_of date := coalesce(p_as_of, app._casablanca_day(now()));
    co      record;
  BEGIN
    FOR co IN
      SELECT cs.company_id,
             cs.steps,
             cs.attach_pdf,
             coalesce(nullif(btrim(d.legal_name), ''), c.name) AS legal_name,
             nullif(btrim(d.email), '') AS reply_to,
             coalesce(ms.daily_cap, 200) AS daily_cap
        FROM public.collection_settings cs
        JOIN public.companies c ON c.id = cs.company_id
        LEFT JOIN public.company_legal_details d ON d.company_id = cs.company_id
        LEFT JOIN public.mail_settings ms ON ms.company_id = cs.company_id
       WHERE cs.enabled AND cs.mode = 'auto_email' AND coalesce(ms.master_on, false)
         AND app._job_access_ok(cs.company_id)
       ORDER BY cs.company_id
    LOOP
      BEGIN
        PERFORM app._mail_act_as_owner(co.company_id);
      EXCEPTION WHEN OTHERS THEN
        IF SQLERRM = 'not_found' THEN
          CONTINUE;
        END IF;
        RAISE;
      END;

      RETURN QUERY
        WITH live AS MATERIALIZED (
          SELECT d.document_id AS invoice_id,
                 d.partner_id  AS cust_id,
                 coalesce(i.display_number, 'Solde antérieur') AS inv_number,
                 coalesce(i.invoice_date, d.due_date) AS inv_date,
                 d.due_date,
                 d.open_centimes,
                 d.overdue_days AS days_late,
                 app._collection_step_for(co.steps, d.overdue_days) AS step_days,
                 i.kind AS inv_kind
            FROM app.document_open('in', NULL, v_as_of) d
            JOIN public.invoices i
              ON i.company_id = co.company_id
             AND i.id = d.document_id
             AND i.status = 'posted'
             AND i.kind IN ('invoice', 'opening')
           WHERE d.state NOT IN ('paid', 'in_payment')
             AND d.open_centimes > 0
             AND d.overdue_days > 0
             AND NOT EXISTS (
                   SELECT 1 FROM public.collection_pauses ip
                    WHERE ip.company_id = co.company_id
                      AND ip.scope = 'invoice'
                      AND ip.ref_id = d.document_id
                      AND ip.resumed_at IS NULL
                      AND (ip.until_on IS NULL OR ip.until_on >= v_as_of)
                 )
        ),
        eligible AS (
          SELECT l.*
            FROM live l
           WHERE l.step_days > 0
             AND NOT EXISTS (
                   SELECT 1 FROM public.collection_reminder_invoices cri
                    WHERE cri.company_id = co.company_id
                      AND cri.invoice_id = l.invoice_id
                      AND cri.step_days = l.step_days
                      AND cri.is_automatic
                 )
        ),
        grouped AS MATERIALIZED (
          SELECT e.cust_id,
                 sum(e.open_centimes)::bigint AS total_open,
                 jsonb_agg(
                   jsonb_build_object(
                     'invoiceId', e.invoice_id,
                     'number', e.inv_number,
                     'invoiceDate', to_char(e.inv_date, 'YYYY-MM-DD'),
                     'dueDate', to_char(e.due_date, 'YYYY-MM-DD'),
                     'openCentimes', e.open_centimes,
                     'daysLate', e.days_late,
                     'stepDays', e.step_days,
                     'kind', e.inv_kind
                   )
                   ORDER BY e.due_date ASC, e.inv_number ASC, e.invoice_id ASC
                 ) AS inv_list
            FROM eligible e
           GROUP BY e.cust_id
        ),
        on_acc AS (
          SELECT oa.customer_id AS cust_id, oa.on_account_centimes
            FROM app._collection_on_account(co.company_id, ARRAY(SELECT g.cust_id FROM grouped g), v_as_of) oa
        )
        SELECT co.company_id,
               co.legal_name,
               co.reply_to,
               co.daily_cap,
               co.attach_pdf,
               c.id,
               c.name,
               c.email,
               coalesce(c.preferred_language, 'fr'),
               g.total_open,
               g.inv_list
          FROM grouped g
          JOIN public.customers c
            ON c.company_id = co.company_id AND c.id = g.cust_id
          LEFT JOIN on_acc oa
            ON oa.cust_id = c.id
         WHERE c.active
           AND c.email IS NOT NULL
           AND btrim(c.email) <> ''
           AND c.email_optout_at IS NULL
           AND coalesce(oa.on_account_centimes, 0) = 0
           AND NOT EXISTS (
                 SELECT 1 FROM public.collection_pauses cp
                  WHERE cp.company_id = co.company_id
                    AND cp.scope = 'customer'
                    AND cp.ref_id = c.id
                    AND cp.resumed_at IS NULL
                    AND (cp.until_on IS NULL OR cp.until_on >= v_as_of)
               )
         ORDER BY g.total_open DESC, c.name ASC, c.id ASC;

      PERFORM app._mail_act_end();
    END LOOP;
  END
  $$;

-- Restated from 1222 (intake.next_jobs): + plan access. Items of a read-only or blocked company stay queued.
CREATE OR REPLACE FUNCTION intake.next_jobs(p_limit integer) RETURNS TABLE (item_id uuid, company_id uuid, sender_user_id uuid, attempt integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = intake, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid;
  BEGIN
    FOR v IN SELECT i.id FROM public.inbox_items i
              WHERE i.ai_reserve_id IS NOT NULL AND (i.status <> 'reading' OR i.next_attempt_at <= now())
              FOR UPDATE SKIP LOCKED LOOP
      PERFORM intake._read_dead(v);
    END LOOP;
    UPDATE public.inbox_items i SET status = 'failed', check_reason = 'too_many_attempts', next_attempt_at = NULL
     WHERE i.status = 'reading' AND i.next_attempt_at <= now() AND i.attempts >= 5;
    RETURN QUERY
      WITH due AS (
        SELECT i.id FROM public.inbox_items i
         WHERE i.status IN ('received', 'reading')
           AND i.next_attempt_at <= now()
           AND i.attempts < 5
           AND i.binned_at IS NULL
           AND i.hr_gate = 'clear'
           AND app._job_access_ok(i.company_id)
           AND (NOT i.external OR i.accepted_at IS NOT NULL)
         ORDER BY i.next_attempt_at
         LIMIT greatest(1, least(coalesce(p_limit, 5), 50))
         FOR UPDATE SKIP LOCKED)
      UPDATE public.inbox_items i
         SET status = 'reading', attempts = i.attempts + 1, next_attempt_at = now() + interval '10 minutes'
        FROM due WHERE i.id = due.id
      RETURNING i.id, i.company_id, i.sender_user_id, i.attempts;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- B. Platform payment account (Mosaid's own bank account, the same for every client)
-- ---------------------------------------------------------------------------------------------

-- RIB control key. A Moroccan RIB is 24 digits: bank 3, city 3, account 16, key 2. The key is the ISO 7064
-- MOD 97-10 national check: key = 97 - ((first 22 digits * 100) mod 97). It is the BBAN check of the
-- Moroccan IBAN (ISO 13616; IBAN = MA + 2 check digits + RIB). Confirmed on the published example
-- MA64 0115 1900 0001 2050 0053 4921 (iban.com/structure): 97 - ((0115190000012050005349 * 100) mod 97) = 21,
-- and the whole IBAN gives 1 modulo 97. No Bank Al-Maghrib document was found online; the formula is the
-- standard one and agrees with that example.
CREATE FUNCTION app._rib_key_ok(p_rib text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
    SELECT p_rib ~ '^[0-9]{24}$' AND (97 - ((left(p_rib, 22)::numeric * 100) % 97))::int = right(p_rib, 2)::int
  $$;
ALTER FUNCTION app._rib_key_ok(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._rib_key_ok(text) FROM PUBLIC;

CREATE TABLE app.platform_payment_account (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  rib text CHECK (rib IS NULL OR app._rib_key_ok(rib)),
  account_holder text NOT NULL DEFAULT 'RISMA Technologies SASU' CHECK (length(btrim(account_holder)) BETWEEN 2 AND 120),
  bank_name text CHECK (bank_name IS NULL OR length(btrim(bank_name)) BETWEEN 2 AND 80)
);
ALTER TABLE app.platform_payment_account OWNER TO app_owner;
REVOKE ALL ON TABLE app.platform_payment_account FROM PUBLIC, app_user, app_auth, app_staff;

-- A value stored by 1350 (it was per company; none expected) moves to the platform row: the most used one,
-- and only when it passes the key check.
INSERT INTO app.platform_payment_account (rib)
  SELECT (SELECT s.rib FROM app.subscription_transfer_settings s WHERE app._rib_key_ok(s.rib)
           GROUP BY s.rib ORDER BY count(*) DESC, s.rib LIMIT 1);

DROP FUNCTION staff.set_subscription_rib_once(text,uuid,uuid,text,text);
DROP FUNCTION app.subscription_transfer_rib();
DROP TABLE app.subscription_transfer_settings;

-- Owners only (others, and every company without a RIB, get null). The owner sees the RIB, the holder and the bank.
CREATE FUNCTION app.subscription_payment() RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
    SELECT jsonb_build_object('rib', s.rib, 'holder', s.account_holder, 'bank', s.bank_name)
      FROM app.platform_payment_account s
     WHERE s.rib IS NOT NULL AND app.current_company_id() IS NOT NULL AND app.is_owner()
  $$;
ALTER FUNCTION app.subscription_payment() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.subscription_payment() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.subscription_payment() TO app_user;

-- Admin only. The page shows the last 4 digits, never the full number.
CREATE FUNCTION staff.payment_account(p_token_hash text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = staff, pg_temp AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'admin');
  BEGIN
    RETURN (SELECT jsonb_build_object('last4', right(s.rib, 4), 'holder', s.account_holder, 'bank', s.bank_name)
              FROM app.platform_payment_account s);
  END $$;
ALTER FUNCTION staff.payment_account(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.payment_account(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.payment_account(text) TO app_staff;

CREATE FUNCTION staff.set_payment_account_once(p_token_hash text, p_event uuid, p_rib text, p_holder text, p_bank text, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = staff, pg_temp AS $$
  DECLARE
    actor uuid := staff._require(p_token_hash, 'admin');
    fingerprint text := staff._sha256(jsonb_build_array(p_rib,p_holder,p_bank,p_reason)::text);
    result jsonb;
    before_row jsonb;
    holder text := btrim(p_holder);
    bank text := nullif(btrim(p_bank), '');
  BEGIN
    result := staff._event_begin(p_event,'set_payment_account',fingerprint,actor);
    IF result IS NOT NULL THEN RETURN result; END IF;
    IF p_rib IS NOT NULL AND NOT app._rib_key_ok(p_rib) THEN RAISE EXCEPTION 'invalid_input'; END IF;
    IF holder IS NULL OR length(holder) NOT BETWEEN 2 AND 120 OR (bank IS NOT NULL AND length(bank) NOT BETWEEN 2 AND 80) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    INSERT INTO app.platform_payment_account (singleton) VALUES (true) ON CONFLICT (singleton) DO NOTHING;
    SELECT jsonb_build_object('last4', right(s.rib,4), 'holder', s.account_holder, 'bank', s.bank_name) INTO before_row
      FROM app.platform_payment_account s FOR UPDATE;
    UPDATE app.platform_payment_account SET rib = p_rib, account_holder = holder, bank_name = bank;
    PERFORM staff._audit('staff',actor,'platform.set_payment_account',NULL,NULL,p_reason,
      before_row,jsonb_build_object('last4',right(p_rib,4),'holder',holder,'bank',bank),p_event);
    result := jsonb_build_object('last4',right(p_rib,4),'holder',holder,'bank',bank);
    RETURN staff._event_done(p_event,'set_payment_account',fingerprint,actor,result);
  END $$;
ALTER FUNCTION staff.set_payment_account_once(text,uuid,text,text,text,text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.set_payment_account_once(text,uuid,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.set_payment_account_once(text,uuid,text,text,text,text) TO app_staff;
