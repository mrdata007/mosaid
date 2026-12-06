-- 1451: Relances (collection reminders) are ON by default, as a to-do queue of SUGGESTED reminders.
-- Owner daily-check gap #6 (lead decision 2026-12-06). Nothing is ever sent to a client automatically:
-- the default mode stays 'prepare' (each reminder needs a click); automatic sending needs the owner to
-- pick mode 'auto_email' AND the mail master switch, exactly as before. Owners can still switch it off.
--
-- 1. Table default enabled = true (new rows).
-- 2. A company without a settings row counts as ON (app._collection_enabled_for, app.collection_settings_get),
--    restated from 1200 (applied last: no later migration redefines them).
-- 3. Existing rows still OFF in mode 'prepare' are switched ON. Rows in mode 'auto_email' are not touched
--    (flipping them could start automatic e-mails).
-- 4. app.mail_c1_due restated from 1203 (applied last): the old weekly C1 reminder is silenced only when
--    the company chose automatic collection e-mails (mode 'auto_email'). Otherwise a company that opted in
--    to C1 would lose its automatic weekly reminders just because Relances is now on by default.

ALTER TABLE public.collection_settings ALTER COLUMN enabled SET DEFAULT true;

UPDATE public.collection_settings SET enabled = true, updated_at = now() WHERE NOT enabled AND mode = 'prepare';

