-- 0133: Marchés step MP3b — the invoice from an approved décompte and what the buyer holds back.
-- Spec docs/superpowers/specs/2026-11-19-mp3-contracts-decomptes.md. REVIEW STOP: money.
--
-- 1. invoice_holdbacks (invoice, décompte, kind retenue_garantie | penalite | avance_remboursement |
--    retenue_source | autre, amount = the BUYER's period figure (non-zero; autre only when it is a
--    deduction), expected_release_on: retenue = the final reception date when known, else NULL;
--    released_on NULL). Read with contracts.view (RLS, app.holdbacks_list). The existing aging is
--    untouched (holdbacks are listed apart).
-- 2. app.create_invoice_from_decompte_once(event, décompte, invoice_date): contracts.post AND
--    sales.manage (API stepUp: PIN). Same event + same content -> the same invoice id (nothing
--    re-run); other content -> invalid_event (client_events kind decompte_invoice). Needs: décompte
--    approuve (facture -> already_decided; QA fix MEDIUM 4: cancelling its draft invoice sends the
--    décompte back to approuve, trigger below), the decompte_approved check APPROVED at the décompte's current
--    rev and the contract_terms check APPROVED at the current terms_rev (else check_required; the
--    asker cannot approve his own, 0130). Builds a DRAFT invoice with the steps of app.create_invoice
--    (0077 body): open project (the contract's), customer = the contract's, prices_include_vat =
--    false, lines through app._write_invoice_lines, then app._invoice_over_order. invoice_date =
--    p_invoice_date (NULL = today; future -> invalid_date); due_date = invoice_date + payment_days.
--    One line per VAT rate with a positive buyer period HT (works + revision): "Décompte provisoire
--    n° N — marché <number> — travaux de la période (TVA x %)", qty 1, unit price = that HT; its VAT
--    is then round(HT x rate / 10000), the décompte's instalment VAT to the centime. A negative period
--    HT at a rate -> negative_instalment (credit notes = Left); no positive rate -> empty_document.
--    Private contract: "Situation n° N". Décompte -> facture, invoice_id set.
-- 3. Trigger: a final reception saved / moved -> the contract's unreleased retenue holdbacks expect
--    their release on that date.

CREATE TABLE public.invoice_holdbacks (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid NOT NULL REFERENCES public.companies (id),
  invoice_id          uuid NOT NULL,
  contract_id         uuid NOT NULL,
  decompte_id         uuid NOT NULL,
  kind                text NOT NULL CHECK (kind IN ('retenue_garantie', 'penalite', 'avance_remboursement', 'retenue_source', 'autre')),
  amount_centimes     bigint NOT NULL CHECK (amount_centimes <> 0 AND amount_centimes BETWEEN -100000000000000 AND 100000000000000),
  expected_release_on date,
  released_on         date,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (invoice_id, kind),
  FOREIGN KEY (company_id, invoice_id) REFERENCES public.invoices (company_id, id),
  FOREIGN KEY (company_id, contract_id, decompte_id) REFERENCES public.decomptes (company_id, contract_id, id)
);
CREATE INDEX invoice_holdbacks_contract_idx ON public.invoice_holdbacks (company_id, contract_id);

ALTER TABLE public.invoice_holdbacks OWNER TO app_owner;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.invoice_holdbacks FOR EACH ROW EXECUTE FUNCTION app.audit_row();
ALTER TABLE public.invoice_holdbacks ENABLE ROW LEVEL SECURITY;
CREATE POLICY invoice_holdbacks_select ON public.invoice_holdbacks FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('contracts.view')));
GRANT SELECT ON public.invoice_holdbacks TO app_user;

-- Trigger (header 3).
CREATE FUNCTION app.tg_reception_holdbacks() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NEW.kind = 'definitive' THEN
      UPDATE public.invoice_holdbacks h SET expected_release_on = NEW.reception_on
       WHERE h.company_id = NEW.company_id AND h.contract_id = NEW.contract_id AND h.kind = 'retenue_garantie' AND h.released_on IS NULL
         AND h.expected_release_on IS DISTINCT FROM NEW.reception_on;
    END IF;
    RETURN NULL;
  END
  $$;
