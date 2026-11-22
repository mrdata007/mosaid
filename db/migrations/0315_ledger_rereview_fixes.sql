-- 0315: Ledger re-review fixes (Codex re-review of 6c5d602d — findings 1 and 2 still open after 0314).
--
-- 1. Finding 1 (VAT on instalments, several rates): 0314 split each cumulative VAT entitlement over the rates with the
--    largest-remainder method. Re-splitting a larger total can take a centime away from one rate (Alabama paradox), so a
--    month with only a positive receipt could declare -1 at one rate. app._ledger_vat_split_mono splits with a divisor
--    method (Sainte-Laguë / Webster, ties to the lowest index): the parts for a total T are the T best "seats" of one fixed
--    ranking, so the parts for T+1 contain the parts for T. Each rate's cumulative entitlement therefore never goes down
--    while receipts go up, the parts still add up exactly to the cumulative entitlement, and no part exceeds its rate's VAT
--    (a rate only has as many seats as its VAT centimes). A real reversal (credit note, cancelled payment) lowers the
--    weights or the total, and is still declared negative in its own period. Used by _ledger_vat_sales and
--    _ledger_vat_ded_rows (restated from 0314; the only change is the split).
-- 2. Finding 2 (multi-line returns): posting merges identical lines (0300), so "one ledger position per source line" (0314)
--    is false as soon as two source lines share an account. New append-only table ledger_source_line_postings: when an
--    invoice / supplier bill is posted, each of its lines' own accounts (revenue / purchase, VAT, project, deductibility)
--    and posted amounts are recorded. A linked return (credit note, reason <> 'discount') posts each of its lines on the
--    accounts of the original line it returns (its own amounts, so partial quantities follow), its VAT per rate on the
--    original line's VAT account. Sales lines are identified by corrects_line_id; supplier credit-note lines (typed, no line
--    link) by item, then description, then the only line at that rate; a line that matches several original lines (or
--    none at its rate) is spread over them in proportion to their posted amounts. An original posted before 0315 (no
--    recorded lines) is reversed in proportion to the original entry's own lines. Commercial discounts keep their separate
--    accounts (unchanged).
--
-- Findings 6 (screens) and 7 (large amounts in journal entries) are fixed outside the database (web / API).

-- ---------------------------------------------------------------------------------------------
-- 1. Monotone split (Finding 1)
-- ---------------------------------------------------------------------------------------------

-- (the function app._ledger_vat_split_mono now lives in 0311_ledger_vat.sql, next to _ledger_vat_split)

-- ---------------------------------------------------------------------------------------------
-- 2. The VAT figures with the monotone split: app._ledger_vat_sales / _ledger_vat_ded_rows use app._ledger_vat_split_mono;
-- their final (set-based) definitions and the split function itself are in 0311_ledger_vat.sql.
-- ---------------------------------------------------------------------------------------------

-- ---------------------------------------------------------------------------------------------
-- 3. Finding 2: each source line's own posting (append-only)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.ledger_source_line_postings (
  company_id      uuid NOT NULL REFERENCES public.companies (id),
  source_type     text NOT NULL CHECK (source_type IN ('invoice', 'supplier_invoice')),
  source_id       uuid NOT NULL,
  source_line_id  uuid NOT NULL,
  entry_id        uuid NOT NULL,
  position        integer,
  item_id         uuid,
  description     text,
  vat_rate_bp     integer,
  account_id      uuid NOT NULL,
  project_id      uuid,
  -- NULL: the line's VAT was not posted apart (no VAT, non-deductible, TTC cost basis): it stayed on account_id.
  vat_account_id  uuid,
  -- What the line put on account_id and on vat_account_id.
  amount_centimes bigint NOT NULL,
  vat_centimes    bigint NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, source_type, source_line_id),
  FOREIGN KEY (company_id, entry_id) REFERENCES public.ledger_entries (company_id, id),
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id),
  FOREIGN KEY (company_id, account_id) REFERENCES public.ledger_accounts (company_id, id),
  FOREIGN KEY (company_id, vat_account_id) REFERENCES public.ledger_accounts (company_id, id)
);
CREATE INDEX ledger_source_line_postings_source_idx ON public.ledger_source_line_postings (company_id, source_type, source_id);
ALTER TABLE public.ledger_source_line_postings OWNER TO app_owner;
ALTER TABLE public.ledger_source_line_postings ENABLE ROW LEVEL SECURITY;
CREATE POLICY ledger_source_line_postings_select ON public.ledger_source_line_postings FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('ledger.view')));
GRANT SELECT ON public.ledger_source_line_postings TO app_user;
CREATE TRIGGER ledger_source_line_postings_immutable BEFORE UPDATE OR DELETE ON public.ledger_source_line_postings
  FOR EACH ROW EXECUTE FUNCTION app.tg_ledger_immutable();
