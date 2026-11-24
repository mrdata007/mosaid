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
-- in the same transaction. Pre-upgrade rows without a slot use their immutable ID.
CREATE SEQUENCE IF NOT EXISTS app.cgi_cash_order;
ALTER SEQUENCE app.cgi_cash_order OWNER TO app_owner;
REVOKE ALL ON SEQUENCE app.cgi_cash_order FROM PUBLIC,app_user;
ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS cash_fiscal_order bigint;
ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS cash_fiscal_order bigint;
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

-- Lock documents in ID order, then all possibly displaced months in date order.
CREATE OR REPLACE FUNCTION app._cgi_lock_document_months(p_company uuid,p_partner uuid,p_direction text,p_day date,p_docs uuid[])
RETURNS void LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,app,public AS $$
DECLARE month_start date;
BEGIN
  IF p_direction='out' THEN
    PERFORM 1 FROM public.supplier_invoices WHERE company_id=p_company AND id=ANY(p_docs) ORDER BY id FOR UPDATE;
  ELSE
    PERFORM 1 FROM public.invoices WHERE company_id=p_company AND id=ANY(p_docs) ORDER BY id FOR UPDATE;
  END IF;
  FOR month_start IN
    SELECT date_trunc('month',p_day)::date
    UNION SELECT date_trunc('month',q.paid_on)::date FROM public.payment_allocations a
      JOIN public.payments q ON (q.company_id,q.id)=(a.company_id,a.payment_id)
      WHERE a.company_id=p_company AND a.released_at IS NULL AND q.paid_on>=p_day AND
        ((p_direction='out' AND a.supplier_invoice_id=ANY(p_docs)) OR (p_direction='in' AND a.invoice_id=ANY(p_docs)))
    ORDER BY 1
  LOOP PERFORM app._cgi_partner_lock(p_company,p_partner,month_start); END LOOP;
END $$;

-- Replace the private preview signatures before installing their optional whole-payment argument.
DROP FUNCTION IF EXISTS app._cgi_replay(public.payments,uuid,bigint,uuid,jsonb,jsonb,jsonb,bigint,uuid);
DROP FUNCTION IF EXISTS app._cgi_unpaid_lines(public.payments,uuid,bigint,uuid,jsonb,jsonb,uuid);
DROP FUNCTION IF EXISTS app._cgi_allocation_history(public.payments,uuid,bigint,uuid,uuid);
DROP FUNCTION IF EXISTS app._cgi_service_basis(public.payments,uuid,bigint,uuid,bigint,uuid);
DROP FUNCTION IF EXISTS app._cgi_cash_history(public.payments,bigint,uuid,uuid);