CREATE TRIGGER contract_receptions_holdbacks AFTER INSERT OR UPDATE OF reception_on ON public.contract_receptions
  FOR EACH ROW EXECUTE FUNCTION app.tg_reception_holdbacks();

-- QA fix (MEDIUM 4). Trigger: the draft invoice of a décompte cancelled -> the décompte is
-- approuve again (invoice_id and frozen figures cleared, its holdbacks removed) so it can be invoiced
-- again and décompte n+1 cannot open on it. Its rev moves (new check) when its live buyer figures
-- differ from the frozen ones. A later décompte already open -> document_linked (cancel refused).
CREATE FUNCTION app.tg_invoice_cancel_decompte() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.decomptes%ROWTYPE;
    v_live jsonb;
  BEGIN
    IF NEW.status <> 'cancelled' OR OLD.status = 'cancelled' THEN
      RETURN NULL;
    END IF;
    FOR d IN SELECT * FROM public.decomptes x WHERE x.company_id = NEW.company_id AND x.invoice_id = NEW.id FOR UPDATE LOOP
      IF EXISTS (SELECT 1 FROM public.decomptes x WHERE x.contract_id = d.contract_id AND x.number > d.number) THEN
        RAISE EXCEPTION 'document_linked';
      END IF;
      DELETE FROM public.invoice_holdbacks h WHERE h.invoice_id = NEW.id;
      UPDATE public.decomptes SET status = 'approuve', invoice_id = NULL, frozen_figures = NULL, updated_at = now() WHERE id = d.id;
      BEGIN
        v_live := app._decompte_cum(d.id, 'buyer');
      EXCEPTION WHEN raise_exception THEN
        v_live := NULL;
      END;
      IF v_live IS DISTINCT FROM d.frozen_figures -> 'buyer' THEN
        UPDATE public.decomptes SET rev = rev + 1 WHERE id = d.id;
      END IF;
    END LOOP;
    RETURN NULL;
  END
  $$;
CREATE TRIGGER invoices_cancel_decompte AFTER UPDATE OF status ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION app.tg_invoice_cancel_decompte();

-- "20" for 2000 bp, "5,5" for 550 bp.
CREATE FUNCTION app._rate_label(p_rate_bp integer) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$ SELECT replace(rtrim(rtrim((p_rate_bp::numeric / 100)::text, '0'), '.'), '.', ',') $$;

