-- 0167: cheques / LCN portfolio, bank deposit slip, customer statement, late supplier bills (plan
-- 2026-11-18-plan-wholesale.md §3 last paragraph, §4 "0092_instrument_portfolio" — numbered 0167 by the
-- lead —, slice G5). REVIEW STOP (money). No existing function is restated; the payment status path of
-- 0035 / 0055 (app.set_payment_status) is CALLED, not copied. No new permission code.
--
-- payments.due_date (0033) stays as it is ("date d'encaissement convenue", never "garantie").
-- Cash deposits are not in v1: a slip holds cheques and LCN only.
--
-- 1. TABLES (company wall by composite FKs; RLS read = own company + payments.view; no direct write; audited):
--      bank_deposits       status draft | done | cancelled; bank_name / bank_account text (no bank-account
--                          table exists; default = company_legal_details); deposited_on; total_centimes;
--                          REM-YYYY-NNNN given ONLY at done (counter 'bank_deposit' of 0003, year of the
--                          deposit day). Prefix built here, NOT via app._doc_prefix (other slices restate it).
--      bank_deposit_lines  one payment each, amount copied; `released` when the draft is cancelled.
--                          Partial unique index: one live line per payment.
-- 2. A slip line (app._deposit_check, at save and again at done; else instrument_unavailable 409):
--    direction in, cheque / LCN, status recorded, on no live line of another slip. Unknown -> not_found.
-- 3. Writes (payments.record): save_bank_deposit(jsonb), cancel_bank_deposit(id) (draft only),
--    bank_deposit_done_once(event, id, day): 0047 event kind 'bank_deposit_done'; not draft ->
--    already_decided; no line -> empty_document; each payment -> app.set_payment_status(.., 'deposited', day).
-- 4. Reads: instruments_portfolio(jsonb), bank_deposit_get(id), customer_statement(customer, from, to),
--    late_supplier_bills(as_of, from).
--    instruments_portfolio: ONE direction per call (in = payments.view, out = supplier_payments.view);
--    "week" / "late" = still pending (recorded or deposited) with the agreed day this ISO week / before
--    as_of; "bounced" = bounced. days_late is set for pending ones only.
--    customer_statement: posted invoices / openings (debit), posted credit notes (credit), every
--    payment in on its paid_on (credit), and a reversal line (debit) on the day a payment was bounced /
--    cancelled. Running balance in centimes, opening = everything before p_from.
--    late_supplier_bills: confirmed bills / openings whose days from the invoice date to the day they
--    were settled (or to as_of while open) are MORE than late_bill_days_first; band over_second when
--    more than late_bill_days_second. No fine, no rate: a list for the accountant.
-- Chatter type bank_deposit (0087) is NOT wired (app.chatter_require is not restated, lead ruling).
-- 5. Settings companies.late_bill_days_first (60) / _second (120); app.set_late_bill_days (company.edit).

ALTER TABLE public.companies ADD COLUMN late_bill_days_first integer NOT NULL DEFAULT 60;
ALTER TABLE public.companies ADD COLUMN late_bill_days_second integer NOT NULL DEFAULT 120;
ALTER TABLE public.companies ADD CONSTRAINT companies_late_bill_days CHECK (
  late_bill_days_first BETWEEN 1 AND 3650 AND late_bill_days_second BETWEEN 1 AND 3650
  AND late_bill_days_first < late_bill_days_second);
GRANT SELECT (late_bill_days_first, late_bill_days_second) ON public.companies TO app_user;

CREATE FUNCTION app.set_late_bill_days(p_first integer, p_second integer) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('company.edit');
    IF p_first IS NULL OR p_second IS NULL OR p_first < 1 OR p_second > 3650 OR p_first >= p_second THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.companies SET late_bill_days_first = p_first, late_bill_days_second = p_second
     WHERE id = app.current_company_id()
       AND (late_bill_days_first, late_bill_days_second) IS DISTINCT FROM (p_first, p_second);
  END
  $$;