CREATE TRIGGER ledger_source_line_postings_no_truncate BEFORE TRUNCATE ON public.ledger_source_line_postings
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_ledger_immutable();

-- Records the 'source_lines' a builder returned, once, for the entry that was just created.
CREATE FUNCTION app._ledger_record_source_lines(p_company uuid, p_entry uuid, p_source_type text, p_source_id uuid, p_lines jsonb)
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_entry IS NULL OR jsonb_typeof(p_lines) IS DISTINCT FROM 'array' THEN
      RETURN;
    END IF;
    INSERT INTO public.ledger_source_line_postings (company_id, source_type, source_id, source_line_id, entry_id, position, item_id,
                                                    description, vat_rate_bp, account_id, project_id, vat_account_id,
                                                    amount_centimes, vat_centimes)
    SELECT p_company, p_source_type, p_source_id, x.line_id, p_entry, x.position, x.item_id, x.description, x.vat_rate_bp,
           x.account_id, x.project_id, x.vat_account_id, coalesce(x.amount, 0), coalesce(x.vat, 0)
      FROM jsonb_to_recordset(p_lines) AS x (line_id uuid, position integer, item_id uuid, description text, vat_rate_bp integer,
                                             account_id uuid, project_id uuid, vat_account_id uuid, amount bigint, vat bigint)
     WHERE x.line_id IS NOT NULL AND x.account_id IS NOT NULL
    ON CONFLICT (company_id, source_type, source_line_id) DO NOTHING;
  END
  $$;

