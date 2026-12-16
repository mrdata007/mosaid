-- Manual only. The mail outbox owns delivery state. Keep just enough of the
-- approved proof to log the original facts even if payment arrives during I/O.
CREATE TABLE IF NOT EXISTS app.money_email_claims (
  outbox_id uuid PRIMARY KEY REFERENCES public.mail_outbox(id),
  company_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  invoice_id uuid NOT NULL,
  revision text NOT NULL CHECK (revision ~ '^[a-f0-9]{64}$'),
  language text NOT NULL CHECK (language IN ('fr','ar')),
  amount bigint NOT NULL CHECK (amount > 0),
  days_late integer NOT NULL CHECK (days_late > 0),
  step_days integer NOT NULL CHECK (step_days BETWEEN 0 AND 3650),
  UNIQUE (company_id, invoice_id, revision),
  FOREIGN KEY (company_id, invoice_id) REFERENCES public.invoices(company_id, id),
  FOREIGN KEY (company_id, owner_id) REFERENCES public.memberships(company_id, user_id)
);
ALTER TABLE app.money_email_claims OWNER TO app_owner;
REVOKE ALL ON app.money_email_claims FROM PUBLIC, app_user, app_auth, app_staff, app_mailer;
ALTER TABLE app.money_email_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.money_email_claims FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS money_email_owner ON app.money_email_claims;
CREATE POLICY money_email_owner ON app.money_email_claims TO app_owner USING (true) WITH CHECK (true);

CREATE OR REPLACE FUNCTION app.money_email_review(p_invoice uuid, p_revision text)
  RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
AS $$
DECLARE
  c uuid := app.require_owner();
  customer uuid;
  prep jsonb;
  doc jsonb;
  data jsonb;
BEGIN
  IF NOT (app.money_receivable_check(p_invoice, p_revision)->>'valid')::boolean
     OR EXISTS (SELECT 1 FROM app.test_companies WHERE company_id = c)
     OR EXISTS (SELECT 1 FROM app.money_email_claims e
       JOIN public.mail_outbox o ON o.id = e.outbox_id AND o.company_id = e.company_id
       WHERE e.company_id = c AND e.invoice_id = p_invoice
         AND (e.revision = p_revision OR o.status IN ('sending', 'unknown'))) THEN
    RAISE EXCEPTION 'not_ready';
  END IF;
  SELECT customer_id INTO customer FROM public.invoices WHERE company_id = c AND id = p_invoice;
  prep := app.collection_prepare(customer, ARRAY[p_invoice]);
  doc := prep->'invoices'->0;
  IF jsonb_array_length(prep->'invoices') <> 1 OR doc->>'invoiceId' IS DISTINCT FROM p_invoice::text
     OR (prep->>'emailOptedOut')::boolean OR (prep->>'paused')::boolean
     OR nullif(btrim(prep->>'customerEmail'), '') IS NULL OR prep->>'replyTo' IS NULL THEN
    RAISE EXCEPTION 'not_ready';
  END IF;
  data := jsonb_build_object('companyId', c, 'customerId', customer, 'from', prep->>'replyTo',
    'to', btrim(prep->>'customerEmail'), 'company', prep->>'companyName', 'language', prep->>'language',
    'amount', doc->>'openCentimes', 'due', doc->>'dueDate', 'days', doc->'daysLate', 'step', doc->'stepDays',
    'reference', (SELECT coalesce(display_number, opening_ref, '') FROM public.invoices WHERE company_id = c AND id = p_invoice));
  RETURN data || jsonb_build_object('digest', encode(sha256(convert_to(
    jsonb_build_array(c, app.current_user_id(), p_invoice, p_revision, data)::text,'UTF8')), 'hex'));
END
$$;

CREATE OR REPLACE FUNCTION app.money_email_claim(p_invoice uuid, p_revision text, p_digest text)
  RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
AS $$
DECLARE
  c uuid := app.require_owner();
  proof jsonb;
  claimed jsonb;
  ident uuid;
BEGIN
  -- Share the contact lock with 1537. Re-read consent and both addresses after waiting.
  PERFORM pg_advisory_xact_lock(hashtextextended('money_contacts:' || c || ':' || p_invoice, 0));
  PERFORM 1 FROM public.invoices i JOIN public.customers cu ON cu.company_id = c AND cu.id = i.customer_id
    JOIN public.company_legal_details d ON d.company_id = c
    WHERE i.company_id = c AND i.id = p_invoice FOR SHARE OF i, cu, d;
  proof := app.money_email_review(p_invoice, p_revision);
  IF proof->>'digest' IS DISTINCT FROM p_digest THEN RAISE EXCEPTION 'not_ready'; END IF;
  claimed := app.collection_manual_email_claim((proof->>'customerId')::uuid, ARRAY[p_invoice]);
  IF claimed->'invoices'->0->>'openCentimes' IS DISTINCT FROM proof->>'amount'
     OR NOT (app.money_receivable_check(p_invoice, p_revision)->>'valid')::boolean THEN
    RAISE EXCEPTION 'not_ready';
  END IF;
  ident := (claimed->>'outboxId')::uuid;
  INSERT INTO app.money_email_claims(outbox_id,company_id,owner_id,invoice_id,revision,language,amount,days_late,step_days)
  VALUES (ident,c,app.current_user_id(),p_invoice,p_revision,proof->>'language',(proof->>'amount')::bigint,
    (proof->>'days')::integer,(proof->>'step')::integer);
  RETURN ident;
END
$$;

CREATE OR REPLACE FUNCTION app.money_email_finish(p_outbox uuid, p_status text)
  RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
AS $$
DECLARE
  c uuid := app.require_owner();
  e app.money_email_claims%ROWTYPE;
  customer uuid;
  reminder uuid;
BEGIN
  IF app._payroll_ai_channel() OR p_status IS NULL OR p_status NOT IN ('sent','failed','unknown') THEN
    RAISE EXCEPTION 'forbidden_role';
  END IF;
  SELECT * INTO STRICT e FROM app.money_email_claims
   WHERE company_id = c AND owner_id = app.current_user_id() AND outbox_id = p_outbox;
  UPDATE public.mail_outbox SET status = p_status, updated_at = now(),
    sent_at = CASE WHEN p_status = 'sent' THEN now() END,
    error_code = CASE WHEN p_status <> 'sent' THEN 'mail_send_' || p_status END
   WHERE company_id = c AND id = p_outbox AND status = 'sending' AND kind = 'collection_reminder'
   RETURNING recipient_id INTO customer;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_ready'; END IF;
  IF p_status = 'sent' THEN
    INSERT INTO public.collection_reminders(company_id, customer_id, channel, language, total_open_centimes, sent_by, outbox_id)
      VALUES (c,customer,'email',e.language,e.amount,e.owner_id,p_outbox) RETURNING id INTO reminder;
    INSERT INTO public.collection_reminder_invoices(company_id, reminder_id, invoice_id, step_days, open_centimes, days_late)
      VALUES (c,reminder,e.invoice_id,e.step_days,e.amount,e.days_late);
  END IF;
  RETURN true;
END
$$;

ALTER FUNCTION app.money_email_review(uuid,text) OWNER TO app_owner;
ALTER FUNCTION app.money_email_claim(uuid,text,text) OWNER TO app_owner;
ALTER FUNCTION app.money_email_finish(uuid,text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.money_email_review(uuid,text), app.money_email_claim(uuid,text,text), app.money_email_finish(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.money_email_review(uuid,text), app.money_email_claim(uuid,text,text), app.money_email_finish(uuid,text) TO app_user;
