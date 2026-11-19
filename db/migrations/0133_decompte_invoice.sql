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
