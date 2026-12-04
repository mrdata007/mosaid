-- 1203: W5-3e Hand-over from old C1 reminder + mail_outbox kind for collection reminders
-- (docs/superpowers/specs/2026-12-03-w5-architecture.md §3.1, §3.8).
-- REVIEW STOP: MONEY - Fable review. Zero ledger postings.
--
-- APPLIED LAST source for restated function:
--   app.mail_c1_due(uuid, text, date) <- db/migrations/0450_mail_recipient_language.sql:33-75
--   (verified via git grep + db/src/migrate.ts; 0450 is applied last after 0203).
-- Only change: return zero rows immediately when app._collection_enabled_for(p_company) is true,
-- so no customer ever receives both an old C1 reminder and a W5-3 collection reminder.

-- 1. Allow 'collection_reminder' in mail_outbox.kind so manual and automatic collection emails
--    share the existing mail_settings daily_cap and appear in the owner outbox log.
ALTER TABLE public.mail_outbox DROP CONSTRAINT IF EXISTS mail_outbox_kind_check;
ALTER TABLE public.mail_outbox
  ADD CONSTRAINT mail_outbox_kind_check
  CHECK (kind IN ('c1_reminder', 'c2_quote', 'c3_statement', 'i1_owner', 'm1_new', 'm2_deadlines', 'collection_reminder'));

-- 2. Restate app.mail_c1_due(uuid, text, date) from 0450_mail_recipient_language.sql:33-75 (APPLIED LAST).
CREATE OR REPLACE FUNCTION app.mail_c1_due(p_company uuid, p_week text, p_as_of date)
  RETURNS TABLE (customer_id uuid, customer_name text, address text, level integer, invoices jsonb, preferred_language text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  BEGIN
    IF p_as_of IS NULL OR p_week IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    -- W5-3e (1203): silence legacy C1 when W5-3 collection reminders are enabled for this company.
    IF app._collection_enabled_for(p_company) THEN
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