CREATE TABLE public.bank_deposits (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL REFERENCES public.companies (id),
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'done', 'cancelled')),
  number         integer CHECK (number >= 1),
  year           integer,
  display_number text,
  bank_name      text CHECK (bank_name IS NULL OR (btrim(bank_name) <> '' AND length(bank_name) <= 100)),
  bank_account   text CHECK (bank_account IS NULL OR (btrim(bank_account) <> '' AND length(bank_account) <= 60)),
  deposited_on   date,
  total_centimes bigint NOT NULL DEFAULT 0 CHECK (total_centimes >= 0),
  note           text CHECK (note IS NULL OR (btrim(note) <> '' AND length(note) <= 500)),
  created_by     uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  done_by        uuid,
  done_at        timestamptz,
  cancelled_by   uuid,
  cancelled_at   timestamptz,
  UNIQUE (company_id, id),
  UNIQUE (company_id, year, number),
  CHECK ((number IS NULL) = (year IS NULL) AND (number IS NULL) = (display_number IS NULL)),
  CHECK ((status = 'done') = (number IS NOT NULL)),
  CHECK ((status = 'done') = (done_by IS NOT NULL AND done_at IS NOT NULL)),
  CHECK (status <> 'done' OR deposited_on IS NOT NULL),
  CHECK ((status = 'cancelled') = (cancelled_by IS NOT NULL AND cancelled_at IS NOT NULL)),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, done_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, cancelled_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX bank_deposits_company_idx ON public.bank_deposits (company_id, status, created_at);

CREATE TABLE public.bank_deposit_lines (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies (id),
  bank_deposit_id uuid NOT NULL,
  payment_id      uuid NOT NULL,
  amount_centimes bigint NOT NULL CHECK (amount_centimes > 0),
  released        boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, bank_deposit_id) REFERENCES public.bank_deposits (company_id, id),
  FOREIGN KEY (company_id, payment_id) REFERENCES public.payments (company_id, id)
);
CREATE INDEX bank_deposit_lines_slip_idx ON public.bank_deposit_lines (company_id, bank_deposit_id);
CREATE UNIQUE INDEX bank_deposit_lines_one_live ON public.bank_deposit_lines (company_id, payment_id) WHERE NOT released;

DO $$
DECLARE
  tb text;
BEGIN
  FOREACH tb IN ARRAY ARRAY['bank_deposits', 'bank_deposit_lines'] LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO app_owner', tb);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tb);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC', tb);
    EXECUTE format('GRANT SELECT ON public.%I TO app_user', tb);
    EXECUTE format('CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION app.audit_row()', tb);
  END LOOP;
END $$;

CREATE POLICY bank_deposits_select ON public.bank_deposits FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payments.view')));
CREATE POLICY bank_deposit_lines_select ON public.bank_deposit_lines FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payments.view')));

CREATE FUNCTION app._deposit_check(p_payment_id uuid, p_slip uuid) RETURNS public.payments
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    p public.payments%ROWTYPE;
  BEGIN
    SELECT * INTO p FROM public.payments x WHERE x.company_id = app.current_company_id() AND x.id = p_payment_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p.direction <> 'in' OR p.method NOT IN ('cheque', 'lcn') OR p.status <> 'recorded' THEN
      RAISE EXCEPTION 'instrument_unavailable';
    END IF;
    IF EXISTS (SELECT 1 FROM public.bank_deposit_lines l
                WHERE l.company_id = p.company_id AND l.payment_id = p.id AND NOT l.released
                  AND l.bank_deposit_id IS DISTINCT FROM p_slip) THEN
      RAISE EXCEPTION 'instrument_unavailable';
    END IF;
    RETURN p;
  END
  $$;