CREATE OR REPLACE FUNCTION app._collection_enabled_for(p_company uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_on boolean;
  BEGIN
    IF p_company IS NULL THEN
      RETURN false;
    END IF;
    SELECT s.enabled INTO v_on FROM public.collection_settings s WHERE s.company_id = p_company;
    RETURN coalesce(v_on, true);
  END
  $$;

CREATE OR REPLACE FUNCTION app.collection_settings_get() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    s public.collection_settings%ROWTYPE;
  BEGIN
    PERFORM app.require_member();
    IF NOT (app.is_owner() OR app.has_permission('collection.view')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    SELECT * INTO s FROM public.collection_settings WHERE company_id = c;
    RETURN jsonb_build_object(
      'enabled', coalesce(s.enabled, true),
      'mode', coalesce(s.mode, 'prepare'),
      'steps', coalesce(to_jsonb(s.steps), to_jsonb(ARRAY[7, 30, 60])),
      'attachPdf', coalesce(s.attach_pdf, true),
      'warnAfterDays', coalesce(s.warn_after_days, 7),
      'isOwner', app.is_owner()
    );
  END
  $$;

  RETURNS TABLE (customer_id uuid, customer_name text, address text, level integer, invoices jsonb, preferred_language text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  BEGIN
    IF p_as_of IS NULL OR p_week IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    -- 1451: silence legacy C1 only when automatic W5-3 collection e-mails are chosen for this company.
    IF app._collection_enabled_for(p_company)
       AND coalesce((SELECT cs.mode FROM public.collection_settings cs WHERE cs.company_id = p_company), 'prepare') = 'auto_email' THEN
      RETURN;
    END IF;
    PERFORM app._mail_act_as_owner(p_company);
    RETURN QUERY
      WITH o AS MATERIALIZED (
        SELECT d.document_id, d.partner_id, d.due_date, d.open_centimes, d.overdue_days
          FROM app.document_open('in', NULL, p_as_of) d
         WHERE d.open_centimes > 0 AND d.overdue_days > 0
      ),
      lines AS (
        SELECT o.partner_id,
               min(o.due_date) AS oldest_due,
               jsonb_agg(jsonb_build_object('number', coalesce(i.display_number, 'Solde antérieur'), 'due', to_char(o.due_date, 'YYYY-MM-DD'),
                                            'openCentimes', o.open_centimes::text, 'overdueDays', o.overdue_days)
                         ORDER BY o.due_date, coalesce(i.display_number, ''), o.document_id) AS invoices
          FROM o
          JOIN public.invoices i ON i.company_id = p_company AND i.id = o.document_id
         GROUP BY o.partner_id
      ),
      sent AS (
        SELECT x.recipient_id, x.sent_at
          FROM public.mail_outbox x
         WHERE x.company_id = p_company AND x.kind = 'c1_reminder' AND x.status = 'sent'
      )
      SELECT c.id, c.name, c.email,
             (1 + (SELECT count(*) FROM sent s WHERE s.recipient_id = c.id AND app._casablanca_day(s.sent_at) >= l.oldest_due))::int,
             l.invoices, c.preferred_language
        FROM lines l
        JOIN public.customers c ON c.company_id = p_company AND c.id = l.partner_id
       WHERE c.email IS NOT NULL AND c.email_optout_at IS NULL AND c.active
         AND NOT EXISTS (SELECT 1 FROM sent s WHERE s.recipient_id = c.id AND p_as_of - app._casablanca_day(s.sent_at) < 7)
       ORDER BY c.name, c.id;
    PERFORM app._mail_act_end();
  END
  $$;


ALTER FUNCTION app.mail_c1_due(uuid, text, date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.mail_c1_due(uuid, text, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.mail_c1_due(uuid, text, date) TO app_mailer;

-- 5. app.collection_queue restated from 1202 (applied last): + customer_phone (customers.phone) so the
--    Relances card can offer Appeler / WhatsApp. Return type changes, so it is dropped and recreated.
DROP FUNCTION app.collection_queue();

CREATE FUNCTION app.collection_queue()
  RETURNS TABLE (
    customer_id            uuid,
    customer_name          text,
    customer_email         text,
    customer_phone         text,
    email_opted_out        boolean,
    preferred_language     text,
    total_open_centimes    bigint,
    unpaused_open_centimes bigint,
    on_account_centimes    bigint,
    oldest_days_late       integer,
    invoice_count          integer,
    next_step_days         integer,
    last_reminder_at       timestamptz,
    last_reminder_local    text,
    last_reminder_channel  text,
    paused                 boolean,
    pause_id               uuid,
    pause_reason           text,
    pause_until            date,
    invoices               jsonb
  )
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid;
    v_as_of   date;
    v_steps   integer[];
  BEGIN
    PERFORM app.require_permission('collection.view');
    v_company := app.current_company_id();
    v_as_of := app.today();
    SELECT coalesce(s.steps, ARRAY[7, 30, 60]) INTO v_steps
      FROM (SELECT 1) one
      LEFT JOIN public.collection_settings s ON s.company_id = v_company;

    RETURN QUERY
      WITH overdue AS MATERIALIZED (
        SELECT d.document_id AS invoice_id,
               d.partner_id  AS cust_id,
               coalesce(i.display_number, 'Solde antérieur') AS inv_number,
               coalesce(i.invoice_date, d.due_date) AS inv_date,
               d.due_date,
               d.open_centimes,
               d.overdue_days AS days_late,
               i.kind AS inv_kind,
               app._collection_step_for(v_steps, d.overdue_days) AS step_days,
               ip.id AS inv_pause_id,
               ip.reason AS inv_pause_reason,
               ip.until_on AS inv_pause_until,
               (
                 SELECT max(cri.step_days)
                   FROM public.collection_reminder_invoices cri
                  WHERE cri.company_id = v_company AND cri.invoice_id = d.document_id
               ) AS last_step_sent
          FROM app.document_open('in', NULL, v_as_of) d
          JOIN public.invoices i
            ON i.company_id = v_company
           AND i.id = d.document_id
           AND i.status = 'posted'
           AND i.kind IN ('invoice', 'opening')
          LEFT JOIN public.collection_pauses ip
            ON ip.company_id = v_company
           AND ip.scope = 'invoice'
           AND ip.ref_id = d.document_id
           AND ip.resumed_at IS NULL
           AND (ip.until_on IS NULL OR ip.until_on >= v_as_of)
         WHERE d.state NOT IN ('paid', 'in_payment')
           AND d.open_centimes > 0
           AND d.overdue_days > 0
      ),
      grouped AS MATERIALIZED (
        SELECT o.cust_id,
               sum(o.open_centimes)::bigint AS total_open,
               coalesce(sum(o.open_centimes) FILTER (WHERE o.inv_pause_id IS NULL), 0)::bigint AS unpaused_inv_open,
               max(o.days_late)::integer AS oldest_days,
               count(*)::integer AS inv_count,
               jsonb_agg(
                 jsonb_build_object(
                   'invoiceId', o.invoice_id,
                   'number', o.inv_number,
                   'invoiceDate', to_char(o.inv_date, 'YYYY-MM-DD'),
                   'dueDate', to_char(o.due_date, 'YYYY-MM-DD'),
                   'openCentimes', o.open_centimes,
                   'daysLate', o.days_late,
                   'stepDays', o.step_days,
                   'kind', o.inv_kind,
                   'paused', (o.inv_pause_id IS NOT NULL),
                   'pauseId', o.inv_pause_id,
                   'pauseReason', o.inv_pause_reason,
                   'pauseUntil', CASE WHEN o.inv_pause_until IS NOT NULL THEN to_char(o.inv_pause_until, 'YYYY-MM-DD') END,
                   'lastStepSent', o.last_step_sent
                 )
                 ORDER BY o.due_date ASC, o.inv_number ASC, o.invoice_id ASC
               ) AS inv_list
          FROM overdue o
         GROUP BY o.cust_id
      ),
      on_acc AS (
        SELECT oa.customer_id AS cust_id, oa.on_account_centimes
          FROM app._collection_on_account(v_company, ARRAY(SELECT g.cust_id FROM grouped g), v_as_of) oa
      )
      SELECT c.id,
             c.name,
             c.email,
             c.phone,
             (c.email_optout_at IS NOT NULL),
             coalesce(c.preferred_language, 'fr'),
             g.total_open,
             CASE WHEN cp.id IS NOT NULL THEN 0::bigint ELSE g.unpaused_inv_open END,
             coalesce(oa.on_account_centimes, 0)::bigint,
             g.oldest_days,
             g.inv_count,
             NULLIF(app._collection_step_for(v_steps, g.oldest_days), 0),
             lr.sent_at,
             CASE WHEN lr.sent_at IS NOT NULL THEN app.casablanca_local(lr.sent_at) END,
             lr.channel,
             (cp.id IS NOT NULL),
             cp.id,
             cp.reason,
             cp.until_on,
             g.inv_list
        FROM grouped g
        JOIN public.customers c
          ON c.company_id = v_company AND c.id = g.cust_id
        LEFT JOIN on_acc oa
          ON oa.cust_id = c.id
        LEFT JOIN public.collection_pauses cp
          ON cp.company_id = v_company
         AND cp.scope = 'customer'
         AND cp.ref_id = c.id
         AND cp.resumed_at IS NULL
         AND (cp.until_on IS NULL OR cp.until_on >= v_as_of)
        LEFT JOIN LATERAL (
          SELECT r.sent_at, r.channel
            FROM public.collection_reminders r
           WHERE r.company_id = v_company AND r.customer_id = c.id
           ORDER BY r.sent_at DESC, r.id DESC
           LIMIT 1
        ) lr ON true
       ORDER BY g.total_open DESC, g.oldest_days DESC, c.name ASC, c.id ASC;
  END
  $$;

ALTER FUNCTION app.collection_queue() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.collection_queue() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.collection_queue() TO app_user;