-- Internal. See the header (2). Returns the invoice id.
CREATE FUNCTION app._create_invoice_from_decompte(p_decompte uuid, p_invoice_date date) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    d public.decomptes%ROWTYPE;
    k public.contracts%ROWTYPE;
    comp jsonb;
    per jsonb;
    v_date date := coalesce(p_invoice_date, app._casablanca_day(now()));
    v_lines jsonb;
    v_title text;
    v_id uuid;
    v_release date;
  BEGIN
    d := app._decompte_locked(p_decompte);
    SELECT * INTO k FROM public.contracts x WHERE x.id = d.contract_id;
    IF d.status = 'facture' THEN
      RAISE EXCEPTION 'already_decided';
    ELSIF d.status <> 'approuve' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF app._check_state('decompte_approved', d.id, d.rev) <> 'approved' THEN
      RAISE EXCEPTION 'check_required';
    END IF;
    IF app._check_state('contract_terms', k.id, k.terms_rev) <> 'approved' THEN
      RAISE EXCEPTION 'check_required';
    END IF;
    IF v_date > app._casablanca_day(now()) THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF k.payment_days IS NULL THEN
      RAISE EXCEPTION 'terms_incomplete';
    END IF;
    comp := app._decompte_compute(d.id, 'buyer');
    per := comp -> 'period';
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(per -> 'rates') e WHERE (e ->> 'ht')::bigint < 0) THEN
      RAISE EXCEPTION 'negative_instalment';
    END IF;
    -- QA fix (MEDIUM 3): a positive "autre" in the period is owed by the buyer but is neither an
    -- invoice line nor a holdback here: refused (Left: invoice it as its own line).
    IF (per ->> 'autre')::bigint > 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    v_title := CASE WHEN k.client_kind = 'private' THEN 'Situation n° ' || d.number
                    WHEN d.kind = 'dernier_provisoire' THEN 'Dernier décompte provisoire n° ' || d.number
                    WHEN d.kind = 'definitif' THEN 'Décompte définitif n° ' || d.number
                    ELSE 'Décompte provisoire n° ' || d.number END
               || ' — marché ' || k.number || ' — travaux de la période';
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'description', v_title || ' (TVA ' || app._rate_label((e ->> 'rate_bp')::int) || ' %)',
             'qty', 1, 'unit_price_centimes', (e ->> 'ht')::bigint, 'vat_rate_bp', (e ->> 'rate_bp')::int)
           ORDER BY (e ->> 'rate_bp')::int), '[]'::jsonb)
      INTO v_lines
      FROM jsonb_array_elements(per -> 'rates') e WHERE (e ->> 'ht')::bigint > 0;
    IF jsonb_array_length(v_lines) = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    -- The steps of app.create_invoice (0077), HT prices.
    IF NOT EXISTS (SELECT 1 FROM public.customers x WHERE x.company_id = c AND x.id = k.customer_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._require_open_project(k.project_id);
    INSERT INTO public.invoices (company_id, kind, customer_id, project_id, invoice_date, due_date, prices_include_vat, created_by)
    VALUES (c, 'invoice', k.customer_id, k.project_id, v_date, v_date + k.payment_days, false, app.current_user_id())
    RETURNING id INTO v_id;
    PERFORM app._write_invoice_lines(v_id, false, NULL, v_lines);
    -- Ali 2026-11-19: the VAT of this instalment is the décompte's (running total VAT - previous),
    -- not round(period HT x rate): the two can differ by a centime and the buyer / the TGR pay the
    -- décompte's. One line per rate, so the line takes the period VAT of its rate.
    UPDATE public.invoice_lines l
       SET vat_centimes = (e ->> 'vat')::bigint, ttc_centimes = l.ht_centimes + (e ->> 'vat')::bigint
      FROM jsonb_array_elements(per -> 'rates') e
     WHERE l.invoice_id = v_id AND l.vat_rate_bp = (e ->> 'rate_bp')::int AND l.vat_centimes <> (e ->> 'vat')::bigint;
    UPDATE public.invoices i
       SET ht_centimes = s.ht, vat_centimes = s.vat, ttc_centimes = s.ttc
      FROM (SELECT coalesce(sum(x.ht_centimes), 0)::bigint AS ht, coalesce(sum(x.vat_centimes), 0)::bigint AS vat,
                   coalesce(sum(x.ttc_centimes), 0)::bigint AS ttc
              FROM public.invoice_lines x WHERE x.invoice_id = v_id) s
     WHERE i.id = v_id;
    PERFORM app._invoice_over_order(v_id);
    -- What the buyer holds back on this instalment.
    SELECT r.reception_on INTO v_release FROM public.contract_receptions r WHERE r.contract_id = k.id AND r.kind = 'definitive';
    INSERT INTO public.invoice_holdbacks (company_id, invoice_id, contract_id, decompte_id, kind, amount_centimes, expected_release_on)
    SELECT c, v_id, k.id, d.id, h.kind, h.amt, CASE WHEN h.kind = 'retenue_garantie' THEN v_release END
      FROM (VALUES ('retenue_garantie', (per ->> 'retenue')::bigint), ('penalite', (per ->> 'penalty')::bigint),
                   ('avance_remboursement', (per ->> 'avance')::bigint), ('retenue_source', (per ->> 'retenue_source')::bigint),
                   ('autre', -least((per ->> 'autre')::bigint, 0))) AS h (kind, amt)
     WHERE h.amt <> 0;
    -- QA fix (HIGH 1): the figures are frozen as invoiced (ours and buyer, cumulative).
    UPDATE public.decomptes
       SET status = 'facture', invoice_id = v_id, updated_at = now(),
           frozen_figures = jsonb_build_object('ours', app._decompte_cum(d.id, 'ours'), 'buyer', app._decompte_cum(d.id, 'buyer'))
     WHERE id = d.id;
    RETURN v_id;
  END
  $$;

-- contracts.post + sales.manage. See the header (2).
CREATE FUNCTION app.create_invoice_from_decompte_once(p_event uuid, p_decompte uuid, p_invoice_date date) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('contracts.post');
    PERFORM app.require_permission('sales.manage');
    h := md5(jsonb_build_array(p_decompte, p_invoice_date)::text);
    v := app._event_begin(p_event, 'decompte_invoice', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app._create_invoice_from_decompte(p_decompte, p_invoice_date);
    RETURN app._event_end(p_event, 'decompte_invoice', h, v);
  END
  $$;

-- contracts.view. The holdbacks of a contract (NULL = every contract): décompte number, invoice
-- (its printed number once posted, its status), kind, amount, expected release, released.
CREATE FUNCTION app.holdbacks_list(p_contract uuid)
  RETURNS TABLE (id uuid, contract_id uuid, contract_number text, decompte_id uuid, decompte_number integer, invoice_id uuid,
                 invoice_number text, invoice_status text, kind text, amount_centimes bigint, expected_release_on date, released_on date)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('contracts.view');
    RETURN QUERY
      SELECT h.id, h.contract_id, k.number, h.decompte_id, d.number, h.invoice_id, i.display_number, i.status::text, h.kind,
             h.amount_centimes, h.expected_release_on, h.released_on
        FROM public.invoice_holdbacks h
        JOIN public.contracts k ON k.id = h.contract_id
        JOIN public.decomptes d ON d.id = h.decompte_id
        JOIN public.invoices i ON i.id = h.invoice_id
       WHERE h.company_id = app.current_company_id() AND (p_contract IS NULL OR h.contract_id = p_contract)
       ORDER BY k.number, d.number, h.kind;
  END
  $$;

-- contracts.view. TTC invoiced on a contract: its décomptes' invoices that are not cancelled (drafts
-- included). Definer so a contracts.view holder without sales.view gets the real figure, not 0
-- (invoices RLS needs sales.view; QA API finding M1).
CREATE FUNCTION app.contract_invoiced_ttc(p_contract uuid) RETURNS bigint
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('contracts.view');
    RETURN (SELECT coalesce(sum(i.ttc_centimes), 0)::bigint
              FROM public.decomptes d
              JOIN public.invoices i ON i.company_id = d.company_id AND i.id = d.invoice_id
             WHERE d.company_id = app.current_company_id() AND d.contract_id = p_contract AND i.status <> 'cancelled');
  END
  $$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['app.tg_reception_holdbacks()', 'app.tg_invoice_cancel_decompte()', 'app._create_invoice_from_decompte(uuid, date)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['app._rate_label(integer)', 'app.create_invoice_from_decompte_once(uuid, uuid, date)', 'app.holdbacks_list(uuid)', 'app.contract_invoiced_ttc(uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- QA fix (MP3 rules, HIGH 1 / HIGH 2, 2026-11-19). VAT on the running total puts the décompte's
-- period VAT on the invoice line; (a) app.post_invoice (0077 body, the only change: the line check
-- takes that VAT for an invoice made from a décompte) accepts it; (b) the lines, customer, project and
-- price mode of an invoice made from a décompte are locked (document_linked): an edit through
-- update_invoice_draft would recompute VAT and leave the holdbacks and frozen figures behind. Cancel
-- the invoice instead (the décompte goes back to approuve) and invoice it again.
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.post_invoice(p_invoice_id uuid, p_deliver_location_id uuid DEFAULT NULL) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    i public.invoices%ROWTYPE;
    l public.invoice_lines%ROWTYPE;
    a record;
    v_dec_rates jsonb;
    v_line_vat bigint;
    v_n integer;
    v_date date;
    v_due date;
    v_seller jsonb;
    v_buyer jsonb;
    v_rev integer;
    v_location uuid;
    v_spot jsonb := '[]'::jsonb;
    v_spot_ids uuid[] := '{}';
    v_dn uuid;
    v_year integer;
    v_number integer;
    v_delivery date;
    k integer;
  BEGIN
    PERFORM app.require_permission('sales.post');
    v_company := app.current_company_id();
    SELECT * INTO i FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_invoice_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF i.kind <> 'invoice' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF i.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    PERFORM app._require_invoicing_live();

    -- Lines and arithmetic.
    SELECT app._decompte_compute(d.id, 'buyer') -> 'period' -> 'rates' INTO v_dec_rates
      FROM public.decomptes d WHERE d.company_id = v_company AND d.invoice_id = i.id;
    SELECT count(*) INTO v_n FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = i.id;
    IF v_n = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    FOR l IN SELECT * FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = i.id ORDER BY x.position LOOP
      SELECT * INTO a FROM app._line_amounts(l.qty, l.unit_price_centimes, l.vat_rate_bp, i.prices_include_vat);
      -- MP3 (0133): a line of an invoice made from a décompte carries the décompte's period VAT of its
      -- rate (VAT on the running total), which may differ by a centime from round(HT x rate).
      v_line_vat := a.vat;
      IF v_dec_rates IS NOT NULL THEN
        v_line_vat := coalesce((SELECT (e ->> 'vat')::bigint FROM jsonb_array_elements(v_dec_rates) e
                                 WHERE (e ->> 'rate_bp')::int = l.vat_rate_bp), a.vat);
      END IF;
      IF (a.ht, v_line_vat, a.ht + v_line_vat) IS DISTINCT FROM (l.ht_centimes, l.vat_centimes, l.ttc_centimes)
         OR (v_dec_rates IS NULL AND a.ttc IS DISTINCT FROM l.ttc_centimes) THEN
        RAISE EXCEPTION 'totals_mismatch';
      END IF;
    END LOOP;
    IF EXISTS (
         SELECT 1 FROM (SELECT sum(x.ht_centimes) AS ht, sum(x.vat_centimes) AS vat, sum(x.ttc_centimes) AS ttc
                          FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = i.id) s
          WHERE (s.ht, s.vat, s.ttc) IS DISTINCT FROM (i.ht_centimes::numeric, i.vat_centimes::numeric, i.ttc_centimes::numeric)) THEN
      RAISE EXCEPTION 'totals_mismatch';
    END IF;
    IF EXISTS (SELECT 1 FROM public.invoice_lines x
                WHERE x.company_id = v_company AND x.invoice_id = i.id AND NOT app._rate_active(x.vat_rate_bp)) THEN
      RAISE EXCEPTION 'invalid_rate';
    END IF;

    -- Date, project, mentions, Checker.
    v_date := coalesce(i.invoice_date, app.today());
    IF v_date > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    v_due := app._resolved_due(i.due_date, v_date, i.customer_id);
    IF v_due IS NOT NULL AND v_due < v_date THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    PERFORM app._require_open_project(i.project_id);
    v_seller := app._seller_legal();
    v_buyer := app._buyer_legal(i.customer_id);
    IF cardinality(app._missing_mentions('invoice', v_seller, v_buyer, jsonb_build_object('due_date', v_due))) > 0 THEN
      RAISE EXCEPTION 'missing_mentions';
    END IF;
    PERFORM app._require_legal_approved(i.customer_id);
    IF NOT EXISTS (SELECT 1 FROM public.invoices x
                    WHERE x.company_id = v_company AND x.customer_id = i.customer_id AND x.kind = 'invoice'
                      AND x.status = 'posted') THEN
      IF NOT app._text_approved('invoice', i.id, i.text_rev) THEN
        RAISE EXCEPTION 'check_required';
      END IF;
    END IF;

    -- 0077: the order lines' ceiling (by item invoice policy), lines locked.
    PERFORM app._invoice_over_order(i.id);

    -- Stock: lines already delivered must still be on posted notes and on no other live invoice;
    -- item lines not delivered yet need a location. 0077 (Verdict 0077, FIX FIRST 1): only a counter
    -- sale line (item, no delivery note line AND no order line) is delivered with the invoice; a line
    -- that names an order line never moves stock here (order goods leave by a delivery note only).
    IF EXISTS (
         SELECT 1 FROM public.invoice_lines x
           JOIN public.delivery_note_lines dl ON dl.id = x.delivery_note_line_id
           JOIN public.delivery_notes d ON d.id = dl.delivery_note_id
          WHERE x.company_id = v_company AND x.invoice_id = i.id
            AND (d.status <> 'posted' OR app._dn_line_invoiced(dl.id, i.id))) THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    FOR l IN SELECT * FROM public.invoice_lines x
              WHERE x.company_id = v_company AND x.invoice_id = i.id AND x.item_id IS NOT NULL AND x.delivery_note_line_id IS NULL
                AND x.sales_order_line_id IS NULL
              ORDER BY x.position LOOP
      v_spot := v_spot || jsonb_build_array(jsonb_build_object(
        'item_id', l.item_id, 'description', l.description, 'unit_id', l.unit_id, 'qty', l.qty,
        'sales_order_line_id', l.sales_order_line_id));
      v_spot_ids := v_spot_ids || l.id;
    END LOOP;
    IF cardinality(v_spot_ids) > 0 THEN
      IF p_deliver_location_id IS NULL THEN
        RAISE EXCEPTION 'delivery_required';
      END IF;
      SELECT x.id INTO v_location FROM public.locations x WHERE x.company_id = v_company AND x.id = p_deliver_location_id;
      IF v_location IS NULL THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;

    -- Date guard, then the number (year of the invoice date).
    PERFORM app._date_guard('sales_invoice', v_date);
    v_year := extract(year FROM v_date)::integer;
    v_number := app.next_document_number(v_company, 'sales_invoice', v_year);

    -- Goods delivered with the invoice: a delivery note, posted now (stock locks come last).
    IF cardinality(v_spot_ids) > 0 THEN
      v_dn := app._create_delivery_note(i.customer_id, v_spot, i.sales_order_id, i.project_id, v_location);
      PERFORM app._post_delivery_note(v_dn);
      FOR k IN 1 .. cardinality(v_spot_ids) LOOP
        UPDATE public.invoice_lines x
           SET delivery_note_line_id = (SELECT dl.id FROM public.delivery_note_lines dl
                                         WHERE dl.delivery_note_id = v_dn AND dl.position = k)
         WHERE x.id = v_spot_ids[k];
      END LOOP;
    END IF;
    SELECT max(d.delivery_date) INTO v_delivery
      FROM public.invoice_lines x
      JOIN public.delivery_note_lines dl ON dl.id = x.delivery_note_line_id
      JOIN public.delivery_notes d ON d.id = dl.delivery_note_id
     WHERE x.company_id = v_company AND x.invoice_id = i.id;

    UPDATE public.invoices
       SET status = 'posted', number = v_number, year = v_year,
           display_number = app._company_display_number('invoice', v_year, v_number), invoice_date = v_date, due_date = v_due,
           delivery_date = coalesce(v_delivery, delivery_date), seller_legal = v_seller, buyer_legal = v_buyer,
           posted_by = app.current_user_id(), posted_at = now()
     WHERE id = i.id;
    RETURN v_number;
  END
  $$;

CREATE FUNCTION app.tg_decompte_invoice_locked() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_inv uuid := CASE WHEN TG_TABLE_NAME = 'invoices' THEN OLD.id WHEN TG_OP = 'INSERT' THEN NEW.invoice_id ELSE OLD.invoice_id END;
  BEGIN
    IF EXISTS (SELECT 1 FROM public.decomptes d WHERE d.invoice_id = v_inv) THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END
  $$;
CREATE TRIGGER decompte_invoice_lines_locked BEFORE INSERT OR UPDATE OR DELETE ON public.invoice_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_decompte_invoice_locked();
CREATE TRIGGER decompte_invoice_locked BEFORE UPDATE OF customer_id, project_id, prices_include_vat ON public.invoices
  FOR EACH ROW WHEN (OLD.customer_id IS DISTINCT FROM NEW.customer_id OR OLD.project_id IS DISTINCT FROM NEW.project_id
                     OR OLD.prices_include_vat IS DISTINCT FROM NEW.prices_include_vat)
  EXECUTE FUNCTION app.tg_decompte_invoice_locked();
ALTER FUNCTION app.tg_decompte_invoice_locked() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_decompte_invoice_locked() FROM PUBLIC;