CREATE FUNCTION app.save_bank_deposit(p jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_id uuid;
    v_status text;
    v_ids uuid[];
    v_pid uuid;
    pay public.payments%ROWTYPE;
    v_bank text;
    v_account text;
    v_on date;
    v_note text;
  BEGIN
    PERFORM app.require_permission('payments.record');
    IF p IS NULL OR jsonb_typeof(p) <> 'object'
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(p) k WHERE k NOT IN ('id', 'bank_name', 'bank_account', 'deposited_on', 'note', 'payment_ids'))
       OR (p ? 'payment_ids' AND jsonb_typeof(p -> 'payment_ids') <> 'array') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    BEGIN
      v_ids := coalesce(ARRAY(SELECT x::uuid FROM jsonb_array_elements_text(coalesce(p -> 'payment_ids', '[]'::jsonb)) x), '{}');
      v_on := (p ->> 'deposited_on')::date;
      v_id := (p ->> 'id')::uuid;
    EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow OR invalid_datetime_format THEN
      RAISE EXCEPTION 'invalid_event';
    END;
    IF cardinality(v_ids) > 500 OR cardinality(v_ids) <> (SELECT count(DISTINCT x) FROM unnest(v_ids) x) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_bank := nullif(btrim(p ->> 'bank_name'), '');
    v_account := nullif(btrim(p ->> 'bank_account'), '');
    v_note := nullif(btrim(p ->> 'note'), '');
    IF length(v_bank) > 100 OR length(v_account) > 60 OR length(v_note) > 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_id IS NULL THEN
      IF NOT (p ? 'bank_name') THEN
        SELECT nullif(btrim(d.bank_name), '') INTO v_bank FROM public.company_legal_details d WHERE d.company_id = v_company;
      END IF;
      IF NOT (p ? 'bank_account') THEN
        SELECT nullif(btrim(d.bank_account), '') INTO v_account FROM public.company_legal_details d WHERE d.company_id = v_company;
      END IF;
      INSERT INTO public.bank_deposits (company_id, bank_name, bank_account, deposited_on, note, created_by)
      VALUES (v_company, left(v_bank, 100), left(v_account, 60), v_on, v_note, app.current_user_id())
      RETURNING id INTO v_id;
    ELSE
      SELECT d.status INTO v_status FROM public.bank_deposits d WHERE d.company_id = v_company AND d.id = v_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF v_status <> 'draft' THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      UPDATE public.bank_deposits d
         SET bank_name = CASE WHEN p ? 'bank_name' THEN v_bank ELSE d.bank_name END,
             bank_account = CASE WHEN p ? 'bank_account' THEN v_account ELSE d.bank_account END,
             deposited_on = CASE WHEN p ? 'deposited_on' THEN v_on ELSE d.deposited_on END,
             note = CASE WHEN p ? 'note' THEN v_note ELSE d.note END
       WHERE d.id = v_id;
    END IF;
    IF p ? 'payment_ids' OR (p ->> 'id') IS NULL THEN
      PERFORM 1 FROM public.payments x WHERE x.company_id = v_company AND x.id = ANY (v_ids) ORDER BY x.id FOR UPDATE;
      DELETE FROM public.bank_deposit_lines l WHERE l.company_id = v_company AND l.bank_deposit_id = v_id;
      FOREACH v_pid IN ARRAY v_ids LOOP
        pay := app._deposit_check(v_pid, v_id);
        INSERT INTO public.bank_deposit_lines (company_id, bank_deposit_id, payment_id, amount_centimes)
        VALUES (v_company, v_id, pay.id, pay.amount_centimes);
      END LOOP;
      UPDATE public.bank_deposits d
         SET total_centimes = coalesce((SELECT sum(l.amount_centimes) FROM public.bank_deposit_lines l
                                         WHERE l.company_id = v_company AND l.bank_deposit_id = v_id AND NOT l.released), 0)
       WHERE d.id = v_id;
    END IF;
    RETURN v_id;
  END
  $$;

