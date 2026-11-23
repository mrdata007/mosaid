-- Legal characteristics live on the owning Mosaid records. The payment snapshot
-- carries only the dated facts and calculated centimes for that allocation.
-- Published PR #9 previews already have these columns, constraints and indexes.
-- Their domain-typed columns enforce the same value sets as the fresh-install checks.
DO $install$
BEGIN
  IF EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='0328') THEN RETURN; END IF;
  CREATE DOMAIN app.cgi_party_kind AS text CHECK (VALUE IN
   ('PRIVATE_ASSUJETTI','PUBLIC_ENTITY','LARGE_CORP_ASSUJETTI','CREDIT_INSTITUTION','INSURER','INDIVIDUAL_SUPPLIER','OTHER'));
  ALTER DOMAIN app.cgi_party_kind OWNER TO app_owner;
  -- Plain text with constant defaults keeps PostgreSQL's fast ADD COLUMN path.
  -- The defaults already satisfy the new checks, which enforce all subsequent writes.
  ALTER TABLE public.companies
    ADD COLUMN cgi_kind text NOT NULL DEFAULT 'PRIVATE_ASSUJETTI',
    ADD COLUMN cgi_public_procurement boolean NOT NULL DEFAULT true,
    ADD COLUMN cgi_turnover_centimes bigint,
    ADD COLUMN tax_certificate_date date,
    ADD CONSTRAINT companies_cgi_kind_check CHECK (cgi_kind IN
      ('PRIVATE_ASSUJETTI','PUBLIC_ENTITY','LARGE_CORP_ASSUJETTI','CREDIT_INSTITUTION','INSURER','INDIVIDUAL_SUPPLIER','OTHER')) NOT VALID,
    ADD CONSTRAINT companies_cgi_turnover_centimes_check CHECK (cgi_turnover_centimes>=0) NOT VALID;
  ALTER TABLE public.customers
    ADD COLUMN cgi_kind text NOT NULL DEFAULT 'PRIVATE_ASSUJETTI',
    ADD COLUMN cgi_public_procurement boolean NOT NULL DEFAULT true,
    ADD COLUMN cgi_turnover_centimes bigint,
    ADD CONSTRAINT customers_cgi_kind_check CHECK (cgi_kind IN
      ('PRIVATE_ASSUJETTI','PUBLIC_ENTITY','LARGE_CORP_ASSUJETTI','CREDIT_INSTITUTION','INSURER','INDIVIDUAL_SUPPLIER','OTHER')) NOT VALID,
    ADD CONSTRAINT customers_cgi_turnover_centimes_check CHECK (cgi_turnover_centimes>=0) NOT VALID;
  ALTER TABLE public.suppliers
    ADD COLUMN cgi_kind text NOT NULL DEFAULT 'PRIVATE_ASSUJETTI',
    ADD CONSTRAINT suppliers_cgi_kind_check CHECK (cgi_kind IN
      ('PRIVATE_ASSUJETTI','PUBLIC_ENTITY','LARGE_CORP_ASSUJETTI','CREDIT_INSTITUTION','INSURER','INDIVIDUAL_SUPPLIER','OTHER')) NOT VALID;

  CREATE DOMAIN app.cgi_operation AS text CHECK (VALUE IN ('GOODS','EQUIPMENT_WORKS','LISTED_SERVICE'));
  ALTER DOMAIN app.cgi_operation OWNER TO app_owner;
  ALTER TABLE public.invoices
    ADD COLUMN cgi_operation text NOT NULL DEFAULT 'GOODS',
    ADD CONSTRAINT invoices_cgi_operation_check CHECK (cgi_operation IN ('GOODS','EQUIPMENT_WORKS','LISTED_SERVICE')) NOT VALID;
  ALTER TABLE public.supplier_invoices
    ADD COLUMN cgi_operation text NOT NULL DEFAULT 'GOODS',
    ADD CONSTRAINT supplier_invoices_cgi_operation_check CHECK (cgi_operation IN ('GOODS','EQUIPMENT_WORKS','LISTED_SERVICE')) NOT VALID;
  ALTER TABLE public.payment_allocations ADD COLUMN fiscal_evidence jsonb;
  ALTER TABLE public.ledger_vat_withholdings ADD COLUMN settlement_allocation_id uuid,
    ADD FOREIGN KEY (company_id,settlement_allocation_id) REFERENCES public.payment_allocations(company_id,id),
    ADD UNIQUE (company_id,settlement_allocation_id);
  CREATE INDEX payments_fiscal_supplier_month ON public.payments(company_id,supplier_id,paid_on) WHERE direction='out';
  CREATE INDEX payments_fiscal_customer_month ON public.payments(company_id,customer_id,paid_on) WHERE direction='in';
END
$install$;

-- The owning record still carries the current ARF. Keep only displaced
-- dates here, so an upgrade requires no rewrite or scan of the owning tables.
CREATE TABLE IF NOT EXISTS app.cgi_arf_history (
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  supplier_id uuid,
  issued_on date NOT NULL,
  retracted boolean NOT NULL DEFAULT false,
  FOREIGN KEY (company_id,supplier_id) REFERENCES public.suppliers(company_id,id) ON DELETE CASCADE,
  UNIQUE NULLS NOT DISTINCT (company_id,supplier_id,issued_on)
);
ALTER TABLE app.cgi_arf_history OWNER TO app_owner;
REVOKE ALL ON TABLE app.cgi_arf_history FROM PUBLIC,app_user;

ALTER TABLE app.cgi_arf_history ADD COLUMN IF NOT EXISTS retracted boolean NOT NULL DEFAULT false;
-- Serialize the handover from the preview setters. New writers below retain
-- the same company/supplier row lock as settlement.
LOCK TABLE public.companies,public.suppliers IN SHARE ROW EXCLUSIVE MODE;
DROP TRIGGER IF EXISTS cgi_arf_history ON public.companies;
DROP TRIGGER IF EXISTS cgi_arf_history ON public.suppliers;
DROP FUNCTION IF EXISTS app.tg_cgi_save_arf_history();

-- The preview recorded date changes without recording whether they were renewals
-- or corrections. Keep its current certificate until a renewal or correction is
-- explicitly recorded. Posted payments already have their own frozen evidence.
DROP TRIGGER IF EXISTS audit_row ON app.cgi_arf_history;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE ON app.cgi_arf_history
FOR EACH ROW EXECUTE FUNCTION app.audit_row('supplier_id','issued_on');

CREATE OR REPLACE FUNCTION app._cgi_record_arf_change(p_company uuid,p_supplier uuid,p_old date,p_new date,p_change text)
RETURNS void LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,app,public AS $$
BEGIN
  IF p_change IS NOT NULL AND p_change NOT IN ('renewal','correction') THEN RAISE EXCEPTION 'invalid_event'; END IF;
  IF p_old IS NOT DISTINCT FROM p_new THEN RETURN; END IF;
  IF p_change='renewal' AND p_old IS NOT NULL AND (p_new IS NULL OR p_new<p_old) THEN RAISE EXCEPTION 'invalid_event'; END IF;
  IF p_old IS NOT NULL THEN
    INSERT INTO app.cgi_arf_history AS h(company_id,supplier_id,issued_on,retracted)
    VALUES (p_company,p_supplier,p_old,coalesce(p_change='correction',false) OR p_new IS NULL OR p_new<p_old)
    ON CONFLICT (company_id,supplier_id,issued_on) DO UPDATE SET retracted=EXCLUDED.retracted
      WHERE h.retracted IS DISTINCT FROM EXCLUDED.retracted;
  END IF;
  IF p_new IS NOT NULL THEN
    UPDATE app.cgi_arf_history SET retracted=false
      WHERE company_id=p_company AND supplier_id IS NOT DISTINCT FROM p_supplier AND issued_on=p_new AND retracted;
  END IF;
