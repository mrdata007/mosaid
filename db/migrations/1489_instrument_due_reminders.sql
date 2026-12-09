-- 1489: e-mail reminders before cheque / LCN due dates (GCE gap: "alerte échéance chèque / effet").
-- The owner gets ONE digest e-mail per company per day, on the days an open instrument is due in 7 days, in 3 days
-- or today. Issued and received cheques and LCN, nothing else. No new table: the existing mail outbox is the log.
--
-- 1. mail_outbox.kind: + 'instrument_due'. Restated from 1452 (the last restatement: c1_reminder, c2_quote,
--    c3_statement, i1_owner, m1_new, m2_deadlines, collection_reminder, document_send).
-- 2. mail_settings.instruments_on, ON by default (the company's master switch master_on is still off by default,
--    so nothing leaves until the owner turns e-mails on). app.mail_settings_get / app.mail_settings_set restated
--    from 0202: + 'instrumentsOn'. Nothing else in them changes.
-- 3. app.mail_instruments_due(company, day): per recipient (the company's active owners with a VERIFIED e-mail),
--    the open instruments due in exactly 7, 3 or 0 days of `day` (a Casablanca day, given by the job). It acts AS
--    the recipient (like app.mail_members, 0204) and checks the rights AS them: received cheques / LCN need
--    payments.view, issued ones supplier_payments.view; a payroll cheque (non_supplier_category) needs the right the
--    screens ask (app._cheque_payroll_allowed). Read-only: it writes nothing. Company-scoped: every read is under the
--    row security of the company the recipient acts in. Returns nothing when master_on or instruments_on is off.
--      open = received (payments direction 'in', cheque / lcn) recorded or deposited (not cleared, bounced, cancelled);
--             issued: a payment out (cheque / lcn) recorded or deposited, or an issued paper handed over (state
--             'given', no outcome yet: not cashed, rejected or cancelled) that has no payment.
--      An instrument without a due date has no reminder; a past due date has none either (it is "late", not "due").
--      Weekends: a reminder day (due - 7, due - 3, due) that falls on a Saturday or a Sunday is sent on the Friday
--      before. So on a Friday the covered reminder days are Friday, Saturday and Sunday; on a Saturday or a Sunday
--      nothing is due. An item that matches two windows the same Friday is listed once. daysLeft is the real number
--      of days from `day` to the due date (7, 3, 0 on a weekday; 1 or 2 more or less on a Friday).
-- 4. app.mail_instruments_claim(company, recipient, period_key, status): the outbox step, like app.mail_claim (0203)
--    but for this kind: master_on AND instruments_on still on, the recipient still an active owner with a verified
--    e-mail. UNIQUE (company, kind, recipient, period_key) with period_key = the day makes "once per day" true.
-- All EXECUTE: app_mailer only. mail_finish / mail_queued / mail_sent_today (0203 / 0204) are reused as they are.
--
-- Error codes: forbidden_role, invalid_input.

-- ---------------------------------------------------------------------------------------------
-- 1. The outbox kind
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.mail_outbox DROP CONSTRAINT IF EXISTS mail_outbox_kind_check;
ALTER TABLE public.mail_outbox
  ADD CONSTRAINT mail_outbox_kind_check
  CHECK (kind IN ('c1_reminder', 'c2_quote', 'c3_statement', 'i1_owner', 'm1_new', 'm2_deadlines', 'collection_reminder', 'document_send',
                  'instrument_due'));

-- ---------------------------------------------------------------------------------------------
-- 2. The company's switch
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.mail_settings ADD COLUMN instruments_on boolean NOT NULL DEFAULT true;

CREATE OR REPLACE FUNCTION app.mail_settings_get() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.require_owner();
    s public.mail_settings%ROWTYPE;
  BEGIN
    SELECT * INTO s FROM public.mail_settings WHERE company_id = c;
    RETURN jsonb_build_object(
      'masterOn', coalesce(s.master_on, false), 'c1On', coalesce(s.c1_on, false), 'c2On', coalesce(s.c2_on, false),
      'c3On', coalesce(s.c3_on, false), 'i1On', coalesce(s.i1_on, false), 'm1On', coalesce(s.m1_on, false),
      'm2On', coalesce(s.m2_on, false), 'instrumentsOn', coalesce(s.instruments_on, true), 'dailyCap', coalesce(s.daily_cap, 200));
  END
  $$;

CREATE OR REPLACE FUNCTION app.mail_settings_set(p_fields jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.require_owner();
    k text;
    v_cap integer;
  BEGIN
    IF p_fields IS NULL OR jsonb_typeof(p_fields) <> 'object' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    FOR k IN SELECT jsonb_object_keys(p_fields) LOOP
      IF k = 'dailyCap' THEN
        IF jsonb_typeof(p_fields -> k) <> 'number' THEN
          RAISE EXCEPTION 'invalid_input';
        END IF;
        v_cap := (p_fields ->> k)::numeric;
        IF v_cap::numeric <> (p_fields ->> k)::numeric OR v_cap NOT BETWEEN 1 AND 5000 THEN
          RAISE EXCEPTION 'invalid_input';
        END IF;
      ELSIF k IN ('masterOn', 'c1On', 'c2On', 'c3On', 'i1On', 'm1On', 'm2On', 'instrumentsOn') THEN
        IF jsonb_typeof(p_fields -> k) <> 'boolean' THEN
          RAISE EXCEPTION 'invalid_input';
        END IF;
      ELSE
        RAISE EXCEPTION 'invalid_input';
      END IF;
    END LOOP;
    INSERT INTO public.mail_settings (company_id) VALUES (c) ON CONFLICT (company_id) DO NOTHING;
    UPDATE public.mail_settings s
       SET master_on = coalesce((p_fields ->> 'masterOn')::boolean, s.master_on),
           c1_on = coalesce((p_fields ->> 'c1On')::boolean, s.c1_on),
           c2_on = coalesce((p_fields ->> 'c2On')::boolean, s.c2_on),
           c3_on = coalesce((p_fields ->> 'c3On')::boolean, s.c3_on),
           i1_on = coalesce((p_fields ->> 'i1On')::boolean, s.i1_on),
           m1_on = coalesce((p_fields ->> 'm1On')::boolean, s.m1_on),
           m2_on = coalesce((p_fields ->> 'm2On')::boolean, s.m2_on),
           instruments_on = coalesce((p_fields ->> 'instrumentsOn')::boolean, s.instruments_on),
           daily_cap = coalesce(v_cap, s.daily_cap),
           updated_at = now(),
           updated_by = app.current_user_id()
     WHERE s.company_id = c;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. What is due, per owner
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.mail_instruments_due(p_company uuid, p_day date)
  RETURNS TABLE (user_id uuid, name text, address text, preferred_language text, items jsonb)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    r record;
    v_in boolean;
    v_out boolean;
    v_items jsonb;
    v_days date[];
  BEGIN
    IF p_company IS NULL OR p_day IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.mail_settings s WHERE s.company_id = p_company AND s.master_on AND s.instruments_on) THEN
      RETURN;
    END IF;
    -- The reminder days this run covers: the day itself; on a Friday also the Saturday and the Sunday; nothing at the weekend.
    v_days := CASE extract(isodow FROM p_day)::int WHEN 5 THEN ARRAY[p_day, p_day + 1, p_day + 2]
                                                   WHEN 6 THEN ARRAY[]::date[] WHEN 7 THEN ARRAY[]::date[]
                                                   ELSE ARRAY[p_day] END;
    IF cardinality(v_days) = 0 THEN
      RETURN;
    END IF;
    FOR r IN
      SELECT m.user_id, u.display_name, cr.email, u.preferred_language
        FROM public.memberships m
        JOIN public.company_roles ro ON ro.company_id = m.company_id AND ro.id = m.role_id
        JOIN public.users u ON u.id = m.user_id
        JOIN auth.credentials cr ON cr.user_id = m.user_id
       WHERE m.company_id = p_company AND m.active AND ro.active AND ro.is_owner AND u.active AND NOT u.is_shop_account
         AND cr.email IS NOT NULL AND cr.email_verified_at IS NOT NULL
       ORDER BY m.user_id
    LOOP
      IF NOT app._mail_act_as_member(p_company, r.user_id) THEN
        CONTINUE;
      END IF;
      v_in := app.has_permission('payments.view');
      v_out := app.has_permission('supplier_payments.view');
      WITH cand AS (
        -- received cheques / LCN still in hand or at the bank
        SELECT 'in'::text AS direction, p.method::text AS kind, coalesce(p.instrument_number, '') AS number,
               coalesce(nullif(btrim(p.drawer_name), ''), c.name, '') AS party, p.amount_centimes, p.due_date
          FROM public.payments p
          LEFT JOIN public.customers c ON c.company_id = p.company_id AND c.id = p.customer_id
         WHERE v_in AND p.company_id = p_company AND p.direction = 'in' AND p.method IN ('cheque', 'lcn')
           AND p.status IN ('recorded', 'deposited') AND (p.due_date = ANY (v_days) OR p.due_date - 3 = ANY (v_days) OR p.due_date - 7 = ANY (v_days))
        UNION ALL
        -- issued: a supplier payment by cheque / LCN not yet cashed
        SELECT 'out', p.method::text, coalesce(p.instrument_number, ''),
               coalesce(nullif(btrim(ii.payee_name), ''), s.name, ''), p.amount_centimes, p.due_date
          FROM public.payments p
          LEFT JOIN public.suppliers s ON s.company_id = p.company_id AND s.id = p.supplier_id
          LEFT JOIN public.issued_instruments ii ON ii.company_id = p.company_id AND ii.payment_id = p.id
         WHERE v_out AND p.company_id = p_company AND p.direction = 'out' AND p.method IN ('cheque', 'lcn')
           AND p.status IN ('recorded', 'deposited') AND (p.due_date = ANY (v_days) OR p.due_date - 3 = ANY (v_days) OR p.due_date - 7 = ANY (v_days))
        UNION ALL
        -- issued: a paper handed over that has no payment (expense, payroll...), no outcome yet
        SELECT 'out', ii.kind, coalesce(l.number, ''), ii.payee_name, ii.amount_centimes, ii.due_date
          FROM public.issued_instruments ii
          LEFT JOIN public.instrument_leaves l ON l.company_id = ii.company_id AND l.id = ii.leaf_id
         WHERE v_out AND ii.company_id = p_company AND ii.payment_id IS NULL AND ii.state = 'given' AND ii.outcome IS NULL
           AND ii.kind IN ('cheque', 'lcn') AND (ii.due_date = ANY (v_days) OR ii.due_date - 3 = ANY (v_days) OR ii.due_date - 7 = ANY (v_days))
           AND app._cheque_payroll_allowed(ii.non_supplier_category, false)
      )
      SELECT coalesce(jsonb_agg(jsonb_build_object(
               'direction', x.direction, 'kind', x.kind, 'number', x.number, 'party', x.party,
               'amountCentimes', x.amount_centimes::text, 'dueDate', to_char(x.due_date, 'YYYY-MM-DD'),
               'daysLeft', (x.due_date - p_day)) ORDER BY x.due_date, x.direction, x.number, x.party, x.amount_centimes), '[]'::jsonb)
        INTO v_items
        FROM cand x;
      IF jsonb_array_length(v_items) > 0 THEN
        user_id := r.user_id;
        name := r.display_name;
        address := r.email;
        preferred_language := r.preferred_language;
        items := v_items;
        RETURN NEXT;
      END IF;
    END LOOP;
    PERFORM app._mail_act_end();
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. The outbox step
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.mail_instruments_claim(p_company uuid, p_recipient uuid, p_period_key text, p_status text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_id uuid;
  BEGIN
    IF p_status NOT IN ('sending', 'queued', 'preview') OR p_company IS NULL OR p_recipient IS NULL OR p_period_key IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    -- Switched off since the run began: nothing.
    IF NOT EXISTS (SELECT 1 FROM public.mail_settings s WHERE s.company_id = p_company AND s.master_on AND s.instruments_on) THEN
      RETURN NULL;
    END IF;
    IF NOT EXISTS (
         SELECT 1
           FROM public.memberships m
           JOIN public.company_roles ro ON ro.company_id = m.company_id AND ro.id = m.role_id
           JOIN public.users u ON u.id = m.user_id
           JOIN auth.credentials cr ON cr.user_id = m.user_id
          WHERE m.company_id = p_company AND m.user_id = p_recipient AND m.active AND ro.active AND ro.is_owner AND u.active
            AND cr.email IS NOT NULL AND cr.email_verified_at IS NOT NULL) THEN
      RETURN NULL;
    END IF;
    INSERT INTO public.mail_outbox AS x (company_id, kind, recipient_kind, recipient_id, period_key, status, attempts)
    VALUES (p_company, 'instrument_due', 'member', p_recipient, p_period_key, p_status, CASE WHEN p_status = 'sending' THEN 1 ELSE 0 END)
    ON CONFLICT (company_id, kind, recipient_id, period_key) DO UPDATE
      SET status = p_status,
          attempts = x.attempts + CASE WHEN p_status = 'sending' THEN 1 ELSE 0 END,
          error_code = CASE WHEN p_status = 'sending' THEN NULL ELSE x.error_code END,
          updated_at = now()
      WHERE (p_status = 'preview' AND x.status = 'preview')
         OR (p_status <> 'preview' AND (x.status IN ('queued', 'preview') OR (x.status = 'failed' AND x.attempts < 3)))
    RETURNING x.id INTO v_id;
    RETURN v_id;
  END
  $$;

ALTER FUNCTION app.mail_instruments_due(uuid, date) OWNER TO app_owner;
ALTER FUNCTION app.mail_instruments_claim(uuid, uuid, text, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.mail_instruments_due(uuid, date), app.mail_instruments_claim(uuid, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.mail_instruments_due(uuid, date), app.mail_instruments_claim(uuid, uuid, text, text) TO app_mailer;
