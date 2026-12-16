-- Directeur financier · per-invoice balances. Only a manually confirmed conversation
-- writes a row, in a private log. No automatic reminders, outbox or accounting writes.
CREATE TABLE IF NOT EXISTS app.money_contacts (
  company_id uuid NOT NULL,
  invoice_id uuid NOT NULL,
  user_id uuid NOT NULL,
  event_id uuid NOT NULL,
  revision text NOT NULL CHECK (revision ~ '^[a-f0-9]{64}$'),
  channel text NOT NULL CHECK (channel IN ('call','whatsapp')),
  promise_on date,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (company_id, event_id),
  UNIQUE (company_id, invoice_id, revision),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships(company_id, user_id),
  FOREIGN KEY (company_id, invoice_id) REFERENCES public.invoices(company_id, id)
);
CREATE INDEX IF NOT EXISTS money_contacts_latest ON app.money_contacts (company_id, invoice_id, recorded_at DESC);
ALTER TABLE app.money_contacts OWNER TO app_owner;
REVOKE ALL ON app.money_contacts FROM PUBLIC, app_user, app_auth, app_staff, app_mailer;
ALTER TABLE app.money_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.money_contacts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS money_contacts_owner ON app.money_contacts;
CREATE POLICY money_contacts_owner ON app.money_contacts TO app_owner USING (true) WITH CHECK (true);

CREATE OR REPLACE FUNCTION app._money_receivables_enabled() RETURNS boolean
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_member();
    IF app._payroll_ai_channel()
       OR EXISTS (SELECT 1 FROM public.enrolled_devices WHERE id = app.current_device_id() AND kind = 'shop')
       OR EXISTS (SELECT 1 FROM public.users WHERE id = app.current_user_id() AND is_shop_account)
       OR NOT (app.is_owner() OR (app.has_permission('cash.view') AND app.has_permission('supplier_payments.view')))
       OR NOT app.has_permission('payments.view') OR NOT app.has_permission('sales.view')
       OR NOT app.has_permission('collection.view') THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RETURN EXISTS (SELECT 1 FROM public.companies WHERE id = app.current_company_id() AND weekly_money_brief);
  END
  $$;