END $$;
ALTER FUNCTION app._cgi_record_arf_change(uuid,uuid,date,date,text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_record_arf_change(uuid,uuid,date,date,text) FROM PUBLIC,app_user;

CREATE OR REPLACE FUNCTION app.update_supplier(p_supplier_id uuid,p_fields jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=app,public,pg_temp AS $$
DECLARE company uuid:=app.current_company_id(); prior date; next_date date; change text;
BEGIN
  PERFORM app.require_permission('partners.edit');
  IF p_fields ? 'tax_certificate_change' AND NOT p_fields ? 'tax_certificate_date' THEN RAISE EXCEPTION 'invalid_event'; END IF;
  IF p_fields ? 'tax_certificate_date' THEN
    SELECT tax_certificate_date INTO prior FROM public.suppliers
      WHERE company_id=company AND id=p_supplier_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
    next_date:=app._supplier_tax_certificate_date(p_fields);
    change:=app._j_text(p_fields,'tax_certificate_change');
    PERFORM app._cgi_record_arf_change(company,p_supplier_id,prior,next_date,change);
  END IF;
  PERFORM app._partner_update('supplier',p_supplier_id,p_fields-'tax_certificate_change');
END $$;

CREATE OR REPLACE FUNCTION app._cgi_arf_as_of(p_company uuid,p_supplier uuid,p_current date,p_payment_day date)
RETURNS date LANGUAGE sql STABLE SET search_path=pg_catalog,app,public AS $$
  SELECT greatest(
    CASE WHEN p_current<=p_payment_day THEN p_current END,
    (SELECT max(h.issued_on) FROM app.cgi_arf_history h
      WHERE h.company_id=p_company AND h.supplier_id IS NOT DISTINCT FROM p_supplier AND h.issued_on<=p_payment_day AND NOT h.retracted)
  )
$$;
ALTER FUNCTION app._cgi_arf_as_of(uuid,uuid,date,date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_arf_as_of(uuid,uuid,date,date) FROM PUBLIC,app_user;

-- Assign a common order under the cash-cap lock, including payments and expenses recorded
-- in the same transaction. Pre-upgrade payments fall back to their recorded timestamp.
CREATE SEQUENCE IF NOT EXISTS app.cgi_cash_order;
ALTER SEQUENCE app.cgi_cash_order OWNER TO app_owner;
REVOKE ALL ON SEQUENCE app.cgi_cash_order FROM PUBLIC,app_user;
ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS cash_fiscal_order bigint;
ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS cash_fiscal_evidence jsonb;

CREATE OR REPLACE FUNCTION app.set_cgi_party(p_target text,p_id uuid,p_kind app.cgi_party_kind,p_public boolean,p_turnover bigint,p_arf date,p_arf_change text)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
DECLARE company uuid:=app.current_company_id(); prior date;
BEGIN
  IF p_kind IS NULL OR p_public IS NULL OR p_turnover<0 OR p_arf>app.today() THEN RAISE EXCEPTION 'invalid_event'; END IF;
  CASE p_target
    WHEN 'company' THEN
      PERFORM app.require_permission('company.edit');
      SELECT tax_certificate_date INTO prior FROM public.companies WHERE id=company AND id=p_id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
      PERFORM app._cgi_record_arf_change(company,NULL,prior,p_arf,p_arf_change);
      UPDATE public.companies SET cgi_kind=p_kind,cgi_public_procurement=p_public,cgi_turnover_centimes=p_turnover,tax_certificate_date=p_arf
       WHERE id=company AND id=p_id;
    WHEN 'customer' THEN
      PERFORM app.require_permission('sales.manage');
      IF p_arf IS NOT NULL OR p_arf_change IS NOT NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
      UPDATE public.customers SET cgi_kind=p_kind,cgi_public_procurement=p_public,cgi_turnover_centimes=p_turnover
       WHERE company_id=company AND id=p_id;
    WHEN 'supplier' THEN
      PERFORM app.require_permission('purchases.manage');
      IF p_turnover IS NOT NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
      SELECT tax_certificate_date INTO prior FROM public.suppliers WHERE company_id=company AND id=p_id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
      PERFORM app._cgi_record_arf_change(company,p_id,prior,p_arf,p_arf_change);
      UPDATE public.suppliers SET cgi_kind=p_kind,tax_certificate_date=p_arf WHERE company_id=company AND id=p_id;
    ELSE RAISE EXCEPTION 'invalid_event';
  END CASE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
END $$;
ALTER FUNCTION app.set_cgi_party(text,uuid,app.cgi_party_kind,boolean,bigint,date,text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.set_cgi_party(text,uuid,app.cgi_party_kind,boolean,bigint,date,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_cgi_party(text,uuid,app.cgi_party_kind,boolean,bigint,date,text) TO app_user;

CREATE OR REPLACE FUNCTION app.set_cgi_party(p_target text,p_id uuid,p_kind app.cgi_party_kind,p_public boolean,p_turnover bigint,p_arf date)
RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
  SELECT app.set_cgi_party(p_target,p_id,p_kind,p_public,p_turnover,p_arf,NULL);
$$;

CREATE OR REPLACE FUNCTION app.set_cgi_operation(p_direction text,p_id uuid,p_operation app.cgi_operation)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
DECLARE current_state text; company uuid:=app.current_company_id();
BEGIN
  IF p_operation IS NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
  IF p_direction='in' THEN
    PERFORM app.require_permission('sales.manage');
    SELECT status INTO current_state FROM public.invoices WHERE company_id=company AND id=p_id AND kind='invoice' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
    IF current_state<>'draft' THEN RAISE EXCEPTION 'invalid_transition'; END IF;
    UPDATE public.invoices SET cgi_operation=p_operation,text_rev=text_rev+1
      WHERE company_id=company AND id=p_id AND cgi_operation<>p_operation;
    IF FOUND THEN UPDATE public.text_checks SET status='superseded' WHERE company_id=company AND subject_type='invoice'
       AND subject_id=p_id AND status='waiting'; END IF;
  ELSIF p_direction='out' THEN
    PERFORM app.require_permission('purchases.manage');
    SELECT status INTO current_state FROM public.supplier_invoices WHERE company_id=company AND id=p_id AND kind='invoice' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
    IF current_state NOT IN ('proposed','needs_check') THEN RAISE EXCEPTION 'invalid_transition'; END IF;
    UPDATE public.supplier_invoices SET cgi_operation=p_operation WHERE company_id=company AND id=p_id;
  ELSE RAISE EXCEPTION 'invalid_event'; END IF;
END $$;

-- Preserve old Checker hashes for ordinary goods. A changed classification invalidates a previously approved bill.
CREATE OR REPLACE FUNCTION app._supplier_invoice_content_hash(p_id uuid) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT md5(jsonb_build_array(
             s.kind, s.supplier_id, s.supplier_ref, s.invoice_date, s.due_date, s.total_centimes, s.vat_centimes, s.corrects_id,
             s.photo_path,
             coalesce((SELECT jsonb_agg(jsonb_build_array(l.position, l.item_id, l.description, l.unit_id, l.qty, l.return_qty,
                                                          l.line_total_centimes, l.vat_centimes, l.vat_rate_bp)
                             || CASE WHEN l.original_line_id IS NULL THEN '[]'::jsonb
                                     ELSE jsonb_build_array(l.original_line_id) END ORDER BY l.position)
                         FROM public.supplier_invoice_lines l
                        WHERE l.company_id = s.company_id AND l.supplier_invoice_id = s.id), '[]'::jsonb))::text ||
             CASE WHEN c.supplier_credit_reason_revision > 0 OR c.credit_note_reason = 'discount'
                  THEN jsonb_build_array(c.credit_note_reason, c.supplier_credit_reason_revision)::text ELSE '' END ||
             CASE WHEN s.cgi_operation='GOODS' THEN '' ELSE jsonb_build_array(s.cgi_operation)::text END)
      FROM public.supplier_invoices s
      LEFT JOIN public.ledger_document_options c
        ON c.company_id = s.company_id AND c.target_type = 'supplier_invoice' AND c.target_id = s.id
     WHERE s.id = p_id
  $$;

-- Serializes purchases across invoices and independent workers. The database reads existing
-- payment and expense history after obtaining the lock, including payments created before upgrade.
CREATE OR REPLACE FUNCTION app._cgi_partner_lock(p_company uuid,p_partner uuid,p_day date) RETURNS void
LANGUAGE sql VOLATILE SET search_path=pg_catalog AS $$
  SELECT pg_advisory_xact_lock(hashtextextended('cgi:'||p_company::text||':'||p_partner::text||':'||
    (p_day-extract(day FROM p_day)::int+1)::text,117))
$$;

CREATE OR REPLACE FUNCTION app._cgi_allocation_history(p public.payments,p_doc uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,app,public AS $$
  WITH bounds AS (SELECT date_trunc('month',p.paid_on)::date AS lo,(date_trunc('month',p.paid_on)+interval '1 month')::date AS hi),
  month_pay AS (
    SELECT x.* FROM public.payments x,bounds b
     WHERE x.company_id=p.company_id AND x.direction=p.direction AND x.paid_on>=b.lo AND x.paid_on<b.hi
       AND ((p.direction='in' AND x.customer_id=p.customer_id) OR (p.direction='out' AND x.supplier_id=p.supplier_id))
       AND x.status NOT IN ('bounced','cancelled')
  ), cash_events AS (
    -- Chronological: only cash dated before this payment (same day: entered before it, by the
    -- fiscal order taken under the partner lock) counts. A payment does not consume its own free
    -- balance; its earlier allocations count at their gross. Later cash counts nothing here: a
    -- backdated write that would change a later frozen result is refused by app.tg_cgi_recheck.
    SELECT x.paid_on AS day,
      CASE WHEN x.paid_on>p.paid_on OR (x.paid_on=p.paid_on
                AND CASE WHEN x.cash_fiscal_order IS NOT NULL AND p.cash_fiscal_order IS NOT NULL
                         THEN x.cash_fiscal_order>p.cash_fiscal_order
                         ELSE (x.created_at,x.id)>(p.created_at,p.id) END) THEN 0
           WHEN x.id=p.id THEN coalesce(s.used,0)
           ELSE greatest(0,x.amount_centimes-coalesce(s.net,0))+coalesce(s.used,0) END AS amount
      FROM month_pay x LEFT JOIN LATERAL (
        SELECT sum(a.amount_centimes) AS net,
          sum(CASE WHEN a.fiscal_evidence IS NULL THEN a.amount_centimes
              WHEN (a.fiscal_evidence->>'cash_counted')::boolean THEN (a.fiscal_evidence->>'gross')::bigint ELSE 0 END) AS used
        FROM public.payment_allocations a WHERE a.company_id=x.company_id AND a.payment_id=x.id AND a.released_at IS NULL
      ) s ON true WHERE p.direction='out' AND x.method='cash'
    UNION ALL
    SELECT e.expense_date,
      CASE WHEN e.expense_date>p.paid_on OR (e.cash_fiscal_evidence IS NOT NULL AND e.expense_date=p.paid_on
           AND CASE WHEN p.cash_fiscal_order IS NOT NULL THEN (e.cash_fiscal_evidence->>'order')::bigint>p.cash_fiscal_order
                    ELSE (e.decided_at,e.id)>(p.created_at,p.id) END)
           THEN 0 ELSE e.total_centimes END
      FROM public.expenses e,bounds b WHERE p.direction='out' AND e.company_id=p.company_id
      AND e.supplier_id=p.supplier_id AND e.paid_from='cash' AND e.status='confirmed' AND e.expense_date>=b.lo AND e.expense_date<b.hi
  ), own AS (
    -- Earlier installments of this document in payment-date order (same day: all already entered).
    SELECT a.amount_centimes,a.fiscal_evidence AS f,q.paid_on FROM public.payment_allocations a
    JOIN public.payments q ON (q.company_id,q.id)=(a.company_id,a.payment_id)
    WHERE a.company_id=p.company_id AND ((p.direction='out' AND a.supplier_invoice_id=p_doc) OR (p.direction='in' AND a.invoice_id=p_doc))
      AND a.released_at IS NULL AND q.paid_on<=p.paid_on
  ), registrations AS (
    SELECT DISTINCT ON (coalesce(a.invoice_id,a.supplier_invoice_id)) coalesce(a.invoice_id,a.supplier_invoice_id) AS doc,
      x.paid_on,(a.fiscal_evidence->>'document_total')::bigint AS amount
    FROM public.payments x JOIN public.payment_allocations a ON (a.company_id,a.payment_id)=(x.company_id,x.id)
    WHERE x.company_id=p.company_id AND x.direction=p.direction AND a.released_at IS NULL
      AND ((p.direction='out' AND x.supplier_id=p.supplier_id) OR (p.direction='in' AND x.customer_id=p.customer_id))
      AND (a.fiscal_evidence->>'service_registered')::boolean
    ORDER BY coalesce(a.invoice_id,a.supplier_invoice_id),x.paid_on,coalesce((a.fiscal_evidence->>'order')::bigint,0),a.created_at,a.id
  ), services AS (
    -- Only registrations dated up to this payment count toward its monthly threshold.
    SELECT d.* FROM registrations d,bounds b WHERE d.paid_on>=b.lo AND d.paid_on<b.hi AND d.paid_on<=p.paid_on
  ), basis AS (
    SELECT f->>'ras_bp' AS rate,sum((f->>'vat')::bigint) AS vat FROM own WHERE f IS NOT NULL GROUP BY 1
  )
  SELECT jsonb_build_object('cash_today',coalesce((SELECT sum(amount) FROM cash_events WHERE day=p.paid_on),0),
    'cash_month',coalesce((SELECT sum(amount) FROM cash_events WHERE day<=p.paid_on),0),
    'service_month',coalesce((SELECT sum(amount) FROM services),0),
    -- A registration dated after this payment moves to this payment's date: it registers again.
    'service_registered',EXISTS(SELECT 1 FROM own WHERE (f->>'service_registered')::boolean AND own.paid_on<=p.paid_on),
    'previous',coalesce((SELECT sum(coalesce((f->>'gross')::bigint,amount_centimes)) FROM own),0),
    'ras_bases',coalesce((SELECT jsonb_object_agg(rate,vat) FROM basis),'{}'))
$$;

-- Superseded by the replays below (PR 9 review): kept out of preview upgrades.
DROP FUNCTION IF EXISTS app._cgi_cash_frozen_later(public.payments);

-- Settlement results are frozen on the evidence. Each check below recomputes them in payment-date
-- order (same day: entry order, taken under the partner lock) from the current rows, once with the
-- new row and once without it. A write is refused (backdated_settlement) only when that changes a
-- result already frozen on another row; a write that changes nothing is accepted in any order.

-- The document's lines as the settlement weighs them (same rule as app.tg_cgi_allocation).
CREATE OR REPLACE FUNCTION app._cgi_doc_weights(p_company uuid,p_direction text,p_doc uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,app,public AS $$
  SELECT CASE WHEN coalesce(l.n,0)=0 THEN jsonb_build_array(jsonb_build_object('gross',h.total,'vat',h.tax)) ELSE l.lines END
  FROM (SELECT coalesce(s.total_centimes,i.ttc_centimes) AS total,coalesce(s.vat_centimes,i.vat_centimes,0) AS tax
          FROM (SELECT 1) one
          LEFT JOIN public.supplier_invoices s ON p_direction='out' AND s.company_id=p_company AND s.id=p_doc
          LEFT JOIN public.invoices i ON p_direction='in' AND i.company_id=p_company AND i.id=p_doc) h,
  LATERAL (
    SELECT jsonb_agg(jsonb_build_object('gross',x.gross,'vat',x.vat) ORDER BY x.position) AS lines,count(x.gross) AS n FROM (
      SELECT l.position,l.line_total_centimes AS gross,coalesce(l.vat_centimes,0) AS vat FROM public.supplier_invoice_lines l
       WHERE p_direction='out' AND l.company_id=p_company AND l.supplier_invoice_id=p_doc
      UNION ALL
      SELECT l.position,l.ttc_centimes,l.vat_centimes FROM public.invoice_lines l
       WHERE p_direction='in' AND l.company_id=p_company AND l.invoice_id=p_doc) x
  ) l
$$;

-- Installments of one document: each one's line shares and Art. 117 RAS, in payment-date order.
CREATE OR REPLACE FUNCTION app._cgi_doc_replay(p_company uuid,p_direction text,p_doc uuid,p_skip uuid)
RETURNS TABLE (allocation_id uuid, shares jsonb) LANGUAGE plpgsql STABLE SET search_path=pg_catalog,app,public AS $$
DECLARE
  weights bigint[]; taxes bigint[]; running bigint:=0; bases jsonb:='{}'; r record; g bigint; i integer;
  before_g bigint[]; after_g bigint[]; vat bigint; settled bigint; vats bigint[]; parts bigint[]; rate integer; prior bigint;
BEGIN
  SELECT array_agg((x->>'gross')::bigint ORDER BY n),array_agg((x->>'vat')::bigint ORDER BY n) INTO weights,taxes
    FROM jsonb_array_elements(app._cgi_doc_weights(p_company,p_direction,p_doc)) WITH ORDINALITY t(x,n);
  FOR r IN SELECT a.id,a.amount_centimes,a.fiscal_evidence AS f FROM public.payment_allocations a
             JOIN public.payments q ON (q.company_id,q.id)=(a.company_id,a.payment_id)
            WHERE a.company_id=p_company AND ((p_direction='out' AND a.supplier_invoice_id=p_doc) OR (p_direction='in' AND a.invoice_id=p_doc))
              AND a.released_at IS NULL AND a.id IS DISTINCT FROM p_skip
            ORDER BY q.paid_on,coalesce((a.fiscal_evidence->>'order')::bigint,0),a.created_at,a.id LOOP
    g:=coalesce((r.f->>'gross')::bigint,r.amount_centimes);
    IF r.f IS NOT NULL THEN
      before_g:=app._cgi_apportion(running,weights);
      after_g:=app._cgi_apportion(running+g,weights);
      vats:='{}'; parts:='{}'; settled:=0;
      FOR i IN 1..cardinality(weights) LOOP
        vat:=coalesce(round(taxes[i]::numeric*after_g[i]/nullif(weights[i],0)),0)
            -coalesce(round(taxes[i]::numeric*before_g[i]/nullif(weights[i],0)),0);
        vats:=vats||vat; parts:=parts||(after_g[i]-before_g[i]); settled:=settled+vat;
      END LOOP;
      rate:=coalesce((r.f->>'ras_bp')::integer,0);
      prior:=coalesce((bases->>(rate::text))::bigint,0);
      allocation_id:=r.id;
      shares:=jsonb_build_object('gross',to_jsonb(parts),'vat',to_jsonb(vats),
        'ras',round((prior+settled)::numeric*rate/10000)-round(prior::numeric*rate/10000));
      RETURN NEXT;
      bases:=bases||jsonb_build_object(rate::text,prior+settled);
    END IF;
    running:=running+g;
  END LOOP;
END $$;

-- A supplier's cash in one month: each frozen result's eligible amount against the 5,000 MAD
-- daily and 50,000 MAD monthly limits, counting only the cash before it (payment date, then
-- entry order). An unallocated balance counts after the payment's own allocations.
CREATE OR REPLACE FUNCTION app._cgi_cash_replay(p_company uuid,p_supplier uuid,p_day date,p_skip uuid)
RETURNS TABLE (event_id uuid, eligible bigint) LANGUAGE plpgsql STABLE SET search_path=pg_catalog,app,public AS $$
DECLARE
  lo date:=date_trunc('month',p_day)::date; hi date:=(date_trunc('month',p_day)+interval '1 month')::date;
  ev record; a record; d date; today bigint:=0; month bigint:=0; net bigint; gross bigint;
BEGIN
  FOR ev IN
    SELECT 'p'::text AS kind,x.id,x.paid_on AS day,coalesce(x.cash_fiscal_order,0) AS ord,x.amount_centimes AS amount,NULL::jsonb AS f
      FROM public.payments x
     WHERE x.company_id=p_company AND x.direction='out' AND x.method='cash' AND x.supplier_id=p_supplier
       AND x.status NOT IN ('bounced','cancelled') AND x.paid_on>=lo AND x.paid_on<hi AND x.id IS DISTINCT FROM p_skip
    UNION ALL
    SELECT 'e',e.id,e.expense_date,coalesce((e.cash_fiscal_evidence->>'order')::bigint,0),e.total_centimes,e.cash_fiscal_evidence
      FROM public.expenses e
     WHERE e.company_id=p_company AND e.supplier_id=p_supplier AND e.paid_from='cash' AND e.status='confirmed'
       AND e.expense_date>=lo AND e.expense_date<hi AND e.id IS DISTINCT FROM p_skip
    ORDER BY 3,4,2
  LOOP
    IF d IS DISTINCT FROM ev.day THEN d:=ev.day; today:=0; END IF;
    IF ev.kind='e' THEN
      IF ev.f IS NOT NULL THEN
        event_id:=ev.id; eligible:=least(ev.amount,greatest(0,500000-today),greatest(0,5000000-month)); RETURN NEXT;
      END IF;
      today:=today+ev.amount; month:=month+ev.amount;
    ELSE
      net:=0;
      FOR a IN SELECT y.id,y.amount_centimes,y.fiscal_evidence AS f FROM public.payment_allocations y
                WHERE y.company_id=p_company AND y.payment_id=ev.id AND y.released_at IS NULL AND y.id IS DISTINCT FROM p_skip
                ORDER BY coalesce((y.fiscal_evidence->>'order')::bigint,0),y.created_at,y.id LOOP
        net:=net+a.amount_centimes;
        IF a.f IS NULL THEN
          today:=today+a.amount_centimes; month:=month+a.amount_centimes;
        ELSIF coalesce((a.f->>'cash_counted')::boolean,false) THEN
          gross:=(a.f->>'gross')::bigint;
          event_id:=a.id; eligible:=least(gross,greatest(0,500000-today),greatest(0,5000000-month)); RETURN NEXT;
          today:=today+gross; month:=month+gross;
        END IF;
      END LOOP;
      today:=today+greatest(0,ev.amount-net); month:=month+greatest(0,ev.amount-net);
    END IF;
  END LOOP;
END $$;

-- A partner's listed services in one month: whether each settlement is small (document up to
-- 5,000 MAD and the month's registrations up to it at most 50,000 MAD). A document registers
-- on its first settlement in payment-date order.
CREATE OR REPLACE FUNCTION app._cgi_service_replay(p_company uuid,p_direction text,p_partner uuid,p_day date,p_skip uuid)
RETURNS TABLE (allocation_id uuid, small boolean) LANGUAGE sql STABLE SET search_path=pg_catalog,app,public AS $$
  WITH bounds AS (SELECT date_trunc('month',p_day)::date AS lo,(date_trunc('month',p_day)+interval '1 month')::date AS hi),
  allocs AS (
    SELECT a.id,coalesce(a.invoice_id,a.supplier_invoice_id) AS doc,x.paid_on,coalesce((a.fiscal_evidence->>'order')::bigint,0) AS ord,
           a.created_at,(a.fiscal_evidence->>'document_total')::bigint AS total
      FROM public.payments x JOIN public.payment_allocations a ON (a.company_id,a.payment_id)=(x.company_id,x.id)
     WHERE x.company_id=p_company AND x.direction=p_direction AND a.released_at IS NULL AND a.id IS DISTINCT FROM p_skip
       AND ((p_direction='out' AND x.supplier_id=p_partner) OR (p_direction='in' AND x.customer_id=p_partner))
       AND coalesce((a.fiscal_evidence->>'service_registered')::boolean,false)
  ), regs AS (
    SELECT DISTINCT ON (doc) * FROM allocs ORDER BY doc,paid_on,ord,created_at,id
  )
  SELECT e.id,e.total<=500000 AND coalesce((SELECT sum(r.total) FROM regs r
           WHERE r.paid_on>=b.lo AND r.paid_on<b.hi AND (r.paid_on,r.ord,r.created_at,r.id)<=(e.paid_on,e.ord,e.created_at,e.id)),0)<=5000000
    FROM allocs e,bounds b WHERE e.paid_on>=b.lo AND e.paid_on<b.hi
$$;

-- Ledger live: refuse a write that changes a frozen result elsewhere (see above). Runs after the
-- row is written, under the partner lock its BEFORE trigger took (document rows: FOR UPDATE).
CREATE OR REPLACE FUNCTION app.tg_cgi_recheck() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,app,public AS $$
DECLARE p public.payments; doc uuid; changed boolean;
BEGIN
  IF NOT coalesce((SELECT s.live FROM public.ledger_settings s WHERE s.company_id=NEW.company_id),false) THEN RETURN NULL; END IF;
  IF TG_TABLE_NAME='payment_allocations' THEN
    SELECT * INTO STRICT p FROM public.payments WHERE company_id=NEW.company_id AND id=NEW.payment_id;
    doc:=coalesce(NEW.invoice_id,NEW.supplier_invoice_id);
    IF app._cgi_remaining_lines(p.company_id,p.direction,doc,app._cgi_doc_weights(p.company_id,p.direction,doc)) IS NOT NULL THEN
      -- After a credit or a release the shares come from the remaining lines, not one curve:
      -- installments there must be entered in payment-date order.
      changed:=EXISTS (SELECT 1 FROM public.payment_allocations a JOIN public.payments q ON (q.company_id,q.id)=(a.company_id,a.payment_id)
        WHERE a.company_id=p.company_id AND ((p.direction='out' AND a.supplier_invoice_id=doc) OR (p.direction='in' AND a.invoice_id=doc))
          AND a.released_at IS NULL AND a.fiscal_evidence IS NOT NULL AND a.id<>NEW.id AND q.paid_on>p.paid_on);
    ELSE
      changed:=EXISTS (SELECT 1 FROM app._cgi_doc_replay(p.company_id,p.direction,doc,NULL) w
        JOIN app._cgi_doc_replay(p.company_id,p.direction,doc,NEW.id) o USING (allocation_id) WHERE w.shares<>o.shares);
    END IF;
    IF NOT changed AND p.direction='out' AND p.method='cash' THEN
      changed:=EXISTS (SELECT 1 FROM app._cgi_cash_replay(p.company_id,p.supplier_id,p.paid_on,NULL) w
        JOIN app._cgi_cash_replay(p.company_id,p.supplier_id,p.paid_on,NEW.id) o USING (event_id) WHERE w.eligible<>o.eligible);
    END IF;
    IF NOT changed AND coalesce((NEW.fiscal_evidence->>'service_registered')::boolean,false) THEN
      changed:=EXISTS (SELECT 1 FROM app._cgi_service_replay(p.company_id,p.direction,coalesce(p.supplier_id,p.customer_id),p.paid_on,NULL) w
        JOIN app._cgi_service_replay(p.company_id,p.direction,coalesce(p.supplier_id,p.customer_id),p.paid_on,NEW.id) o USING (allocation_id)
        WHERE w.small<>o.small);
    END IF;
  ELSIF TG_TABLE_NAME='payments' THEN
    changed:=EXISTS (SELECT 1 FROM app._cgi_cash_replay(NEW.company_id,NEW.supplier_id,NEW.paid_on,NULL) w
      JOIN app._cgi_cash_replay(NEW.company_id,NEW.supplier_id,NEW.paid_on,NEW.id) o USING (event_id) WHERE w.eligible<>o.eligible);
  ELSE
    IF TG_OP='UPDATE' AND OLD.status='confirmed' THEN RETURN NULL; END IF;
    changed:=EXISTS (SELECT 1 FROM app._cgi_cash_replay(NEW.company_id,NEW.supplier_id,NEW.expense_date,NULL) w
      JOIN app._cgi_cash_replay(NEW.company_id,NEW.supplier_id,NEW.expense_date,NEW.id) o USING (event_id) WHERE w.eligible<>o.eligible);
  END IF;
  IF changed THEN RAISE EXCEPTION 'backdated_settlement'; END IF;
  RETURN NULL;
END $$;

-- A credit against an unpaid line changes the basis of a subsequent partial settlement.
-- Keep the already settled VAT on its original line, even when the credited rates differ.
CREATE OR REPLACE FUNCTION app._cgi_remaining_lines(p_company uuid,p_direction text,p_doc uuid,p_lines jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,app,public AS $$
DECLARE result jsonb;
BEGIN
 IF NOT EXISTS (SELECT 1 FROM public.invoices c WHERE p_direction='in' AND c.company_id=p_company AND c.corrects_invoice_id=p_doc
     AND c.kind='credit_note' AND c.status='posted')
    AND NOT EXISTS (SELECT 1 FROM public.supplier_invoices c WHERE p_direction='out' AND c.company_id=p_company
     AND c.corrects_id=p_doc AND c.kind='credit_note' AND c.status='confirmed')
    AND NOT EXISTS (SELECT 1 FROM public.payment_allocations a WHERE a.company_id=p_company AND a.released_at IS NOT NULL AND
     ((p_direction='in' AND a.invoice_id=p_doc) OR (p_direction='out' AND a.supplier_invoice_id=p_doc))) THEN RETURN NULL; END IF;
 WITH original AS (SELECT l AS body,(l->>'id')::uuid AS id,n::int FROM jsonb_array_elements(p_lines) WITH ORDINALITY x(l,n)),
 credits AS (
   SELECT l.corrects_line_id AS id,l.ttc_centimes AS gross,l.vat_centimes AS vat
   FROM public.invoices c JOIN public.invoice_lines l ON (l.company_id,l.invoice_id)=(c.company_id,c.id)
   WHERE p_direction='in' AND c.company_id=p_company AND c.corrects_invoice_id=p_doc AND c.kind='credit_note' AND c.status='posted'
   UNION ALL
   SELECT coalesce(l.original_line_id,matched.id),l.line_total_centimes,coalesce(l.vat_centimes,0)
   FROM public.supplier_invoices c JOIN public.supplier_invoice_lines l ON (l.company_id,l.supplier_invoice_id)=(c.company_id,c.id)
   LEFT JOIN LATERAL (
      SELECT (array_agg(o.id))[1] AS id FROM public.supplier_invoice_lines o
      WHERE o.company_id=p_company AND o.supplier_invoice_id=p_doc AND o.vat_rate_bp IS NOT DISTINCT FROM l.vat_rate_bp
      AND o.item_id IS NOT DISTINCT FROM l.item_id HAVING count(*)=1
   ) matched ON l.original_line_id IS NULL
   WHERE p_direction='out' AND c.company_id=p_company AND c.corrects_id=p_doc AND c.kind='credit_note' AND c.status='confirmed'
 ), paid AS (
   SELECT a.amount_centimes,a.fiscal_evidence FROM public.payment_allocations a
   WHERE a.company_id=p_company AND a.released_at IS NULL AND ((p_direction='in' AND a.invoice_id=p_doc) OR (p_direction='out' AND a.supplier_invoice_id=p_doc))
 ), legacy AS (
   SELECT app._cgi_apportion(coalesce((SELECT sum(amount_centimes) FROM paid WHERE fiscal_evidence IS NULL),0)::bigint,
     array_agg((body->>'gross')::bigint ORDER BY n)) parts FROM original
 ), changes AS (
   SELECT id,gross,vat FROM credits UNION ALL
   SELECT x.id,x.ht+x.vat,x.vat FROM paid a CROSS JOIN LATERAL jsonb_to_recordset(a.fiscal_evidence->'lines') x(id uuid,ht bigint,vat bigint)
   UNION ALL
   SELECT o.id,legacy.parts[o.n],coalesce(round((o.body->>'vat')::numeric*legacy.parts[o.n]/nullif((o.body->>'gross')::bigint,0)),0)::bigint
     FROM original o,legacy
 ), revised AS (
   SELECT o.n,o.body,(o.body->>'gross')::bigint-coalesce(sum(c.gross),0) AS gross,(o.body->>'vat')::bigint-coalesce(sum(c.vat),0) AS vat
   FROM original o LEFT JOIN changes c ON c.id=o.id GROUP BY o.n,o.body
 )
 SELECT CASE WHEN EXISTS(SELECT 1 FROM changes WHERE id IS NULL) THEN NULL ELSE
   jsonb_agg(body||jsonb_build_object('vat',greatest(0,vat),'gross',greatest(0,gross-vat)+greatest(0,vat)) ORDER BY n) END INTO result FROM revised;
 IF result IS NULL THEN RAISE EXCEPTION 'supplier_return_link_required'; END IF;
 RETURN result;
END $$;
ALTER FUNCTION app._cgi_remaining_lines(uuid,text,uuid,jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_remaining_lines(uuid,text,uuid,jsonb) FROM PUBLIC,app_user;

CREATE OR REPLACE FUNCTION app.tg_cgi_allocation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,app,public AS $$
DECLARE
  p public.payments; co public.companies; inv public.invoices; bill public.supplier_invoices;
  cust public.customers; supplier public.suppliers; terms jsonb; history jsonb; result jsonb; lines jsonb; remaining jsonb;
  evidence jsonb:=coalesce(NEW.fiscal_evidence,'{}'); gross bigint; total bigint; tax bigint; issued date; op text;
  doc uuid:=coalesce(NEW.invoice_id,NEW.supplier_invoice_id); is_invoice boolean; cited text; live boolean;
BEGIN
  SELECT * INTO STRICT p FROM public.payments WHERE company_id=NEW.company_id AND id=NEW.payment_id;
  PERFORM app._json_keys(evidence,ARRAY['gross_centimes','certificate_ref','cash_exception','exception_reference','between_traders']);
  IF p.direction='out' THEN
    SELECT * INTO STRICT bill FROM public.supplier_invoices WHERE company_id=p.company_id AND id=doc FOR UPDATE;
    issued:=bill.invoice_date; total:=bill.total_centimes; tax:=coalesce(bill.vat_centimes,0); op:=bill.cgi_operation; is_invoice:=bill.kind='invoice';
  ELSE
    SELECT * INTO STRICT inv FROM public.invoices WHERE company_id=p.company_id AND id=doc FOR UPDATE;
    issued:=inv.invoice_date; total:=inv.ttc_centimes; tax:=inv.vat_centimes; op:=inv.cgi_operation; is_invoice:=inv.kind='invoice';
  END IF;
  IF NOT is_invoice OR p.paid_on<DATE '2026-01-01' THEN
    IF evidence<>'{}' THEN RAISE EXCEPTION 'invalid_event'; END IF;
    NEW.fiscal_evidence:=NULL; RETURN NEW;
  END IF;
  -- Mosaid can apply a dated advance to a later invoice. The cash cap and ARF use the
  -- original value date; fiscal journal lines on the invoice start at its issue date.
  PERFORM app._cgi_partner_lock(p.company_id,coalesce(p.supplier_id,p.customer_id),p.paid_on);
  SELECT coalesce(s.live,false) INTO live FROM public.ledger_settings s WHERE s.company_id=p.company_id FOR SHARE;
  SELECT * INTO STRICT co FROM public.companies WHERE id=p.company_id FOR SHARE;
  IF p.direction='out' THEN
    SELECT * INTO STRICT supplier FROM public.suppliers WHERE company_id=p.company_id AND id=p.supplier_id FOR SHARE;
    terms:=jsonb_build_object('seller_kind',supplier.cgi_kind,'buyer_kind',co.cgi_kind,'public_procurement',co.cgi_public_procurement,
      'turnover_centimes',co.cgi_turnover_centimes,
      'arf_issued_on',app._cgi_arf_as_of(p.company_id,supplier.id,supplier.tax_certificate_date,p.paid_on));
    SELECT jsonb_agg(jsonb_build_object('id',l.id,'gross',l.line_total_centimes,'vat',coalesce(l.vat_centimes,0),'rate_bp',l.vat_rate_bp,
      'assets',coalesce(ac.code LIKE '2%',false),'excluded',NOT g.deductible) ORDER BY l.position)
      INTO lines FROM public.supplier_invoice_lines l
      LEFT JOIN LATERAL app._ledger_bill_line_rule(l.id) g ON true
      LEFT JOIN public.ledger_accounts ac ON (ac.company_id,ac.id)=(l.company_id,g.acc_id)
      WHERE l.company_id=p.company_id AND l.supplier_invoice_id=doc;
  ELSE
    SELECT * INTO STRICT cust FROM public.customers WHERE company_id=p.company_id AND id=p.customer_id FOR SHARE;
    terms:=jsonb_build_object('seller_kind',co.cgi_kind,'buyer_kind',cust.cgi_kind,'public_procurement',cust.cgi_public_procurement,
      'turnover_centimes',cust.cgi_turnover_centimes,
      'arf_issued_on',app._cgi_arf_as_of(p.company_id,NULL,co.tax_certificate_date,p.paid_on));
    SELECT jsonb_agg(jsonb_build_object('id',l.id,'gross',l.ttc_centimes,'vat',l.vat_centimes,'rate_bp',l.vat_rate_bp) ORDER BY l.position)
      INTO lines FROM public.invoice_lines l WHERE l.company_id=p.company_id AND l.invoice_id=doc;
  END IF;
  -- Some historical/imported bills only carry signed header amounts.
  IF lines IS NULL OR (SELECT count(*) FROM jsonb_array_elements(lines) l WHERE l->>'gross' IS NOT NULL)=0 THEN
    lines:=jsonb_build_array(jsonb_build_object('id',doc,'gross',total,'vat',tax,'rate_bp',NULL));
  END IF;
  IF (SELECT sum((l->>'gross')::bigint) FROM jsonb_array_elements(lines) l)<>total OR
     (SELECT sum((l->>'vat')::bigint) FROM jsonb_array_elements(lines) l)<>tax THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  IF evidence->>'cash_exception' IS NOT NULL AND evidence->>'cash_exception' NOT IN ('RAW_AGRI','RETURNED_CHECK','DEPOT_BANCAIRE_JUSTIFIE') THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  gross:=coalesce((evidence->>'gross_centimes')::bigint,NEW.amount_centimes);
  -- Ledger off: RAS is evidence only. Nothing is required and net = paid, unless the user
  -- declares a withholding (gross above the cash paid), which is then checked as usual.
  terms:=terms||jsonb_build_object('document_total',total,'operation',op,'direction',p.direction,'method',p.method,'paid_on',p.paid_on,
    'cash_exception',evidence->'cash_exception','exception_reference',evidence->'exception_reference','between_traders',evidence->'between_traders',
    'enforce_art_193',coalesce(live,false),'enforce_ras',coalesce(live,false) OR gross<>NEW.amount_centimes);
  history:=app._cgi_allocation_history(p,doc);
  IF gross>app._document_open(p.direction,doc) THEN RAISE EXCEPTION 'over_allocated'; END IF;
  remaining:=app._cgi_remaining_lines(p.company_id,p.direction,doc,lines);
  IF remaining IS NOT NULL THEN lines:=remaining; history:=history||jsonb_build_object('previous',0); END IF;
  result:=app._cgi_settlement(lines,terms,history,gross);
  IF result->>'status'='BLOCKED' THEN RAISE EXCEPTION '%',result->'errors'->>0; END IF;
  IF (result->>'net')::bigint<>NEW.amount_centimes THEN RAISE EXCEPTION 'net_settlement_mismatch'; END IF;
  cited:=nullif(btrim(evidence->>'certificate_ref'),'');
  IF (result->>'ras')::bigint>0 AND cited IS NULL THEN RAISE EXCEPTION 'ras_certificate_required'; END IF;
  -- Entry order, taken under the partner and document locks: the tie-break after the payment date.
  NEW.fiscal_evidence:=result||jsonb_build_object('order',nextval('app.cgi_cash_order'),'terms',terms,'document_total',total,'certificate_ref',cited,
    'applied_on',greatest(issued,p.paid_on),
    -- 0318 owns the rounded per-rate shares of a previously filed payment stream.
    -- An ordinary transfer against it has no statutory adjustment to substitute.
    'preserve_filed_split',p.direction='out' AND p.method<>'cash' AND (result->>'ras')::bigint=0
      AND (result->>'excluded')::bigint=0 AND EXISTS (SELECT 1 FROM public.payment_allocations earlier
        WHERE earlier.company_id=p.company_id AND earlier.supplier_invoice_id=doc AND earlier.fiscal_evidence IS NULL));
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS cgi_settlement ON public.payment_allocations;
CREATE TRIGGER cgi_settlement BEFORE INSERT ON public.payment_allocations FOR EACH ROW EXECUTE FUNCTION app.tg_cgi_allocation();

-- API writes use the existing Mosaid payment and allocation functions. amount_centimes
-- is cash exchanged; gross_centimes is the liability discharged, including certified RAS.
CREATE OR REPLACE FUNCTION app._allocate(p_payment_id uuid, p_document_id uuid, p_amount bigint, p_fiscal jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    p public.payments%ROWTYPE;
    v_kind text;
    v_status text;
    v_partner uuid;
    v_free bigint;
    v_id uuid;
  BEGIN
    SELECT * INTO p FROM public.payments x WHERE x.company_id = v_company AND x.id = p_payment_id;
    IF p_amount IS NULL OR p_amount <= 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p.status IN ('bounced', 'cancelled') THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF p.direction = 'in' THEN
      SELECT i.kind::text, i.status::text, i.customer_id INTO v_kind, v_status, v_partner
        FROM public.invoices i WHERE i.company_id = v_company AND i.id = p_document_id FOR UPDATE;
    ELSE
      SELECT s.kind::text, s.status::text, s.supplier_id INTO v_kind, v_status, v_partner
        FROM public.supplier_invoices s WHERE s.company_id = v_company AND s.id = p_document_id FOR UPDATE;
    END IF;
    IF v_kind IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_kind = 'credit_note' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_status NOT IN ('posted', 'confirmed') THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF v_partner IS DISTINCT FROM coalesce(p.customer_id, p.supplier_id) THEN
      RAISE EXCEPTION 'partner_mismatch';
    END IF;
    SELECT p.amount_centimes - coalesce(sum(a.amount_centimes), 0) INTO v_free
      FROM public.payment_allocations a
     WHERE a.company_id = v_company AND a.payment_id = p.id AND a.released_at IS NULL;
    IF p_amount > v_free OR p_amount > app._document_open(p.direction, p_document_id) THEN
      RAISE EXCEPTION 'over_allocated';
    END IF;
    INSERT INTO public.payment_allocations (company_id, payment_id, direction, invoice_id, supplier_invoice_id, amount_centimes,
                                            created_by,fiscal_evidence)
    VALUES (v_company, p.id, p.direction,
            CASE WHEN p.direction = 'in' THEN p_document_id END,
            CASE WHEN p.direction = 'out' THEN p_document_id END,
            p_amount, app.current_user_id(),p_fiscal)
    RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;
CREATE OR REPLACE FUNCTION app._allocate(p_payment_id uuid,p_document_id uuid,p_amount bigint)
RETURNS uuid LANGUAGE sql VOLATILE SET search_path=pg_catalog,app AS $$
  SELECT app._allocate(p_payment_id,p_document_id,p_amount,'{}'::jsonb)
$$;
CREATE OR REPLACE FUNCTION app._record_payment(
  p_direction text,
  p_partner_id uuid,
  p_method app.payment_method,
  p_amount_centimes bigint,
  p_paid_on date,
  p_instrument jsonb,
  p_cash_register_id uuid,
  p_allocations jsonb,
  p_photo_path text,
  p_ai_proposal_id uuid
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_number text;
    v_bank text;
    v_drawer text;
    v_due date;
    v_docs uuid[] := '{}';
    v_fiscal jsonb[] := '{}';
    v_amounts bigint[] := '{}';
    e jsonb;
    v_status app.payment_status;
    v_seq integer;
    v_id uuid;
    k integer;
  BEGIN
    IF p_direction = 'in' THEN
      PERFORM 1 FROM public.customers c WHERE c.company_id = v_company AND c.id = p_partner_id;
    ELSE
      PERFORM 1 FROM public.suppliers s WHERE s.company_id = v_company AND s.id = p_partner_id;
    END IF;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_method IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_amount_centimes IS NULL OR p_amount_centimes <= 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_paid_on IS NULL OR p_paid_on > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;

    -- Instrument (fixed keys).
    p_instrument := coalesce(p_instrument, '{}'::jsonb);
    PERFORM app._json_keys(p_instrument, ARRAY['number', 'bank_name', 'drawer_name', 'due_date']);
    v_number := app._j_text(p_instrument, 'number');
    v_bank := app._j_text(p_instrument, 'bank_name');
    v_drawer := app._j_text(p_instrument, 'drawer_name');
    v_due := app._j_date(p_instrument, 'due_date');
    IF p_method IN ('cheque', 'lcn') AND v_number IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_method = 'lcn' AND v_due IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_due IS NOT NULL AND v_due < p_paid_on THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;

    -- Cash <=> a register (active, of the company).
    IF (p_method = 'cash') <> (p_cash_register_id IS NOT NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_cash_register_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.cash_registers r WHERE r.company_id = v_company AND r.id = p_cash_register_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    -- AI proposal: of the company, not already used by a payment.
    IF p_ai_proposal_id IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.ai_proposals a WHERE a.company_id = v_company AND a.id = p_ai_proposal_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF EXISTS (SELECT 1 FROM public.payments x WHERE x.company_id = v_company AND x.ai_proposal_id = p_ai_proposal_id) THEN
        RAISE EXCEPTION 'document_linked';
      END IF;
    END IF;

    -- Allocations (fixed keys), then the documents locked in id order before the counter.
    PERFORM app._json_array(coalesce(p_allocations, '[]'::jsonb));
    FOR e IN SELECT x FROM jsonb_array_elements(coalesce(p_allocations, '[]'::jsonb)) AS x LOOP
      PERFORM app._json_keys(e, ARRAY['document_id', 'amount_centimes','fiscal']);
      IF app._j_uuid(e, 'document_id') IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_fiscal := array_append(v_fiscal,coalesce(e->'fiscal','{}'::jsonb));
      v_docs := v_docs || app._j_uuid(e, 'document_id');
      v_amounts := v_amounts || app._j_bigint(e, 'amount_centimes');
    END LOOP;
    IF p_direction = 'in' THEN
      PERFORM 1 FROM public.invoices i WHERE i.company_id = v_company AND i.id = ANY (v_docs) ORDER BY i.id FOR UPDATE;
    ELSE
      PERFORM 1 FROM public.supplier_invoices s WHERE s.company_id = v_company AND s.id = ANY (v_docs) ORDER BY s.id FOR UPDATE;
    END IF;

    v_status := CASE WHEN p_method IN ('cash', 'transfer') THEN 'cleared' ELSE 'recorded' END;
    v_seq := app.next_document_number(v_company, CASE p_direction WHEN 'in' THEN 'payment_in' ELSE 'payment_out' END,
                                      extract(year FROM p_paid_on)::integer);
    INSERT INTO public.payments (company_id, direction, number, year, customer_id, supplier_id, method, amount_centimes, paid_on,
                                 status, status_changed_on, instrument_number, bank_name, drawer_name, due_date, photo_path,
                                 ai_proposal_id, cash_register_id, created_by)
    VALUES (v_company, p_direction, v_seq, extract(year FROM p_paid_on)::integer,
            CASE WHEN p_direction = 'in' THEN p_partner_id END, CASE WHEN p_direction = 'out' THEN p_partner_id END,
            p_method, p_amount_centimes, p_paid_on, v_status, p_paid_on, v_number, v_bank, v_drawer, v_due,
            nullif(btrim(p_photo_path), ''), p_ai_proposal_id, p_cash_register_id, app.current_user_id())
    RETURNING id INTO v_id;

    FOR k IN 1 .. coalesce(cardinality(v_docs), 0) LOOP
      PERFORM app._allocate(v_id, v_docs[k], v_amounts[k], v_fiscal[k]);
    END LOOP;

    IF p_method = 'cash' THEN
      PERFORM app._post_cash(p_cash_register_id, CASE p_direction WHEN 'in' THEN 'payment_in' ELSE 'payment_out' END,
                             CASE p_direction WHEN 'in' THEN p_amount_centimes ELSE -p_amount_centimes END,
                             p_paid_on, 'payment', v_id);
    END IF;

    IF p_ai_proposal_id IS NOT NULL THEN
      UPDATE public.ai_proposals
         SET status = 'confirmed', decided_by = app.current_user_id(), decided_at = now()
       WHERE company_id = v_company AND id = p_ai_proposal_id AND status = 'proposed';
    END IF;
    RETURN v_id;
  END
  $$;
CREATE OR REPLACE FUNCTION app.allocate_payment_once(p_event uuid, p_direction text, p_payment_id uuid, p_document_id uuid, p_amount_centimes bigint, p_fiscal jsonb)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
    d text;
  BEGIN
    PERFORM app._require_record(p_direction);
    IF coalesce(p_fiscal,'{}')='{}' THEN
      RETURN app.allocate_payment_once(p_event,p_direction,p_payment_id,p_document_id,p_amount_centimes);
    END IF;
    h := md5(jsonb_build_array(p_direction, p_payment_id, p_document_id, p_amount_centimes,p_fiscal)::text);
    v := app._event_begin(p_event, 'payment_allocate', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT x.direction INTO d FROM public.payments x WHERE x.company_id = app.current_company_id() AND x.id = p_payment_id;
    IF d IS DISTINCT FROM p_direction THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._payment_for(p_payment_id);
    v := app._allocate(p_payment_id,p_document_id,p_amount_centimes,p_fiscal);
    RETURN app._event_end(p_event, 'payment_allocate', h, v);
  END
  $$;
CREATE OR REPLACE FUNCTION app._document_open(p_direction text, p_document_id uuid) RETURNS bigint
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE p_direction
      WHEN 'in' THEN (
        SELECT i.ttc_centimes
               - coalesce((SELECT sum(cn.ttc_centimes) FROM public.invoices cn
                            WHERE cn.company_id = i.company_id AND cn.corrects_invoice_id = i.id
                              AND cn.kind = 'credit_note' AND cn.status = 'posted'), 0)
               - coalesce((SELECT sum(coalesce((a.fiscal_evidence->>'gross')::bigint,a.amount_centimes)) FROM public.payment_allocations a
                            WHERE a.company_id = i.company_id AND a.invoice_id = i.id AND a.released_at IS NULL), 0)
          FROM public.invoices i
         WHERE i.company_id = app.current_company_id() AND i.id = p_document_id)
      WHEN 'out' THEN (
        SELECT s.total_centimes
               - coalesce((SELECT sum(cn.total_centimes) FROM public.supplier_invoices cn
                            WHERE cn.company_id = s.company_id AND cn.corrects_id = s.id
                              AND cn.kind = 'credit_note' AND cn.status = 'confirmed'), 0)
               - coalesce((SELECT sum(coalesce((a.fiscal_evidence->>'gross')::bigint,a.amount_centimes)) FROM public.payment_allocations a
                            WHERE a.company_id = s.company_id AND a.supplier_invoice_id = s.id AND a.released_at IS NULL), 0)
          FROM public.supplier_invoices s
         WHERE s.company_id = app.current_company_id() AND s.id = p_document_id)
    END::bigint
  $$;
CREATE OR REPLACE FUNCTION app._document_open_rows(p_direction text, p_ids uuid[], p_as_of date)
  RETURNS TABLE (document_id uuid, partner_id uuid, due_date date, total_centimes bigint, credited_centimes bigint,
                 paid_centimes bigint, pending_centimes bigint, open_centimes bigint)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH co AS (SELECT app.current_company_id() AS id),
    docs AS MATERIALIZED (
      SELECT i.id, i.customer_id AS partner, i.ttc_centimes AS ttc, coalesce(i.due_date, i.invoice_date) AS due
        FROM public.invoices i, co
       WHERE p_direction = 'in' AND i.company_id = co.id AND i.kind IN ('invoice', 'opening') AND i.status = 'posted'
         AND i.invoice_date <= p_as_of AND (p_ids IS NULL OR i.id IN (SELECT unnest(p_ids)))
      UNION ALL
      SELECT s.id, s.supplier_id, s.total_centimes, coalesce(s.due_date, s.invoice_date)
        FROM public.supplier_invoices s, co
       WHERE p_direction = 'out' AND s.company_id = co.id AND s.kind IN ('invoice', 'opening') AND s.status = 'confirmed'
         AND s.invoice_date <= p_as_of AND (p_ids IS NULL OR s.id IN (SELECT unnest(p_ids)))
    ),
    credits AS (
      SELECT i.corrects_invoice_id AS doc, sum(i.ttc_centimes) AS amt
        FROM public.invoices i, co
       WHERE p_direction = 'in' AND i.company_id = co.id AND i.kind = 'credit_note' AND i.status = 'posted'
         AND i.invoice_date <= p_as_of AND i.corrects_invoice_id IS NOT NULL
       GROUP BY 1
      UNION ALL
      SELECT s.corrects_id, sum(s.total_centimes)
        FROM public.supplier_invoices s, co
       WHERE p_direction = 'out' AND s.company_id = co.id AND s.kind = 'credit_note' AND s.status = 'confirmed'
         AND s.corrects_id IS NOT NULL AND s.invoice_date <= p_as_of
       GROUP BY 1
    ),
    -- Allocations live on p_as_of, on the documents above only.
    al AS MATERIALIZED (
      SELECT d.id AS doc, a.payment_id, coalesce((a.fiscal_evidence->>'gross')::bigint,a.amount_centimes) AS amount_centimes, a.amount_centimes AS net
        FROM public.payment_allocations a
        CROSS JOIN co
        JOIN docs d ON d.id = coalesce(a.invoice_id, a.supplier_invoice_id)
       WHERE a.company_id = co.id AND (a.released_at IS NULL OR a.released_on > p_as_of)
    ),
    -- The status of each of those payments on p_as_of: its latest history row that day.
    st AS (
      SELECT DISTINCT ON (x.payment_id) x.payment_id, x.status
        FROM public.payment_status_history x, co
       WHERE x.company_id = co.id AND x.on_day <= p_as_of AND x.payment_id IN (SELECT al.payment_id FROM al)
       ORDER BY x.payment_id, x.on_day DESC, x.seq DESC
    ),
    pays AS (
      SELECT p.id, st.status
        FROM public.payments p
        CROSS JOIN co
        JOIN st ON st.payment_id = p.id
       WHERE p.company_id = co.id AND p.direction = p_direction AND p.paid_on <= p_as_of
         AND st.status NOT IN ('bounced', 'cancelled')
    ),
    sums AS (
      SELECT al.doc, sum(al.amount_centimes) AS paid,
             coalesce(sum(al.net) FILTER (WHERE p.status IN ('recorded', 'deposited')), 0) AS pending
        FROM al JOIN pays p ON p.id = al.payment_id
       GROUP BY al.doc
    )
    SELECT d.id, d.partner, d.due, d.ttc,
           coalesce(c.amt, 0)::bigint,
           coalesce(s.paid, 0)::bigint,
           coalesce(s.pending, 0)::bigint,
           (d.ttc - coalesce(c.amt, 0) - coalesce(s.paid, 0))::bigint
      FROM docs d
      LEFT JOIN credits c ON c.doc = d.id
      LEFT JOIN sums s ON s.doc = d.id
  $$;
CREATE OR REPLACE FUNCTION app._aging(p_direction text, p_as_of date)
  RETURNS TABLE (partner_id uuid, total_open_centimes bigint, not_due_centimes bigint, d1_30_centimes bigint,
                 d31_60_centimes bigint, d61_90_centimes bigint, d90_plus_centimes bigint,
                 pending_instruments_centimes bigint, unallocated_centimes bigint, credit_centimes bigint)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH co AS (SELECT app.current_company_id() AS id),
    docs AS (
      SELECT i.id, i.customer_id AS partner, i.ttc_centimes AS ttc, coalesce(i.due_date, i.invoice_date) AS due
        FROM public.invoices i, co
       WHERE p_direction = 'in' AND i.company_id = co.id AND i.kind IN ('invoice', 'opening') AND i.status = 'posted'
         AND i.invoice_date <= p_as_of
      UNION ALL
      SELECT s.id, s.supplier_id, s.total_centimes, coalesce(s.due_date, s.invoice_date)
        FROM public.supplier_invoices s, co
       WHERE p_direction = 'out' AND s.company_id = co.id AND s.kind IN ('invoice', 'opening') AND s.status = 'confirmed'
         AND s.invoice_date <= p_as_of
    ),
    credits AS (
      SELECT i.corrects_invoice_id AS doc, sum(i.ttc_centimes) AS amt
        FROM public.invoices i, co
       WHERE p_direction = 'in' AND i.company_id = co.id AND i.kind = 'credit_note' AND i.status = 'posted'
         AND i.invoice_date <= p_as_of
       GROUP BY 1
      UNION ALL
      SELECT s.corrects_id, sum(s.total_centimes)
        FROM public.supplier_invoices s, co
       WHERE p_direction = 'out' AND s.company_id = co.id AND s.kind = 'credit_note' AND s.status = 'confirmed'
         AND s.corrects_id IS NOT NULL AND s.invoice_date <= p_as_of
       GROUP BY 1
    ),
    -- Payments dated on or before p_as_of, with their status THAT day (fix 2).
    pays AS (
      SELECT p.id, p.amount_centimes, coalesce(p.customer_id, p.supplier_id) AS partner, h.status
        FROM public.payments p
        CROSS JOIN co
        CROSS JOIN LATERAL (
          SELECT x.status FROM public.payment_status_history x
           WHERE x.company_id = p.company_id AND x.payment_id = p.id AND x.on_day <= p_as_of
           ORDER BY x.on_day DESC, x.seq DESC LIMIT 1) h
       WHERE p.company_id = co.id AND p.direction = p_direction AND p.paid_on <= p_as_of
         AND h.status NOT IN ('bounced', 'cancelled')
    ),
    -- Allocations live that day, on a document already dated (fix 1: from max(payment, document date)).
    allocs AS (
      SELECT d.id AS doc, a.payment_id, a.amount_centimes, coalesce((a.fiscal_evidence->>'gross')::bigint,a.amount_centimes) AS gross, p.status, p.partner
        FROM public.payment_allocations a
        JOIN pays p ON p.id = a.payment_id
        JOIN docs d ON d.id = coalesce(a.invoice_id, a.supplier_invoice_id)
       WHERE a.released_at IS NULL OR a.released_on > p_as_of
    ),
    open_docs AS (
      SELECT d.partner, d.due,
             d.ttc - coalesce((SELECT c.amt FROM credits c WHERE c.doc = d.id), 0)
                   - coalesce((SELECT sum(a.gross) FROM allocs a WHERE a.doc = d.id), 0) AS open
        FROM docs d
    ),
    lines AS (
      SELECT o.partner, greatest(o.open, 0) AS total,
             CASE WHEN p_as_of - o.due <= 0 THEN greatest(o.open, 0) ELSE 0 END AS nd,
             CASE WHEN p_as_of - o.due BETWEEN 1 AND 30 THEN greatest(o.open, 0) ELSE 0 END AS b1,
             CASE WHEN p_as_of - o.due BETWEEN 31 AND 60 THEN greatest(o.open, 0) ELSE 0 END AS b2,
             CASE WHEN p_as_of - o.due BETWEEN 61 AND 90 THEN greatest(o.open, 0) ELSE 0 END AS b3,
             CASE WHEN p_as_of - o.due > 90 THEN greatest(o.open, 0) ELSE 0 END AS b4,
             0::bigint AS pending, 0::bigint AS unalloc, greatest(-o.open, 0) AS credit
        FROM open_docs o
      UNION ALL
      SELECT a.partner, 0, 0, 0, 0, 0, 0, a.amount_centimes, 0, 0
        FROM allocs a WHERE a.status IN ('recorded', 'deposited')
      UNION ALL
      SELECT p.partner, 0, 0, 0, 0, 0, 0, 0,
             p.amount_centimes - coalesce((SELECT sum(a.amount_centimes) FROM allocs a WHERE a.payment_id = p.id), 0), 0
        FROM pays p
      UNION ALL
      SELECT s.supplier_id, 0, 0, 0, 0, 0, 0, 0, s.total_centimes, 0
        FROM public.supplier_invoices s, co
       WHERE p_direction = 'out' AND s.company_id = co.id AND s.kind = 'credit_note' AND s.status = 'confirmed'
         AND s.corrects_id IS NULL AND s.invoice_date <= p_as_of
    )
    SELECT l.partner, sum(l.total)::bigint, sum(l.nd)::bigint, sum(l.b1)::bigint, sum(l.b2)::bigint, sum(l.b3)::bigint,
           sum(l.b4)::bigint, sum(l.pending)::bigint, sum(l.unalloc)::bigint, sum(l.credit)::bigint
      FROM lines l
     GROUP BY l.partner
    HAVING sum(l.total) <> 0 OR sum(l.pending) <> 0 OR sum(l.unalloc) <> 0 OR sum(l.credit) <> 0
     ORDER BY l.partner
  $$;
-- A manual release uses the accounting day of release; a dishonour already supplies
-- the bank's effective day. Keep the date in the immutable allocation's release.
CREATE OR REPLACE FUNCTION app.tg_cgi_release_day() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,app AS $$
BEGIN
  IF NEW.released_at IS NOT NULL AND OLD.fiscal_evidence IS NOT NULL AND NEW.released_on IS NULL THEN
    NEW.released_on:=app._casablanca_day(NEW.released_at);
  END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION app.tg_cgi_release_day() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_cgi_release_day() FROM PUBLIC;
DROP TRIGGER IF EXISTS cgi_release_day ON public.payment_allocations;
CREATE TRIGGER cgi_release_day BEFORE UPDATE OF released_at ON public.payment_allocations FOR EACH ROW EXECUTE FUNCTION app.tg_cgi_release_day();
-- Share the cap lock with unallocated cash and expenses, including cancellations. The existing
-- confirmed-row guard keeps expense evidence immutable. Historical expenses retain their old treatment.
CREATE OR REPLACE FUNCTION app.tg_cgi_cash_lock() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
DECLARE
  basis public.payments;
  history jsonb;
  settings public.ledger_settings;
  eligible bigint;
  recovered bigint;
BEGIN
  IF TG_TABLE_NAME='payments' THEN
    IF NEW.direction='out' AND NEW.method='cash' AND NEW.paid_on>=DATE '2026-01-01' THEN
      PERFORM app._cgi_partner_lock(NEW.company_id,NEW.supplier_id,NEW.paid_on);
      IF TG_OP='INSERT' THEN
        NEW.cash_fiscal_order:=nextval('app.cgi_cash_order');
      END IF;
    END IF;
  ELSIF NEW.paid_from='cash' AND NEW.supplier_id IS NOT NULL AND NEW.expense_date>=DATE '2026-01-01' THEN
    PERFORM app._cgi_partner_lock(NEW.company_id,NEW.supplier_id,NEW.expense_date);
    IF NEW.status='confirmed' AND (TG_OP='INSERT' OR OLD.status<>'confirmed') THEN
      SELECT * INTO settings FROM public.ledger_settings WHERE company_id=NEW.company_id FOR SHARE;
      IF coalesce(settings.live,false) AND NEW.expense_date>=settings.books_start
         AND NEW.total_centimes>0 AND NEW.vat_centimes IS NOT NULL THEN
        -- The newly confirmed expense follows all payments already recorded that day.
        basis.company_id:=NEW.company_id;
        basis.supplier_id:=NEW.supplier_id;
        basis.id:=NEW.id;
        basis.paid_on:=NEW.expense_date;
        basis.created_at:='infinity';
        basis.cash_fiscal_order:=nextval('app.cgi_cash_order');
        basis.direction:='out';
        basis.method:='cash';
        history:=app._cgi_allocation_history(basis, NULL);
        eligible:=least(NEW.total_centimes,greatest(0,500000-(history->>'cash_today')::bigint),
                                           greatest(0,5000000-(history->>'cash_month')::bigint));
        recovered:=round(NEW.vat_centimes::numeric*eligible/NEW.total_centimes)::bigint;
        NEW.cash_fiscal_evidence:=jsonb_build_object('order',basis.cash_fiscal_order,'gross',NEW.total_centimes,'eligible',eligible,
          'recovered',recovered,'lost',NEW.vat_centimes-recovered,
          'reintegration_ht',NEW.total_centimes-eligible-(NEW.vat_centimes-recovered));
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS cgi_payment_cash_lock ON public.payments;
CREATE TRIGGER cgi_payment_cash_lock BEFORE INSERT OR UPDATE OF status ON public.payments FOR EACH ROW EXECUTE FUNCTION app.tg_cgi_cash_lock();
DROP TRIGGER IF EXISTS cgi_expense_cash_lock ON public.expenses;
CREATE TRIGGER cgi_expense_cash_lock BEFORE INSERT OR UPDATE OF status ON public.expenses FOR EACH ROW EXECUTE FUNCTION app.tg_cgi_cash_lock();
DROP TRIGGER IF EXISTS cgi_settlement_recheck ON public.payment_allocations;
CREATE TRIGGER cgi_settlement_recheck AFTER INSERT ON public.payment_allocations FOR EACH ROW
  WHEN (NEW.fiscal_evidence IS NOT NULL) EXECUTE FUNCTION app.tg_cgi_recheck();
DROP TRIGGER IF EXISTS cgi_payment_recheck ON public.payments;
CREATE TRIGGER cgi_payment_recheck AFTER INSERT ON public.payments FOR EACH ROW
  WHEN (NEW.direction='out' AND NEW.method='cash' AND NEW.paid_on>=DATE '2026-01-01') EXECUTE FUNCTION app.tg_cgi_recheck();
DROP TRIGGER IF EXISTS cgi_expense_recheck ON public.expenses;
CREATE TRIGGER cgi_expense_recheck AFTER INSERT OR UPDATE OF status ON public.expenses FOR EACH ROW
  WHEN (NEW.paid_from='cash' AND NEW.status='confirmed' AND NEW.supplier_id IS NOT NULL AND NEW.expense_date>=DATE '2026-01-01')
  EXECUTE FUNCTION app.tg_cgi_recheck();
ALTER FUNCTION app.set_cgi_party(text,uuid,app.cgi_party_kind,boolean,bigint,date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.set_cgi_party(text,uuid,app.cgi_party_kind,boolean,bigint,date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_cgi_party(text,uuid,app.cgi_party_kind,boolean,bigint,date) TO app_user;
ALTER FUNCTION app.set_cgi_operation(text,uuid,app.cgi_operation) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.set_cgi_operation(text,uuid,app.cgi_operation) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_cgi_operation(text,uuid,app.cgi_operation) TO app_user;
ALTER FUNCTION app.allocate_payment_once(uuid,text,uuid,uuid,bigint,jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.allocate_payment_once(uuid,text,uuid,uuid,bigint,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.allocate_payment_once(uuid,text,uuid,uuid,bigint,jsonb) TO app_user;
ALTER FUNCTION app._allocate(uuid,uuid,bigint,jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._allocate(uuid,uuid,bigint,jsonb) FROM PUBLIC;
ALTER FUNCTION app.tg_cgi_cash_lock() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_cgi_cash_lock() FROM PUBLIC;
ALTER FUNCTION app.tg_cgi_allocation() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_cgi_allocation() FROM PUBLIC;
ALTER FUNCTION app._cgi_partner_lock(uuid,uuid,date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_partner_lock(uuid,uuid,date) FROM PUBLIC;
ALTER FUNCTION app._cgi_allocation_history(public.payments,uuid) OWNER TO app_owner;
ALTER FUNCTION app._cgi_doc_weights(uuid,text,uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_doc_weights(uuid,text,uuid) FROM PUBLIC;
ALTER FUNCTION app._cgi_doc_replay(uuid,text,uuid,uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_doc_replay(uuid,text,uuid,uuid) FROM PUBLIC;
ALTER FUNCTION app._cgi_cash_replay(uuid,uuid,date,uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_cash_replay(uuid,uuid,date,uuid) FROM PUBLIC;
ALTER FUNCTION app._cgi_service_replay(uuid,text,uuid,date,uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_service_replay(uuid,text,uuid,date,uuid) FROM PUBLIC;
ALTER FUNCTION app.tg_cgi_recheck() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_cgi_recheck() FROM PUBLIC;
REVOKE ALL ON FUNCTION app._cgi_allocation_history(public.payments,uuid) FROM PUBLIC;
