-- 1201: W5-3b Debt collection reminder tables
-- (docs/superpowers/specs/2026-12-03-w5-architecture.md §3.1).
-- REVIEW STOP: MONEY - Fable review. Zero ledger postings; informational reminder log only.
--
-- 1. public.collection_reminders: one grouped reminder per customer (email | share | copy),
--    sent_by NULL = automatic send, NOT NULL = manual send/share/copy.
-- 2. public.collection_reminder_invoices: per-invoice snapshot (step_days, open_centimes, days_late)
--    with partial UNIQUE (company_id, invoice_id, step_days) WHERE is_automatic so an automatic
--    reminder fires at most once per invoice per step, ever.

CREATE TABLE public.collection_reminders (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid NOT NULL REFERENCES public.companies (id),
  customer_id         uuid NOT NULL,
  channel             text NOT NULL CHECK (channel IN ('email', 'share', 'copy')),
  language            text NOT NULL DEFAULT 'fr' CHECK (language IN ('fr', 'ar')),
  total_open_centimes bigint NOT NULL CHECK (total_open_centimes > 0),
  sent_at             timestamptz NOT NULL DEFAULT now(),
  sent_by             uuid,
  outbox_id           uuid,
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, customer_id) REFERENCES public.customers (company_id, id),
  FOREIGN KEY (company_id, sent_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (outbox_id) REFERENCES public.mail_outbox (id)
);

CREATE INDEX collection_reminders_company_customer_idx
  ON public.collection_reminders (company_id, customer_id, sent_at DESC);

CREATE TABLE public.collection_reminder_invoices (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reminder_id   uuid NOT NULL,
  company_id    uuid NOT NULL REFERENCES public.companies (id),
  invoice_id    uuid NOT NULL,
  step_days     integer NOT NULL CHECK (step_days BETWEEN 0 AND 3650),
  open_centimes bigint NOT NULL CHECK (open_centimes > 0),
  days_late     integer NOT NULL CHECK (days_late > 0),
  is_automatic  boolean NOT NULL DEFAULT false,
  UNIQUE (company_id, reminder_id, invoice_id),
  FOREIGN KEY (company_id, reminder_id) REFERENCES public.collection_reminders (company_id, id),
  FOREIGN KEY (company_id, invoice_id) REFERENCES public.invoices (company_id, id)
);

-- One automatic reminder per invoice per step, ever.
CREATE UNIQUE INDEX collection_reminder_invoices_auto_uidx
  ON public.collection_reminder_invoices (company_id, invoice_id, step_days)
  WHERE is_automatic;

CREATE INDEX collection_reminder_invoices_invoice_idx
  ON public.collection_reminder_invoices (company_id, invoice_id, step_days);

ALTER TABLE public.collection_reminders OWNER TO app_owner;
ALTER TABLE public.collection_reminder_invoices OWNER TO app_owner;

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.collection_reminders
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.collection_reminder_invoices
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

INSERT INTO public.audit_read_rules (table_name, permission_code) VALUES
  ('collection_reminders', 'collection.view'),
  ('collection_reminder_invoices', 'collection.view');

ALTER TABLE public.collection_reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.collection_reminder_invoices ENABLE ROW LEVEL SECURITY;

CREATE POLICY collection_reminders_select ON public.collection_reminders FOR SELECT TO app_user
  USING (
    company_id = (SELECT app.current_company_id())
    AND (SELECT app.has_permission('collection.view'))
  );

CREATE POLICY collection_reminder_invoices_select ON public.collection_reminder_invoices FOR SELECT TO app_user
  USING (
    company_id = (SELECT app.current_company_id())
    AND (SELECT app.has_permission('collection.view'))
  );

REVOKE ALL ON public.collection_reminders, public.collection_reminder_invoices FROM PUBLIC;
GRANT SELECT ON public.collection_reminders, public.collection_reminder_invoices TO app_user;
