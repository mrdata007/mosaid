-- 0038: what the Odoo importer (tools/odoo-import) needs [Ali 2026-11-17, DECISIONS.md "Odoo import"].
--
-- 1. import_refs: one row per record brought in from Odoo: (company, source 'odoo', entity, Odoo
--    external ref) unique, the id of our row it became, and a small jsonb of source values we have
--    no column for yet (email, sale price, cost, category, original TTC of an open invoice). OWNER
--    ONLY (read and write), like the invoicing switch: an import is a CEO action, and data may
--    hold costs. Written only through app.record_import_ref (target must exist in the company
--    table of the entity), read through the table (policy) or app.find_import_ref. Append-only:
--    app_user has SELECT only. This is what makes a re-run load 0 new rows.
-- 2. Opening OPEN ITEMS: several opening rows per customer / supplier, each carrying the Odoo
--    document number in a new column opening_ref (NULL = the old lump opening balance). Unique per
--    company and table among openings (duplicate_document). The old "one opening per partner" index
--    is replaced by "one LUMP opening per partner". A lump opening and itemised openings never mix
--    for one partner (already_decided, both ways: set_*_opening_balance already refuses when any
--    opening exists). Openings stay outside our numbering, mentions and TVA summaries (unchanged):
--    an Odoo invoice is NEVER re-posted through app.post_invoice.
--    app.add_customer_open_item (sales.post) mirrors app.set_customer_opening_balance (dates:
--    invalid_date); app.add_supplier_open_item (purchases.post) mirrors
--    app.set_supplier_opening_balance (due before date: invalid_event), plus the supplier's own
--    invoice reference in supplier_ref.
--
-- Error codes used: forbidden_role, invalid_event, not_found, duplicate_document, already_decided,
-- invalid_amount, invalid_date. No new code.

-- ---------------------------------------------------------------------------------------------
-- 1. import_refs
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.import_refs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL REFERENCES public.companies (id),
  source       text NOT NULL DEFAULT 'odoo' CHECK (source = 'odoo'),
  entity       text NOT NULL CHECK (entity IN ('customer', 'supplier', 'product', 'customer_invoice', 'supplier_bill')),
  external_ref text NOT NULL CHECK (btrim(external_ref) <> '' AND length(external_ref) <= 200),
  target_id    uuid NOT NULL,
  data         jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(data) = 'object'),
  imported_by  uuid NOT NULL,
  imported_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, source, entity, external_ref),
  FOREIGN KEY (company_id, imported_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX import_refs_target_idx ON public.import_refs (company_id, entity, target_id);
ALTER TABLE public.import_refs OWNER TO app_owner;
ALTER TABLE public.import_refs ENABLE ROW LEVEL SECURITY;
CREATE POLICY import_refs_select ON public.import_refs FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.is_owner()));
GRANT SELECT ON public.import_refs TO app_user;

-- Owner only. Entity unknown, ref blank / over 200 chars, data not an object or over 16 KB ->
-- invalid_event; target not in the company table of the entity -> not_found; ref already recorded
-- for this company and entity -> duplicate_document.
CREATE FUNCTION app.record_import_ref(p_entity text, p_external_ref text, p_target_id uuid, p_data jsonb DEFAULT '{}')
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_found boolean;
    v_id uuid;
  BEGIN
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    v_company := app.current_company_id();
    IF p_entity IS NULL OR p_entity NOT IN ('customer', 'supplier', 'product', 'customer_invoice', 'supplier_bill')
       OR p_external_ref IS NULL OR btrim(p_external_ref) = '' OR length(p_external_ref) > 200
       OR p_target_id IS NULL
       OR p_data IS NULL OR jsonb_typeof(p_data) <> 'object' OR octet_length(p_data::text) > 16384 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_found := CASE p_entity
      WHEN 'customer' THEN EXISTS (SELECT 1 FROM public.customers x WHERE x.company_id = v_company AND x.id = p_target_id)
      WHEN 'supplier' THEN EXISTS (SELECT 1 FROM public.suppliers x WHERE x.company_id = v_company AND x.id = p_target_id)
      WHEN 'product' THEN EXISTS (SELECT 1 FROM public.items x WHERE x.company_id = v_company AND x.id = p_target_id)
      WHEN 'customer_invoice' THEN EXISTS (SELECT 1 FROM public.invoices x
                                             WHERE x.company_id = v_company AND x.id = p_target_id AND x.kind = 'opening')
      ELSE EXISTS (SELECT 1 FROM public.supplier_invoices x
                    WHERE x.company_id = v_company AND x.id = p_target_id AND x.kind = 'opening')
    END;
    IF NOT v_found THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    BEGIN
      INSERT INTO public.import_refs (company_id, entity, external_ref, target_id, data, imported_by)
      VALUES (v_company, p_entity, p_external_ref, p_target_id, p_data, app.current_user_id())
      RETURNING id INTO v_id;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'duplicate_document';
    END;
    RETURN v_id;
  END
  $$;

-- Owner only. The id of our row for this Odoo ref, or NULL.
CREATE FUNCTION app.find_import_ref(p_entity text, p_external_ref text) RETURNS uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_id uuid;
  BEGIN
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    SELECT r.target_id INTO v_id FROM public.import_refs r
     WHERE r.company_id = app.current_company_id() AND r.source = 'odoo'
       AND r.entity = p_entity AND r.external_ref = p_external_ref;
    RETURN v_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Opening open items
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.invoices
  ADD COLUMN opening_ref text CHECK (opening_ref IS NULL OR (kind = 'opening' AND btrim(opening_ref) <> '' AND length(opening_ref) <= 200));