-- Same proof powers the list, the pre-contact check and the explicit log. document_open
-- already deducts credits and current allocations, including pending instruments.
CREATE OR REPLACE FUNCTION app._money_receivable_rows(p_invoices uuid[])
  RETURNS TABLE (invoice uuid, due date, amount bigint, proof jsonb, revision text)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
    WITH ctx AS MATERIALIZED (
      SELECT app.current_company_id() AS c, app.current_user_id() AS u, app.today() AS d,
             app.hidden_stock_locations() AS hidden,
             app.has_permission('collection.send') AND app._job_access_ok(app.current_company_id()) AS can_send,
             app._collection_enabled_for(app.current_company_id()) AS enabled
    ), sources AS (
      SELECT ctx.*, i.id, i.kind, i.customer_id, i.due_date, o.open_centimes,
             coalesce(i.display_number, i.opening_ref, '') AS reference, cu.name, cu.phone, cu.active,
             pause.id AS pause_id, pause.scope, pause.reason, pause.until_on,
             manual.event_id, manual.promise_on, reminder.id AS reminder_id,
             CASE WHEN reminder.sent_at IS NULL OR manual.recorded_at >= reminder.sent_at
                  THEN manual.channel ELSE reminder.channel END AS last_channel,
             greatest(manual.recorded_at, reminder.sent_at) AS last_at
        FROM ctx
        CROSS JOIN LATERAL app.document_open('in', p_invoices, ctx.d) o
        JOIN public.invoices i ON i.company_id = ctx.c AND i.id = o.document_id
        JOIN public.customers cu ON cu.company_id = ctx.c AND cu.id = i.customer_id
        LEFT JOIN LATERAL (
          SELECT p.* FROM public.collection_pauses p
           WHERE p.company_id = ctx.c AND p.resumed_at IS NULL
             AND (p.until_on IS NULL OR p.until_on >= ctx.d)
             AND ((p.scope = 'customer' AND p.ref_id = i.customer_id) OR (p.scope = 'invoice' AND p.ref_id = i.id))
           ORDER BY (p.scope = 'invoice') DESC LIMIT 1
        ) pause ON true
        LEFT JOIN LATERAL (
          SELECT m.* FROM app.money_contacts m WHERE m.company_id = ctx.c AND m.invoice_id = i.id
           ORDER BY m.recorded_at DESC, m.event_id DESC LIMIT 1
        ) manual ON true
        LEFT JOIN LATERAL (
          SELECT r.id, r.sent_at, r.channel FROM public.collection_reminder_invoices ri
          JOIN public.collection_reminders r ON r.company_id = ctx.c AND r.id = ri.reminder_id
           WHERE ri.company_id = ctx.c AND ri.invoice_id = i.id AND r.customer_id = i.customer_id
             AND (r.channel <> 'email' OR EXISTS (
               SELECT 1 FROM public.mail_outbox mo
                WHERE mo.company_id = ctx.c AND mo.id = r.outbox_id AND mo.status = 'sent'))
           ORDER BY r.sent_at DESC, r.id DESC LIMIT 1
        ) reminder ON true
       WHERE o.open_centimes > 0 AND i.kind IN ('invoice','opening') AND i.status = 'posted'
         AND app._weekly_document_visible(ctx.c, i.id, NULL, ctx.hidden)
         AND NOT EXISTS (
           SELECT 1 FROM public.invoices cr
            WHERE cr.company_id = ctx.c AND cr.corrects_invoice_id = i.id
              AND cr.kind = 'credit_note' AND cr.status = 'posted' AND cr.invoice_date <= ctx.d
              AND NOT app._weekly_document_visible(ctx.c, cr.id, NULL, ctx.hidden)
         )
    ), eligible AS (
      SELECT s.*, CASE
        WHEN pause_id IS NOT NULL THEN 'paused'
        WHEN due_date IS NULL THEN 'undated'
        WHEN due_date >= d THEN 'not_due'
        WHEN promise_on >= d THEN 'promised'
        WHEN NOT enabled OR NOT active THEN 'disabled'
        WHEN NOT can_send THEN 'view'
        ELSE 'allowed' END AS action
      FROM sources s
    ), rows AS (
      SELECT e.*, jsonb_build_object(
        'invoiceId', id, 'customer', name, 'reference', reference, 'kind', kind,
        'openCentimes', open_centimes::text, 'dueDate', due_date,
        -- Never substitute the document_open fallback (invoice date) for a missing due date.
        'daysLate', CASE WHEN due_date IS NOT NULL THEN greatest(0, d - due_date) END,
        'pause', CASE WHEN pause_id IS NOT NULL THEN jsonb_build_object(
          'scope', scope, 'reason', reason, 'until', until_on) END,
        'lastContact', CASE WHEN last_at IS NOT NULL THEN jsonb_build_object(
          'date', (last_at AT TIME ZONE 'Africa/Casablanca')::date, 'channel', last_channel) END,
        'promiseOn', promise_on, 'action', action,
        'phone', CASE WHEN action = 'allowed' THEN nullif(btrim(phone), '') END
      ) AS data FROM eligible e
    )
    SELECT id, due_date, open_centimes, data,
           encode(sha256(convert_to(jsonb_build_array(c,u,d,customer_id,pause_id,event_id,reminder_id,data)::text, 'UTF8')), 'hex')
      FROM rows
  $$;