-- Spreads one returned line (p_ht + p_vat) over candidate original postings [{account_id, project_id, vat_account_id, w}] in
-- proportion to w (largest remainder: the pieces add up exactly). One candidate = the whole line on it. Returns
-- [{account_id, project_id, vat_account_id, ht, vat}].
CREATE FUNCTION app._ledger_return_pieces(p_cands jsonb, p_ht bigint, p_vat bigint) RETURNS jsonb
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    n     integer := coalesce(jsonb_array_length(p_cands), 0);
    w     bigint[];
    v_ht  bigint[];
    v_vat bigint[];
    v_out jsonb := '[]'::jsonb;
    i     integer;
  BEGIN
    IF n = 0 THEN
      RETURN '[]'::jsonb;
    END IF;
    SELECT array_agg(greatest(coalesce((c ->> 'w')::bigint, 0), 0) ORDER BY o) INTO w
      FROM jsonb_array_elements(p_cands) WITH ORDINALITY AS t(c, o);
    IF (SELECT coalesce(sum(x), 0) FROM unnest(w) x) = 0 THEN
      w := array_fill(1::bigint, ARRAY[n]);
    END IF;
    v_ht := app._ledger_vat_split(coalesce(p_ht, 0), w);
    v_vat := app._ledger_vat_split(coalesce(p_vat, 0), w);
    FOR i IN 1 .. n LOOP
      v_out := v_out || jsonb_build_array(jsonb_build_object(
        'account_id', p_cands -> (i - 1) -> 'account_id', 'project_id', p_cands -> (i - 1) -> 'project_id',
        'vat_account_id', p_cands -> (i - 1) -> 'vat_account_id', 'ht', v_ht[i], 'vat', v_vat[i]));
    END LOOP;
    RETURN v_out;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Sales builder: records each invoice line's posting; a linked return reverses each original line's own accounts
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._ledger_lines_invoice(p_invoice_id uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    i            public.invoices;
    v_cust       uuid;
    v_open       uuid;
    v_swap       boolean;
    v_dr         text;
    v_cr         text;
    v_reason     text;
    v_lines      jsonb := '[]'::jsonb;
    v_src        jsonb := '[]'::jsonb;
    v_vatmap     jsonb := '{}'::jsonb;
    l            record;
    h            record;
    p            record;
    v_nature     text;
    v_key        text;
    v_acc        uuid;
    v_proj       uuid;
    v_hacc       uuid;
    v_label      text;
    v_orig_entry uuid;
    v_orig_rec   boolean := false;
    v_orig_acc   uuid;
    v_cands      jsonb;
  BEGIN
    SELECT * INTO i FROM public.invoices x WHERE x.id = p_invoice_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_cust := (app._ledger_rule(i.company_id, 'customers')).account_id;

    IF i.kind = 'opening' THEN
      v_open := (app._ledger_rule(i.company_id, 'opening_balance')).account_id;
      RETURN jsonb_build_object(
        'journal', 'AN', 'date', i.invoice_date, 'doc_date', i.invoice_date, 'origin', 'opening', 'late', 'refuse',
        'label', 'Solde client d''ouverture',
        'lines', jsonb_build_array(
          jsonb_build_object('account_id', v_cust, 'debit', i.ttc_centimes, 'customer_id', i.customer_id, 'label', 'Solde d''ouverture'),
          jsonb_build_object('account_id', v_open, 'credit', i.ttc_centimes, 'label', 'Solde d''ouverture')));
    END IF;

    v_swap := i.kind = 'credit_note';
    v_dr := CASE WHEN v_swap THEN 'credit' ELSE 'debit' END;   -- side of the customer line
    v_cr := CASE WHEN v_swap THEN 'debit' ELSE 'credit' END;   -- side of revenue and VAT lines
    v_reason := 'return';
    IF v_swap THEN
      SELECT o.credit_note_reason INTO v_reason FROM public.ledger_document_options o
       WHERE o.company_id = i.company_id AND o.target_type = 'invoice' AND o.target_id = i.id;
      v_reason := coalesce(v_reason, 'return');
    END IF;
    v_label := CASE WHEN v_swap THEN 'Avoir' ELSE 'Facture' END
               || CASE WHEN i.number IS NOT NULL THEN ' ' || i.year::text || '/' || i.number::text ELSE '' END;

    -- Linked sales return (not a commercial discount): the original invoice's posted entry and its recorded lines.
    IF v_swap AND v_reason <> 'discount' AND i.corrects_invoice_id IS NOT NULL THEN
      SELECT e.id INTO v_orig_entry
        FROM public.ledger_entries e
       WHERE e.company_id = i.company_id AND e.origin = 'auto'
         AND e.source_type = 'invoice' AND e.source_id = i.corrects_invoice_id AND e.source_event = 'post'
       ORDER BY e.created_at, e.id LIMIT 1;
      IF v_orig_entry IS NOT NULL THEN
        v_orig_rec := EXISTS (SELECT 1 FROM public.ledger_source_line_postings r
                               WHERE r.company_id = i.company_id AND r.source_type = 'invoice' AND r.source_id = i.corrects_invoice_id);
        -- The customer account the original debited.
        SELECT ll.account_id INTO v_orig_acc
          FROM public.ledger_lines ll
         WHERE ll.company_id = i.company_id AND ll.entry_id = v_orig_entry AND ll.customer_id IS NOT NULL AND ll.debit_centimes > 0
         ORDER BY ll.line_no LIMIT 1;
        IF v_orig_acc IS NOT NULL THEN
          v_cust := v_orig_acc;
        END IF;
      END IF;
    END IF;

    v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_cust, v_dr, i.ttc_centimes, 'customer_id', i.customer_id, 'label', v_label));

    FOR l IN SELECT x.id, x.position, x.item_id, x.description, x.vat_rate_bp, x.ht_centimes, x.vat_centimes, x.corrects_line_id
               FROM public.invoice_lines x WHERE x.invoice_id = i.id ORDER BY x.position LOOP
      v_acc := NULL;
      v_proj := i.project_id;
      v_cands := NULL;

      IF v_orig_entry IS NOT NULL AND l.corrects_line_id IS NOT NULL THEN
        IF v_orig_rec THEN
          -- The returned line's own original posting.
          SELECT jsonb_agg(jsonb_build_object('account_id', r.account_id, 'project_id', r.project_id, 'w', 1)) INTO v_cands
            FROM public.ledger_source_line_postings r
           WHERE r.company_id = i.company_id AND r.source_type = 'invoice' AND r.source_line_id = l.corrects_line_id;
        END IF;
        IF v_cands IS NULL THEN
          -- Posted before 0315: the original entry's revenue lines at the returned line's rate, in proportion.
          SELECT jsonb_agg(jsonb_build_object('account_id', ll.account_id, 'project_id', ll.project_id,
                                              'w', ll.credit_centimes - ll.debit_centimes) ORDER BY ll.line_no) INTO v_cands
            FROM public.ledger_lines ll
            JOIN public.invoice_lines ol ON ol.company_id = i.company_id AND ol.id = l.corrects_line_id
           WHERE ll.company_id = i.company_id AND ll.entry_id = v_orig_entry AND ll.customer_id IS NULL
             AND ll.vat_base_centimes IS NULL AND ll.vat_rate_bp = ol.vat_rate_bp AND ll.credit_centimes > ll.debit_centimes;
        END IF;
      END IF;

      IF v_cands IS NOT NULL THEN
        FOR p IN SELECT * FROM jsonb_to_recordset(app._ledger_return_pieces(v_cands, l.ht_centimes, 0))
                              AS y (account_id uuid, project_id uuid, ht bigint) LOOP
          v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', p.account_id, v_cr, p.ht, 'project_id', p.project_id,
                                                                      'vat_rate_bp', l.vat_rate_bp, 'label', v_label));
        END LOOP;
        CONTINUE;
      END IF;

      v_nature := NULL;
      IF l.item_id IS NOT NULL THEN
        v_nature := (app._item_nature(l.item_id)).nature;
      END IF;
      IF v_swap AND v_reason = 'discount' THEN
        v_key := CASE WHEN l.item_id IS NOT NULL AND v_nature <> 'finished' THEN 'sales_discount_goods' ELSE 'sales_discount_other' END;
      ELSIF l.item_id IS NULL THEN
        v_key := 'sales_no_item';
      ELSIF v_nature = 'finished' THEN
        v_key := 'sales_finished';
      ELSE
        v_key := 'sales_goods';
      END IF;
      v_acc := (CASE WHEN l.item_id IS NULL OR v_key LIKE 'sales\_discount%' THEN app._ledger_rule(i.company_id, v_key, NULL, NULL, l.vat_rate_bp)
                     ELSE app._ledger_rule(i.company_id, v_key, 'item', l.item_id, l.vat_rate_bp) END).account_id;

      v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_acc, v_cr, l.ht_centimes, 'project_id', v_proj,
                                                                  'vat_rate_bp', l.vat_rate_bp, 'label', v_label));
      IF i.kind = 'invoice' THEN
        v_src := v_src || jsonb_build_array(jsonb_build_object(
          'line_id', l.id, 'position', l.position, 'item_id', l.item_id, 'description', l.description, 'vat_rate_bp', l.vat_rate_bp,
          'account_id', v_acc, 'project_id', v_proj, 'amount', l.ht_centimes, 'vat', l.vat_centimes));
      END IF;
    END LOOP;

    FOR l IN SELECT x.vat_rate_bp, sum(x.ht_centimes)::bigint AS base, sum(x.vat_centimes)::bigint AS vat
               FROM public.invoice_lines x WHERE x.invoice_id = i.id GROUP BY x.vat_rate_bp HAVING sum(x.vat_centimes) > 0 ORDER BY x.vat_rate_bp LOOP
      v_acc := NULL;
      IF v_orig_entry IS NOT NULL THEN
        -- The VAT account the original used at this rate: its recorded lines, else its VAT line at the rate.
        SELECT r.vat_account_id INTO v_acc
          FROM public.ledger_source_line_postings r
         WHERE r.company_id = i.company_id AND r.source_type = 'invoice' AND r.source_id = i.corrects_invoice_id
           AND r.vat_rate_bp = l.vat_rate_bp AND r.vat_account_id IS NOT NULL
         ORDER BY r.position LIMIT 1;
        IF v_acc IS NULL THEN
          SELECT ll.account_id INTO v_acc
            FROM public.ledger_lines ll
           WHERE ll.company_id = i.company_id AND ll.entry_id = v_orig_entry
             AND ll.vat_base_centimes IS NOT NULL AND ll.vat_rate_bp = l.vat_rate_bp
           ORDER BY ll.line_no LIMIT 1;
        END IF;
      END IF;
      IF v_acc IS NULL THEN
        v_acc := (app._ledger_rule(i.company_id, 'vat_collected', NULL, NULL, l.vat_rate_bp)).account_id;
      END IF;
      v_vatmap := v_vatmap || jsonb_build_object(l.vat_rate_bp::text, v_acc);
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_acc, v_cr, l.vat, 'vat_rate_bp', l.vat_rate_bp,
                                                                  'vat_base', l.base, 'label', 'TVA facturée'));
    END LOOP;

    IF i.kind = 'invoice' THEN
      FOR h IN SELECT x.kind, x.amount_centimes FROM public.invoice_holdbacks x
                WHERE x.invoice_id = i.id AND x.kind IN ('retenue_garantie', 'penalite', 'autre') ORDER BY x.kind LOOP
        v_hacc := (app._ledger_rule(i.company_id,
                                    CASE h.kind WHEN 'retenue_garantie' THEN 'customer_holdbacks' WHEN 'penalite' THEN 'contract_penalties' ELSE 'holdback_other' END)).account_id;
        v_lines := v_lines || jsonb_build_array(
          jsonb_build_object('account_id', v_hacc, 'debit', greatest(h.amount_centimes, 0), 'credit', greatest(-h.amount_centimes, 0),
                             'customer_id', CASE WHEN h.kind = 'retenue_garantie' THEN i.customer_id END, 'label', v_label),
          jsonb_build_object('account_id', v_cust, 'credit', greatest(h.amount_centimes, 0), 'debit', greatest(-h.amount_centimes, 0),
                             'customer_id', i.customer_id, 'label', v_label));
      END LOOP;
      -- Each line's VAT account (lines with VAT only).
      SELECT coalesce(jsonb_agg(CASE WHEN (s ->> 'vat')::bigint > 0
                                     THEN s || jsonb_build_object('vat_account_id', v_vatmap -> (s ->> 'vat_rate_bp'))
                                     ELSE s || jsonb_build_object('vat', 0) END ORDER BY o), '[]'::jsonb)
        INTO v_src FROM jsonb_array_elements(v_src) WITH ORDINALITY AS t(s, o);
    END IF;

    RETURN jsonb_build_object('journal', 'VT', 'date', i.invoice_date, 'doc_date', i.invoice_date, 'origin', 'auto', 'late', 'refuse',
                              'label', v_label, 'lines', v_lines, 'source_lines', v_src);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Supplier builder: records each bill line's posting; a linked return reverses the original lines' own accounts
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._ledger_lines_supplier_invoice(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    s            public.supplier_invoices;
    v_sup        uuid;
    v_open       uuid;
    v_ht         boolean;
    v_swap       boolean;
    v_p          text;
    v_o          text;
    v_reason     text;
    v_lines      jsonb := '[]'::jsonb;
    v_src        jsonb := '[]'::jsonb;
    l            record;
    p            record;
    v_acc        uuid;
    v_ded        boolean;
    v_class2     boolean;
    v_goods      boolean;
    v_base       bigint;
    v_vatacc     uuid;
    v_proj       uuid;
    v_label      text;
    v_orig_entry uuid;
    v_orig_acc   uuid;
    v_recs       jsonb := '[]'::jsonb;
    v_cands      jsonb;
  BEGIN
    SELECT * INTO s FROM public.supplier_invoices x WHERE x.id = p_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_sup := (app._ledger_rule(s.company_id, 'suppliers')).account_id;

    IF s.kind = 'opening' THEN
      v_open := (app._ledger_rule(s.company_id, 'opening_balance')).account_id;
      RETURN jsonb_build_object(
        'journal', 'AN', 'date', s.invoice_date, 'doc_date', s.invoice_date, 'origin', 'opening', 'late', 'refuse',
        'label', 'Solde fournisseur d''ouverture',
        'lines', jsonb_build_array(
          jsonb_build_object('account_id', v_open, 'debit', s.total_centimes, 'label', 'Solde d''ouverture'),
          jsonb_build_object('account_id', v_sup, 'credit', s.total_centimes, 'supplier_id', s.supplier_id, 'label', 'Solde d''ouverture')));
    END IF;

    SELECT c.cost_basis = 'ht' INTO v_ht FROM public.companies c WHERE c.id = s.company_id;
    v_swap := s.kind = 'credit_note';
    v_p := CASE WHEN v_swap THEN 'debit' ELSE 'credit' END;
    v_o := CASE WHEN v_swap THEN 'credit' ELSE 'debit' END;
    v_reason := 'return';
    IF v_swap THEN
      SELECT o.credit_note_reason INTO v_reason FROM public.ledger_document_options o
       WHERE o.company_id = s.company_id AND o.target_type = 'supplier_invoice' AND o.target_id = s.id;
      v_reason := coalesce(v_reason, 'return');
    END IF;
    v_label := CASE WHEN v_swap THEN 'Avoir fournisseur ' ELSE 'Facture fournisseur ' END || coalesce(s.supplier_ref, '');

    -- Linked supplier return (not a commercial discount): the original bill's posted entry and its recorded lines.
    IF v_swap AND v_reason <> 'discount' AND s.corrects_id IS NOT NULL THEN
      SELECT e.id INTO v_orig_entry
        FROM public.ledger_entries e
       WHERE e.company_id = s.company_id AND e.origin = 'auto'
         AND e.source_type = 'supplier_invoice' AND e.source_id = s.corrects_id AND e.source_event = 'confirm'
       ORDER BY e.created_at, e.id LIMIT 1;
      IF v_orig_entry IS NOT NULL THEN
        SELECT ll.account_id INTO v_orig_acc
          FROM public.ledger_lines ll
         WHERE ll.company_id = s.company_id AND ll.entry_id = v_orig_entry AND ll.supplier_id IS NOT NULL AND ll.credit_centimes > 0
         ORDER BY ll.line_no LIMIT 1;
        IF v_orig_acc IS NOT NULL THEN
          v_sup := v_orig_acc;
        END IF;
        SELECT coalesce(jsonb_agg(jsonb_build_object(
                 'position', r.position, 'item_id', r.item_id, 'description', r.description, 'vat_rate_bp', r.vat_rate_bp,
                 'account_id', r.account_id, 'project_id', r.project_id, 'vat_account_id', r.vat_account_id,
                 'w', r.amount_centimes + r.vat_centimes) ORDER BY r.position, r.source_line_id), '[]'::jsonb)
          INTO v_recs
          FROM public.ledger_source_line_postings r
         WHERE r.company_id = s.company_id AND r.source_type = 'supplier_invoice' AND r.source_id = s.corrects_id;
      END IF;
    END IF;

    v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_sup, v_p, s.total_centimes, 'supplier_id', s.supplier_id, 'label', v_label));

    FOR l IN SELECT x.id, x.position, x.item_id, x.description, x.line_total_centimes AS total, x.vat_centimes AS vat, x.vat_rate_bp AS rate, x.project_id
               FROM public.supplier_invoice_lines x WHERE x.supplier_invoice_id = s.id ORDER BY x.position LOOP
      v_acc := NULL;
      v_vatacc := NULL;
      v_ded := false;
      v_proj := l.project_id;
      v_cands := NULL;

      IF v_orig_entry IS NOT NULL AND jsonb_array_length(v_recs) > 0 THEN
        -- The original line(s) this credit-note line returns: same rate and item, else same rate and description, else the
        -- only line at that rate; several equal matches (or none at the rate) share the line in proportion.
        WITH c AS (SELECT m, o FROM jsonb_array_elements(v_recs) WITH ORDINALITY AS t(m, o)
                    WHERE (m ->> 'vat_rate_bp')::integer IS NOT DISTINCT FROM l.rate),
             m1 AS (SELECT m, o FROM c WHERE l.item_id IS NOT NULL AND (m ->> 'item_id')::uuid = l.item_id),
             m1p AS (SELECT m, o FROM m1 WHERE (m ->> 'project_id')::uuid IS NOT DISTINCT FROM l.project_id),
             m2 AS (SELECT m, o FROM c WHERE lower(btrim(coalesce(m ->> 'description', ''))) = lower(btrim(coalesce(l.description, '')))
                                         AND btrim(coalesce(l.description, '')) <> ''),
             pick AS (
               SELECT m, o FROM m1p
               UNION ALL SELECT m, o FROM m1 WHERE NOT EXISTS (SELECT 1 FROM m1p)
               UNION ALL SELECT m, o FROM m2 WHERE NOT EXISTS (SELECT 1 FROM m1)
               UNION ALL SELECT m, o FROM c WHERE NOT EXISTS (SELECT 1 FROM m1) AND NOT EXISTS (SELECT 1 FROM m2)
               UNION ALL SELECT m, o FROM jsonb_array_elements(v_recs) WITH ORDINALITY AS t(m, o) WHERE NOT EXISTS (SELECT 1 FROM c)
             )
        SELECT jsonb_agg(m ORDER BY o) INTO v_cands FROM pick;
      ELSIF v_orig_entry IS NOT NULL THEN
        -- Posted before 0315: the original entry's cost lines in proportion, its VAT on the original VAT line at that rate.
        SELECT ll.account_id INTO v_vatacc
          FROM public.ledger_lines ll
         WHERE ll.company_id = s.company_id AND ll.entry_id = v_orig_entry AND ll.vat_base_centimes IS NOT NULL
           AND ll.vat_rate_bp = l.rate AND ll.debit_centimes > 0
         ORDER BY ll.line_no LIMIT 1;
        SELECT jsonb_agg(jsonb_build_object('account_id', ll.account_id, 'project_id', ll.project_id, 'vat_account_id', v_vatacc,
                                            'w', ll.debit_centimes - ll.credit_centimes) ORDER BY ll.line_no) INTO v_cands
          FROM public.ledger_lines ll
         WHERE ll.company_id = s.company_id AND ll.entry_id = v_orig_entry AND ll.supplier_id IS NULL
           AND ll.vat_base_centimes IS NULL AND ll.debit_centimes > ll.credit_centimes;
        v_vatacc := NULL;
      END IF;

      IF v_cands IS NOT NULL THEN
        FOR p IN SELECT * FROM jsonb_to_recordset(app._ledger_return_pieces(v_cands, l.total - l.vat, l.vat))
                              AS y (account_id uuid, project_id uuid, vat_account_id uuid, ht bigint, vat bigint) LOOP
          IF p.vat_account_id IS NOT NULL THEN
            v_lines := v_lines || jsonb_build_array(
              jsonb_build_object('account_id', p.account_id, v_o, p.ht, 'project_id', p.project_id, 'label', v_label),
              jsonb_build_object('account_id', p.vat_account_id, v_o, p.vat, 'vat_rate_bp', l.rate, 'vat_base', p.ht, 'label', 'TVA récupérable'));
          ELSE
            v_lines := v_lines || jsonb_build_array(
              jsonb_build_object('account_id', p.account_id, v_o, p.ht + p.vat, 'project_id', p.project_id, 'label', v_label));
          END IF;
        END LOOP;
        CONTINUE;
      END IF;

      IF l.item_id IS NOT NULL THEN
        PERFORM app._item_nature(l.item_id);   -- freezes the nature (plan D3), like the sales builder
      END IF;
      SELECT g.acc_id, g.deductible INTO v_acc, v_ded FROM app._ledger_bill_line_rule(l.id) g;
      SELECT left(a.code, 1) = '2' INTO v_class2 FROM public.ledger_accounts a WHERE a.company_id = s.company_id AND a.id = v_acc;
      IF v_swap AND v_reason = 'discount' THEN
        v_goods := l.item_id IS NOT NULL AND app._ledger_item_nature_peek(l.item_id) IN ('goods', 'finished');
        v_acc := (app._ledger_rule(s.company_id, CASE WHEN v_goods THEN 'purchase_discount_goods' ELSE 'purchase_discount_materials' END)).account_id;
      END IF;

      IF v_ht AND v_ded AND l.vat > 0 THEN
        v_base := l.total - l.vat;
        v_vatacc := (app._ledger_rule(s.company_id, CASE WHEN v_class2 THEN 'vat_deductible_assets' ELSE 'vat_deductible' END, NULL, NULL, l.rate)).account_id;
        v_lines := v_lines || jsonb_build_array(
          jsonb_build_object('account_id', v_acc, v_o, v_base, 'project_id', v_proj, 'label', v_label),
          jsonb_build_object('account_id', v_vatacc, v_o, l.vat, 'vat_rate_bp', l.rate, 'vat_base', v_base, 'label', 'TVA récupérable'));
        IF s.kind = 'invoice' THEN
          v_src := v_src || jsonb_build_array(jsonb_build_object(
            'line_id', l.id, 'position', l.position, 'item_id', l.item_id, 'description', l.description, 'vat_rate_bp', l.rate,
            'account_id', v_acc, 'project_id', v_proj, 'vat_account_id', v_vatacc, 'amount', v_base, 'vat', l.vat));
        END IF;
      ELSE
        v_lines := v_lines || jsonb_build_array(
          jsonb_build_object('account_id', v_acc, v_o, l.total, 'project_id', v_proj, 'label', v_label));
        IF s.kind = 'invoice' THEN
          v_src := v_src || jsonb_build_array(jsonb_build_object(
            'line_id', l.id, 'position', l.position, 'item_id', l.item_id, 'description', l.description, 'vat_rate_bp', l.rate,
            'account_id', v_acc, 'project_id', v_proj, 'amount', l.total, 'vat', 0));
        END IF;
      END IF;
    END LOOP;

    RETURN jsonb_build_object('journal', 'AC', 'date', s.invoice_date, 'doc_date', s.invoice_date, 'origin', 'auto', 'late', 'slide',
                              'label', v_label, 'lines', v_lines, 'source_lines', v_src);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Posters: record the source lines of a newly created entry (restated from 0303 / 0304)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._ledger_from_invoice(p_invoice_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v         jsonb;
    v_new     boolean;
    v_entry   uuid;
  BEGIN
    SELECT i.company_id INTO v_company FROM public.invoices i WHERE i.id = p_invoice_id;
    IF v_company IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_new := NOT EXISTS (SELECT 1 FROM public.ledger_source_events e
                          WHERE e.company_id = v_company AND e.source_type = 'invoice' AND e.source_id = p_invoice_id AND e.source_event = 'post');
    v := app._ledger_lines_invoice(p_invoice_id);
    v_entry := app._ledger_post(v_company, v ->> 'journal', (v ->> 'date')::date, (v ->> 'doc_date')::date, v ->> 'origin',
                                'invoice', p_invoice_id, 'post', v ->> 'label', v -> 'lines', v ->> 'late');
    IF v_new THEN
      PERFORM app._ledger_record_source_lines(v_company, v_entry, 'invoice', p_invoice_id, v -> 'source_lines');
    END IF;
    RETURN v_entry;
  END
  $$;

CREATE OR REPLACE FUNCTION app._ledger_from_supplier_invoice(p_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v         jsonb;
    v_new     boolean;
    v_entry   uuid;
  BEGIN
    SELECT s.company_id INTO v_company FROM public.supplier_invoices s WHERE s.id = p_id;
    IF v_company IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_new := NOT EXISTS (SELECT 1 FROM public.ledger_source_events e
                          WHERE e.company_id = v_company AND e.source_type = 'supplier_invoice' AND e.source_id = p_id AND e.source_event = 'confirm');
    v := app._ledger_lines_supplier_invoice(p_id);
    v_entry := app._ledger_post(v_company, v ->> 'journal', (v ->> 'date')::date, (v ->> 'doc_date')::date, v ->> 'origin',
                                'supplier_invoice', p_id, 'confirm', v ->> 'label', v -> 'lines', v ->> 'late');
    IF v_new THEN
      PERFORM app._ledger_record_source_lines(v_company, v_entry, 'supplier_invoice', p_id, v -> 'source_lines');
    END IF;
    RETURN v_entry;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Ownership and privileges (internal helpers: granted to nobody)
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app._ledger_record_source_lines(uuid, uuid, text, uuid, jsonb) OWNER TO app_owner;
ALTER FUNCTION app._ledger_return_pieces(jsonb, bigint, bigint) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app._ledger_record_source_lines(uuid, uuid, text, uuid, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_return_pieces(jsonb, bigint, bigint) FROM PUBLIC;