ALTER TABLE public.supplier_invoices
  ADD COLUMN opening_ref text CHECK (opening_ref IS NULL OR (kind = 'opening' AND btrim(opening_ref) <> '' AND length(opening_ref) <= 200));

DROP INDEX public.invoices_opening_uq;
CREATE UNIQUE INDEX invoices_opening_uq ON public.invoices (company_id, customer_id) WHERE kind = 'opening' AND opening_ref IS NULL;
CREATE UNIQUE INDEX invoices_opening_ref_uq ON public.invoices (company_id, opening_ref) WHERE opening_ref IS NOT NULL;

DROP INDEX public.supplier_invoices_opening_uq;
CREATE UNIQUE INDEX supplier_invoices_opening_uq ON public.supplier_invoices (company_id, supplier_id) WHERE kind = 'opening' AND opening_ref IS NULL;
CREATE UNIQUE INDEX supplier_invoices_opening_ref_uq ON public.supplier_invoices (company_id, opening_ref) WHERE opening_ref IS NOT NULL;

-- sales.post. One unpaid document from before the system (e.g. an Odoo invoice), amount = what is
-- still owed. Checks in the order of set_customer_opening_balance: customer (not_found), amount
-- (invalid_amount), dates (invalid_date: missing, future, due before date), then ref blank
-- (invalid_event), a lump opening for this customer (already_decided), ref already used
-- (duplicate_document).
CREATE FUNCTION app.add_customer_open_item(p_customer_id uuid, p_reference text, p_amount_centimes bigint,
                                           p_date date, p_due_date date DEFAULT NULL)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_incl boolean;
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('sales.post');
    v_company := app.current_company_id();
    PERFORM 1 FROM public.customers c WHERE c.company_id = v_company AND c.id = p_customer_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_amount_centimes IS NULL OR p_amount_centimes <= 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_date IS NULL OR p_date > app.today() OR (p_due_date IS NOT NULL AND p_due_date < p_date) THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF p_reference IS NULL OR btrim(p_reference) = '' OR length(p_reference) > 200 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF EXISTS (SELECT 1 FROM public.invoices x WHERE x.company_id = v_company AND x.customer_id = p_customer_id
                                                AND x.kind = 'opening' AND x.opening_ref IS NULL) THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF EXISTS (SELECT 1 FROM public.invoices x WHERE x.company_id = v_company AND x.opening_ref = btrim(p_reference)) THEN
      RAISE EXCEPTION 'duplicate_document';
    END IF;
    SELECT c.prices_include_vat INTO v_incl FROM public.companies c WHERE c.id = v_company;
    BEGIN
      INSERT INTO public.invoices (company_id, kind, status, customer_id, invoice_date, due_date, prices_include_vat,
                                   ht_centimes, vat_centimes, ttc_centimes, opening_ref, created_by, posted_by, posted_at)
      VALUES (v_company, 'opening', 'posted', p_customer_id, p_date, p_due_date, v_incl,
              p_amount_centimes, 0, p_amount_centimes, btrim(p_reference), app.current_user_id(), app.current_user_id(), now())
      RETURNING id INTO v_id;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'duplicate_document';
    END;
    RETURN v_id;
  END
  $$;

-- purchases.post. Same as the customer side; dates like set_supplier_opening_balance (missing or
-- future -> invalid_date, due before date -> invalid_event). p_supplier_ref: the supplier's own
-- invoice number (optional).
CREATE FUNCTION app.add_supplier_open_item(p_supplier_id uuid, p_reference text, p_supplier_ref text,
                                           p_amount_centimes bigint, p_date date, p_due_date date DEFAULT NULL)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('purchases.post');
    v_company := app.current_company_id();
    PERFORM 1 FROM public.suppliers s WHERE s.company_id = v_company AND s.id = p_supplier_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_amount_centimes IS NULL OR p_amount_centimes <= 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_date IS NULL OR p_date > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF p_due_date IS NOT NULL AND p_due_date < p_date THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_reference IS NULL OR btrim(p_reference) = '' OR length(p_reference) > 200 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF EXISTS (SELECT 1 FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.supplier_id = p_supplier_id
                                                         AND x.kind = 'opening' AND x.opening_ref IS NULL) THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF EXISTS (SELECT 1 FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.opening_ref = btrim(p_reference)) THEN
      RAISE EXCEPTION 'duplicate_document';
    END IF;
    BEGIN
      INSERT INTO public.supplier_invoices (company_id, kind, supplier_id, supplier_ref, invoice_date, due_date, total_centimes,
                                            vat_centimes, status, opening_ref, proposed_by, decided_by, decided_at)
      VALUES (v_company, 'opening', p_supplier_id, nullif(btrim(p_supplier_ref), ''), p_date, p_due_date, p_amount_centimes,
              0, 'confirmed', btrim(p_reference), app.current_user_id(), app.current_user_id(), now())
      RETURNING id INTO v_id;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'duplicate_document';
    END;
    RETURN v_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Owners and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app.record_import_ref(text, text, uuid, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.find_import_ref(text, text) OWNER TO app_owner;
ALTER FUNCTION app.add_customer_open_item(uuid, text, bigint, date, date) OWNER TO app_owner;
ALTER FUNCTION app.add_supplier_open_item(uuid, text, text, bigint, date, date) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app.record_import_ref(text, text, uuid, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.find_import_ref(text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.add_customer_open_item(uuid, text, bigint, date, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.add_supplier_open_item(uuid, text, text, bigint, date, date) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.record_import_ref(text, text, uuid, jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.find_import_ref(text, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.add_customer_open_item(uuid, text, bigint, date, date) TO app_user;
GRANT EXECUTE ON FUNCTION app.add_supplier_open_item(uuid, text, text, bigint, date, date) TO app_user;