-- Earlier cash advances reserve their unallocated balance. A payment's own allocations
-- consume that reserve in slot order. A later reservation cannot consume an earlier one's cap.
CREATE OR REPLACE FUNCTION app._cgi_cash_history(p public.payments,p_slot bigint,p_allocation uuid,p_omit uuid DEFAULT NULL,p_void_payment uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,app,public AS $$
  WITH cash AS (
    SELECT x.paid_on AS day, CASE WHEN x.id=p.id THEN coalesce(s.used,0)
      ELSE x.amount_centimes-coalesce(s.net,0)+coalesce(s.used,0) END AS amount
    FROM public.payments x LEFT JOIN LATERAL (
      SELECT sum(a.amount_centimes) AS net,
        sum(CASE WHEN a.fiscal_evidence IS NULL THEN a.amount_centimes
                 WHEN (a.fiscal_evidence->>'cash_counted')::boolean THEN (a.fiscal_evidence->>'gross')::bigint ELSE 0 END) AS used
      FROM public.payment_allocations a
      WHERE (a.company_id,a.payment_id)=(x.company_id,x.id) AND a.released_at IS NULL AND a.id IS DISTINCT FROM p_omit
        AND (x.id<>p.id OR (coalesce((a.fiscal_evidence->>'slot')::bigint,0),a.id)<(p_slot,p_allocation))
    ) s ON true
    WHERE x.company_id=p.company_id AND x.direction='out' AND x.supplier_id=p.supplier_id AND x.method='cash'
      AND x.id IS DISTINCT FROM p_void_payment AND x.status NOT IN ('bounced','cancelled') AND x.paid_on>=date_trunc('month',p.paid_on)::date
      AND (x.paid_on,coalesce(x.cash_fiscal_order,0),x.id)<=(p.paid_on,coalesce(p.cash_fiscal_order,0),p.id)
    UNION ALL
    SELECT e.expense_date,e.total_centimes FROM public.expenses e
    WHERE e.company_id=p.company_id AND e.supplier_id=p.supplier_id AND e.paid_from='cash' AND e.status='confirmed'
      AND e.expense_date>=date_trunc('month',p.paid_on)::date AND
      (e.expense_date,coalesce(e.cash_fiscal_order,(e.cash_fiscal_evidence->>'order')::bigint,0),e.id)<(p.paid_on,coalesce(p.cash_fiscal_order,0),p.id)
  )
  SELECT jsonb_build_object('cash_today',coalesce(sum(amount) FILTER (WHERE day=p.paid_on),0),
                            'cash_month',coalesce(sum(amount),0)) FROM cash
$$;

-- Each listed document registers its signed total on the date of its first active settlement.
-- Including the candidate here gives calculation and replay exactly the same monthly basis.
CREATE OR REPLACE FUNCTION app._cgi_service_basis(p public.payments,p_doc uuid,p_slot bigint,p_allocation uuid,p_total bigint,p_omit uuid DEFAULT NULL,p_void_payment uuid DEFAULT NULL)
RETURNS bigint LANGUAGE sql STABLE SET search_path=pg_catalog,app,public AS $$
  WITH events AS (
    SELECT coalesce(a.invoice_id,a.supplier_invoice_id) AS doc,x.paid_on,(a.fiscal_evidence->>'document_total')::bigint AS amount
    FROM public.payments x JOIN public.payment_allocations a ON (a.company_id,a.payment_id)=(x.company_id,x.id)
    WHERE x.company_id=p.company_id AND x.direction=p.direction AND a.released_at IS NULL AND a.id IS DISTINCT FROM p_omit AND a.payment_id IS DISTINCT FROM p_void_payment
      AND ((p.direction='out' AND x.supplier_id=p.supplier_id) OR (p.direction='in' AND x.customer_id=p.customer_id))
      AND (a.fiscal_evidence->>'service_registered')::boolean
      AND (x.paid_on,x.number,coalesce((a.fiscal_evidence->>'slot')::bigint,0),a.id)<(p.paid_on,p.number,p_slot,p_allocation)
    UNION ALL SELECT p_doc,p.paid_on,p_total
  ), firsts AS (
    SELECT DISTINCT ON (doc) paid_on,amount FROM events ORDER BY doc,paid_on
  )
  SELECT coalesce(sum(amount),0)::bigint FROM firsts WHERE paid_on>=date_trunc('month',p.paid_on)::date
$$;

-- Payment number breaks a same-day tie. The slot breaks ties between allocations of one
-- payment. Previews without a slot use their immutable allocation ID as the final tie-breaker.
CREATE OR REPLACE FUNCTION app._cgi_allocation_history(p public.payments,p_doc uuid,p_slot bigint,p_allocation uuid,p_omit uuid DEFAULT NULL,p_void_payment uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,app,public AS $$
  WITH own AS (
    SELECT a.amount_centimes,a.fiscal_evidence AS f FROM public.payment_allocations a
    JOIN public.payments q ON (q.company_id,q.id)=(a.company_id,a.payment_id)
    WHERE a.company_id=p.company_id AND ((p.direction='out' AND a.supplier_invoice_id=p_doc) OR (p.direction='in' AND a.invoice_id=p_doc))
      AND a.released_at IS NULL AND a.id IS DISTINCT FROM p_omit AND a.payment_id IS DISTINCT FROM p_void_payment
      AND (q.paid_on,q.number,coalesce((a.fiscal_evidence->>'slot')::bigint,0),a.id)<(p.paid_on,p.number,p_slot,p_allocation)
  ), basis AS (
    SELECT f->>'ras_bp' AS rate,sum((f->>'vat')::bigint) AS vat FROM own WHERE f IS NOT NULL GROUP BY 1
  )
  SELECT jsonb_build_object(
    'previous',coalesce((SELECT sum(coalesce((f->>'gross')::bigint,amount_centimes)) FROM own),0),
    'ras_bases',coalesce((SELECT jsonb_object_agg(rate,vat) FROM basis),'{}'::jsonb))
    || CASE WHEN p.direction='out' AND p.method='cash' THEN app._cgi_cash_history(p,p_slot,p_allocation,p_omit,p_void_payment) ELSE '{}'::jsonb END
$$;

-- Signed invoice lines also let upgraded previews replay an allocation without reissuing it.
CREATE OR REPLACE FUNCTION app._cgi_document_lines(p_company uuid,p_direction text,p_doc uuid,p_total bigint,p_tax bigint)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,app,public AS $$
DECLARE lines jsonb;
BEGIN
  IF p_direction='out' THEN
    SELECT jsonb_agg(jsonb_build_object('id',l.id,'gross',l.line_total_centimes,'vat',coalesce(l.vat_centimes,0),'rate_bp',l.vat_rate_bp,
      'assets',coalesce(ac.code LIKE '2%',false),'excluded',NOT g.deductible) ORDER BY l.position)
      INTO lines FROM public.supplier_invoice_lines l
      LEFT JOIN LATERAL app._ledger_bill_line_rule(l.id) g ON true
      LEFT JOIN public.ledger_accounts ac ON (ac.company_id,ac.id)=(l.company_id,g.acc_id)
      WHERE l.company_id=p_company AND l.supplier_invoice_id=p_doc;
  ELSE
    SELECT jsonb_agg(jsonb_build_object('id',l.id,'gross',l.ttc_centimes,'vat',l.vat_centimes,'rate_bp',l.vat_rate_bp) ORDER BY l.position)
      INTO lines FROM public.invoice_lines l WHERE l.company_id=p_company AND l.invoice_id=p_doc;
  END IF;
  IF NOT EXISTS (SELECT FROM jsonb_array_elements(lines) l WHERE l->>'gross' IS NOT NULL) THEN
    RETURN jsonb_build_array(jsonb_build_object('id',p_doc,'gross',p_total,'vat',p_tax,'rate_bp',NULL));
  END IF;
  RETURN lines;
END $$;

-- A credit against an unpaid line changes the basis of a subsequent partial settlement.
-- Keep the already settled VAT on its original line, even when the credited rates differ.
CREATE OR REPLACE FUNCTION app._cgi_credit_lines(p_company uuid,p_direction text,p_doc uuid,p_lines jsonb)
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
 ), revised AS (
   SELECT o.n,o.body,(o.body->>'gross')::bigint-coalesce(sum(c.gross),0) AS gross,(o.body->>'vat')::bigint-coalesce(sum(c.vat),0) AS vat
   FROM original o LEFT JOIN credits c ON c.id=o.id GROUP BY o.n,o.body
 )
 SELECT CASE WHEN EXISTS(SELECT FROM credits WHERE id IS NULL) THEN NULL ELSE
   jsonb_agg(body||jsonb_build_object('vat',vat,'gross',gross) ORDER BY n) END INTO result FROM revised;
 IF result IS NULL THEN RAISE EXCEPTION 'supplier_return_link_required'; END IF;
 RETURN result;
END $$;

-- After a credit or release, deduct the actual earlier line shares from the credit-adjusted
-- curve. Keep the curve itself on the new allocation so replay uses the original signed inputs.
CREATE OR REPLACE FUNCTION app._cgi_unpaid_lines(p public.payments,p_doc uuid,p_slot bigint,p_allocation uuid,p_lines jsonb,p_credit jsonb,p_omit uuid,p_void_payment uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,app,public AS $$
 WITH original AS (
   SELECT l AS body,(l->>'id')::uuid AS id,n::int FROM jsonb_array_elements(p_lines) WITH ORDINALITY x(l,n)
 ), paid AS (
   SELECT a.amount_centimes,a.fiscal_evidence FROM public.payment_allocations a
   JOIN public.payments q ON (q.company_id,q.id)=(a.company_id,a.payment_id)
   WHERE a.company_id=p.company_id AND a.released_at IS NULL AND a.id IS DISTINCT FROM p_omit AND a.payment_id IS DISTINCT FROM p_void_payment AND
     ((p.direction='in' AND a.invoice_id=p_doc) OR (p.direction='out' AND a.supplier_invoice_id=p_doc))
     AND (q.paid_on,q.number,coalesce((a.fiscal_evidence->>'slot')::bigint,0),a.id)<(p.paid_on,p.number,p_slot,p_allocation)
 ), legacy AS (
   SELECT app._cgi_apportion(coalesce((SELECT sum(amount_centimes) FROM paid WHERE fiscal_evidence IS NULL),0)::bigint,
     array_agg((body->>'gross')::bigint ORDER BY n)) parts FROM original
 ), shares AS (
   SELECT x.id,x.ht+x.vat AS gross,x.vat FROM paid a CROSS JOIN LATERAL jsonb_to_recordset(a.fiscal_evidence->'lines') x(id uuid,ht bigint,vat bigint)
   UNION ALL
   SELECT o.id,legacy.parts[o.n],coalesce(round((o.body->>'vat')::numeric*legacy.parts[o.n]/nullif((o.body->>'gross')::bigint,0)),0)::bigint
     FROM original o,legacy
 ), remaining AS (
   SELECT n,l,(l->>'gross')::bigint-coalesce(sum(s.gross),0) AS gross,(l->>'vat')::bigint-coalesce(sum(s.vat),0) AS vat
     FROM jsonb_array_elements(p_credit) WITH ORDINALITY x(l,n) LEFT JOIN shares s ON s.id=(l->>'id')::uuid GROUP BY n,l
 )
 SELECT jsonb_agg(l||jsonb_build_object('vat',greatest(0,vat),'gross',greatest(0,gross-vat)+greatest(0,vat)) ORDER BY n) FROM remaining
$$;

CREATE OR REPLACE FUNCTION app._cgi_replay(p public.payments,p_doc uuid,p_slot bigint,p_allocation uuid,
  p_terms jsonb,p_lines jsonb,p_credit jsonb,p_gross bigint,p_omit uuid DEFAULT NULL,p_void_payment uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,app,public AS $$
DECLARE history jsonb:=app._cgi_allocation_history(p,p_doc,p_slot,p_allocation,p_omit,p_void_payment);
BEGIN
  IF p_terms->>'operation'='LISTED_SERVICE' THEN
    history:=history||jsonb_build_object('service_month',app._cgi_service_basis(p,p_doc,p_slot,p_allocation,(p_terms->>'document_total')::bigint,p_omit,p_void_payment),
                                         'service_registered',true);
  END IF;
  IF p_credit IS NOT NULL THEN
    p_lines:=app._cgi_unpaid_lines(p,p_doc,p_slot,p_allocation,p_lines,p_credit,p_omit,p_void_payment);
    history:=history||jsonb_build_object('previous',0);
  END IF;
  RETURN app._cgi_settlement(p_lines,p_terms,history,p_gross);
END $$;

CREATE OR REPLACE FUNCTION app.tg_cgi_allocation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,app,public AS $$
DECLARE
  p public.payments; co public.companies; inv public.invoices; bill public.supplier_invoices;
  cust public.customers; supplier public.suppliers; terms jsonb; result jsonb; lines jsonb; credit jsonb;
  evidence jsonb:=coalesce(NEW.fiscal_evidence,'{}'); gross bigint; total bigint; tax bigint; issued date; op text;
  doc uuid:=coalesce(NEW.invoice_id,NEW.supplier_invoice_id); is_invoice boolean; cited text; live boolean;
  slot bigint;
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
  PERFORM app._cgi_lock_document_months(p.company_id,coalesce(p.supplier_id,p.customer_id),p.direction,p.paid_on,ARRAY[doc]);
  SELECT coalesce(s.live,false) INTO live FROM public.ledger_settings s WHERE s.company_id=p.company_id FOR SHARE;
  SELECT * INTO STRICT co FROM public.companies WHERE id=p.company_id FOR SHARE;
  IF p.direction='out' THEN
    SELECT * INTO STRICT supplier FROM public.suppliers WHERE company_id=p.company_id AND id=p.supplier_id FOR SHARE;
    terms:=jsonb_build_object('seller_kind',supplier.cgi_kind,'buyer_kind',co.cgi_kind,'public_procurement',co.cgi_public_procurement,
      'turnover_centimes',co.cgi_turnover_centimes,
      'arf_issued_on',app._cgi_arf_as_of(p.company_id,supplier.id,supplier.tax_certificate_date,p.paid_on));
  ELSE
    SELECT * INTO STRICT cust FROM public.customers WHERE company_id=p.company_id AND id=p.customer_id FOR SHARE;
    terms:=jsonb_build_object('seller_kind',co.cgi_kind,'buyer_kind',cust.cgi_kind,'public_procurement',cust.cgi_public_procurement,
      'turnover_centimes',cust.cgi_turnover_centimes,
      'arf_issued_on',app._cgi_arf_as_of(p.company_id,NULL,co.tax_certificate_date,p.paid_on));
  END IF;
  lines:=app._cgi_document_lines(p.company_id,p.direction,doc,total,tax);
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
  IF gross>app._document_open(p.direction,doc) THEN RAISE EXCEPTION 'over_allocated'; END IF;
  slot:=nextval('app.cgi_cash_order');
  credit:=app._cgi_credit_lines(p.company_id,p.direction,doc,lines);
  result:=app._cgi_replay(p,doc,slot,NEW.id,terms,lines,credit,gross);
  IF result->>'status'='BLOCKED' THEN RAISE EXCEPTION '%',result->'errors'->>0; END IF;
  cited:=nullif(btrim(evidence->>'certificate_ref'),'');
  NEW.fiscal_evidence:=result||jsonb_build_object('terms',terms,'document_total',total,'certificate_ref',cited,
    'source_lines',lines,'credit_lines',credit,'slot',slot,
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
    IF cardinality(v_docs)>0 OR (p_method='cash' AND p_direction='out' AND p_paid_on>=DATE '2026-01-01') THEN
      PERFORM app._cgi_lock_document_months(v_company,p_partner_id,p_direction,p_paid_on,v_docs);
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
      NEW.cash_fiscal_order:=nextval('app.cgi_cash_order');
      SELECT * INTO settings FROM public.ledger_settings WHERE company_id=NEW.company_id FOR SHARE;
      IF coalesce(settings.live,false) AND NEW.expense_date>=settings.books_start
         AND NEW.total_centimes>0 AND NEW.vat_centimes IS NOT NULL THEN
        -- The newly confirmed expense follows all payments already recorded that day.
        basis.company_id:=NEW.company_id;
        basis.supplier_id:=NEW.supplier_id;
        basis.id:=NEW.id;
        basis.paid_on:=NEW.expense_date;
        basis.cash_fiscal_order:=NEW.cash_fiscal_order;
        basis.direction:='out';
        basis.method:='cash';
        history:=app._cgi_cash_history(basis,0,basis.id);
        eligible:=app._cgi_cash_eligible(NEW.total_centimes,history);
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
-- Cash eligibility and statutory rates matter under either ledger setting. Live
-- books also freeze monetary and line shares. A bank dishonour reports changes
-- to those shares as well, even when they were originally recorded as evidence.
DROP FUNCTION IF EXISTS app._cgi_result_changed(jsonb,jsonb,jsonb);
CREATE OR REPLACE FUNCTION app._cgi_result_changed(frozen jsonb,prior jsonb,replayed jsonb,p_check_amounts boolean) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT CASE WHEN replayed->>'status'='BLOCKED' THEN prior IS DISTINCT FROM replayed ELSE EXISTS (
    SELECT FROM jsonb_each(replayed) v
    WHERE (v.key IN ('eligible','ras_bp','ras_due_bp') OR
           (p_check_amounts AND v.key IN ('net','vat','recovered','lost','excluded','reintegration_ht','ras','lines')))
      AND frozen ? v.key AND frozen->v.key IS DISTINCT FROM v.value AND prior->v.key IS DISTINCT FROM v.value) END
$$;
ALTER FUNCTION app._cgi_result_changed(jsonb,jsonb,jsonb,boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_result_changed(jsonb,jsonb,jsonb,boolean) FROM PUBLIC;

-- A preview without frozen source lines still has its signed invoice. Replay both
-- histories from the same document, credit curve, gross amount and dated policy.
CREATE OR REPLACE FUNCTION app._cgi_replay_frozen(p public.payments,a public.payment_allocations,
  p_omit uuid DEFAULT NULL,p_void_payment uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,app,public AS $$
DECLARE
  f jsonb:=a.fiscal_evidence; doc uuid:=coalesce(a.invoice_id,a.supplier_invoice_id);
  lines jsonb:=f->'source_lines'; credit jsonb:=nullif(f->'credit_lines','null'::jsonb); tax bigint;
BEGIN
  IF lines IS NULL THEN
    IF p.direction='out' THEN SELECT vat_centimes INTO tax FROM public.supplier_invoices WHERE (company_id,id)=(p.company_id,doc);
    ELSE SELECT vat_centimes INTO tax FROM public.invoices WHERE (company_id,id)=(p.company_id,doc); END IF;
    lines:=app._cgi_document_lines(p.company_id,p.direction,doc,(f->>'document_total')::bigint,coalesce(tax,0));
    credit:=app._cgi_credit_lines(p.company_id,p.direction,doc,lines);
  END IF;
  RETURN app._cgi_replay(p,doc,coalesce((f->>'slot')::bigint,0),a.id,f->'terms',lines,credit,
    (f->>'gross')::bigint,p_omit,p_void_payment);
END $$;
ALTER FUNCTION app._cgi_replay_frozen(public.payments,public.payment_allocations,uuid,uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_replay_frozen(public.payments,public.payment_allocations,uuid,uuid) FROM PUBLIC;

-- The new row is now visible. Replay later installments against their original invoice
-- and policy inputs. Signed results, line allocations, certificates and journals stay frozen.
CREATE OR REPLACE FUNCTION app.tg_cgi_check_allocation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
DECLARE p public.payments; doc uuid:=coalesce(NEW.invoice_id,NEW.supplier_invoice_id);
  f jsonb:=NEW.fiscal_evidence; new_slot bigint:=(f->>'slot')::bigint;
  ledger_live boolean:=EXISTS (SELECT FROM public.ledger_settings s WHERE s.company_id=NEW.company_id AND s.live);
  later record; frozen jsonb; calculated jsonb; prior jsonb;
  old_day date; old_month date; new_month date; old_rate integer; due integer;
BEGIN
  SELECT * INTO STRICT p FROM public.payments WHERE (company_id,id)=(NEW.company_id,NEW.payment_id);
  FOR later IN
    SELECT q AS payment,a AS allocation,coalesce((a.fiscal_evidence->>'slot')::bigint,0) AS slot
    FROM public.payment_allocations a JOIN public.payments q ON (q.company_id,q.id)=(a.company_id,a.payment_id)
    WHERE a.company_id=p.company_id AND a.released_at IS NULL AND a.fiscal_evidence IS NOT NULL
      AND ((p.direction='out' AND a.supplier_invoice_id=doc) OR (p.direction='in' AND a.invoice_id=doc))
      AND (q.paid_on,q.number,coalesce((a.fiscal_evidence->>'slot')::bigint,0),a.id)>(p.paid_on,p.number,new_slot,NEW.id)
    ORDER BY q.paid_on,q.number,slot,a.id
  LOOP
    frozen:=(later.allocation).fiscal_evidence;
    calculated:=app._cgi_replay_frozen(later.payment,later.allocation);
    IF app._cgi_result_changed(frozen,frozen,calculated,ledger_live) THEN
      prior:=app._cgi_replay_frozen(later.payment,later.allocation,NEW.id);
      IF app._cgi_result_changed(frozen,prior,calculated,ledger_live) THEN RAISE EXCEPTION 'backdated_settlement'; END IF;
    END IF;
  END LOOP;

  IF (f->>'service_registered')::boolean THEN
    -- Moving a document's first registration may affect both its old and its new month.
    SELECT min(q.paid_on) INTO old_day FROM public.payment_allocations a
    JOIN public.payments q ON (q.company_id,q.id)=(a.company_id,a.payment_id)
    WHERE a.company_id=p.company_id AND ((p.direction='out' AND a.supplier_invoice_id=doc) OR (p.direction='in' AND a.invoice_id=doc))
      AND a.id<>NEW.id AND a.released_at IS NULL AND (a.fiscal_evidence->>'service_registered')::boolean;
    IF old_day IS NULL OR p.paid_on<=old_day THEN
      new_month:=date_trunc('month',p.paid_on)::date;
      old_month:=date_trunc('month',old_day)::date;
      FOR later IN
        SELECT q AS payment,a.id,coalesce(a.invoice_id,a.supplier_invoice_id) AS doc,a.fiscal_evidence AS proof,
          coalesce((a.fiscal_evidence->>'slot')::bigint,0) AS slot
        FROM public.payments q JOIN public.payment_allocations a ON (a.company_id,a.payment_id)=(q.company_id,q.id)
        WHERE q.company_id=p.company_id AND q.direction=p.direction AND
          ((p.direction='out' AND q.supplier_id=p.supplier_id) OR (p.direction='in' AND q.customer_id=p.customer_id))
          AND ((q.paid_on>=p.paid_on AND q.paid_on<new_month+interval '1 month')
            OR (q.paid_on>=old_month AND q.paid_on<old_month+interval '1 month'))
          AND (q.paid_on,q.number,coalesce((a.fiscal_evidence->>'slot')::bigint,0),a.id)>(p.paid_on,p.number,new_slot,NEW.id)
          AND a.released_at IS NULL AND (a.fiscal_evidence->>'service_registered')::boolean
          AND coalesce(a.invoice_id,a.supplier_invoice_id)<>doc AND (a.fiscal_evidence->>'document_total')::bigint<=500000
        ORDER BY q.paid_on,q.number,slot,a.id
      LOOP
        due:=app._cgi_ras_rate(later.proof->'terms',(later.proof->>'document_total')::bigint,
          app._cgi_service_basis(later.payment,later.doc,later.slot,later.id,(later.proof->>'document_total')::bigint),
          (later.proof->>'arf_valid')::boolean);
        old_rate:=CASE WHEN later.proof ? 'ras_due_bp' THEN (later.proof->>'ras_due_bp')::integer
                       ELSE (later.proof->>'ras_bp')::integer END;
        IF due IS DISTINCT FROM old_rate AND due IS DISTINCT FROM app._cgi_ras_rate(later.proof->'terms',
          (later.proof->>'document_total')::bigint,app._cgi_service_basis(later.payment,later.doc,later.slot,later.id,
          (later.proof->>'document_total')::bigint,NEW.id),(later.proof->>'arf_valid')::boolean) THEN
          RAISE EXCEPTION 'backdated_settlement';
        END IF;
      END LOOP;
    END IF;
  END IF;
  IF (f->>'net')::bigint<>NEW.amount_centimes THEN RAISE EXCEPTION 'net_settlement_mismatch'; END IF;
  IF (f->>'ras')::bigint>0 AND f->>'certificate_ref' IS NULL THEN RAISE EXCEPTION 'ras_certificate_required'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS cgi_check_allocation ON public.payment_allocations;
CREATE TRIGGER cgi_check_allocation AFTER INSERT ON public.payment_allocations FOR EACH ROW
  WHEN (NEW.fiscal_evidence IS NOT NULL) EXECUTE FUNCTION app.tg_cgi_check_allocation();

-- The old prefix is the current prefix less this operation's change in cash reserved.
CREATE OR REPLACE FUNCTION app._cgi_cash_changed(gross bigint,frozen bigint,history jsonb,delta bigint,same_day boolean)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,app AS $$
  SELECT eligible<>frozen AND eligible<>app._cgi_cash_eligible(gross,jsonb_build_object(
    'cash_today',(history->>'cash_today')::bigint-CASE WHEN same_day THEN delta ELSE 0 END,
    'cash_month',(history->>'cash_month')::bigint-delta))
  FROM (SELECT app._cgi_cash_eligible(gross,history) AS eligible) current_amount
$$;
ALTER FUNCTION app._cgi_cash_changed(bigint,bigint,jsonb,bigint,boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_cash_changed(bigint,bigint,jsonb,bigint,boolean) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app._cgi_check_later_cash(p public.payments,delta bigint,
  p_omit uuid DEFAULT NULL,p_void_payment uuid DEFAULT NULL) RETURNS void
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,app,public AS $$
DECLARE candidate public.payments; later record; cash jsonb;
BEGIN
  IF delta=0 THEN RETURN; END IF;
  FOR later IN
    SELECT q AS payment,a.id,coalesce((a.fiscal_evidence->>'slot')::bigint,0) AS slot,
           (a.fiscal_evidence->>'gross')::bigint AS gross,(a.fiscal_evidence->>'eligible')::bigint AS eligible
    FROM public.payments q JOIN public.payment_allocations a ON (a.company_id,a.payment_id)=(q.company_id,q.id)
    WHERE q.company_id=p.company_id AND q.direction='out' AND q.supplier_id=p.supplier_id AND q.method='cash'
      AND q.paid_on>=p.paid_on AND q.paid_on<date_trunc('month',p.paid_on)+interval '1 month'
      AND (q.paid_on,coalesce(q.cash_fiscal_order,0),q.id)>(p.paid_on,coalesce(p.cash_fiscal_order,0),p.id)
      AND q.status NOT IN ('bounced','cancelled') AND a.released_at IS NULL AND (a.fiscal_evidence->>'cash_counted')::boolean
    ORDER BY q.paid_on,q.cash_fiscal_order,slot,a.id
  LOOP
    cash:=app._cgi_cash_history(later.payment,later.slot,later.id,p_omit,p_void_payment);
    IF app._cgi_cash_changed(later.gross,later.eligible,cash,delta,(later.payment).paid_on=p.paid_on) THEN
      RAISE EXCEPTION 'backdated_settlement';
    END IF;
  END LOOP;
  FOR later IN
    SELECT e.* FROM public.expenses e WHERE e.company_id=p.company_id AND e.supplier_id=p.supplier_id
      AND e.paid_from='cash' AND e.status='confirmed' AND e.cash_fiscal_evidence IS NOT NULL
      AND e.expense_date>=p.paid_on AND e.expense_date<date_trunc('month',p.paid_on)+interval '1 month'
      AND (e.expense_date,coalesce(e.cash_fiscal_order,(e.cash_fiscal_evidence->>'order')::bigint,0),e.id)>
          (p.paid_on,coalesce(p.cash_fiscal_order,0),p.id)
    ORDER BY e.expense_date,e.cash_fiscal_order,e.id
  LOOP
    candidate.company_id:=p.company_id; candidate.supplier_id:=p.supplier_id; candidate.id:=later.id;
    candidate.paid_on:=later.expense_date;
    candidate.cash_fiscal_order:=coalesce(later.cash_fiscal_order,(later.cash_fiscal_evidence->>'order')::bigint);
    cash:=app._cgi_cash_history(candidate,0,candidate.id,p_omit,p_void_payment);
    IF app._cgi_cash_changed(later.total_centimes,(later.cash_fiscal_evidence->>'eligible')::bigint,cash,delta,later.expense_date=p.paid_on) THEN
      RAISE EXCEPTION 'backdated_settlement';
    END IF;
  END LOOP;
END $$;
ALTER FUNCTION app._cgi_check_later_cash(public.payments,bigint,uuid,uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_check_later_cash(public.payments,bigint,uuid,uuid) FROM PUBLIC;

-- Validate cash at the end of the transaction: an inline documented exception may replace
-- an advance's provisional reservation before the record operation returns.
CREATE OR REPLACE FUNCTION app.tg_cgi_check_cash() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
DECLARE p public.payments; delta bigint;
BEGIN
  IF TG_TABLE_NAME='expenses' THEN
    IF TG_OP='UPDATE' AND OLD.status='confirmed' THEN RETURN NULL; END IF;
    p.company_id:=NEW.company_id; p.supplier_id:=NEW.supplier_id; p.id:=NEW.id;
    p.paid_on:=NEW.expense_date; p.cash_fiscal_order:=NEW.cash_fiscal_order; delta:=NEW.total_centimes;
  ELSIF TG_TABLE_NAME='payment_allocations' THEN
    SELECT * INTO STRICT p FROM public.payments WHERE (company_id,id)=(NEW.company_id,NEW.payment_id);
    delta:=(CASE WHEN (NEW.fiscal_evidence->>'cash_counted')::boolean THEN (NEW.fiscal_evidence->>'gross')::bigint ELSE 0 END)-NEW.amount_centimes;
  ELSE
    p:=NEW;
    SELECT p.amount_centimes+coalesce(sum(CASE WHEN (a.fiscal_evidence->>'cash_counted')::boolean
        THEN (a.fiscal_evidence->>'gross')::bigint ELSE 0 END-a.amount_centimes),0)
      INTO delta FROM public.payment_allocations a WHERE (a.company_id,a.payment_id)=(p.company_id,p.id)
        AND a.released_at IS NULL AND a.fiscal_evidence IS NOT NULL;
  END IF;
  PERFORM app._cgi_check_later_cash(p,delta);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS cgi_cash_payment_result ON public.payments;
CREATE CONSTRAINT TRIGGER cgi_cash_payment_result AFTER INSERT ON public.payments DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.direction='out' AND NEW.method='cash' AND NEW.paid_on>=DATE '2026-01-01') EXECUTE FUNCTION app.tg_cgi_check_cash();
DROP TRIGGER IF EXISTS cgi_cash_allocation_result ON public.payment_allocations;
CREATE CONSTRAINT TRIGGER cgi_cash_allocation_result AFTER INSERT ON public.payment_allocations DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.direction='out' AND NEW.fiscal_evidence->'terms'->>'method'='cash') EXECUTE FUNCTION app.tg_cgi_check_cash();
DROP TRIGGER IF EXISTS cgi_cash_expense_result ON public.expenses;
CREATE CONSTRAINT TRIGGER cgi_cash_expense_result AFTER INSERT OR UPDATE OF status ON public.expenses DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.paid_from='cash' AND NEW.supplier_id IS NOT NULL AND NEW.status='confirmed' AND NEW.expense_date>=DATE '2026-01-01')
  EXECUTE FUNCTION app.tg_cgi_check_cash();

-- An accountant can read the warning on the affected payment even with the ledger off.
-- Its links identify the exact allocation and bank event independently of the note text.
DO $install$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.record_notes'::regclass
                 AND attname='cgi_recheck_allocation_id' AND NOT attisdropped) THEN
    ALTER TABLE public.record_notes ADD COLUMN cgi_recheck_allocation_id uuid, ADD COLUMN cgi_bounced_payment_id uuid,
      ADD FOREIGN KEY (company_id,cgi_recheck_allocation_id) REFERENCES public.payment_allocations(company_id,id) NOT VALID,
      ADD FOREIGN KEY (company_id,cgi_bounced_payment_id) REFERENCES public.payments(company_id,id) NOT VALID;
  END IF;
END
$install$;
CREATE UNIQUE INDEX IF NOT EXISTS record_notes_cgi_bounce ON public.record_notes(company_id,cgi_recheck_allocation_id,cgi_bounced_payment_id)
  WHERE cgi_recheck_allocation_id IS NOT NULL;

-- Compare the history before and after omitting one allocation (manual release) or
-- the entire instrument (bounce/cancellation). Sibling allocations disappear together.
CREATE OR REPLACE FUNCTION app._cgi_check_release(p public.payments,p_allocation uuid,p_bounce_on date) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,app,public AS $$
DECLARE
  docs uuid[]; void_payment uuid:=CASE WHEN p_allocation IS NULL THEN p.id END;
  later record; frozen jsonb; prior jsonb; replayed jsonb; delta bigint; check_amounts boolean;
BEGIN
  SELECT array_agg(DISTINCT coalesce(a.invoice_id,a.supplier_invoice_id)) INTO docs
    FROM public.payment_allocations a WHERE (a.company_id,a.payment_id)=(p.company_id,p.id)
      AND a.released_at IS NULL AND (p_allocation IS NULL OR a.id=p_allocation);
  PERFORM app._cgi_lock_document_months(p.company_id,coalesce(p.supplier_id,p.customer_id),p.direction,p.paid_on,docs);

  IF p.direction='out' AND p.method='cash' THEN
    -- A manual release restores net cash to the advance. Cancelling also removes its reservation.
    SELECT coalesce(sum(CASE WHEN a.fiscal_evidence IS NULL THEN 0
        WHEN (a.fiscal_evidence->>'cash_counted')::boolean THEN (a.fiscal_evidence->>'gross')::bigint-a.amount_centimes
        ELSE -a.amount_centimes END),0) INTO delta
      FROM public.payment_allocations a WHERE (a.company_id,a.payment_id)=(p.company_id,p.id) AND a.released_at IS NULL
        AND (p_allocation IS NULL OR a.id=p_allocation);
    delta:=-delta-CASE WHEN void_payment IS NOT NULL THEN p.amount_centimes ELSE 0 END;
    PERFORM app._cgi_check_later_cash(p,delta,p_allocation,void_payment);
  END IF;
  IF docs IS NULL THEN RETURN; END IF;
  check_amounts:=p_bounce_on IS NOT NULL OR coalesce((
    SELECT s.live FROM public.ledger_settings s WHERE s.company_id=p.company_id FOR SHARE
  ),false);

  FOR later IN
    WITH service_months AS (
      SELECT DISTINCT date_trunc('month',q.paid_on)::date AS month FROM public.payment_allocations a
        JOIN public.payments q ON (q.company_id,q.id)=(a.company_id,a.payment_id)
       WHERE a.company_id=p.company_id AND q.paid_on>=p.paid_on AND a.released_at IS NULL
         AND coalesce(a.invoice_id,a.supplier_invoice_id)=ANY(docs) AND (a.fiscal_evidence->>'service_registered')::boolean
    )
    SELECT q AS payment,a AS allocation FROM public.payments q
      JOIN public.payment_allocations a ON (a.company_id,a.payment_id)=(q.company_id,q.id)
      WHERE q.company_id=p.company_id AND q.direction=p.direction AND q.paid_on>=p.paid_on
        AND ((p.direction='out' AND q.supplier_id=p.supplier_id) OR (p.direction='in' AND q.customer_id=p.customer_id))
        AND q.id IS DISTINCT FROM void_payment AND a.id IS DISTINCT FROM p_allocation
        AND a.released_at IS NULL AND a.fiscal_evidence IS NOT NULL AND (
          coalesce(a.invoice_id,a.supplier_invoice_id)=ANY(docs)
          OR (q.id=p.id AND p.method='cash')
          OR ((a.fiscal_evidence->>'service_registered')::boolean AND (a.fiscal_evidence->>'document_total')::bigint<=500000
              AND date_trunc('month',q.paid_on)::date IN (SELECT month FROM service_months)))
  LOOP
    frozen:=(later.allocation).fiscal_evidence;
    replayed:=app._cgi_replay_frozen(later.payment,later.allocation,p_allocation,void_payment);
    IF app._cgi_result_changed(frozen,frozen,replayed,check_amounts) THEN
      prior:=app._cgi_replay_frozen(later.payment,later.allocation);
      IF app._cgi_result_changed(frozen,prior,replayed,check_amounts) THEN
        IF p_bounce_on IS NULL THEN RAISE EXCEPTION 'backdated_settlement'; END IF;
        INSERT INTO public.record_notes(company_id,record_type,record_id,kind,author_user_id,body,cgi_recheck_allocation_id,cgi_bounced_payment_id)
          VALUES (p.company_id,'payment',(later.payment).id,'note',app.current_user_id(),
            format('Règlement à recalculer après le rejet %s %s le %s. Lettrage %s.',
              CASE p.method WHEN 'lcn' THEN 'de l''effet' ELSE 'du chèque' END,
              left(p.instrument_number,200),p_bounce_on,(later.allocation).id),(later.allocation).id,p.id);
      END IF;
    END IF;
  END LOOP;
END $$;
ALTER FUNCTION app._cgi_check_release(public.payments,uuid,date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_check_release(public.payments,uuid,date) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.tg_cgi_void_payment() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,app AS $$
BEGIN
  PERFORM app._cgi_check_release(OLD,NULL,CASE WHEN NEW.method IN ('cheque','lcn') AND NEW.status='bounced' THEN NEW.status_changed_on END);
  RETURN NEW;
END $$;
ALTER FUNCTION app.tg_cgi_void_payment() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_cgi_void_payment() FROM PUBLIC;
-- This runs before cgi_payment_cash_lock takes the original payment month's lock.
DROP TRIGGER IF EXISTS cgi_check_payment_release ON public.payments;
CREATE TRIGGER cgi_check_payment_release BEFORE UPDATE OF status ON public.payments FOR EACH ROW
  WHEN (NEW.status IN ('bounced','cancelled') AND OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION app.tg_cgi_void_payment();

-- Take the document and months before locking the allocation row. A concurrent
-- dishonour may need a foreign-key reference to this allocation for its review note.
CREATE OR REPLACE FUNCTION app.release_allocation(p_allocation_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
DECLARE a public.payment_allocations; p public.payments;
BEGIN
  SELECT * INTO a FROM public.payment_allocations WHERE company_id=app.current_company_id() AND id=p_allocation_id;
  IF NOT FOUND THEN
    IF NOT (app.has_permission('payments.record') OR app.has_permission('supplier_payments.record')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RAISE EXCEPTION 'not_found';
  END IF;
  p:=app._payment_for(a.payment_id);
  PERFORM app._cgi_lock_document_months(p.company_id,coalesce(p.supplier_id,p.customer_id),p.direction,p.paid_on,
    ARRAY[coalesce(a.invoice_id,a.supplier_invoice_id)]);
  UPDATE public.payment_allocations SET released_at=now(),released_by=app.current_user_id()
    WHERE company_id=p.company_id AND id=a.id AND released_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'already_decided'; END IF;
END $$;

-- A manual release uses the accounting day of release; a dishonour already supplies
-- the bank's effective day. Keep the date in the immutable allocation's release.
CREATE OR REPLACE FUNCTION app.tg_cgi_release_day() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,app AS $$
DECLARE p public.payments;
BEGIN
  IF OLD.released_at IS NULL AND NEW.released_at IS NOT NULL THEN
    SELECT * INTO STRICT p FROM public.payments WHERE (company_id,id)=(OLD.company_id,OLD.payment_id);
    IF p.status NOT IN ('bounced','cancelled') THEN
      PERFORM app._cgi_check_release(p,OLD.id,NULL);
    END IF;
    IF OLD.fiscal_evidence IS NOT NULL THEN
      NEW.released_on:=coalesce(NEW.released_on,app._casablanca_day(NEW.released_at));
    END IF;
  END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION app.tg_cgi_release_day() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_cgi_release_day() FROM PUBLIC;
DROP TRIGGER IF EXISTS cgi_release_day ON public.payment_allocations;
CREATE TRIGGER cgi_release_day BEFORE UPDATE OF released_at ON public.payment_allocations FOR EACH ROW EXECUTE FUNCTION app.tg_cgi_release_day();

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
DROP FUNCTION IF EXISTS app._cgi_cash_frozen_later(public.payments);
DROP FUNCTION IF EXISTS app._cgi_allocation_history(public.payments,uuid);
DROP FUNCTION IF EXISTS app._cgi_remaining_lines(uuid,text,uuid,jsonb);
ALTER FUNCTION app._cgi_lock_document_months(uuid,uuid,text,date,uuid[]) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_lock_document_months(uuid,uuid,text,date,uuid[]) FROM PUBLIC;
ALTER FUNCTION app._cgi_cash_history(public.payments,bigint,uuid,uuid,uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_cash_history(public.payments,bigint,uuid,uuid,uuid) FROM PUBLIC;
ALTER FUNCTION app._cgi_service_basis(public.payments,uuid,bigint,uuid,bigint,uuid,uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_service_basis(public.payments,uuid,bigint,uuid,bigint,uuid,uuid) FROM PUBLIC;
ALTER FUNCTION app._cgi_allocation_history(public.payments,uuid,bigint,uuid,uuid,uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_allocation_history(public.payments,uuid,bigint,uuid,uuid,uuid) FROM PUBLIC;
ALTER FUNCTION app._cgi_document_lines(uuid,text,uuid,bigint,bigint) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_document_lines(uuid,text,uuid,bigint,bigint) FROM PUBLIC;
ALTER FUNCTION app._cgi_credit_lines(uuid,text,uuid,jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_credit_lines(uuid,text,uuid,jsonb) FROM PUBLIC;
ALTER FUNCTION app._cgi_unpaid_lines(public.payments,uuid,bigint,uuid,jsonb,jsonb,uuid,uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_unpaid_lines(public.payments,uuid,bigint,uuid,jsonb,jsonb,uuid,uuid) FROM PUBLIC;
ALTER FUNCTION app._cgi_replay(public.payments,uuid,bigint,uuid,jsonb,jsonb,jsonb,bigint,uuid,uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_replay(public.payments,uuid,bigint,uuid,jsonb,jsonb,jsonb,bigint,uuid,uuid) FROM PUBLIC;
ALTER FUNCTION app.tg_cgi_check_allocation() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_cgi_check_allocation() FROM PUBLIC;
ALTER FUNCTION app.tg_cgi_check_cash() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_cgi_check_cash() FROM PUBLIC;