CREATE OR REPLACE FUNCTION app.money_receivables(p_after text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  DECLARE
    blank jsonb := jsonb_build_object('state','off','today',app.today(),'rows','[]'::jsonb,
                                      'count',0,'totalCentimes',NULL,'next',NULL);
    result jsonb;
  BEGIN
    IF NOT app._money_receivables_enabled() THEN RETURN blank; END IF;
    WITH items AS MATERIALIZED (
      SELECT r.*, row_number() OVER (ORDER BY due NULLS LAST, amount DESC, invoice) AS n
        FROM app._money_receivable_rows(NULL) r
    ), totals AS (
      SELECT count(*) AS size, sum(amount)::text AS total, string_agg(revision, '' ORDER BY n) AS versions
        FROM items
    ), pages AS MATERIALIZED (
      SELECT pos, CASE WHEN pos > 0 THEN
        encode(sha256(convert_to(digest || ':' || pos, 'UTF8')), 'hex') END AS token
      FROM (SELECT size, encode(sha256(convert_to(versions, 'UTF8')), 'hex') AS digest FROM totals) v
      CROSS JOIN LATERAL generate_series(0::bigint, v.size - 1, 25) pos
    )
    SELECT blank || jsonb_build_object('state','ready','count',t.size,'totalCentimes',t.total,'next',nxt.token,
             'rows', (SELECT jsonb_agg(proof || jsonb_build_object('revision', revision) ORDER BY n)
                        FROM items WHERE n > cur.pos AND n <= cur.pos + 25))
      INTO result FROM totals t CROSS JOIN pages cur LEFT JOIN pages nxt ON nxt.pos = cur.pos + 25
     WHERE cur.token IS NOT DISTINCT FROM p_after;
    RETURN coalesce(result, blank || jsonb_build_object('state', CASE WHEN p_after IS NULL THEN 'empty' ELSE 'stale' END));
  END
  $$;

CREATE OR REPLACE FUNCTION app.money_receivable_check(p_invoice uuid, p_revision text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('collection.send');
    IF NOT app._money_receivables_enabled() THEN RETURN '{"valid":false}'::jsonb; END IF;
    RETURN jsonb_build_object('valid', EXISTS (
      SELECT 1 FROM app._money_receivable_rows(ARRAY[p_invoice])
       WHERE invoice = p_invoice AND revision = p_revision AND proof->>'action' = 'allowed'));
  END
  $$;

CREATE OR REPLACE FUNCTION app.money_record_contact(
  p_invoice uuid, p_revision text, p_channel text, p_promise date, p_event uuid
) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    u uuid := app.current_user_id();
  BEGIN
    PERFORM app.require_permission('collection.send');
    -- Refuse even a no-op or an idempotent retry before the switch and stale-row exits.
    IF current_setting('transaction_read_only')::boolean OR NOT app._job_access_ok(c) THEN
      RAISE EXCEPTION 'account_read_only';
    END IF;
    IF NOT app._money_receivables_enabled() THEN RETURN '{"recorded":false}'::jsonb; END IF;
    IF p_event IS NULL OR p_invoice IS NULL OR p_revision IS NULL OR p_channel IS NULL
       OR p_channel NOT IN ('call','whatsapp') THEN RAISE EXCEPTION 'invalid_event'; END IF;
    -- Serialize different operators without locking an accounting document. At
    -- READ COMMITTED the next statement sees any promise just recorded by a peer.
    PERFORM pg_advisory_xact_lock(hashtextextended('money_contacts:' || c || ':' || p_invoice, 0));
    IF (app.money_receivable_check(p_invoice,p_revision)->>'valid')::boolean THEN
      IF p_promise < app.today() OR p_promise > date '9999-12-31' THEN RAISE EXCEPTION 'invalid_date'; END IF;
      INSERT INTO app.money_contacts(company_id,invoice_id,user_id,event_id,revision,channel,promise_on)
        VALUES (c,p_invoice,u,p_event,p_revision,p_channel,p_promise)
        ON CONFLICT DO NOTHING;
    END IF;
    -- A retry after a lost reply is successful only for this exact caller and event.
    RETURN jsonb_build_object('recorded', EXISTS (
      SELECT 1 FROM app.money_contacts WHERE company_id = c AND user_id = u AND event_id = p_event
       AND invoice_id = p_invoice AND revision = p_revision AND channel = p_channel
       AND promise_on IS NOT DISTINCT FROM p_promise));
  END
  $$;

ALTER FUNCTION app._money_receivables_enabled() OWNER TO app_owner;
ALTER FUNCTION app._money_receivable_rows(uuid[]) OWNER TO app_owner;
ALTER FUNCTION app.money_receivables(text) OWNER TO app_owner;
ALTER FUNCTION app.money_receivable_check(uuid,text) OWNER TO app_owner;
ALTER FUNCTION app.money_record_contact(uuid,text,text,date,uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._money_receivables_enabled(), app._money_receivable_rows(uuid[]),
  app.money_receivables(text), app.money_receivable_check(uuid,text),
  app.money_record_contact(uuid,text,text,date,uuid) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.money_receivables(text), app.money_receivable_check(uuid,text),
  app.money_record_contact(uuid,text,text,date,uuid) TO app_user;

-- Preserve the strict weekly response for existing clients. Read the brief first so its
-- access, rollout and channel checks run in the same snapshot as the optional counts.
CREATE OR REPLACE FUNCTION app.money_finance_weekly_status(p_include_progress boolean) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  DECLARE
    brief jsonb := app.money_finance_weekly();
    c uuid;
    d date;
    hidden uuid[];
    owner_access boolean;
    can_in boolean;
    can_out boolean;
    invoices_seen int;
    instruments_seen int;
  BEGIN
    IF p_include_progress IS NOT TRUE OR brief->>'state' IS DISTINCT FROM 'learning' THEN
      RETURN brief;
    END IF;
    c := app.current_company_id();
    d := app.today();
    hidden := app.hidden_stock_locations();
    owner_access := app.is_owner();
    can_in := app.has_permission('payments.view');
    can_out := app.has_permission('supplier_payments.view');

    -- Mirror the bounded history gates in 1524 (owner) and 1528 (finance).
    -- A null count means this route is unavailable. An opening balance is not an invoice.
    IF can_in AND app.has_permission('sales.view') THEN
      SELECT count(*)::int INTO invoices_seen FROM (
        SELECT 1 FROM public.invoices i
         WHERE i.company_id = c AND i.kind = 'invoice' AND i.status = 'posted' AND i.invoice_date <= d
           AND CASE WHEN owner_access THEN app._weekly_document_visible(c, i.id, NULL, hidden)
                    ELSE app._finance_document_visible(c, d, i.id, NULL, hidden) END
         LIMIT 5
      ) eligible;
    END IF;
    IF (can_in OR can_out) AND EXISTS (
      SELECT 1 FROM public.companies co WHERE co.id = c AND co.plan_tier IN ('pro','marches')
    ) THEN
      SELECT count(*)::int INTO instruments_seen FROM (
        SELECT 1 FROM public.payments p
         WHERE p.company_id = c AND p.method IN ('cheque','lcn') AND p.status <> 'cancelled' AND p.paid_on <= d
           AND ((p.direction = 'in' AND can_in) OR (p.direction = 'out' AND can_out))
           AND CASE WHEN owner_access THEN app._weekly_payment_visible(c, p.id, hidden)
                    ELSE app._finance_payment_visible(c, d, p.id, hidden) END
         LIMIT 2
      ) eligible;
    END IF;
    RETURN brief || jsonb_build_object('progress', jsonb_build_object(
      'invoices', invoices_seen, 'instruments', instruments_seen));
  END
  $$;
ALTER FUNCTION app.money_finance_weekly_status(boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.money_finance_weekly_status(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.money_finance_weekly_status(boolean) TO app_user;

-- Weekly balances survive a promise or a pause. Only attach a separate contact
-- revision for eligible invoices on this authorized page, in one bounded read.
CREATE OR REPLACE FUNCTION app.money_finance_weekly_actions(
  p_key text, p_revision text, p_cursor text, p_include_reminders boolean
) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  DECLARE
    page jsonb := app.money_finance_weekly_rows(p_key, p_revision, p_cursor);
    ids uuid[];
    items jsonb;
  BEGIN
    IF p_include_reminders IS NOT TRUE OR p_key <> 'late' OR (page->>'stale')::boolean
       OR NOT app.has_permission('collection.view') OR NOT app.has_permission('collection.send') THEN
      RETURN page;
    END IF;
    IF NOT app._money_receivables_enabled() THEN RETURN page; END IF;
    SELECT array_agg((item->>'id')::uuid) INTO ids
      FROM jsonb_array_elements(page->'rows') item WHERE item->>'source' = 'invoice';
    IF ids IS NULL THEN RETURN page; END IF;
    SELECT jsonb_agg(CASE WHEN r.revision IS NULL THEN item
                          ELSE item || jsonb_build_object('reminderRevision', r.revision) END ORDER BY pos)
      INTO items
      FROM jsonb_array_elements(page->'rows') WITH ORDINALITY AS entries(item, pos)
      LEFT JOIN app._money_receivable_rows(ids) r
        ON r.invoice = (item->>'id')::uuid AND r.proof->>'action' = 'allowed'
       AND r.amount::text = item->>'centimes' AND r.due = (item->>'dueDate')::date;
    RETURN page || jsonb_build_object('rows', items);
  END
  $$;
ALTER FUNCTION app.money_finance_weekly_actions(text,text,text,boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.money_finance_weekly_actions(text,text,text,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.money_finance_weekly_actions(text,text,text,boolean) TO app_user;