CREATE FUNCTION app.cancel_bank_deposit(p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_status text;
  BEGIN
    PERFORM app.require_permission('payments.record');
    SELECT d.status INTO v_status FROM public.bank_deposits d WHERE d.company_id = v_company AND d.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status <> 'draft' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    UPDATE public.bank_deposit_lines l SET released = true
     WHERE l.company_id = v_company AND l.bank_deposit_id = p_id AND NOT l.released;
    UPDATE public.bank_deposits
       SET status = 'cancelled', cancelled_by = app.current_user_id(), cancelled_at = now()
     WHERE id = p_id;
  END
  $$;

CREATE FUNCTION app.bank_deposit_done_once(p_event uuid, p_id uuid, p_on date) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v uuid;
    h text;
    d public.bank_deposits%ROWTYPE;
    l record;
    pay public.payments%ROWTYPE;
    v_year integer;
    v_number integer;
    v_total bigint := 0;
  BEGIN
    PERFORM app.require_permission('payments.record');
    h := md5(jsonb_build_array(p_id, p_on)::text);
    v := app._event_begin(p_event, 'bank_deposit_done', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT * INTO d FROM public.bank_deposits x WHERE x.company_id = v_company AND x.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF d.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF p_on IS NULL OR p_on > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.bank_deposit_lines x WHERE x.company_id = v_company AND x.bank_deposit_id = p_id AND NOT x.released) THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    PERFORM 1 FROM public.payments x
      JOIN public.bank_deposit_lines y ON y.company_id = x.company_id AND y.payment_id = x.id
     WHERE y.company_id = v_company AND y.bank_deposit_id = p_id AND NOT y.released
     ORDER BY x.id FOR UPDATE OF x;
    FOR l IN SELECT y.payment_id FROM public.bank_deposit_lines y
              WHERE y.company_id = v_company AND y.bank_deposit_id = p_id AND NOT y.released ORDER BY y.payment_id LOOP
      pay := app._deposit_check(l.payment_id, p_id);
      PERFORM app.set_payment_status(pay.id, 'deposited', p_on);
      v_total := v_total + pay.amount_centimes;
    END LOOP;
    v_year := extract(year FROM p_on)::integer;
    v_number := app.next_document_number(v_company, 'bank_deposit', v_year);
    UPDATE public.bank_deposits
       SET status = 'done', number = v_number, year = v_year,
           display_number = 'REM-' || v_year::text || '-' || lpad(v_number::text, greatest(4, length(v_number::text)), '0'),
           deposited_on = p_on, total_centimes = v_total, done_by = app.current_user_id(), done_at = now()
     WHERE id = p_id;
    RETURN app._event_end(p_event, 'bank_deposit_done', h, p_id);
  END
  $$;

CREATE FUNCTION app.instruments_portfolio(p jsonb)
  RETURNS TABLE (payment_id uuid, direction text, method app.payment_method, year integer, number integer,
                 instrument_number text, bank_name text, drawer_name text, amount_centimes bigint, paid_on date,
                 due_date date, agreed_due_date date, status app.payment_status, status_changed_on date,
                 partner_id uuid, partner_name text, days_late integer, bank_deposit_id uuid,
                 bank_deposit_status text, bank_deposit_number text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_dir text;
    v_due text;
    v_as_of date;
    v_statuses app.payment_status[];
    v_customer uuid;
    v_supplier uuid;
    v_depositable boolean;
    v_week_end date;
  BEGIN
    PERFORM app.require_member();
    IF p IS NULL OR jsonb_typeof(p) <> 'object'
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(p) k
                   WHERE k NOT IN ('direction', 'statuses', 'due', 'customer_id', 'supplier_id', 'depositable', 'as_of')) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_dir := coalesce(p ->> 'direction', 'in');
    IF v_dir = 'in' THEN
      PERFORM app.require_permission('payments.view');
    ELSIF v_dir = 'out' THEN
      PERFORM app.require_permission('supplier_payments.view');
    ELSE
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_due := p ->> 'due';
    IF v_due IS NOT NULL AND v_due NOT IN ('week', 'late', 'bounced') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    BEGIN
      v_as_of := coalesce((p ->> 'as_of')::date, app.today());
      v_customer := (p ->> 'customer_id')::uuid;
      v_supplier := (p ->> 'supplier_id')::uuid;
      v_depositable := coalesce((p ->> 'depositable')::boolean, false);
      IF p ? 'statuses' AND jsonb_typeof(p -> 'statuses') = 'array' THEN
        v_statuses := ARRAY(SELECT x::app.payment_status FROM jsonb_array_elements_text(p -> 'statuses') x);
      ELSIF p ? 'statuses' AND jsonb_typeof(p -> 'statuses') <> 'null' THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow OR invalid_datetime_format OR invalid_parameter_value THEN
      RAISE EXCEPTION 'invalid_event';
    END;
    v_week_end := v_as_of + (7 - extract(isodow FROM v_as_of)::integer);
    RETURN QUERY
      SELECT x.id, x.direction, x.method, x.year, x.number, x.instrument_number, x.bank_name, x.drawer_name,
             x.amount_centimes, x.paid_on, coalesce(x.due_date, x.paid_on), x.due_date, x.status, x.status_changed_on,
             coalesce(x.customer_id, x.supplier_id), coalesce(c.name, s.name),
             CASE WHEN x.status IN ('recorded', 'deposited') AND coalesce(x.due_date, x.paid_on) < v_as_of
                  THEN v_as_of - coalesce(x.due_date, x.paid_on) END,
             b.id, b.status, b.display_number
        FROM public.payments x
        LEFT JOIN public.customers c ON c.company_id = x.company_id AND c.id = x.customer_id
        LEFT JOIN public.suppliers s ON s.company_id = x.company_id AND s.id = x.supplier_id
        LEFT JOIN public.bank_deposit_lines bl ON bl.company_id = x.company_id AND bl.payment_id = x.id AND NOT bl.released
        LEFT JOIN public.bank_deposits b ON b.company_id = bl.company_id AND b.id = bl.bank_deposit_id
       WHERE x.company_id = app.current_company_id() AND x.direction = v_dir AND x.method IN ('cheque', 'lcn')
         AND (v_statuses IS NULL OR x.status = ANY (v_statuses))
         AND (v_customer IS NULL OR x.customer_id = v_customer)
         AND (v_supplier IS NULL OR x.supplier_id = v_supplier)
         AND (NOT v_depositable OR (x.direction = 'in' AND x.status = 'recorded' AND bl.id IS NULL))
         AND (v_due IS NULL
              OR (v_due = 'week' AND x.status IN ('recorded', 'deposited') AND coalesce(x.due_date, x.paid_on) BETWEEN v_as_of AND v_week_end)
              OR (v_due = 'late' AND x.status IN ('recorded', 'deposited') AND coalesce(x.due_date, x.paid_on) < v_as_of)
              OR (v_due = 'bounced' AND x.status = 'bounced'))
       ORDER BY coalesce(x.due_date, x.paid_on), x.year, x.number;
  END
  $$;

CREATE FUNCTION app.bank_deposit_get(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r jsonb;
  BEGIN
    PERFORM app.require_permission('payments.view');
    SELECT jsonb_build_object(
             'id', d.id, 'status', d.status, 'displayNumber', d.display_number, 'bankName', d.bank_name,
             'bankAccount', d.bank_account, 'depositedOn', d.deposited_on, 'totalCentimes', d.total_centimes, 'note', d.note,
             'createdAtLocal', app.casablanca_local(d.created_at), 'doneAtLocal', app.casablanca_local(d.done_at),
             'cancelledAtLocal', app.casablanca_local(d.cancelled_at),
             'lines', coalesce((
               SELECT jsonb_agg(jsonb_build_object(
                        'paymentId', x.id, 'method', x.method, 'instrumentNumber', x.instrument_number, 'bankName', x.bank_name,
                        'drawerName', x.drawer_name, 'dueDate', x.due_date, 'paidOn', x.paid_on,
                        'amountCentimes', l.amount_centimes, 'status', x.status,
                        'customerId', x.customer_id, 'customerName', c.name)
                      ORDER BY coalesce(x.due_date, x.paid_on), x.year, x.number)
                 FROM public.bank_deposit_lines l
                 JOIN public.payments x ON x.company_id = l.company_id AND x.id = l.payment_id
                 JOIN public.customers c ON c.company_id = x.company_id AND c.id = x.customer_id
                WHERE l.company_id = d.company_id AND l.bank_deposit_id = d.id
                  AND (NOT l.released OR d.status = 'cancelled')), '[]'::jsonb))
      INTO r
      FROM public.bank_deposits d
     WHERE d.company_id = app.current_company_id() AND d.id = p_id;
    IF r IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN r;
  END
  $$;

CREATE FUNCTION app.customer_statement(p_customer_id uuid, p_from date, p_to date) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_name text;
    v_opening bigint;
    v_lines jsonb;
    v_closing bigint;
  BEGIN
    PERFORM app.require_permission('payments.view');
    IF p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    SELECT c.name INTO v_name FROM public.customers c WHERE c.company_id = v_company AND c.id = p_customer_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    WITH mv AS (
      SELECT i.invoice_date AS on_day, CASE WHEN i.kind = 'credit_note' THEN 2 ELSE 1 END AS ord, i.kind::text AS kind,
             i.id AS document_id, i.display_number AS number, NULL::app.payment_method AS method, NULL::text AS instrument_number,
             NULL::app.payment_status AS payment_status, i.due_date,
             CASE WHEN i.kind = 'credit_note' THEN 0 ELSE i.ttc_centimes END AS debit,
             CASE WHEN i.kind = 'credit_note' THEN i.ttc_centimes ELSE 0 END AS credit,
             coalesce(i.year, 0) AS y, coalesce(i.number, 0) AS n, i.created_at AS at
        FROM public.invoices i
       WHERE i.company_id = v_company AND i.customer_id = p_customer_id AND i.status = 'posted'
         AND i.kind IN ('invoice', 'opening', 'credit_note') AND i.invoice_date <= p_to
      UNION ALL
      SELECT x.paid_on, 3, 'payment', x.id, x.year::text || '-' || lpad(x.number::text, 4, '0'), x.method, x.instrument_number,
             x.status, x.due_date, 0, x.amount_centimes, x.year, x.number, x.created_at
        FROM public.payments x
       WHERE x.company_id = v_company AND x.direction = 'in' AND x.customer_id = p_customer_id AND x.paid_on <= p_to
      UNION ALL
      SELECT h.on_day, 4, CASE WHEN h.status = 'bounced' THEN 'payment_bounced' ELSE 'payment_cancelled' END, x.id,
             x.year::text || '-' || lpad(x.number::text, 4, '0'), x.method, x.instrument_number, x.status, x.due_date,
             x.amount_centimes, 0, x.year, x.number, h.changed_at
        FROM public.payments x
        CROSS JOIN LATERAL (
          SELECT y.on_day, y.status, y.changed_at FROM public.payment_status_history y
           WHERE y.company_id = x.company_id AND y.payment_id = x.id AND y.status IN ('bounced', 'cancelled')
           ORDER BY y.on_day, y.seq LIMIT 1) h
       WHERE x.company_id = v_company AND x.direction = 'in' AND x.customer_id = p_customer_id AND h.on_day <= p_to
    ),
    opening AS (SELECT coalesce(sum(m.debit - m.credit), 0)::bigint AS v FROM mv m WHERE m.on_day < p_from),
    period AS (
      SELECT m.*, (SELECT o.v FROM opening o)
                  + sum(m.debit - m.credit) OVER (ORDER BY m.on_day, m.ord, m.y, m.n, m.at, m.document_id
                                                  ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS balance
        FROM mv m WHERE m.on_day >= p_from
    )
    SELECT (SELECT o.v FROM opening o),
           coalesce(jsonb_agg(jsonb_build_object(
             'date', p.on_day, 'kind', p.kind, 'documentId', p.document_id, 'number', p.number, 'method', p.method,
             'instrumentNumber', p.instrument_number, 'paymentStatus', p.payment_status, 'dueDate', p.due_date,
             'debitCentimes', p.debit, 'creditCentimes', p.credit, 'balanceCentimes', p.balance::bigint)
             ORDER BY p.on_day, p.ord, p.y, p.n, p.at, p.document_id), '[]'::jsonb)
      INTO v_opening, v_lines
      FROM period p;
    v_closing := v_opening + coalesce((SELECT sum((e ->> 'debitCentimes')::bigint - (e ->> 'creditCentimes')::bigint)
                                         FROM jsonb_array_elements(v_lines) e), 0);
    RETURN jsonb_build_object('customerId', p_customer_id, 'customerName', v_name, 'from', p_from, 'to', p_to,
                              'openingCentimes', v_opening, 'closingCentimes', v_closing, 'lines', v_lines);
  END
  $$;

CREATE FUNCTION app.late_supplier_bills(p_as_of date, p_from date DEFAULT NULL)
  RETURNS TABLE (bill_id uuid, kind text, supplier_id uuid, supplier_name text, supplier_ref text, year integer, number integer,
                 invoice_date date, due_date date, total_centimes bigint, open_centimes bigint, settled_on date,
                 days_to_pay integer, band text, first_days integer, second_days integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_first integer;
    v_second integer;
  BEGIN
    PERFORM app.require_permission('supplier_payments.view');
    IF p_as_of IS NULL OR (p_from IS NOT NULL AND p_from > p_as_of) THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    SELECT c.late_bill_days_first, c.late_bill_days_second INTO v_first, v_second FROM public.companies c WHERE c.id = v_company;
    RETURN QUERY
      WITH r AS (SELECT * FROM app._document_open_rows('out', NULL, p_as_of)),
      b AS (
        SELECT s.id, s.kind::text AS kind, s.supplier_id, s.supplier_ref, s.year, s.number, s.invoice_date, s.due_date,
               r.total_centimes, r.open_centimes,
               CASE WHEN r.open_centimes <= 0 THEN coalesce(greatest(
                 (SELECT max(x.paid_on) FROM public.payment_allocations a
                    JOIN public.payments x ON x.company_id = a.company_id AND x.id = a.payment_id
                    CROSS JOIN LATERAL (
                      SELECT y.status FROM public.payment_status_history y
                       WHERE y.company_id = x.company_id AND y.payment_id = x.id AND y.on_day <= p_as_of
                       ORDER BY y.on_day DESC, y.seq DESC LIMIT 1) hs
                   WHERE a.company_id = s.company_id AND a.supplier_invoice_id = s.id AND x.paid_on <= p_as_of
                     AND (a.released_at IS NULL OR a.released_on > p_as_of) AND hs.status NOT IN ('bounced', 'cancelled')),
                 (SELECT max(cn.invoice_date) FROM public.supplier_invoices cn
                   WHERE cn.company_id = s.company_id AND cn.corrects_id = s.id AND cn.kind = 'credit_note'
                     AND cn.status = 'confirmed' AND cn.invoice_date <= p_as_of)), s.invoice_date) END AS settled_on
          FROM r
          JOIN public.supplier_invoices s ON s.company_id = v_company AND s.id = r.document_id
         WHERE p_from IS NULL OR s.invoice_date >= p_from
      )
      SELECT b.id, b.kind, b.supplier_id, sp.name, b.supplier_ref, b.year, b.number, b.invoice_date, b.due_date,
             b.total_centimes, greatest(b.open_centimes, 0)::bigint, b.settled_on,
             (coalesce(b.settled_on, p_as_of) - b.invoice_date)::integer,
             CASE WHEN coalesce(b.settled_on, p_as_of) - b.invoice_date > v_second THEN 'over_second' ELSE 'over_first' END,
             v_first, v_second
        FROM b
        JOIN public.suppliers sp ON sp.company_id = v_company AND sp.id = b.supplier_id
       WHERE coalesce(b.settled_on, p_as_of) - b.invoice_date > v_first
       ORDER BY coalesce(b.settled_on, p_as_of) - b.invoice_date DESC, b.invoice_date, b.id;
  END
  $$;

ALTER FUNCTION app.set_late_bill_days(integer, integer) OWNER TO app_owner;
ALTER FUNCTION app._deposit_check(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.save_bank_deposit(jsonb) OWNER TO app_owner;
ALTER FUNCTION app.cancel_bank_deposit(uuid) OWNER TO app_owner;
ALTER FUNCTION app.bank_deposit_done_once(uuid, uuid, date) OWNER TO app_owner;
ALTER FUNCTION app.instruments_portfolio(jsonb) OWNER TO app_owner;
ALTER FUNCTION app.bank_deposit_get(uuid) OWNER TO app_owner;
ALTER FUNCTION app.customer_statement(uuid, date, date) OWNER TO app_owner;
ALTER FUNCTION app.late_supplier_bills(date, date) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app.set_late_bill_days(integer, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._deposit_check(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.save_bank_deposit(jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.cancel_bank_deposit(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.bank_deposit_done_once(uuid, uuid, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.instruments_portfolio(jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.bank_deposit_get(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.customer_statement(uuid, date, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.late_supplier_bills(date, date) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.set_late_bill_days(integer, integer) TO app_user;
GRANT EXECUTE ON FUNCTION app.save_bank_deposit(jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.cancel_bank_deposit(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.bank_deposit_done_once(uuid, uuid, date) TO app_user;
GRANT EXECUTE ON FUNCTION app.instruments_portfolio(jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.bank_deposit_get(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.customer_statement(uuid, date, date) TO app_user;
GRANT EXECUTE ON FUNCTION app.late_supplier_bills(date, date) TO app_user;
