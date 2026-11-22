-- 0241: VAT return, relevé des déductions, declaration, opening VAT
-- (plan docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md, Task 13, D7; REVIEW STOP: money).
--
-- LOCK RULE (plan, Global Constraints): nothing here locks ledger_settings or a fiscal period FOR UPDATE. The declaration takes a
-- per-company advisory lock (two declarations of one company never run side by side), then _ledger_post takes ledger_settings
-- FOR SHARE and the month FOR SHARE like every other writer. save_ledger_settings (restated here) still takes ledger_settings
-- FOR UPDATE first and takes no business lock after it.
--
-- HOW THE FIGURES WORK (D7, catch-up rule). Every function below computes a CUMULATIVE figure: everything due from books_start
-- up to a day D (the end of the period), from the documents as they are today. The figure of a period = that cumulative figure
-- minus the sum of the lines already frozen in earlier declared returns (vat_returns.lines). So a late allocation, a bounce, a
-- cancelled withholding lands in the NEXT return and a declared return never changes (the view of a declared period reads its
-- frozen lines). The collected side reuses the 0036 rule of vat_settled_summary (settled VAT at the end of a day D = V when the
-- counted allocations reach the document total, else the sum of round(allocation x V / T); credit notes dated on or before D net
-- the document), split by rate with the largest-remainder method (app._ledger_vat_split), so the per-rate figures add up to the
-- document's figure to the centime. Differences from 0036, all in D7: the payment date is the day the bank pays a cheque / LCN
-- (instrument_vat_date = cleared) or the day it is recorded; allocations of a payment cleared before books_start count nothing
-- (their VAT was declared before Mosaid); a customer payment not allocated at D is an advance, taxed on its day at its own rate
-- (34582); VAT withheld at source counts on its own date (collected AND paid), and the cash rule of such an invoice runs on
-- (VAT - RS) / (TTC - RS); a penalty holdback counts like an allocation on the day of the first counted payment (penalty_vat_due).
--
-- SETTINGS BY PERIOD (verdict Block A N1). The permanent freeze "once a VAT return exists" is gone. A change of a VAT setting made
-- after a return was declared applies from the first period not yet declared: it is written to ledger_vat_settings_history
-- (effective_from = the day after the last declared period; a baseline row dated 0001-01-01 keeps the old values), and every
-- figure reads the setting in force on the item's own date (app._ledger_vat_cfg): the regime on the DOCUMENT date, the instrument
-- rule on the payment's recorded date, the prorata / advance rate / cash ceiling on the day the item counts. So an old declared
-- period never moves. vat_period quarterly can only be chosen when the last declared period ends a quarter.
--
-- What this file adds:
--  1. ledger_opening_vat + app.set_opening_vat_once (kind ledger_opening_vat); vat_returns (append-only);
--     ledger_vat_settings_history; ledger_document_options.invoice_id / line_position (the exemption kind of a 0 % line follows the
--     line by (invoice, position) when a draft is saved again: lines are deleted and re-inserted at each save, 0029).
--  2. app.ledger_vat_return(year, period), app.ledger_vat_deductions(year, period) (the relevé), app.ledger_vat_deductions_csv,
--     app.declare_vat_return_once (kind ledger_vat_declare) with the settlement entry (journal OD, origin vat, last day of the period).
--  3. app._ledger_checks_vat(as_of) (rows vat_returns_entry blocking, vat_withheld_account information); the lead unions it into 0243.
--  RESTATED (CREATE OR REPLACE, bodies copied from the last version): app.save_ledger_settings (0232), app.set_ledger_document_option_once
--  (0234: document_linked once a declared return covers the payment; invoice_id / line_position on a line option),
--  app.cancel_vat_withholding_once (0235: document_linked once a declared return contains it), app._ledger_period_declared (0238 stub).
--
-- Choices where the plan left room (all in STATUS.md): VAT periods are calendar months / quarters (period 1-12 / 1-4 of the year);
-- the credit carried is the debit balance of the vat_credit account (3456) at the end of the period, so a credit typed by the
-- accountant at the opening is used too; an expense dated before books_start counts in no return (paid before the start); a bill
-- confirmed after the start but dated before it (it posted on the first open day) counts its deductible VAT at the real payment, if
-- the payment is on or after books_start; a pre-start bill that never posted an entry is not deducted; the payment mode codes of the
-- relevé 1-7 are a [Verify] table inside app._ledger_vat_mode_code; the relevé is stored with the declared return.
-- Error codes used (all existing): document_linked, invalid_transition, invalid_date, invalid_event, invalid_amount, ledger_not_live,
-- not_found, period_locked (from the settlement entry).

-- ---------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.ledger_opening_vat (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid NOT NULL REFERENCES public.companies (id),
  invoice_id          uuid,
  supplier_invoice_id uuid,
  vat_centimes        bigint NOT NULL CHECK (vat_centimes >= 0),
  vat_rate_bp         integer NOT NULL CHECK (vat_rate_bp BETWEEN 0 AND 10000),
  created_by          uuid NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CHECK ((invoice_id IS NULL) <> (supplier_invoice_id IS NULL)),
  UNIQUE (company_id, id),
  UNIQUE (company_id, invoice_id),
  UNIQUE (company_id, supplier_invoice_id),
  FOREIGN KEY (company_id, invoice_id) REFERENCES public.invoices (company_id, id),
  FOREIGN KEY (company_id, supplier_invoice_id) REFERENCES public.supplier_invoices (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
ALTER TABLE public.ledger_opening_vat OWNER TO app_owner;
ALTER TABLE public.ledger_opening_vat ENABLE ROW LEVEL SECURITY;
CREATE POLICY ledger_opening_vat_select ON public.ledger_opening_vat FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('ledger.view')));
GRANT SELECT ON public.ledger_opening_vat TO app_user;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.ledger_opening_vat
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- Settings of the VAT return by effective date. Written only by save_ledger_settings (a change after a declared return).
CREATE TABLE public.ledger_vat_settings_history (
  id                                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id                          uuid NOT NULL REFERENCES public.companies (id),
  effective_from                      date NOT NULL,
  vat_regime                          text NOT NULL CHECK (vat_regime IN ('encaissement', 'debit')),
  vat_period                          text NOT NULL CHECK (vat_period IN ('monthly', 'quarterly')),
  instrument_vat_date                 text NOT NULL CHECK (instrument_vat_date IN ('cleared', 'recorded')),
  vat_prorata_bp                      integer NOT NULL CHECK (vat_prorata_bp BETWEEN 0 AND 10000),
  advance_vat_rate_bp                 integer NOT NULL CHECK (advance_vat_rate_bp BETWEEN 0 AND 10000),
  default_exemption_kind              text NOT NULL,
  cash_deduction_mode                 text NOT NULL CHECK (cash_deduction_mode IN ('excess', 'all', 'off')),
  cash_deduction_day_limit_centimes   bigint NOT NULL CHECK (cash_deduction_day_limit_centimes >= 0),
  cash_deduction_month_limit_centimes bigint NOT NULL CHECK (cash_deduction_month_limit_centimes >= 0),
  penalty_vat_due                     boolean NOT NULL,
  created_at                          timestamptz NOT NULL DEFAULT now(),
  created_by                          uuid,
  UNIQUE (company_id, id),
  UNIQUE (company_id, effective_from)
);
ALTER TABLE public.ledger_vat_settings_history OWNER TO app_owner;
ALTER TABLE public.ledger_vat_settings_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY ledger_vat_settings_history_select ON public.ledger_vat_settings_history FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('ledger.view')));
GRANT SELECT ON public.ledger_vat_settings_history TO app_user;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.ledger_vat_settings_history
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

CREATE TABLE public.vat_returns (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id              uuid NOT NULL REFERENCES public.companies (id),
  year                    integer NOT NULL,
  period_no               integer NOT NULL CHECK (period_no BETWEEN 1 AND 12),
  period_kind             text NOT NULL CHECK (period_kind IN ('monthly', 'quarterly')),
  period_start            date NOT NULL,
  period_end              date NOT NULL,
  regime                  text NOT NULL CHECK (regime IN ('encaissement', 'debit')),
  lines                   jsonb NOT NULL,
  deductions              jsonb NOT NULL DEFAULT '[]'::jsonb,
  collected_centimes      bigint NOT NULL,
  deductible_centimes     bigint NOT NULL,
  withheld_centimes       bigint NOT NULL,
  lost_centimes           bigint NOT NULL DEFAULT 0,
  credit_used_centimes    bigint NOT NULL CHECK (credit_used_centimes >= 0),
  due_centimes            bigint NOT NULL CHECK (due_centimes >= 0),
  credit_centimes         bigint NOT NULL CHECK (credit_centimes >= 0),
  entry_id                uuid,
  declared_by             uuid NOT NULL,
  declared_at             timestamptz NOT NULL DEFAULT now(),
  CHECK (period_end >= period_start),
  UNIQUE (company_id, id),
  UNIQUE (company_id, period_start),
  UNIQUE (company_id, year, period_no, period_kind),
  FOREIGN KEY (company_id, entry_id) REFERENCES public.ledger_entries (company_id, id),
  FOREIGN KEY (company_id, declared_by) REFERENCES public.memberships (company_id, user_id)
);
ALTER TABLE public.vat_returns OWNER TO app_owner;
CREATE TRIGGER vat_returns_immutable BEFORE UPDATE OR DELETE ON public.vat_returns
  FOR EACH ROW EXECUTE FUNCTION app.tg_append_only();
CREATE TRIGGER vat_returns_no_truncate BEFORE TRUNCATE ON public.vat_returns
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_append_only();
ALTER TABLE public.vat_returns ENABLE ROW LEVEL SECURITY;
CREATE POLICY vat_returns_select ON public.vat_returns FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('ledger.view')));
GRANT SELECT ON public.vat_returns TO app_user;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.vat_returns
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- The exemption kind of a 0 % line follows (invoice, position) as well as the line id.
ALTER TABLE public.ledger_document_options ADD COLUMN invoice_id uuid;
ALTER TABLE public.ledger_document_options ADD COLUMN line_desc text;
ALTER TABLE public.ledger_document_options ADD COLUMN supplier_doc_ref text CHECK (supplier_doc_ref IS NULL OR (btrim(supplier_doc_ref) <> '' AND length(supplier_doc_ref) <= 100));
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT c.conname FROM pg_constraint c
            WHERE c.conrelid = 'public.ledger_document_options'::regclass AND c.contype = 'c'
              AND (c.conname = 'ledger_document_options_target_check' OR c.conname = 'ledger_document_options_shape_check') LOOP
    EXECUTE format('ALTER TABLE public.ledger_document_options DROP CONSTRAINT %I', r.conname);
  END LOOP;
END
$$;
ALTER TABLE public.ledger_document_options
  ADD CONSTRAINT ledger_document_options_target_check CHECK (target_type IN ('invoice', 'invoice_line', 'payment', 'supplier_invoice', 'expense'));
ALTER TABLE public.ledger_document_options
  ADD CONSTRAINT ledger_document_options_shape_check CHECK (
    CASE WHEN target_type IN ('invoice', 'supplier_invoice') THEN credit_note_reason IS NOT NULL AND exemption_kind IS NULL AND advance_vat_rate_bp IS NULL AND supplier_doc_ref IS NULL
         WHEN target_type = 'invoice_line' THEN exemption_kind IS NOT NULL AND credit_note_reason IS NULL AND advance_vat_rate_bp IS NULL AND supplier_doc_ref IS NULL
         WHEN target_type = 'expense' THEN supplier_doc_ref IS NOT NULL AND credit_note_reason IS NULL AND exemption_kind IS NULL AND advance_vat_rate_bp IS NULL
         ELSE advance_vat_rate_bp IS NOT NULL AND credit_note_reason IS NULL AND exemption_kind IS NULL AND supplier_doc_ref IS NULL
    END);
ALTER TABLE public.ledger_document_options ADD COLUMN line_position integer CHECK (line_position IS NULL OR line_position >= 1);
CREATE INDEX ledger_document_options_line_idx ON public.ledger_document_options (company_id, invoice_id, line_position)
  WHERE invoice_id IS NOT NULL;

-- ---------------------------------------------------------------------------------------------
-- 2. Small helpers (none granted)
-- ---------------------------------------------------------------------------------------------

-- Largest-remainder split of p_total over p_weights (the parts add up to p_total exactly; ties go to the lowest index).
CREATE FUNCTION app._ledger_vat_split(p_total bigint, p_weights bigint[]) RETURNS bigint[]
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    n      integer := coalesce(array_length(p_weights, 1), 0);
    v_sum  bigint;
    res    bigint[];
    fr     numeric[];
    q      numeric;
    i      integer;
    v_rem  bigint;
    v_best integer;
  BEGIN
    IF n = 0 THEN
      RETURN '{}'::bigint[];
    END IF;
    res := array_fill(0::bigint, ARRAY[n]);
    fr := array_fill(0::numeric, ARRAY[n]);
    SELECT coalesce(sum(x), 0) INTO v_sum FROM unnest(p_weights) x;
    IF v_sum = 0 OR p_total IS NULL OR p_total = 0 THEN
      RETURN res;
    END IF;
    v_rem := p_total;
    FOR i IN 1 .. n LOOP
      q := p_total::numeric * p_weights[i] / v_sum;
      res[i] := floor(q)::bigint;
      fr[i] := q - floor(q);
      v_rem := v_rem - res[i];
    END LOOP;
    WHILE v_rem > 0 LOOP
      v_best := 1;
      FOR i IN 2 .. n LOOP
        IF fr[i] > fr[v_best] THEN v_best := i; END IF;
      END LOOP;
      res[v_best] := res[v_best] + 1;
      fr[v_best] := -1;
      v_rem := v_rem - 1;
    END LOOP;
    WHILE v_rem < 0 LOOP
      v_best := 1;
      FOR i IN 2 .. n LOOP
        IF fr[i] < fr[v_best] THEN v_best := i; END IF;
      END LOOP;
      res[v_best] := res[v_best] - 1;
      fr[v_best] := 2;
      v_rem := v_rem + 1;
    END LOOP;
    RETURN res;
  END
  $$;

-- Split p_total over non-negative p_weights so that the parts add up to p_total, part i <= p_weights[i], and the parts for
-- p_total + 1 are each >= the parts for p_total (house monotone). Seats ranked by p_weights[i] / (2k + 1) (Webster), ties to
-- the lowest index. Negative weights or totals (reversals), or a total above the weights' sum: the largest-remainder split.
CREATE FUNCTION app._ledger_vat_split_mono(p_total bigint, p_weights bigint[]) RETURNS bigint[]
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    n      integer := coalesce(array_length(p_weights, 1), 0);
    s      bigint[];
    v_sum  numeric := 0;
    v_got  bigint := 0;
    v_cmp  numeric;
    bi     integer;
    wj     integer;
    i      integer;
    v_turn integer := 0;
  BEGIN
    IF n = 0 THEN
      RETURN '{}'::bigint[];
    END IF;
    s := array_fill(0::bigint, ARRAY[n]);
    IF p_total IS NULL OR p_total = 0 THEN
      RETURN s;
    END IF;
    FOR i IN 1 .. n LOOP
      IF p_weights[i] IS NULL OR p_weights[i] < 0 THEN
        RETURN app._ledger_vat_split(p_total, p_weights);
      END IF;
      v_sum := v_sum + p_weights[i];
    END LOOP;
    IF p_total < 0 OR v_sum = 0 OR p_total > v_sum THEN
      RETURN app._ledger_vat_split(p_total, p_weights);
    END IF;
    IF p_total = v_sum THEN
      RETURN p_weights;
    END IF;
    -- Start from the lower quotas, then fill with the best next seats.
    FOR i IN 1 .. n LOOP
      s[i] := floor(p_total::numeric * p_weights[i] / v_sum)::bigint;
      v_got := v_got + s[i];
    END LOOP;
    WHILE v_got < p_total LOOP
      bi := NULL;
      FOR i IN 1 .. n LOOP
        IF s[i] < p_weights[i]
           AND (bi IS NULL OR p_weights[i]::numeric * (2 * s[bi] + 1) > p_weights[bi]::numeric * (2 * s[i] + 1)) THEN
          bi := i;
        END IF;
      END LOOP;
      s[bi] := s[bi] + 1;
      v_got := v_got + 1;
    END LOOP;
    -- Exchange until the worst seat held ranks above the best seat not held (then the set is exactly the top p_total).
    LOOP
      v_turn := v_turn + 1;
      EXIT WHEN v_turn > 10000;
      bi := NULL;
      wj := NULL;
      FOR i IN 1 .. n LOOP
        IF s[i] < p_weights[i]
           AND (bi IS NULL OR p_weights[i]::numeric * (2 * s[bi] + 1) > p_weights[bi]::numeric * (2 * s[i] + 1)) THEN
          bi := i;
        END IF;
        IF s[i] > 0
           AND (wj IS NULL OR p_weights[i]::numeric * (2 * s[wj] - 1) <= p_weights[wj]::numeric * (2 * s[i] - 1)) THEN
          wj := i;
        END IF;
      END LOOP;
      EXIT WHEN bi IS NULL OR wj IS NULL OR bi = wj;
      v_cmp := p_weights[bi]::numeric * (2 * s[wj] - 1) - p_weights[wj]::numeric * (2 * s[bi] + 1);
      EXIT WHEN NOT (v_cmp > 0 OR (v_cmp = 0 AND bi < wj));
      s[bi] := s[bi] + 1;
      s[wj] := s[wj] - 1;
    END LOOP;
    RETURN s;
  END
  $$;

-- The VAT settings in force on a day. Without any history row the company's current settings apply.
CREATE FUNCTION app._ledger_vat_cfg(p_company uuid, p_date date) RETURNS public.ledger_vat_settings_history
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.ledger_vat_settings_history;
  BEGIN
    SELECT h.* INTO r FROM public.ledger_vat_settings_history h
     WHERE h.company_id = p_company AND h.effective_from <= p_date ORDER BY h.effective_from DESC LIMIT 1;
    IF FOUND THEN
      RETURN r;
    END IF;
    SELECT h.* INTO r FROM public.ledger_vat_settings_history h WHERE h.company_id = p_company ORDER BY h.effective_from LIMIT 1;
    IF FOUND THEN
      RETURN r;
    END IF;
    SELECT NULL::uuid, s.company_id, date '0001-01-01', s.vat_regime, s.vat_period, s.instrument_vat_date, s.vat_prorata_bp,
           s.advance_vat_rate_bp, s.default_exemption_kind, s.cash_deduction_mode, s.cash_deduction_day_limit_centimes,
           s.cash_deduction_month_limit_centimes, s.penalty_vat_due, now(), NULL::uuid
      INTO r FROM public.ledger_settings s WHERE s.company_id = p_company;
    RETURN r;
  END
  $$;

CREATE FUNCTION app._ledger_vat_declared_through(p_company uuid) RETURNS date
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT max(r.period_end) FROM public.vat_returns r WHERE r.company_id = p_company
  $$;

CREATE FUNCTION app._ledger_vat_pstart(p_kind text, p_year integer, p_period integer) RETURNS date
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_year IS NULL OR p_period IS NULL OR p_year NOT BETWEEN 2000 AND 2200 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_kind = 'monthly' AND p_period BETWEEN 1 AND 12 THEN
      RETURN make_date(p_year, p_period, 1);
    ELSIF p_kind = 'quarterly' AND p_period BETWEEN 1 AND 4 THEN
      RETURN make_date(p_year, (p_period - 1) * 3 + 1, 1);
    END IF;
    RAISE EXCEPTION 'invalid_event';
  END
  $$;

CREATE FUNCTION app._ledger_vat_pend(p_kind text, p_year integer, p_period integer) RETURNS date
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT (app._ledger_vat_pstart(p_kind, p_year, p_period) + CASE p_kind WHEN 'quarterly' THEN interval '3 months' ELSE interval '1 month' END)::date - 1
  $$;

-- The day a payment counts for VAT: the day the bank cleared it (cash and transfers clear at once), or, for a cheque / LCN when
-- instrument_vat_date = recorded, the day it was recorded. NULL = does not count (yet).
CREATE FUNCTION app._ledger_vat_pay_eff(p_company uuid, p_payment uuid) RETURNS date
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE WHEN p.method::text IN ('cheque', 'lcn') AND (app._ledger_vat_cfg(p.company_id, p.paid_on)).instrument_vat_date = 'recorded'
                THEN p.paid_on
                ELSE (SELECT min(h.on_day) FROM public.payment_status_history h
                       WHERE h.company_id = p.company_id AND h.payment_id = p.id AND h.status::text = 'cleared')
           END
      FROM public.payments p WHERE p.company_id = p_company AND p.id = p_payment
  $$;

-- First day a payment was bounced or cancelled (NULL = never).
CREATE FUNCTION app._ledger_vat_pay_end(p_company uuid, p_payment uuid) RETURNS date
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT min(h.on_day) FROM public.payment_status_history h
     WHERE h.company_id = p_company AND h.payment_id = p_payment AND h.status::text IN ('bounced', 'cancelled')
  $$;

CREATE FUNCTION app._ledger_vat_exempt_kind(p_company uuid, p_line uuid, p_invoice uuid, p_position integer, p_desc text) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT o.exemption_kind FROM public.ledger_document_options o
     WHERE o.company_id = p_company AND o.target_type = 'invoice_line'
       AND (o.target_id = p_line OR (o.invoice_id = p_invoice AND o.line_position = p_position AND o.line_desc = p_desc))
     ORDER BY (o.target_id = p_line) DESC, o.created_at DESC LIMIT 1
  $$;

-- What a supplier document lacks for the Simpl-TVA relevé (NULL = complete).
CREATE FUNCTION app._ledger_vat_missing(p_company uuid, p_supplier uuid, p_ref text, p_need_ref boolean) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT nullif(array_to_string(ARRAY[
             CASE WHEN s.id IS NULL OR btrim(coalesce(s.ice, '')) = '' THEN 'ICE manquant' END,
             CASE WHEN s.id IS NULL OR btrim(coalesce(s.tax_id, '')) = '' THEN 'IF manquant' END,
             CASE WHEN p_need_ref AND btrim(coalesce(p_ref, '')) = '' THEN 'N° de facture manquant' END], ', '), '')
      FROM (SELECT 1) one LEFT JOIN public.suppliers s ON s.company_id = p_company AND s.id = p_supplier
  $$;

-- [Verify] Payment mode codes of the Simpl-TVA relevé (the accountant's table is still to come): 1 espèces, 2 chèque, 3 prélèvement,
-- 4 virement, 5 effet (LCN), 6 compensation, 7 autre.
CREATE FUNCTION app._ledger_vat_mode_code(p_method text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE p_method WHEN 'cash' THEN '1' WHEN 'cheque' THEN '2' WHEN 'transfer' THEN '4' WHEN 'lcn' THEN '5' ELSE '7' END
  $$;

-- The part of one cash payment (or cash expense) to a supplier that is above the daily or the monthly ceiling, in order of
-- (date, recorded at, id). Mode off: 0. Mode all: the whole amount when any part is above. Mode excess: the part above.
CREATE FUNCTION app._ledger_vat_cash_over(
  p_company uuid, p_supplier uuid, p_date date, p_ts timestamptz, p_id uuid, p_amount bigint, p_as_of date
) RETURNS bigint
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    g       public.ledger_vat_settings_history := app._ledger_vat_cfg(p_company, p_date);
    v_as_of date := coalesce(p_as_of, p_date);
    v_day   bigint;
    v_month bigint;
    v_over  bigint;
  BEGIN
    IF g.cash_deduction_mode = 'off' OR p_supplier IS NULL THEN
      RETURN 0;
    END IF;
    SELECT coalesce(sum(ev.amt) FILTER (WHERE ev.d = p_date AND (ev.ts, ev.id) < (p_ts, p_id)), 0),
           coalesce(sum(ev.amt) FILTER (WHERE date_trunc('month', ev.d) = date_trunc('month', p_date::timestamp)
                                          AND (ev.d, ev.ts, ev.id) < (p_date, p_ts, p_id)), 0)
      INTO v_day, v_month
      FROM (
        SELECT p.paid_on AS d, p.created_at AS ts, p.id, p.amount_centimes AS amt
          FROM public.payments p
          CROSS JOIN LATERAL (SELECT app._ledger_vat_pay_eff(p.company_id, p.id) AS eff,
                                     app._ledger_vat_pay_end(p.company_id, p.id) AS ended) x
         WHERE p.company_id = p_company AND p.direction = 'out' AND p.supplier_id = p_supplier AND p.method::text = 'cash'
           AND x.eff IS NOT NULL AND x.eff <= v_as_of
           AND (x.ended IS NULL OR x.ended > v_as_of)
        UNION ALL
        SELECT e.expense_date, coalesce(e.decided_at, e.proposed_at), e.id, e.total_centimes
          FROM public.expenses e
         WHERE e.company_id = p_company AND e.supplier_id = p_supplier AND e.paid_from = 'cash'
           AND e.expense_date <= v_as_of
           AND (e.status::text = 'confirmed'
                OR (e.status::text = 'cancelled' AND e.cancelled_at IS NOT NULL AND app._casablanca_day(e.cancelled_at) > v_as_of))
      ) ev;
    v_over := greatest(
      least(p_amount, greatest(0, v_day + p_amount - g.cash_deduction_day_limit_centimes)),
      least(p_amount, greatest(0, v_month + p_amount - g.cash_deduction_month_limit_centimes)));
    IF g.cash_deduction_mode = 'all' AND v_over > 0 THEN
      RETURN p_amount;
    END IF;
    RETURN v_over;
  END
  $$;

CREATE OR REPLACE FUNCTION app._ledger_vat_cash_over(
  p_company uuid, p_supplier uuid, p_date date, p_ts timestamptz, p_id uuid, p_amount bigint
) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT app._ledger_vat_cash_over(p_company, p_supplier, p_date, p_ts, p_id, p_amount, p_date)
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Collected VAT, cumulative from books_start to p_as_of (D7 a-f)
-- ---------------------------------------------------------------------------------------------
--
-- SPEED (ledger speed fix B). The figures below used to loop over every document with one to three queries per row and to run again
-- for each of the days a period needs. They are now set-based: one statement per function reads the settings by date
-- (_ledger_vat_cfgs), the payment dates (_ledger_vat_pays) and every document once; the running parts of a bill (the cumulative
-- allocation, the largest-remainder split) are window functions ordered like the old loop. Same figures to the centime
-- (db/test/ledger-vat-speed.test.ts compares the rows with the old loop on random companies). A period read or a declaration runs
-- the cumulative passes once per call and hands the result on (jsonb), never again.

-- The VAT settings by date as ranges (what _ledger_vat_cfg answers one day at a time): a row holds on f <= day < t; the first row
-- also holds on every earlier day; without a history row the company's current settings hold on every day.
CREATE FUNCTION app._ledger_vat_cfgs(p_company uuid)
  RETURNS TABLE (f date, t date, vat_regime text, instrument_vat_date text, vat_prorata_bp integer, advance_vat_rate_bp integer,
                 default_exemption_kind text, penalty_vat_due boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE WHEN row_number() OVER (ORDER BY h.effective_from) = 1 THEN '-infinity'::date ELSE h.effective_from END,
           coalesce(lead(h.effective_from) OVER (ORDER BY h.effective_from), 'infinity'::date),
           h.vat_regime::text, h.instrument_vat_date::text, h.vat_prorata_bp, h.advance_vat_rate_bp, h.default_exemption_kind::text,
           h.penalty_vat_due
      FROM public.ledger_vat_settings_history h WHERE h.company_id = p_company
    UNION ALL
    SELECT '-infinity'::date, 'infinity'::date, s.vat_regime::text, s.instrument_vat_date::text, s.vat_prorata_bp, s.advance_vat_rate_bp,
           s.default_exemption_kind::text, s.penalty_vat_due
      FROM public.ledger_settings s
     WHERE s.company_id = p_company AND NOT EXISTS (SELECT 1 FROM public.ledger_vat_settings_history h WHERE h.company_id = p_company)
  $$;

-- The day every payment counts for VAT (see _ledger_vat_pay_eff) and the first day it was bounced or cancelled (_ledger_vat_pay_end),
-- for all payments of the company in one pass.
CREATE FUNCTION app._ledger_vat_pays(p_company uuid)
  RETURNS TABLE (payment_id uuid, eff date, ended date)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    WITH c AS (SELECT * FROM app._ledger_vat_cfgs(p_company)),
         h AS (SELECT sh.payment_id AS pid,
                      min(sh.on_day) FILTER (WHERE sh.status::text = 'cleared') AS cleared,
                      min(sh.on_day) FILTER (WHERE sh.status::text IN ('bounced', 'cancelled')) AS ended
                 FROM public.payment_status_history sh WHERE sh.company_id = p_company GROUP BY sh.payment_id)
    SELECT p.id,
           CASE WHEN p.method::text IN ('cheque', 'lcn') AND c.instrument_vat_date = 'recorded' THEN p.paid_on ELSE h.cleared END,
           h.ended
      FROM public.payments p
      LEFT JOIN c ON p.paid_on >= c.f AND p.paid_on < c.t
      LEFT JOIN h ON h.pid = p.id
     WHERE p.company_id = p_company
  $$;

-- Lines: sales (per rate), exempt:<kind> (0 % bases), advance, old_invoice, withheld_collected, withheld.
CREATE FUNCTION app._ledger_vat_sales(p_company uuid, p_as_of date)
  RETURNS TABLE (r_line text, r_rate integer, r_base bigint, r_vat bigint, r_flag text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  SET enable_nestloop = off   -- the planner sees the CTEs as one row and picks a nested loop over thousands of rows (15 s); hash joins read each table once
  SET plan_cache_mode = force_custom_plan   -- never a cached generic plan for these (date and company change every call)
  SET jit = off               -- with nested loops off the cost estimate is huge and JIT compiles for seconds (3 s of a 4 s run)
  AS $$
  #variable_conflict use_column
  DECLARE
    v_b date;
  BEGIN
    SELECT s.books_start INTO v_b FROM public.ledger_settings s WHERE s.company_id = p_company;
    IF v_b IS NULL OR p_as_of < v_b THEN
      RETURN;
    END IF;
    RETURN QUERY
    WITH cfg AS MATERIALIZED (SELECT * FROM app._ledger_vat_cfgs(p_company)),
    pay AS MATERIALIZED (SELECT * FROM app._ledger_vat_pays(p_company)),
    -- Regime debit: the VAT lines of the documents of the period (credit notes negative).
    deb AS (
      SELECT CASE WHEN x.rate = 0 THEN 'exempt:' || x.kind ELSE 'sales' END AS line, x.rate, sum(x.base)::bigint AS base, sum(x.vat)::bigint AS vat,
             NULL::text AS flag
        FROM (
          SELECT l.vat_rate_bp AS rate,
                 CASE WHEN l.vat_rate_bp = 0
                      THEN coalesce(app._ledger_vat_exempt_kind(i.company_id, l.id, l.invoice_id, l.position, l.description), c.default_exemption_kind) END AS kind,
                 CASE WHEN i.kind::text = 'credit_note' THEN -l.ht_centimes ELSE l.ht_centimes END AS base,
                 CASE WHEN i.kind::text = 'credit_note' THEN -l.vat_centimes ELSE l.vat_centimes END AS vat
            FROM public.invoices i
            JOIN cfg c ON i.invoice_date >= c.f AND i.invoice_date < c.t AND c.vat_regime = 'debit'
            JOIN public.invoice_lines l ON l.company_id = i.company_id AND l.invoice_id = i.id
           WHERE i.company_id = p_company AND i.status::text = 'posted' AND i.kind::text IN ('invoice', 'credit_note')
             AND i.invoice_date >= v_b AND i.invoice_date <= p_as_of
        ) x
       GROUP BY x.rate, x.kind
    ),
    -- Regime encaissement: per document, the VAT settled at p_as_of (0036 rule, D7 a, c, d, e, f).
    doc AS MATERIALIZED (
      SELECT i.id, i.kind::text AS kind, i.ttc_centimes AS ttc, i.vat_centimes AS vat,
             c.penalty_vat_due AS pen_due, c.default_exemption_kind AS dek, c.advance_vat_rate_bp AS adv
        FROM public.invoices i
        JOIN cfg c ON i.invoice_date >= c.f AND i.invoice_date < c.t AND c.vat_regime = 'encaissement'
       WHERE i.company_id = p_company AND i.status::text = 'posted' AND i.kind::text IN ('invoice', 'opening') AND i.invoice_date <= p_as_of
    ),
    cn AS (
      SELECT k.corrects_invoice_id AS id, sum(k.ttc_centimes)::bigint AS ttc, sum(k.vat_centimes)::bigint AS vat
        FROM public.invoices k
       WHERE k.company_id = p_company AND k.kind::text = 'credit_note' AND k.status::text = 'posted' AND k.invoice_date <= p_as_of
         AND k.corrects_invoice_id IN (SELECT doc.id FROM doc)
       GROUP BY k.corrects_invoice_id
    ),
    wh AS (
      SELECT w.invoice_id AS id, sum(w.amount_centimes)::bigint AS s, count(*) AS n
        FROM public.ledger_vat_withholdings w
       WHERE w.company_id = p_company AND w.invoice_id IN (SELECT doc.id FROM doc) AND w.withheld_on >= v_b AND w.withheld_on <= p_as_of
         AND (w.cancelled_on IS NULL OR w.cancelled_on > p_as_of)
       GROUP BY w.invoice_id
    ),
    hb AS (
      SELECT h.invoice_id AS id,
             coalesce(max(h.amount_centimes) FILTER (WHERE h.kind = 'retenue_source' AND h.amount_centimes > 0), 0)::bigint AS rs,
             coalesce(max(h.amount_centimes) FILTER (WHERE h.kind = 'penalite' AND h.amount_centimes > 0), 0)::bigint AS pen
        FROM public.invoice_holdbacks h
       WHERE h.company_id = p_company AND h.invoice_id IN (SELECT doc.id FROM doc)
       GROUP BY h.invoice_id
    ),
    s2 AS MATERIALIZED (
      SELECT d.id, d.kind, d.dek, d.pen_due,
             CASE WHEN d.kind = 'opening' THEN d.ttc ELSE d.ttc - coalesce(cn.ttc, 0) END AS t,
             CASE WHEN d.kind = 'opening'
                  THEN CASE WHEN ov.id IS NOT NULL THEN least(ov.vat_centimes, d.ttc)
                            ELSE round(d.ttc::numeric * d.adv / (10000 + d.adv))::bigint END
                  ELSE d.vat - coalesce(cn.vat, 0) END AS v,
             CASE WHEN d.kind = 'opening' THEN coalesce(ov.vat_rate_bp, d.adv) END AS orate,
             CASE WHEN d.kind = 'opening' AND ov.id IS NULL THEN 'opening_vat_unconfirmed' END AS flag,
             -- VAT withheld at source on this invoice: the recorded withholdings counted at p_as_of, else the décompte's holdback.
             CASE WHEN d.kind <> 'invoice' THEN 0::bigint WHEN coalesce(wh.s, 0) = 0 THEN coalesce(hb.rs, 0) ELSE wh.s END AS rs,
             CASE WHEN d.kind = 'invoice' THEN coalesce(hb.pen, 0) ELSE 0::bigint END AS pen_full,
             coalesce(wh.n, 0) AS wh_n
        FROM doc d
        LEFT JOIN cn ON cn.id = d.id
        LEFT JOIN wh ON wh.id = d.id
        LEFT JOIN hb ON hb.id = d.id
        LEFT JOIN public.ledger_opening_vat ov ON ov.company_id = p_company AND ov.invoice_id = d.id AND d.kind = 'opening'
    ),
    s3 AS MATERIALIZED (
      SELECT q.*, q.t - q.rs AS tp, greatest(q.v - q.rs, 0) AS vp FROM s2 q WHERE q.t - q.rs > 0
    ),
    al AS (
      SELECT a.invoice_id AS id, a.amount_centimes AS amt
        FROM public.payment_allocations a
        JOIN pay x ON x.payment_id = a.payment_id
       WHERE a.company_id = p_company AND a.invoice_id IN (SELECT s3.id FROM s3)
         AND x.eff IS NOT NULL AND x.eff >= v_b AND x.eff <= p_as_of
         AND (x.ended IS NULL OR x.ended > p_as_of)
         AND (a.released_at IS NULL
              OR (coalesce(a.released_on, app._casablanca_day(a.released_at)) > p_as_of
                  AND coalesce(a.released_on, app._casablanca_day(a.released_at)) > x.eff))
    ),
    s4 AS MATERIALIZED (
      SELECT q.*, g.sum_a,
             -- The penalty holdback always counts toward "fully paid" (the last allocation takes the rest); its own share is declared
             -- at the first payment only while penalty_vat_due is on (verdict Task 13 F1: off means "with the last payment").
             CASE WHEN q.pen_due THEN q.pen_full ELSE 0::bigint END AS pen
        FROM s3 q
        JOIN (SELECT a.id, sum(a.amt)::bigint AS sum_a
                FROM al a JOIN s3 z ON z.id = a.id GROUP BY a.id) g ON g.id = q.id
    ),
    s5 AS MATERIALIZED (
      SELECT q.*, q.sum_a + q.pen AS tot_a, (q.sum_a + q.pen_full >= q.tp) AS is_full,
             CASE WHEN q.sum_a + q.pen_full >= q.tp THEN q.vp
                  ELSE least(q.vp, greatest(0, round((q.sum_a + q.pen)::numeric * q.vp / q.tp)::bigint)) END AS sv  -- exact cumulative entitlement bounded by the invoiced VAT (0314 finding 1)
        FROM s4 q
    ),
    ln AS (
      SELECT z.id, z.rate, z.kind, sum(z.vat)::bigint AS v, sum(z.ht)::bigint AS b
        FROM (
          SELECT s.id, l.vat_rate_bp AS rate,
                 CASE WHEN l.vat_rate_bp = 0
                      THEN coalesce(app._ledger_vat_exempt_kind(l.company_id, l.id, l.invoice_id, l.position, l.description), s.dek) END AS kind,
                 l.vat_centimes AS vat, l.ht_centimes AS ht
            FROM s5 s JOIN public.invoice_lines l ON l.company_id = p_company AND l.invoice_id = s.id
           WHERE s.kind <> 'opening'
          UNION ALL
          SELECT s.id, l.vat_rate_bp,
                 CASE WHEN l.vat_rate_bp = 0
                      THEN coalesce(app._ledger_vat_exempt_kind(l.company_id, l.id, l.invoice_id, l.position, l.description), s.dek) END,
                 -l.vat_centimes, -l.ht_centimes
            FROM s5 s
            JOIN public.invoices k ON k.company_id = p_company AND k.corrects_invoice_id = s.id AND k.kind::text = 'credit_note'
                                  AND k.status::text = 'posted' AND k.invoice_date <= p_as_of
            JOIN public.invoice_lines l ON l.company_id = k.company_id AND l.invoice_id = k.id
           WHERE s.kind <> 'opening'
        ) z GROUP BY z.id, z.rate, z.kind
    ),
    arr AS (
      SELECT y.id, array_agg(y.rate ORDER BY y.rate, y.kind NULLS FIRST) AS rates, array_agg(y.v ORDER BY y.rate, y.kind NULLS FIRST) AS vats,
             array_agg(y.b ORDER BY y.rate, y.kind NULLS FIRST) AS bases, array_agg(y.kind ORDER BY y.rate, y.kind NULLS FIRST) AS kinds
        FROM ln y GROUP BY y.id
    ),
    fin AS (
      SELECT s.id, s.kind, s.flag, s.is_full, s.tot_a, s.tp, s.sv,
             CASE WHEN s.kind = 'opening' THEN ARRAY[s.orate] ELSE r.rates END AS rates,
             CASE WHEN s.kind = 'opening' THEN ARRAY[s.v] ELSE r.vats END AS vats,
             CASE WHEN s.kind = 'opening' THEN ARRAY[s.t - s.v] ELSE r.bases END AS bases,
             CASE WHEN s.kind = 'opening' THEN ARRAY[NULL::text] ELSE r.kinds END AS kinds
        FROM s5 s LEFT JOIN arr r ON r.id = s.id
    ),
    fin2 AS (
      SELECT f.*, app._ledger_vat_split_mono(f.sv, f.vats) AS shares FROM fin f
    ),
    -- (b) Advances: the part of a counted customer payment not allocated at p_as_of, taxed on its day at its own rate.
    adv AS MATERIALIZED (
      SELECT p.id, p.amount_centimes AS amt, x.eff, c.advance_vat_rate_bp AS cadv
        FROM public.payments p
        JOIN pay x ON x.payment_id = p.id
        JOIN cfg c ON x.eff >= c.f AND x.eff < c.t AND c.vat_regime = 'encaissement'
       WHERE p.company_id = p_company AND p.direction = 'in' AND x.eff IS NOT NULL AND x.eff >= v_b AND x.eff <= p_as_of
         AND (x.ended IS NULL OR x.ended > p_as_of)
    ),
    aal AS (
      SELECT a.payment_id AS id, sum(a.amount_centimes)::bigint AS s
        FROM public.payment_allocations a
        JOIN adv ON adv.id = a.payment_id
        JOIN public.invoices iv ON iv.company_id = a.company_id AND iv.id = a.invoice_id
       WHERE a.company_id = p_company AND iv.status::text = 'posted' AND iv.invoice_date <= p_as_of
         AND (a.released_at IS NULL
              OR (coalesce(a.released_on, app._casablanca_day(a.released_at)) > p_as_of
                  AND coalesce(a.released_on, app._casablanca_day(a.released_at)) > adv.eff))
       GROUP BY a.payment_id
    ),
    adv2 AS (
      SELECT q.*, round(q.un::numeric * q.rate / (10000 + q.rate))::bigint AS vat
        FROM (SELECT a.id, a.amt - coalesce(g.s, 0) AS un, coalesce(o.advance_vat_rate_bp, a.cadv) AS rate,
                     CASE WHEN o.advance_vat_rate_bp IS NULL THEN 'advance_rate_unconfirmed' END AS flag
                FROM adv a
                LEFT JOIN aal g ON g.id = a.id
                LEFT JOIN public.ledger_document_options o ON o.company_id = p_company AND o.target_type = 'payment' AND o.target_id = a.id) q
       WHERE q.un > 0
    )
    SELECT d.line, d.rate, d.base, d.vat, d.flag FROM deb d
    UNION ALL
    SELECT 'flag:withholding_not_recorded'::text, 0, 0::bigint, s.rs, 'withholding_not_recorded'::text
      FROM s5 s
     WHERE s.kind = 'invoice' AND s.is_full AND s.rs > 0 AND s.wh_n = 0
    UNION ALL
    SELECT CASE WHEN f.kind = 'opening' THEN 'old_invoice' WHEN f.rates[gs.i] = 0 THEN 'exempt:' || f.kinds[gs.i] ELSE 'sales' END,
           f.rates[gs.i],
           CASE WHEN f.is_full THEN f.bases[gs.i]
                ELSE least(f.bases[gs.i], greatest(0, round(f.bases[gs.i]::numeric * f.tot_a / f.tp)::bigint)) END,
           f.shares[gs.i], f.flag
      FROM fin2 f CROSS JOIN LATERAL generate_series(1, coalesce(array_length(f.rates, 1), 0)) AS gs (i)
    UNION ALL
    SELECT 'advance'::text, a.rate, a.un - a.vat, a.vat, a.flag FROM adv2 a
    UNION ALL
    -- (d) VAT withheld at source, on its own date: collected (encaissement documents) and already paid (all documents).
    SELECT 'withheld_collected'::text, 0, 0::bigint, sum(w.amount_centimes)::bigint, NULL::text
      FROM public.ledger_vat_withholdings w
      JOIN public.invoices i ON i.company_id = w.company_id AND i.id = w.invoice_id
      JOIN cfg c ON i.invoice_date >= c.f AND i.invoice_date < c.t AND c.vat_regime = 'encaissement'
     WHERE w.company_id = p_company AND w.withheld_on >= v_b AND w.withheld_on <= p_as_of
       AND (w.cancelled_on IS NULL OR w.cancelled_on > p_as_of)
    HAVING sum(w.amount_centimes) > 0
    UNION ALL
    SELECT 'withheld'::text, 0, 0::bigint, sum(w.amount_centimes)::bigint, NULL::text
      FROM public.ledger_vat_withholdings w
     WHERE w.company_id = p_company AND w.withheld_on >= v_b AND w.withheld_on <= p_as_of
       AND (w.cancelled_on IS NULL OR w.cancelled_on > p_as_of)
    HAVING sum(w.amount_centimes) > 0;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Deductible VAT, one row per payment allocation (bills) or per expense, cumulative to p_as_of
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._ledger_vat_ded_rows(p_company uuid, p_as_of date)
  RETURNS TABLE (r_kind text, r_doc uuid, r_pay uuid, r_eff date, r_rate integer, r_assets boolean, r_base bigint, r_vat bigint,
                 r_lost bigint, r_prorata integer, r_excluded text, r_flag text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  SET enable_nestloop = off   -- the planner sees the CTEs as one row and picks a nested loop over thousands of rows (15 s); hash joins read each table once
  SET plan_cache_mode = force_custom_plan   -- never a cached generic plan for these (date and company change every call)
  SET jit = off               -- with nested loops off the cost estimate is huge and JIT compiles for seconds (3 s of a 4 s run)
  AS $$
  #variable_conflict use_column
  DECLARE
    v_b       date;
    v_acc_all uuid[];
    v_acc_ass uuid[];
  BEGIN
    SELECT s.books_start INTO v_b FROM public.ledger_settings s WHERE s.company_id = p_company;
    IF v_b IS NULL OR p_as_of < v_b THEN
      RETURN;
    END IF;
    SELECT coalesce(array_agg(DISTINCT r.account_id), '{}') INTO v_acc_all FROM public.ledger_account_rules r
     WHERE r.company_id = p_company AND r.key IN ('vat_deductible', 'vat_deductible_assets');
    SELECT coalesce(array_agg(DISTINCT r.account_id), '{}') INTO v_acc_ass FROM public.ledger_account_rules r
     WHERE r.company_id = p_company AND r.key = 'vat_deductible_assets';

    RETURN QUERY
    WITH cfg AS MATERIALIZED (SELECT * FROM app._ledger_vat_cfgs(p_company)),
    pay AS MATERIALIZED (SELECT * FROM app._ledger_vat_pays(p_company)),
    -- Bills: by the allocations of cleared payments (same rule as sales); cash above the ceiling loses its VAT share.
    al AS MATERIALIZED (
      SELECT a.id AS aid, a.supplier_invoice_id AS doc, a.amount_centimes AS amt, a.payment_id AS pid, x.eff, p.method::text AS method,
             p.paid_on, p.amount_centimes AS pamt, p.created_at AS pts
        FROM public.payment_allocations a
        JOIN public.payments p ON p.company_id = a.company_id AND p.id = a.payment_id
        JOIN pay x ON x.payment_id = a.payment_id
       WHERE a.company_id = p_company AND a.supplier_invoice_id IS NOT NULL
         AND x.eff IS NOT NULL AND x.eff >= v_b AND x.eff <= p_as_of
         AND (x.ended IS NULL OR x.ended > p_as_of)
         AND (a.released_at IS NULL
              OR (coalesce(a.released_on, app._casablanca_day(a.released_at)) > p_as_of
                  AND coalesce(a.released_on, app._casablanca_day(a.released_at)) > x.eff))
    ),
    bill AS MATERIALIZED (
      SELECT s.id, s.kind::text AS kind, s.supplier_id, s.supplier_ref, s.invoice_date AS idate, s.total_centimes AS total
        FROM public.supplier_invoices s
       WHERE s.company_id = p_company AND s.status::text = 'confirmed' AND s.kind::text IN ('invoice', 'opening')
         AND s.invoice_date <= p_as_of AND s.id IN (SELECT al.doc FROM al)
    ),
    cn AS MATERIALIZED (
      SELECT c.id AS cid, c.corrects_id AS bid, c.total_centimes AS total
        FROM public.supplier_invoices c
        JOIN bill ON bill.id = c.corrects_id AND bill.kind = 'invoice'
       WHERE c.company_id = p_company AND c.kind::text = 'credit_note' AND c.status::text = 'confirmed' AND c.invoice_date <= p_as_of
    ),
    bl AS (
      SELECT m.bid, l.vat_rate_bp AS rate, (l.account_id = ANY (v_acc_ass)) AS assets,
             sum(l.debit_centimes - l.credit_centimes)::bigint AS v,
             sum(CASE WHEN l.debit_centimes > 0 THEN 1 ELSE -1 END * coalesce(l.vat_base_centimes, 0))::bigint AS b
        FROM (SELECT bill.id AS sid, bill.id AS bid FROM bill WHERE bill.kind = 'invoice'
              UNION ALL
              SELECT cn.cid, cn.bid FROM cn) m
        JOIN public.ledger_entries e ON e.company_id = p_company AND e.origin = 'auto' AND e.source_type = 'supplier_invoice'
                                    AND e.source_event = 'confirm' AND e.source_id = m.sid
        JOIN public.ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
       WHERE l.account_id = ANY (v_acc_all) AND l.vat_rate_bp IS NOT NULL
       GROUP BY m.bid, l.vat_rate_bp, (l.account_id = ANY (v_acc_ass))
    ),
    barr AS (
      SELECT y.bid, array_agg(y.rate ORDER BY y.rate, y.assets) AS rates, array_agg(y.assets ORDER BY y.rate, y.assets) AS assets,
             array_agg(y.v ORDER BY y.rate, y.assets) AS vats, array_agg(y.b ORDER BY y.rate, y.assets) AS bases
        FROM bl y GROUP BY y.bid
    ),
    cnt AS (SELECT cn.bid, sum(cn.total)::bigint AS total FROM cn GROUP BY cn.bid),
    bfin0 AS (
      SELECT d.id, d.kind, d.supplier_id, d.idate,
             CASE WHEN d.kind = 'opening' THEN CASE WHEN ov.id IS NOT NULL THEN ARRAY[ov.vat_rate_bp] ELSE ARRAY[0] END ELSE r.rates END AS rates,
             CASE WHEN d.kind = 'opening' THEN ARRAY[false] ELSE r.assets END AS assets,
             CASE WHEN d.kind = 'opening' THEN CASE WHEN ov.id IS NOT NULL THEN ARRAY[least(ov.vat_centimes, d.total)] ELSE ARRAY[0::bigint] END
                  ELSE r.vats END AS vats,
             CASE WHEN d.kind = 'opening' THEN CASE WHEN ov.id IS NOT NULL THEN ARRAY[d.total - least(ov.vat_centimes, d.total)] ELSE ARRAY[d.total] END
                  ELSE r.bases END AS bases,
             CASE WHEN d.kind = 'opening' THEN d.total ELSE d.total - coalesce(t.total, 0) END AS t,
             CASE WHEN d.kind = 'opening' AND ov.id IS NULL THEN 'opening_vat_unconfirmed' END AS flag,
             -- What a supplier document lacks for the Simpl-TVA relevé (NULL = complete): same text as _ledger_vat_missing.
             nullif(array_to_string(ARRAY[
               CASE WHEN sp.id IS NULL OR btrim(coalesce(sp.ice, '')) = '' THEN 'ICE manquant' END,
               CASE WHEN sp.id IS NULL OR btrim(coalesce(sp.tax_id, '')) = '' THEN 'IF manquant' END,
               CASE WHEN d.kind <> 'opening' AND btrim(coalesce(d.supplier_ref, '')) = '' THEN 'N° de facture manquant' END], ', '), '') AS miss
        FROM bill d
        LEFT JOIN barr r ON r.bid = d.id
        LEFT JOIN cnt t ON t.bid = d.id
        LEFT JOIN public.ledger_opening_vat ov ON ov.company_id = p_company AND ov.supplier_invoice_id = d.id AND d.kind = 'opening'
        LEFT JOIN public.suppliers sp ON sp.company_id = p_company AND sp.id = d.supplier_id
    ),
    bfin AS MATERIALIZED (
      SELECT f.*, array_length(f.rates, 1) AS n, (SELECT coalesce(sum(x), 0) FROM unnest(f.vats) x)::bigint AS v
        FROM bfin0 f WHERE f.rates IS NOT NULL AND f.t > 0
    ),
    l1 AS (
      SELECT f.id AS doc, f.kind, f.idate, f.t, f.v, f.n, f.rates, f.assets, f.vats, f.bases, f.flag, f.miss,
             a.aid, a.amt, a.pid, a.eff, a.pts, a.pamt,
             (sum(a.amt) OVER w)::bigint AS cum_a,
             CASE WHEN a.method = 'cash' THEN app._ledger_vat_cash_over(p_company, f.supplier_id, a.paid_on, a.pts, a.pid, a.pamt, p_as_of) ELSE 0::bigint END AS over
        FROM al a JOIN bfin f ON f.id = a.doc
      WINDOW w AS (PARTITION BY f.id ORDER BY a.eff, a.pts, a.aid ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)
    ),
    l2 AS (
      SELECT q.*, CASE WHEN q.cum_a >= q.t THEN q.v ELSE least(q.v, greatest(0, round(q.cum_a::numeric * q.v / q.t)::bigint)) END AS s_cum FROM l1 q
    ),
    l3 AS (
      SELECT q.*, q.s_cum - coalesce(lag(q.s_cum) OVER w, 0) AS share
        FROM l2 q
      WINDOW w AS (PARTITION BY q.doc ORDER BY q.eff, q.pts, q.aid)
    ),
    l4 AS (
      SELECT q.*, CASE WHEN q.over > 0 THEN round(q.share::numeric * q.over / q.pamt)::bigint ELSE 0::bigint END AS lost_i FROM l3 q
    ),
    l5 AS (
      SELECT q.*, (sum(q.lost_i) OVER w)::bigint AS l_cum
        FROM l4 q
      WINDOW w AS (PARTITION BY q.doc ORDER BY q.eff, q.pts, q.aid ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)
    ),
    l6 AS (
      SELECT q.*, app._ledger_vat_split_mono(q.s_cum, q.vats) AS sc, app._ledger_vat_split_mono(q.l_cum, q.vats) AS lc FROM l5 q
    ),
    l7 AS (
      SELECT q.*, coalesce(lag(q.sc) OVER w, array_fill(0::bigint, ARRAY[q.n])) AS sp,
             coalesce(lag(q.lc) OVER w, array_fill(0::bigint, ARRAY[q.n])) AS lp
        FROM l6 q
      WINDOW w AS (PARTITION BY q.doc ORDER BY q.eff, q.pts, q.aid)
    ),
    brow AS (
      SELECT CASE WHEN l.kind = 'opening' THEN 'old_bill' ELSE 'bill' END AS r_kind, l.doc AS r_doc, l.pid AS r_pay, l.eff AS r_eff,
             l.rates[gs.i] AS r_rate, l.assets[gs.i] AS r_assets,
             (CASE WHEN l.cum_a >= l.t THEN l.bases[gs.i] ELSE least(l.bases[gs.i], greatest(0, round(l.bases[gs.i]::numeric * l.cum_a / l.t)::bigint)) END)
               - (CASE WHEN l.cum_a - l.amt >= l.t THEN l.bases[gs.i] ELSE least(l.bases[gs.i], greatest(0, round(l.bases[gs.i]::numeric * (l.cum_a - l.amt) / l.t)::bigint)) END) AS r_base,
             l.sc[gs.i] - l.sp[gs.i] AS r_vat, l.lc[gs.i] - l.lp[gs.i] AS r_lost,
             c.vat_prorata_bp AS r_prorata, l.miss AS r_excluded, l.flag AS r_flag,
             1 AS g, l.idate AS k1, l.doc AS k2, l.eff AS k3, l.pts AS k4, l.aid AS k5, gs.i::bigint AS k6, 0 AS k7
        FROM l7 l
        CROSS JOIN LATERAL generate_series(1, l.n) AS gs (i)
        LEFT JOIN cfg c ON l.eff >= c.f AND l.eff < c.t
    ),
    -- Expenses: paid on the spot, so deducted on their own date; a cancelled one nets to zero from its cancel day.
    ex AS MATERIALIZED (
      SELECT e.id, e.supplier_id, e.expense_date, e.paid_from, e.total_centimes AS total, coalesce(e.decided_at, e.proposed_at) AS ts,
             CASE WHEN e.status::text = 'cancelled' THEN app._casablanca_day(e.cancelled_at) END AS cancel_day
        FROM public.expenses e
       WHERE e.company_id = p_company AND e.status::text IN ('confirmed', 'cancelled')
         AND e.expense_date >= v_b AND e.expense_date <= p_as_of
    ),
    el AS MATERIALIZED (
      SELECT x.id, l.vat_rate_bp AS rate, (l.account_id = ANY (v_acc_ass)) AS assets,
             sum(l.debit_centimes - l.credit_centimes)::bigint AS v,
             sum(CASE WHEN l.debit_centimes > 0 THEN 1 ELSE -1 END * coalesce(l.vat_base_centimes, 0))::bigint AS b
        FROM ex x
        JOIN public.ledger_entries e ON e.company_id = p_company AND e.origin = 'auto' AND e.source_type = 'expense' AND e.source_id = x.id
                                    AND ((e.source_event = 'confirm') OR (e.source_event = 'cancel' AND x.cancel_day <= p_as_of))
        JOIN public.ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
       WHERE l.account_id = ANY (v_acc_all) AND l.vat_rate_bp IS NOT NULL
       GROUP BY x.id, l.vat_rate_bp, (l.account_id = ANY (v_acc_ass))
      HAVING sum(l.debit_centimes - l.credit_centimes) <> 0
    ),
    exo AS MATERIALIZED (
      SELECT x.id, x.expense_date, x.total,
             CASE WHEN x.paid_from = 'cash' AND x.supplier_id IS NOT NULL AND x.total > 0
                  THEN app._ledger_vat_cash_over(p_company, x.supplier_id, x.expense_date, x.ts, x.id, x.total, p_as_of) ELSE 0::bigint END AS over,
             nullif(array_to_string(ARRAY[
               CASE WHEN sp.id IS NULL OR btrim(coalesce(sp.ice, '')) = '' THEN 'ICE manquant' END,
               CASE WHEN sp.id IS NULL OR btrim(coalesce(sp.tax_id, '')) = '' THEN 'IF manquant' END], ', '), '') AS miss
        FROM ex x
        LEFT JOIN public.suppliers sp ON sp.company_id = p_company AND sp.id = x.supplier_id
       WHERE x.id IN (SELECT el.id FROM el)
    ),
    erow AS (
      SELECT 'expense'::text AS r_kind, o.id AS r_doc, NULL::uuid AS r_pay, o.expense_date AS r_eff, g.rate AS r_rate, g.assets AS r_assets,
             g.b AS r_base, g.v AS r_vat,
             CASE WHEN o.over > 0 THEN round(g.v::numeric * o.over / o.total)::bigint ELSE 0::bigint END AS r_lost,
             c.vat_prorata_bp AS r_prorata, o.miss AS r_excluded, NULL::text AS r_flag,
             2 AS g, o.expense_date AS k1, o.id AS k2, NULL::date AS k3, NULL::timestamptz AS k4, NULL::uuid AS k5, g.rate::bigint AS k6,
             CASE WHEN g.assets THEN 1 ELSE 0 END AS k7
        FROM el g
        JOIN exo o ON o.id = g.id
        LEFT JOIN cfg c ON o.expense_date >= c.f AND o.expense_date < c.t
    )
    SELECT z.r_kind, z.r_doc, z.r_pay, z.r_eff, z.r_rate, z.r_assets, z.r_base, z.r_vat, z.r_lost, z.r_prorata, z.r_excluded, z.r_flag
      FROM (SELECT * FROM brow UNION ALL SELECT * FROM erow) z
     ORDER BY z.g, z.k1, z.k2, z.k3, z.k4, z.k5, z.k6, z.k7;
  END
  $$;

-- The rows above as one jsonb array (the form every pass is handed on in).
CREATE FUNCTION app._ledger_vat_ded_json(p_company uuid, p_as_of date) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) FROM app._ledger_vat_ded_rows(p_company, p_as_of) x
  $$;

-- Cumulative figure lines: side (collected / withheld / deductible / lost / excluded), line, rate, base, vat, flag. p_ded = the
-- deductible rows at p_as_of (_ledger_vat_ded_json), computed by the caller so it can reuse them.
CREATE FUNCTION app._ledger_vat_cum(p_company uuid, p_as_of date, p_ded jsonb)
  RETURNS TABLE (side text, line text, vat_rate_bp integer, base_centimes bigint, vat_centimes bigint, flag text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_ded jsonb := coalesce(p_ded, '[]'::jsonb);
  BEGIN
    RETURN QUERY
      SELECT CASE WHEN x.r_line = 'withheld' THEN 'withheld' WHEN x.r_line LIKE 'flag:%' THEN 'flag' ELSE 'collected' END, x.r_line, x.r_rate,
             sum(x.r_base)::bigint, sum(x.r_vat)::bigint, nullif(string_agg(DISTINCT x.r_flag, ','), '')
        FROM app._ledger_vat_sales(p_company, p_as_of) x
       GROUP BY 1, 2, 3;
    -- Deductible: per (rate, class, prorata in force on the day it counts): cash loss first, then the prorata.
    RETURN QUERY
      SELECT 'deductible'::text, CASE WHEN k.assets THEN 'assets' ELSE 'charges' END, k.rate, k.base,
             round((k.vat - k.lost)::numeric * k.p / 10000)::bigint, k.flag
        FROM (SELECT x.r_rate AS rate, x.r_assets AS assets, x.r_prorata AS p, sum(x.r_base)::bigint AS base, sum(x.r_vat)::bigint AS vat,
                     sum(x.r_lost)::bigint AS lost, nullif(string_agg(DISTINCT x.r_flag, ','), '') AS flag
                FROM jsonb_to_recordset(v_ded) AS x (r_rate integer, r_assets boolean, r_prorata integer, r_base bigint, r_vat bigint,
                                                     r_lost bigint, r_flag text, r_excluded text)
               WHERE x.r_excluded IS NULL
               GROUP BY x.r_rate, x.r_assets, x.r_prorata) k;
    RETURN QUERY
      SELECT 'lost'::text, 'cash:' || CASE WHEN k.assets THEN 'assets' ELSE 'charges' END, k.rate, 0::bigint, sum(k.lost)::bigint, NULL::text
        FROM (SELECT x.r_rate AS rate, x.r_assets AS assets, sum(x.r_lost)::bigint AS lost
                FROM jsonb_to_recordset(v_ded) AS x (r_rate integer, r_assets boolean, r_lost bigint, r_excluded text)
               WHERE x.r_excluded IS NULL
               GROUP BY x.r_rate, x.r_assets) k
       GROUP BY k.rate, k.assets;
    RETURN QUERY
      SELECT 'lost'::text, 'prorata:' || CASE WHEN k.assets THEN 'assets' ELSE 'charges' END, k.rate, 0::bigint,
             sum((k.vat - k.lost) - round((k.vat - k.lost)::numeric * k.p / 10000)::bigint)::bigint, NULL::text
        FROM (SELECT x.r_rate AS rate, x.r_assets AS assets, x.r_prorata AS p, sum(x.r_vat)::bigint AS vat, sum(x.r_lost)::bigint AS lost
                FROM jsonb_to_recordset(v_ded) AS x (r_rate integer, r_assets boolean, r_prorata integer, r_vat bigint, r_lost bigint,
                                                     r_excluded text)
               WHERE x.r_excluded IS NULL
               GROUP BY x.r_rate, x.r_assets, x.r_prorata) k
       GROUP BY k.rate, k.assets;
    -- VAT of a bill / expense the relevé refuses (no ICE / IF / number): it leaves 3455x for vat_lost_charge in the settlement, and the
    -- catch-up brings it back the month the data is typed. Old opening bills never put VAT on 3455x: not here.
    RETURN QUERY
      SELECT 'lost'::text, 'excluded:' || CASE WHEN x.r_assets THEN 'assets' ELSE 'charges' END, x.r_rate, 0::bigint, sum(x.r_vat)::bigint, NULL::text
        FROM jsonb_to_recordset(v_ded) AS x (r_kind text, r_rate integer, r_assets boolean, r_vat bigint, r_excluded text)
       WHERE x.r_excluded IS NOT NULL AND x.r_kind IN ('bill', 'expense')
       GROUP BY x.r_rate, x.r_assets;
    RETURN QUERY
      SELECT 'excluded'::text, 'documents'::text, 0, sum(x.r_base)::bigint, sum(x.r_vat)::bigint, 'missing_fields'::text
        FROM jsonb_to_recordset(v_ded) AS x (r_base bigint, r_vat bigint, r_excluded text) WHERE x.r_excluded IS NOT NULL
      HAVING sum(x.r_base) <> 0 OR sum(x.r_vat) <> 0;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. The figures of one period (cumulative at its end minus what earlier declared returns froze)
-- ---------------------------------------------------------------------------------------------

-- Rows of the relevé for one period, as a jsonb array (kind, doc, pay, eff, rate, assets, base, vat, lost, excluded, flag): cumulative
-- per (kind, document, payment, rate, class) minus the frozen deductions of the earlier declared returns, so a late payment appears in
-- the return that counts it. p_cur = the cumulative rows at p_end, p_pre = those at p_start - 1 (only read when undeclared periods lie
-- between): the caller hands them in when it has them, else they are computed here.
CREATE FUNCTION app._ledger_vat_ded_period(p_company uuid, p_start date, p_end date, p_cur jsonb DEFAULT NULL, p_pre jsonb DEFAULT NULL)
  RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_prev  date;
    v_cur   jsonb := coalesce(p_cur, app._ledger_vat_ded_json(p_company, p_end));
    v_prevj jsonb;
    v_zero  uuid := '00000000-0000-0000-0000-000000000000';
    v_out   jsonb;
  BEGIN
    v_prev := (SELECT max(r.period_end) FROM public.vat_returns r WHERE r.company_id = p_company AND r.period_end < p_start);
    -- Frozen deductions of the declared returns, or (undeclared periods in between) the cumulative rows of the day before.
    IF v_prev IS NULL OR v_prev < p_start - 1 THEN
      SELECT coalesce(jsonb_agg(jsonb_build_object('kind', x.r_kind, 'doc', x.r_doc, 'pay', x.r_pay, 'rate', x.r_rate, 'assets', x.r_assets,
                                                   'excluded', x.r_excluded, 'base', x.r_base, 'vat', x.r_vat, 'lost', x.r_lost)), '[]'::jsonb)
        INTO v_prevj
        FROM jsonb_to_recordset(coalesce(p_pre, app._ledger_vat_ded_json(p_company, p_start - 1)))
             AS x (r_kind text, r_doc uuid, r_pay uuid, r_rate integer, r_assets boolean, r_excluded text, r_base bigint, r_vat bigint, r_lost bigint);
    ELSE
      SELECT coalesce(jsonb_agg(d), '[]'::jsonb) INTO v_prevj
        FROM public.vat_returns r CROSS JOIN LATERAL jsonb_array_elements(r.deductions) d
       WHERE r.company_id = p_company AND r.period_end < p_start;
    END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object('kind', q.k, 'doc', q.doc, 'pay', q.pay, 'eff', q.eff, 'rate', q.rate, 'assets', q.assets,
                                                 'base', q.b, 'vat', q.v, 'lost', q.l, 'excluded', q.ex, 'flag', q.flag)), '[]'::jsonb)
      INTO v_out
      FROM (
        WITH cum AS (
          SELECT x.r_kind AS k, x.r_doc AS doc, coalesce(x.r_pay, v_zero) AS pk, x.r_rate AS rate, x.r_assets AS assets,
                 (x.r_excluded IS NOT NULL) AS isex,
                 sum(x.r_base)::bigint AS b, sum(x.r_vat)::bigint AS v, sum(x.r_lost)::bigint AS l, max(x.r_eff) AS eff,
                 max(x.r_excluded) AS ex, nullif(string_agg(DISTINCT x.r_flag, ','), '') AS flag
            FROM jsonb_to_recordset(v_cur) AS x (r_kind text, r_doc uuid, r_pay uuid, r_eff date, r_rate integer, r_assets boolean, r_base bigint,
                                                 r_vat bigint, r_lost bigint, r_excluded text, r_flag text)
           GROUP BY x.r_kind, x.r_doc, coalesce(x.r_pay, v_zero), x.r_rate, x.r_assets, (x.r_excluded IS NOT NULL)
        ), prev AS (
          SELECT y.kind AS k, y.doc, coalesce(y.pay, v_zero) AS pk, y.rate, y.assets, (y.excluded IS NOT NULL) AS isex,
                 sum(y.base)::bigint AS b, sum(y.vat)::bigint AS v, sum(y.lost)::bigint AS l
            FROM jsonb_to_recordset(v_prevj) AS y (kind text, doc uuid, pay uuid, rate integer, assets boolean, excluded text, base bigint, vat bigint, lost bigint)
           GROUP BY y.kind, y.doc, coalesce(y.pay, v_zero), y.rate, y.assets, (y.excluded IS NOT NULL)
        )
        SELECT coalesce(c.k, p.k) AS k, coalesce(c.doc, p.doc) AS doc, nullif(coalesce(c.pk, p.pk), v_zero) AS pay, coalesce(c.eff, p_end) AS eff,
               coalesce(c.rate, p.rate) AS rate, coalesce(c.assets, p.assets) AS assets,
               (coalesce(c.b, 0) - coalesce(p.b, 0))::bigint AS b, (coalesce(c.v, 0) - coalesce(p.v, 0))::bigint AS v,
               (coalesce(c.l, 0) - coalesce(p.l, 0))::bigint AS l, c.ex AS ex,
               nullif(concat_ws(',', c.flag, CASE WHEN coalesce(c.eff, p_end) <= (p_end - interval '12 months')::date THEN 'over_12_months' END), '') AS flag
          FROM cum c
          FULL JOIN prev p ON c.k = p.k AND c.doc = p.doc AND c.pk = p.pk AND c.rate = p.rate AND c.assets = p.assets AND c.isex = p.isex
         WHERE (coalesce(c.b, 0) - coalesce(p.b, 0) <> 0 OR coalesce(c.v, 0) - coalesce(p.v, 0) <> 0 OR coalesce(c.l, 0) - coalesce(p.l, 0) <> 0)
           AND (coalesce(c.isex, p.isex) = false OR coalesce(c.v, 0) - coalesce(p.v, 0) > 0)
      ) q;
    RETURN v_out;
  END
  $$;

-- The figures of one UNDECLARED period, computed once: o_fig = the lines of the period then the 'total' rows (jsonb array of
-- side, line, vat_rate_bp, base_centimes, vat_centimes, flag), o_ded = its relevé rows (_ledger_vat_ded_period). One cumulative pass
-- at the end of the period (and one at the day before when undeclared periods lie between). Internal: no permission check.
CREATE FUNCTION app._ledger_vat_compute(p_company uuid, p_year integer, p_period integer, p_kind text, OUT o_fig jsonb, OUT o_ded jsonb)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    s        public.ledger_settings;
    v_start  date;
    v_end    date;
    v_prev   date;
    v_prevj  jsonb;
    v_dpre   jsonb;
    v_dend   jsonb;
    v_old    jsonb;
    v_rows   jsonb;
    v_coll   bigint;
    v_ded    bigint;
    v_lost   bigint;
    v_wh     bigint;
    v_avail  bigint;
    v_base   bigint;
    v_used   bigint;
    v_credit_acc uuid;
  BEGIN
    SELECT * INTO s FROM public.ledger_settings x WHERE x.company_id = p_company;
    v_start := app._ledger_vat_pstart(p_kind, p_year, p_period);
    v_end := app._ledger_vat_pend(p_kind, p_year, p_period);
    IF v_end < s.books_start THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    v_prev := (SELECT max(r.period_end) FROM public.vat_returns r WHERE r.company_id = p_company AND r.period_end < v_start);
    -- What came before: the frozen lines of the declared returns, or, when undeclared periods lie between (a view of a later
    -- period, which cannot be declared yet), the cumulative figure of the day before the period (what those periods would hold).
    IF v_prev IS NULL OR v_prev < v_start - 1 THEN
      IF v_start - 1 >= s.books_start THEN
        v_dpre := app._ledger_vat_ded_json(p_company, v_start - 1);
        SELECT coalesce(jsonb_agg(jsonb_build_object('side', c.side, 'line', c.line, 'vat_rate_bp', c.vat_rate_bp,
                                                     'base_centimes', c.base_centimes, 'vat_centimes', c.vat_centimes)), '[]'::jsonb)
          INTO v_prevj FROM app._ledger_vat_cum(p_company, v_start - 1, v_dpre) c;
      ELSE
        v_dpre := '[]'::jsonb;
        v_prevj := '[]'::jsonb;
      END IF;
    ELSE
      SELECT coalesce(jsonb_agg(jsonb_build_object('side', x.side, 'line', x.line, 'vat_rate_bp', x.vat_rate_bp,
                                                   'base_centimes', x.base_centimes, 'vat_centimes', x.vat_centimes)), '[]'::jsonb)
        INTO v_prevj
        FROM public.vat_returns r
        CROSS JOIN LATERAL jsonb_to_recordset(r.lines) AS x (side text, line text, vat_rate_bp integer, base_centimes bigint, vat_centimes bigint, flag text)
       WHERE r.company_id = p_company AND r.period_end < v_start;
    END IF;

    v_dend := app._ledger_vat_ded_json(p_company, v_end);
    o_ded := app._ledger_vat_ded_period(p_company, v_start, v_end, v_dend, v_dpre);

    -- Items paid more than 12 months before the end of the period and counted only now: flag on their (rate, class) row.
    SELECT coalesce(jsonb_agg(DISTINCT jsonb_build_object('rate', x.rate, 'line', CASE WHEN x.assets THEN 'assets' ELSE 'charges' END)), '[]'::jsonb)
      INTO v_old FROM jsonb_to_recordset(o_ded) AS x (rate integer, assets boolean, excluded text, flag text)
     WHERE x.excluded IS NULL AND x.flag LIKE '%over_12_months%';

    SELECT coalesce(jsonb_agg(jsonb_build_object('side', z.side, 'line', z.line, 'vat_rate_bp', z.rate, 'base_centimes', z.base,
                                                 'vat_centimes', z.vat, 'flag', z.flag) ORDER BY z.side, z.line, z.rate), '[]'::jsonb)
      INTO v_rows
      FROM (
        SELECT coalesce(c.side, p.side) AS side, coalesce(c.line, p.line) AS line, coalesce(c.vat_rate_bp, p.vat_rate_bp) AS rate,
               (coalesce(c.base_centimes, 0) - coalesce(p.b, 0))::bigint AS base, (coalesce(c.vat_centimes, 0) - coalesce(p.v, 0))::bigint AS vat,
               CASE WHEN coalesce(c.line, p.line) = 'exempt:art91_without_deduction'
                         AND (app._ledger_vat_cfg(p_company, v_end)).vat_prorata_bp = 10000
                    THEN concat_ws(',', c.flag, 'art91_prorata_100')
                    WHEN coalesce(c.side, p.side) = 'deductible'
                         AND EXISTS (SELECT 1 FROM jsonb_to_recordset(v_old) AS o (rate integer, line text)
                                      WHERE o.rate = coalesce(c.vat_rate_bp, p.vat_rate_bp) AND o.line = coalesce(c.line, p.line))
                    THEN concat_ws(',', c.flag, 'over_12_months')
                    ELSE c.flag END AS flag
          FROM (SELECT y.side, y.line, y.vat_rate_bp, sum(y.base_centimes)::bigint AS base_centimes, sum(y.vat_centimes)::bigint AS vat_centimes,
                       nullif(string_agg(DISTINCT y.flag, ','), '') AS flag
                  FROM app._ledger_vat_cum(p_company, v_end, v_dend) y GROUP BY y.side, y.line, y.vat_rate_bp) c
          FULL JOIN (SELECT x.side, x.line, x.vat_rate_bp, sum(x.base_centimes)::bigint AS b, sum(x.vat_centimes)::bigint AS v
                       FROM jsonb_to_recordset(v_prevj) AS x (side text, line text, vat_rate_bp integer, base_centimes bigint, vat_centimes bigint)
                      WHERE x.side <> 'flag'
                      GROUP BY x.side, x.line, x.vat_rate_bp) p
            ON c.side = p.side AND c.line = p.line AND c.vat_rate_bp = p.vat_rate_bp
      ) z
     WHERE z.base <> 0 OR z.vat <> 0;

    SELECT coalesce(sum(x.vat_centimes) FILTER (WHERE x.side = 'collected'), 0), coalesce(sum(x.vat_centimes) FILTER (WHERE x.side = 'deductible'), 0),
           coalesce(sum(x.vat_centimes) FILTER (WHERE x.side = 'lost'), 0), coalesce(sum(x.vat_centimes) FILTER (WHERE x.side = 'withheld'), 0)
      INTO v_coll, v_ded, v_lost, v_wh
      FROM jsonb_to_recordset(v_rows) AS x (side text, vat_centimes bigint);
    v_credit_acc := (app._ledger_rule(p_company, 'vat_credit')).account_id;
    SELECT greatest(coalesce(sum(l.debit_centimes - l.credit_centimes), 0), 0) INTO v_avail
      FROM public.ledger_lines l WHERE l.company_id = p_company AND l.account_id = v_credit_acc AND l.entry_date <= v_end;
    v_base := v_coll - v_ded - v_wh;
    v_used := least(v_avail, greatest(v_base, 0));
    o_fig := v_rows || (SELECT jsonb_agg(jsonb_build_object('side', t.side, 'line', t.line, 'vat_rate_bp', 0, 'base_centimes', 0::bigint,
                                                            'vat_centimes', t.amt, 'flag', NULL::text) ORDER BY t.ord)
                          FROM (VALUES (1, 'total', 'collected', v_coll), (2, 'total', 'deductible', v_ded), (3, 'total', 'lost', v_lost),
                                       (4, 'total', 'withheld', v_wh), (5, 'total', 'credit_used', v_used),
                                       (6, 'total', 'due', greatest(v_base - v_used, 0)), (7, 'total', 'credit', greatest(-v_base, 0)))
                               AS t (ord, side, line, amt));
  END
  $$;

-- Lines of one period plus the 'total' rows (collected, deductible, lost, withheld, credit_used, due, credit). A declared period
-- answers with its frozen lines. Internal: no permission check (the callers do it).
CREATE FUNCTION app._ledger_vat_figures(p_company uuid, p_year integer, p_period integer, p_kind text DEFAULT NULL)
  RETURNS TABLE (side text, line text, vat_rate_bp integer, base_centimes bigint, vat_centimes bigint, flag text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    s        public.ledger_settings;
    v_kind   text;
    v_ret    public.vat_returns;
    v_fig    jsonb;
  BEGIN
    SELECT * INTO s FROM public.ledger_settings x WHERE x.company_id = p_company;
    IF NOT FOUND OR NOT s.live THEN
      RETURN;
    END IF;
    v_kind := coalesce(p_kind, s.vat_period);
    IF v_kind NOT IN ('monthly', 'quarterly') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO v_ret FROM public.vat_returns r
     WHERE r.company_id = p_company AND r.year = p_year AND r.period_no = p_period AND r.period_kind = v_kind;
    IF FOUND THEN
      RETURN QUERY
        SELECT x.side, x.line, x.vat_rate_bp, x.base_centimes, x.vat_centimes, x.flag
          FROM jsonb_to_recordset(v_ret.lines) AS x (side text, line text, vat_rate_bp integer, base_centimes bigint, vat_centimes bigint, flag text);
      RETURN QUERY
        SELECT t.side, t.line, 0, 0::bigint, t.amt, NULL::text
          FROM (VALUES ('total', 'collected', v_ret.collected_centimes), ('total', 'deductible', v_ret.deductible_centimes),
                       ('total', 'lost', v_ret.lost_centimes), ('total', 'withheld', v_ret.withheld_centimes),
                       ('total', 'credit_used', v_ret.credit_used_centimes), ('total', 'due', v_ret.due_centimes),
                       ('total', 'credit', v_ret.credit_centimes)) AS t (side, line, amt);
      RETURN;
    END IF;
    SELECT c.o_fig INTO v_fig FROM app._ledger_vat_compute(p_company, p_year, p_period, v_kind) c;
    RETURN QUERY
      SELECT x.side, x.line, x.vat_rate_bp, x.base_centimes, x.vat_centimes, x.flag
        FROM jsonb_to_recordset(v_fig) AS x (side text, line text, vat_rate_bp integer, base_centimes bigint, vat_centimes bigint, flag text);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Public reads: the return, the relevé des déductions, its CSV
-- ---------------------------------------------------------------------------------------------

-- ledger.view. Lines of the period (side collected / withheld / deductible / lost / excluded; line = sales per rate, exempt:<kind>,
-- advance, old_invoice, withheld_collected, charges, assets, cash:*, prorata:*) and the side 'total' rows.
CREATE FUNCTION app.ledger_vat_return(p_year integer, p_period integer, p_kind text DEFAULT NULL)
  RETURNS TABLE (side text, line text, vat_rate_bp integer, base_centimes bigint, vat_centimes bigint, flag text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('ledger.view');
    RETURN QUERY SELECT f.side, f.line, f.vat_rate_bp, f.base_centimes, f.vat_centimes, f.flag
                   FROM app._ledger_vat_figures(app.current_company_id(), p_year, p_period, p_kind) f;
  END
  $$;

CREATE FUNCTION app._ledger_vat_deduction_items(p_company uuid, p_year integer, p_period integer, p_kind text DEFAULT NULL)
  RETURNS TABLE (order_no integer, status text, missing text, kind text, invoice_no text, invoice_no_internal boolean, description text, ht_centimes bigint,
                 vat_centimes bigint, lost_centimes bigint, ttc_centimes bigint, supplier_if text, supplier_ice text, supplier_name text,
                 vat_rate_bp integer, payment_mode text, payment_date date, invoice_date date, flag text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    s       public.ledger_settings;
    v_kind  text;
    v_start date;
    v_end   date;
    v_ret   public.vat_returns;
    v_items jsonb;
  BEGIN
    SELECT * INTO s FROM public.ledger_settings x WHERE x.company_id = p_company;
    IF NOT FOUND OR NOT s.live THEN
      RETURN;
    END IF;
    v_kind := coalesce(p_kind, s.vat_period);
    IF v_kind NOT IN ('monthly', 'quarterly') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_start := app._ledger_vat_pstart(v_kind, p_year, p_period);
    v_end := app._ledger_vat_pend(v_kind, p_year, p_period);
    IF v_end < s.books_start THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    SELECT * INTO v_ret FROM public.vat_returns r
     WHERE r.company_id = p_company AND r.year = p_year AND r.period_no = p_period AND r.period_kind = v_kind;
    IF FOUND THEN
      v_items := v_ret.deductions;
    ELSE
      v_items := app._ledger_vat_ded_period(p_company, v_start, v_end);
    END IF;
    RETURN QUERY
      SELECT (row_number() OVER (ORDER BY y.eff, y.doc, y.rate))::integer,
             CASE WHEN y.excluded IS NULL THEN 'deducted' ELSE 'excluded' END,
             y.excluded, y.kind,
             CASE WHEN y.kind = 'expense' THEN coalesce(ox.supplier_doc_ref, e.year::text || '/' || e.number::text) ELSE sv.supplier_ref END,
             (y.kind = 'expense' AND ox.supplier_doc_ref IS NULL),
             CASE WHEN y.kind = 'expense' THEN coalesce(ec.name, 'Dépense')
                  ELSE coalesce((SELECT l.description FROM public.supplier_invoice_lines l
                                  WHERE l.company_id = p_company AND l.supplier_invoice_id = sv.id AND l.description IS NOT NULL
                                  ORDER BY l.position LIMIT 1), 'Facture fournisseur') END,
             y.base, y.vat - y.lost, y.lost, y.base + y.vat,
             sp.tax_id, sp.ice, sp.name, y.rate,
             CASE WHEN y.kind = 'expense' THEN CASE WHEN e.paid_from = 'cash' THEN '1' ELSE '4' END
                  ELSE app._ledger_vat_mode_code(pm.method::text) END,
             y.eff,
             CASE WHEN y.kind = 'expense' THEN e.expense_date ELSE sv.invoice_date END,
             y.flag
        FROM jsonb_to_recordset(v_items) AS y (kind text, doc uuid, pay uuid, eff date, rate integer, assets boolean, base bigint, vat bigint,
                                                lost bigint, excluded text, flag text)
        LEFT JOIN public.supplier_invoices sv ON y.kind IN ('bill', 'old_bill') AND sv.company_id = p_company AND sv.id = y.doc
        LEFT JOIN public.expenses e ON y.kind = 'expense' AND e.company_id = p_company AND e.id = y.doc
        LEFT JOIN public.ledger_document_options ox ON ox.company_id = p_company AND ox.target_type = 'expense' AND ox.target_id = e.id
        LEFT JOIN public.expense_categories ec ON ec.company_id = p_company AND ec.id = e.category_id
        LEFT JOIN public.suppliers sp ON sp.company_id = p_company AND sp.id = coalesce(sv.supplier_id, e.supplier_id)
        LEFT JOIN public.payments pm ON pm.company_id = p_company AND pm.id = y.pay
       ORDER BY 1;
  END
  $$;

-- ledger.view. The relevé: one row per bill payment or expense and rate, the fields of D7 (13 + the lost part). Rows of a document that
-- lacks its ICE, IF or invoice number have status 'excluded' and say what is missing: they are NOT in the deducted VAT.
CREATE FUNCTION app.ledger_vat_deductions(p_year integer, p_period integer, p_kind text DEFAULT NULL)
  RETURNS TABLE (order_no integer, status text, missing text, kind text, invoice_no text, invoice_no_internal boolean, description text, ht_centimes bigint,
                 vat_centimes bigint, lost_centimes bigint, ttc_centimes bigint, supplier_if text, supplier_ice text, supplier_name text,
                 vat_rate_bp integer, payment_mode text, payment_date date, invoice_date date, flag text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('ledger.view');
    RETURN QUERY SELECT * FROM app._ledger_vat_deduction_items(app.current_company_id(), p_year, p_period, p_kind);
  END
  $$;

-- Centimes as dirhams with two decimals and a decimal comma (the separator is ';'): 500000 -> 5000,00.
CREATE FUNCTION app._ledger_csv_amount(p_centimes bigint) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE WHEN p_centimes < 0 THEN '-' ELSE '' END || (abs(p_centimes) / 100)::text || ',' || lpad((abs(p_centimes) % 100)::text, 2, '0')
  $$;

-- One CSV cell: quotes doubled, a leading = + - @ tab or CR neutralised with an apostrophe (formula injection), always quoted.
CREATE FUNCTION app._ledger_csv_text(p_text text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT '"' || replace(CASE WHEN coalesce(p_text, '') ~ E'^[=+@\\t\\r-]' THEN '''' || p_text ELSE coalesce(p_text, '') END, '"', '""') || '"'
  $$;

-- ledger.view. The relevé as CSV text (header + one line per deducted row, ';' separated, texts quoted). The XML file of the DGI is
-- not built (no official specification found).
CREATE FUNCTION app.ledger_vat_deductions_csv(p_year integer, p_period integer, p_kind text DEFAULT NULL) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_out text;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    SELECT 'ordre;facture;numero_interne;description;ht;tva;ttc;if;ice;fournisseur;taux;mode_paiement;date_paiement;date_facture' || chr(10)
           || coalesce(string_agg(
                x.order_no::text || ';' || app._ledger_csv_text(x.invoice_no) || ';' || CASE WHEN x.invoice_no_internal THEN 'oui' ELSE 'non' END || ';'
                || app._ledger_csv_text(x.description) || ';'
                || app._ledger_csv_amount(x.ht_centimes) || ';' || app._ledger_csv_amount(x.vat_centimes) || ';' || app._ledger_csv_amount(x.ttc_centimes) || ';'
                || app._ledger_csv_text(x.supplier_if) || ';' || app._ledger_csv_text(x.supplier_ice) || ';' || app._ledger_csv_text(x.supplier_name) || ';'
                || x.vat_rate_bp::text || ';' || coalesce(x.payment_mode, '') || ';' || coalesce(x.payment_date::text, '') || ';' || coalesce(x.invoice_date::text, ''),
                chr(10) ORDER BY x.order_no), '')
      INTO v_out
      FROM app._ledger_vat_deduction_items(app.current_company_id(), p_year, p_period, p_kind) x
     WHERE x.status = 'deducted';
    RETURN v_out;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Opening VAT of an old open item
-- ---------------------------------------------------------------------------------------------

-- ledger.setup. The VAT hidden in an opening open item (an invoice issued before Mosaid). 0 <= vat <= total. p_kind: 'invoice'
-- (customer opening) or 'supplier_invoice' (supplier opening). Refused (document_linked) once a declared return counted a payment of it.
CREATE FUNCTION app.set_opening_vat_once(p_event uuid, p_kind text, p_document_id uuid, p_vat_centimes bigint, p_rate_bp integer) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    h         text;
    v         uuid;
    v_total   bigint;
    v_decl    date;
    v_id      uuid;
  BEGIN
    PERFORM app.require_permission('ledger.setup');
    v_company := app.current_company_id();
    IF p_kind IS NULL OR p_kind NOT IN ('invoice', 'supplier_invoice') OR p_document_id IS NULL OR p_rate_bp IS NULL
       OR p_rate_bp NOT BETWEEN 0 AND 10000 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_vat_centimes IS NULL OR p_vat_centimes < 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    h := md5(jsonb_build_array(p_kind, p_document_id, p_vat_centimes, p_rate_bp)::text);
    v := app._event_begin(p_event, 'ledger_opening_vat', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF p_kind = 'invoice' THEN
      SELECT i.ttc_centimes INTO v_total FROM public.invoices i
       WHERE i.company_id = v_company AND i.id = p_document_id AND i.kind::text = 'opening' AND i.status::text = 'posted' FOR UPDATE;
    ELSE
      SELECT s.total_centimes INTO v_total FROM public.supplier_invoices s
       WHERE s.company_id = v_company AND s.id = p_document_id AND s.kind::text = 'opening' AND s.status::text = 'confirmed' FOR UPDATE;
    END IF;
    IF v_total IS NULL THEN
      IF EXISTS (SELECT 1 FROM public.invoices i WHERE i.company_id = v_company AND i.id = p_document_id AND p_kind = 'invoice')
         OR EXISTS (SELECT 1 FROM public.supplier_invoices s WHERE s.company_id = v_company AND s.id = p_document_id AND p_kind = 'supplier_invoice') THEN
        RAISE EXCEPTION 'invalid_event';   -- not an opening document
      END IF;
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_vat_centimes > v_total THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    v_decl := app._ledger_vat_declared_through(v_company);
    IF v_decl IS NOT NULL AND EXISTS (
         SELECT 1 FROM public.payment_allocations al
          WHERE al.company_id = v_company AND (al.invoice_id = p_document_id OR al.supplier_invoice_id = p_document_id)
            AND app._ledger_vat_pay_eff(al.company_id, al.payment_id) <= v_decl) THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    IF p_kind = 'invoice' THEN
      INSERT INTO public.ledger_opening_vat (company_id, invoice_id, vat_centimes, vat_rate_bp, created_by)
      VALUES (v_company, p_document_id, p_vat_centimes, p_rate_bp, app.current_user_id())
      ON CONFLICT (company_id, invoice_id) DO UPDATE SET vat_centimes = EXCLUDED.vat_centimes, vat_rate_bp = EXCLUDED.vat_rate_bp
      RETURNING id INTO v_id;
    ELSE
      INSERT INTO public.ledger_opening_vat (company_id, supplier_invoice_id, vat_centimes, vat_rate_bp, created_by)
      VALUES (v_company, p_document_id, p_vat_centimes, p_rate_bp, app.current_user_id())
      ON CONFLICT (company_id, supplier_invoice_id) DO UPDATE SET vat_centimes = EXCLUDED.vat_centimes, vat_rate_bp = EXCLUDED.vat_rate_bp
      RETURNING id INTO v_id;
    END IF;
    RETURN app._event_end(p_event, 'ledger_opening_vat', h, v_id);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8. Declaration and settlement entry
-- ---------------------------------------------------------------------------------------------

-- The blocking rows that differ as of a day, among the checks a VAT settlement entry (journal OD, origin vat, accounts 4455 / 3455x /
-- 3456 / 4456 / 34581 / 34582 / vat_lost_charge) can move: the two core rows, vat_returns_entry, the period rows. Same text as
-- app._ledger_mismatch_detail (at most 8: code, expected, actual), NULL when none. The declaration reads the FULL set once before it
-- writes and only this set after (the other areas read other accounts and documents, which the settlement does not touch).
CREATE FUNCTION app._ledger_mismatch_detail_vat(p_as_of date) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_dr      bigint;
    v_cr      bigint;
    v_bad     bigint;
    v_out     text;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    SELECT coalesce(sum(l.debit_centimes), 0), coalesce(sum(l.credit_centimes), 0) INTO v_dr, v_cr
      FROM public.ledger_lines l
     WHERE l.company_id = v_company AND (p_as_of IS NULL OR l.entry_date <= p_as_of);
    SELECT count(*) INTO v_bad
      FROM public.ledger_unbalanced u
      JOIN public.ledger_entries e ON e.company_id = u.company_id AND e.id = u.entry_id
     WHERE u.company_id = v_company AND (p_as_of IS NULL OR e.entry_date <= p_as_of);
    SELECT string_agg(x.code || ' (attendu ' || x.expected_centimes || ', comptabilité ' || x.actual_centimes || ')', '; ' ORDER BY x.code)
      INTO v_out
      FROM (SELECT c.code, c.expected_centimes, c.actual_centimes
              FROM (SELECT 'balanced'::text AS code, v_dr AS expected_centimes, v_cr AS actual_centimes, v_cr - v_dr AS diff_centimes
                    UNION ALL SELECT 'unbalanced_entries', 0::bigint, v_bad, v_bad
                    UNION ALL SELECT a.code, a.expected_centimes, a.actual_centimes, a.diff_centimes FROM app._ledger_checks_vat(p_as_of) a WHERE a.blocking
                    UNION ALL SELECT a.code, a.expected_centimes, a.actual_centimes, a.diff_centimes FROM app._ledger_checks_periods(p_as_of) a WHERE a.blocking) c
             WHERE c.diff_centimes <> 0 ORDER BY c.code LIMIT 8) x;
    RETURN v_out;
  END
  $$;

-- periods.close. Freezes the figures of one period in vat_returns and posts the settlement entry on its last day (journal OD,
-- origin vat; the day's month must be open: period_locked). Periods go in order from the one that contains books_start
-- (invalid_transition). The entry (D7): Dr 4455 for collected VAT on invoices (Cr when a late event takes some back), Dr / Cr
-- vat_on_advances for VAT on advances, Cr 3455x for the VAT deducted AND the VAT lost, Dr vat_lost_charge for the VAT lost,
-- Cr vat_withheld for VAT already withheld by customers, Cr 3456 for the credit of earlier returns this one uses up, then the
-- balance: Cr 4456 (due) or Dr 3456 (a new credit).
CREATE FUNCTION app.declare_vat_return_once(p_event uuid, p_year integer, p_period integer) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  SET plan_cache_mode = force_custom_plan   -- the checks it runs must be planned for this company and date, never from a cached generic plan
  AS $$
  DECLARE
    v_company uuid;
    h         text;
    v         uuid;
    s         public.ledger_settings;
    v_kind    text;
    v_start   date;
    v_end     date;
    v_decl    date;
    v_req     date;
    v_id      uuid := gen_random_uuid();
    v_entry   uuid;
    v_lines   jsonb := '[]'::jsonb;
    v_fig     jsonb;
    v_ded     jsonb;
    r         record;
    v_coll    bigint;
    v_dedt    bigint;
    v_code    text;
    v_lost    bigint;
    v_wh      bigint;
    v_used    bigint;
    v_due     bigint;
    v_credit  bigint;
    v_acc     uuid;
    v_lostacc uuid;
  BEGIN
    PERFORM app.require_permission('periods.close');
    v_company := app.current_company_id();
    IF p_year IS NULL OR p_period IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    h := md5(jsonb_build_array(p_year, p_period)::text);
    v := app._event_begin(p_event, 'ledger_vat_declare', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('ledger_vat_declare:' || v_company::text, 41));
    SELECT * INTO s FROM public.ledger_settings x WHERE x.company_id = v_company FOR SHARE;
    IF NOT FOUND OR NOT s.live THEN
      RAISE EXCEPTION 'ledger_not_live';
    END IF;
    v_kind := s.vat_period;
    v_start := app._ledger_vat_pstart(v_kind, p_year, p_period);
    v_end := app._ledger_vat_pend(v_kind, p_year, p_period);
    IF v_end < s.books_start THEN
      RAISE EXCEPTION 'invalid_transition';   -- before the first declarable period
    END IF;
    IF v_end > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    -- The settlement belongs to the last day of the period: that month must be open (even when there is nothing to post).
    IF EXISTS (SELECT 1 FROM public.fiscal_periods fp
                WHERE fp.company_id = v_company AND fp.start_date <= v_end AND fp.end_date >= v_end AND fp.status = 'locked') THEN
      RAISE EXCEPTION 'period_locked';
    END IF;
    v_decl := app._ledger_vat_declared_through(v_company);
    v_req := CASE WHEN v_decl IS NOT NULL THEN v_decl + 1
                  WHEN v_kind = 'quarterly' THEN date_trunc('quarter', s.books_start::timestamp)::date
                  ELSE date_trunc('month', s.books_start::timestamp)::date END;
    IF v_start <> v_req THEN
      RAISE EXCEPTION 'invalid_transition';   -- in order, once
    END IF;
    -- An irreversible tax step: refused while a blocking ledger check differs on the last day of the period (the month lock reads the
    -- same state). The view stays readable. Verdict final batch F1.
    v_code := app._ledger_mismatch_detail(v_end);
    IF v_code IS NOT NULL THEN
      RAISE EXCEPTION 'ledger_mismatch' USING DETAIL = v_code;
    END IF;

    -- The figures and the relevé rows of the period, computed once (one cumulative pass).
    SELECT c.o_fig, c.o_ded INTO v_fig, v_ded FROM app._ledger_vat_compute(v_company, p_year, p_period, v_kind) c;
    SELECT coalesce(sum(x.vat_centimes) FILTER (WHERE x.line = 'collected'), 0), coalesce(sum(x.vat_centimes) FILTER (WHERE x.line = 'deductible'), 0),
           coalesce(sum(x.vat_centimes) FILTER (WHERE x.line = 'lost'), 0), coalesce(sum(x.vat_centimes) FILTER (WHERE x.line = 'withheld'), 0),
           coalesce(sum(x.vat_centimes) FILTER (WHERE x.line = 'credit_used'), 0), coalesce(sum(x.vat_centimes) FILTER (WHERE x.line = 'due'), 0),
           coalesce(sum(x.vat_centimes) FILTER (WHERE x.line = 'credit'), 0)
      INTO v_coll, v_dedt, v_lost, v_wh, v_used, v_due, v_credit
      FROM jsonb_to_recordset(coalesce(v_fig, '[]'::jsonb)) AS x (side text, line text, vat_centimes bigint)
     WHERE x.side = 'total';

    -- Lines and relevé are read in two statements: refuse when a concurrent change made them disagree (security read L1 / verdict S2).
    -- Relevé net VAT (before the prorata) = deducted + VAT lost to the prorata.
    IF coalesce((SELECT sum(x.vat - x.lost) FROM jsonb_to_recordset(v_ded) AS x (vat bigint, lost bigint, excluded text) WHERE x.excluded IS NULL), 0)
       IS DISTINCT FROM
       coalesce((SELECT sum(x.vat_centimes) FROM jsonb_to_recordset(coalesce(v_fig, '[]'::jsonb)) AS x (side text, line text, vat_centimes bigint)
                  WHERE x.side = 'deductible' OR (x.side = 'lost' AND x.line LIKE 'prorata:%')), 0) THEN
      RAISE EXCEPTION 'ledger_mismatch' USING DETAIL = 'vat_releve';
    END IF;
    -- Settlement entry.
    v_lostacc := (app._ledger_rule(v_company, 'vat_lost_charge')).account_id;
    FOR r IN SELECT x.side, x.line, x.vat_rate_bp AS rate, x.vat_centimes AS vat
               FROM jsonb_to_recordset(coalesce(v_fig, '[]'::jsonb)) AS x (side text, line text, vat_rate_bp integer, vat_centimes bigint)
              WHERE x.side IN ('collected', 'withheld', 'deductible', 'lost') AND x.vat_centimes <> 0 LOOP
      IF r.side = 'collected' THEN
        v_acc := (CASE WHEN r.line = 'advance' THEN app._ledger_rule(v_company, 'vat_on_advances')
                       ELSE app._ledger_rule(v_company, 'vat_collected', NULL, NULL, r.rate) END).account_id;
        v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_acc, 'debit', greatest(r.vat, 0), 'credit', greatest(-r.vat, 0),
                                                                    'label', 'TVA facturée déclarée'));
      ELSIF r.side = 'withheld' THEN
        v_lines := v_lines || jsonb_build_array(jsonb_build_object(
          'account_id', (app._ledger_rule(v_company, 'vat_withheld')).account_id, 'credit', greatest(r.vat, 0), 'debit', greatest(-r.vat, 0),
          'label', 'TVA retenue à la source'));
      ELSE
        v_acc := (app._ledger_rule(v_company,
                    CASE WHEN r.line LIKE '%assets' THEN 'vat_deductible_assets' ELSE 'vat_deductible' END, NULL, NULL, r.rate)).account_id;
        v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_acc, 'credit', greatest(r.vat, 0), 'debit', greatest(-r.vat, 0),
                                                                    'label', 'TVA déductible déclarée'));
        IF r.side = 'lost' THEN
          v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_lostacc, 'debit', greatest(r.vat, 0), 'credit', greatest(-r.vat, 0),
                                                                      'label', 'TVA non déductible (plafond espèces / prorata)'));
        END IF;
      END IF;
    END LOOP;
    IF v_used > 0 THEN
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', (app._ledger_rule(v_company, 'vat_credit')).account_id,
                                                                  'credit', v_used, 'label', 'Crédit de TVA utilisé'));
    END IF;
    IF v_credit > 0 THEN
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', (app._ledger_rule(v_company, 'vat_credit')).account_id,
                                                                  'debit', v_credit, 'label', 'Crédit de TVA à reporter'));
    END IF;
    IF v_due > 0 THEN
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', (app._ledger_rule(v_company, 'vat_due')).account_id,
                                                                  'credit', v_due, 'label', 'TVA due'));
    END IF;
    v_entry := app._ledger_post(v_company, 'OD', v_end, v_end, 'vat', 'vat_return', v_id, 'declare',
                                'Déclaration de TVA ' || p_year::text || ' période ' || p_period::text, v_lines, 'refuse');

    INSERT INTO public.vat_returns (id, company_id, year, period_no, period_kind, period_start, period_end, regime, lines, deductions,
                                    collected_centimes, deductible_centimes, withheld_centimes, lost_centimes, credit_used_centimes,
                                    due_centimes, credit_centimes, entry_id, declared_by)
    VALUES (v_id, v_company, p_year, p_period, v_kind, v_start, v_end, (app._ledger_vat_cfg(v_company, v_end)).vat_regime,
            coalesce((SELECT jsonb_agg(e) FROM jsonb_array_elements(coalesce(v_fig, '[]'::jsonb)) e WHERE e ->> 'side' <> 'total'), '[]'::jsonb),
            v_ded, v_coll, v_dedt, v_wh, v_lost, v_used, v_due, v_credit, v_entry, app.current_user_id());
    -- If the settlement itself turned a check red, nothing is recorded. Only the checks the settlement can move are read again (the
    -- two core rows, this area, the period rows): the full set ran green just before, under the same advisory lock (speed fix B).
    v_code := app._ledger_mismatch_detail_vat(v_end);
    IF v_code IS NOT NULL THEN
      RAISE EXCEPTION 'ledger_mismatch' USING DETAIL = v_code;
    END IF;
    RETURN app._event_end(p_event, 'ledger_vat_declare', h, v_id);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 9. Restated functions (bodies copied from their last version; each change is marked)
-- ---------------------------------------------------------------------------------------------

-- 0232 save_ledger_settings: the permanent VAT freeze of security read H2 is replaced by the history above.
CREATE OR REPLACE FUNCTION app.save_ledger_settings(p_fields jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    s         public.ledger_settings;
    k         text;
    v         jsonb;
    n         bigint;
    v_from    date;
    o         public.ledger_settings;
    v_decl    date;
  BEGIN
    -- STEP-UP WRITE (Task 14: ledger.settings_save must be stepUp: true). Every change is audited with old and new row.
    PERFORM app.require_permission('ledger.setup');
    IF p_fields IS NULL OR jsonb_typeof(p_fields) <> 'object' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- Last lock taken by this function: the company's switch row. No other business lock follows.
    SELECT * INTO s FROM public.ledger_settings x WHERE x.company_id = v_company FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    o := s;
    FOR k, v IN SELECT * FROM jsonb_each(p_fields) LOOP
      CASE k
        WHEN 'fiscal_start_month' THEN
          IF jsonb_typeof(v) <> 'number' OR (v #>> '{}') !~ '^[0-9]{1,2}$' OR (v #>> '{}')::int NOT BETWEEN 1 AND 12 THEN RAISE EXCEPTION 'invalid_event'; END IF;
          IF (v #>> '{}')::int <> s.fiscal_start_month AND EXISTS (SELECT 1 FROM public.ledger_entries e WHERE e.company_id = v_company) THEN
            RAISE EXCEPTION 'invalid_transition';
          END IF;
          s.fiscal_start_month := (v #>> '{}')::int;
        WHEN 'stock_posting' THEN
          IF jsonb_typeof(v) <> 'string' OR (v #>> '{}') NOT IN ('monthly', 'per_move') THEN RAISE EXCEPTION 'invalid_event'; END IF;
          -- Verdict A4: keyed on "entries exist" (or live), not on live alone: a paused ledger cannot switch with entries booked.
          IF (v #>> '{}') <> s.stock_posting AND (s.live OR EXISTS (SELECT 1 FROM public.ledger_entries e WHERE e.company_id = v_company)) THEN
            SELECT coalesce(min(p.start_date), s.books_start) INTO v_from
              FROM public.fiscal_periods p WHERE p.company_id = v_company AND p.status = 'open';
            IF v_from IS NULL OR EXISTS (SELECT 1 FROM public.stock_movements m
                                          WHERE m.company_id = v_company AND app._casablanca_day(m.occurred_at) >= v_from) THEN
              RAISE EXCEPTION 'invalid_transition';
            END IF;
          END IF;
          s.stock_posting := v #>> '{}';
        WHEN 'vat_regime' THEN
          IF jsonb_typeof(v) <> 'string' OR (v #>> '{}') NOT IN ('encaissement', 'debit') THEN RAISE EXCEPTION 'invalid_event'; END IF;
          s.vat_regime := v #>> '{}';
        WHEN 'vat_period' THEN
          IF jsonb_typeof(v) <> 'string' OR (v #>> '{}') NOT IN ('monthly', 'quarterly') THEN RAISE EXCEPTION 'invalid_event'; END IF;
          s.vat_period := v #>> '{}';
        WHEN 'instrument_vat_date' THEN
          IF jsonb_typeof(v) <> 'string' OR (v #>> '{}') NOT IN ('cleared', 'recorded') THEN RAISE EXCEPTION 'invalid_event'; END IF;
          s.instrument_vat_date := v #>> '{}';
        WHEN 'vat_prorata_bp' THEN
          IF jsonb_typeof(v) <> 'number' OR (v #>> '{}') !~ '^[0-9]{1,5}$' OR (v #>> '{}')::int > 10000 THEN RAISE EXCEPTION 'invalid_event'; END IF;
          s.vat_prorata_bp := (v #>> '{}')::int;
        WHEN 'advance_vat_rate_bp' THEN
          IF jsonb_typeof(v) <> 'number' OR (v #>> '{}') !~ '^[0-9]{1,5}$' OR (v #>> '{}')::int > 10000 THEN RAISE EXCEPTION 'invalid_event'; END IF;
          s.advance_vat_rate_bp := (v #>> '{}')::int;
        WHEN 'default_exemption_kind' THEN
          IF jsonb_typeof(v) <> 'string' OR (v #>> '{}') NOT IN ('art92_with_deduction', 'art94_suspension', 'art91_without_deduction', 'out_of_scope') THEN RAISE EXCEPTION 'invalid_event'; END IF;
          s.default_exemption_kind := v #>> '{}';
        WHEN 'cash_deduction_mode' THEN
          IF jsonb_typeof(v) <> 'string' OR (v #>> '{}') NOT IN ('excess', 'all', 'off') THEN RAISE EXCEPTION 'invalid_event'; END IF;
          s.cash_deduction_mode := v #>> '{}';
        WHEN 'cash_deduction_day_limit_centimes' THEN
          IF jsonb_typeof(v) <> 'number' OR (v #>> '{}') !~ '^[0-9]{1,15}$' THEN RAISE EXCEPTION 'invalid_event'; END IF;
          n := (v #>> '{}')::bigint;
          s.cash_deduction_day_limit_centimes := n;
        WHEN 'cash_deduction_month_limit_centimes' THEN
          IF jsonb_typeof(v) <> 'number' OR (v #>> '{}') !~ '^[0-9]{1,15}$' THEN RAISE EXCEPTION 'invalid_event'; END IF;
          n := (v #>> '{}')::bigint;
          s.cash_deduction_month_limit_centimes := n;
        WHEN 'penalty_vat_due' THEN
          IF jsonb_typeof(v) <> 'boolean' THEN RAISE EXCEPTION 'invalid_event'; END IF;
          s.penalty_vat_due := (v #>> '{}')::boolean;
        WHEN 'expense_vat_needs_supplier' THEN
          IF jsonb_typeof(v) <> 'boolean' THEN RAISE EXCEPTION 'invalid_event'; END IF;
          s.expense_vat_needs_supplier := (v #>> '{}')::boolean;
        WHEN 'default_item_nature' THEN
          IF jsonb_typeof(v) <> 'string' OR (v #>> '{}') NOT IN ('goods', 'raw_material', 'consumable', 'packaging', 'finished') THEN RAISE EXCEPTION 'invalid_event'; END IF;
          s.default_item_nature := v #>> '{}';
        ELSE
          RAISE EXCEPTION 'invalid_event';
      END CASE;
    END LOOP;
    -- A change of a VAT setting after a declared return applies from the first period not yet declared (verdict Block A N1):
    -- the old values stay in force for the declared periods (ledger_vat_settings_history, read by app._ledger_vat_cfg).
    v_decl := app._ledger_vat_declared_through(v_company);
    IF v_decl IS NOT NULL AND (s.vat_regime, s.vat_period, s.instrument_vat_date, s.vat_prorata_bp, s.advance_vat_rate_bp,
                               s.default_exemption_kind, s.cash_deduction_mode, s.cash_deduction_day_limit_centimes,
                               s.cash_deduction_month_limit_centimes, s.penalty_vat_due)
       IS DISTINCT FROM (o.vat_regime, o.vat_period, o.instrument_vat_date, o.vat_prorata_bp, o.advance_vat_rate_bp,
                         o.default_exemption_kind, o.cash_deduction_mode, o.cash_deduction_day_limit_centimes,
                         o.cash_deduction_month_limit_centimes, o.penalty_vat_due) THEN
      -- Quarterly returns can only start at the beginning of a quarter (the last declared period must end one).
      IF s.vat_period = 'quarterly' AND o.vat_period <> 'quarterly' AND extract(month FROM v_decl)::int NOT IN (3, 6, 9, 12) THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public.ledger_vat_settings_history h WHERE h.company_id = v_company) THEN
        INSERT INTO public.ledger_vat_settings_history (company_id, effective_from, vat_regime, vat_period, instrument_vat_date, vat_prorata_bp,
                 advance_vat_rate_bp, default_exemption_kind, cash_deduction_mode, cash_deduction_day_limit_centimes,
                 cash_deduction_month_limit_centimes, penalty_vat_due, created_by)
        VALUES (v_company, date '0001-01-01', o.vat_regime, o.vat_period, o.instrument_vat_date, o.vat_prorata_bp, o.advance_vat_rate_bp,
                o.default_exemption_kind, o.cash_deduction_mode, o.cash_deduction_day_limit_centimes,
                o.cash_deduction_month_limit_centimes, o.penalty_vat_due, app.current_user_id());
      END IF;
      INSERT INTO public.ledger_vat_settings_history (company_id, effective_from, vat_regime, vat_period, instrument_vat_date, vat_prorata_bp,
               advance_vat_rate_bp, default_exemption_kind, cash_deduction_mode, cash_deduction_day_limit_centimes,
               cash_deduction_month_limit_centimes, penalty_vat_due, created_by)
      VALUES (v_company, v_decl + 1, s.vat_regime, s.vat_period, s.instrument_vat_date, s.vat_prorata_bp, s.advance_vat_rate_bp,
              s.default_exemption_kind, s.cash_deduction_mode, s.cash_deduction_day_limit_centimes,
              s.cash_deduction_month_limit_centimes, s.penalty_vat_due, app.current_user_id())
      ON CONFLICT (company_id, effective_from) DO UPDATE SET
        vat_regime = EXCLUDED.vat_regime, vat_period = EXCLUDED.vat_period, instrument_vat_date = EXCLUDED.instrument_vat_date,
        vat_prorata_bp = EXCLUDED.vat_prorata_bp, advance_vat_rate_bp = EXCLUDED.advance_vat_rate_bp,
        default_exemption_kind = EXCLUDED.default_exemption_kind, cash_deduction_mode = EXCLUDED.cash_deduction_mode,
        cash_deduction_day_limit_centimes = EXCLUDED.cash_deduction_day_limit_centimes,
        cash_deduction_month_limit_centimes = EXCLUDED.cash_deduction_month_limit_centimes, penalty_vat_due = EXCLUDED.penalty_vat_due;
    END IF;
    UPDATE public.ledger_settings x SET
      fiscal_start_month = s.fiscal_start_month, stock_posting = s.stock_posting, vat_regime = s.vat_regime,
      vat_period = s.vat_period, instrument_vat_date = s.instrument_vat_date, vat_prorata_bp = s.vat_prorata_bp,
      advance_vat_rate_bp = s.advance_vat_rate_bp, default_exemption_kind = s.default_exemption_kind,
      cash_deduction_mode = s.cash_deduction_mode, cash_deduction_day_limit_centimes = s.cash_deduction_day_limit_centimes,
      cash_deduction_month_limit_centimes = s.cash_deduction_month_limit_centimes, penalty_vat_due = s.penalty_vat_due,
      expense_vat_needs_supplier = s.expense_vat_needs_supplier, default_item_nature = s.default_item_nature,
      updated_at = now()
     WHERE x.company_id = v_company;
  END
  $$;

-- 0235 cancel_vat_withholding_once: document_linked once a declared return contains the withholding (Task 6 TODO).
CREATE OR REPLACE FUNCTION app.cancel_vat_withholding_once(p_event uuid, p_id uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    h         text;
    v         uuid;
    w         public.ledger_vat_withholdings;
  BEGIN
    PERFORM app.require_permission('payments.record');
    v_company := app.current_company_id();
    h := md5(jsonb_build_array(p_id, p_reason)::text);
    v := app._event_begin(p_event, 'vat_withholding_cancel', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT * INTO w FROM public.ledger_vat_withholdings x WHERE x.company_id = v_company AND x.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- Same refusal as record: no cancelled withholding without its mirror entry (FOR SHARE: a pause waits for us).
    IF NOT coalesce((SELECT s.live FROM public.ledger_settings s WHERE s.company_id = v_company FOR SHARE), false) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF w.cancelled_at IS NOT NULL THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF p_reason IS NULL OR btrim(p_reason) = '' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- A declared return that ends on or after the withholding's day contains it (the sheet counts it on withheld_on): refused.
    IF EXISTS (SELECT 1 FROM public.vat_returns r WHERE r.company_id = v_company AND r.period_end >= w.withheld_on) THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    UPDATE public.ledger_vat_withholdings x
       SET cancelled_at = now(), cancelled_on = app.today(), cancelled_by = app.current_user_id(), cancel_reason = btrim(p_reason)
     WHERE x.id = w.id;
    RETURN app._event_end(p_event, 'vat_withholding_cancel', h, w.id);
  END
  $$;

-- 0234 set_ledger_document_option_once: document_linked once a declared return counted the payment; the exemption kind of a line also
-- keeps (invoice, position).
CREATE OR REPLACE FUNCTION app.set_ledger_document_option_once(p_event uuid, p_target_type text, p_target_id uuid, p_option text, p_value text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    h         text;
    v         uuid;
    v_right   text;
    inv       public.invoices;
    sinv      public.supplier_invoices;
    ln        public.invoice_lines;
    pay       public.payments;
    ex        public.expenses;
    v_rate    integer;
    v_id      uuid;
    v_decl    date;
    v_reg     text;
  BEGIN
    IF p_target_type IS NULL OR p_option IS NULL OR p_value IS NULL
       OR NOT ((p_target_type = 'invoice' AND p_option = 'credit_note_reason')
            OR (p_target_type = 'supplier_invoice' AND p_option = 'credit_note_reason')
            OR (p_target_type = 'invoice_line' AND p_option = 'exemption_kind')
            OR (p_target_type = 'expense' AND p_option = 'supplier_doc_ref')
            OR (p_target_type = 'payment' AND p_option = 'advance_vat_rate_bp')) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_right := CASE p_target_type WHEN 'payment' THEN 'payments.record' WHEN 'supplier_invoice' THEN 'purchases.post' WHEN 'expense' THEN 'expenses.confirm' ELSE 'sales.manage' END;
    IF NOT (app.has_permission('ledger.setup') OR app.has_permission(v_right)) THEN
      PERFORM app.require_permission('ledger.setup');
    END IF;
    v_company := app.current_company_id();
    h := md5(jsonb_build_array(p_target_type, p_target_id, p_option, p_value)::text);
    v := app._event_begin(p_event, 'ledger_document_option', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;

    IF p_target_type = 'invoice' THEN
      SELECT * INTO inv FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_target_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF inv.kind <> 'credit_note' OR p_value NOT IN ('return', 'discount') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF inv.status <> 'draft' THEN
        RAISE EXCEPTION 'already_decided';
      END IF;
      INSERT INTO public.ledger_document_options (company_id, target_type, target_id, credit_note_reason)
      VALUES (v_company, 'invoice', p_target_id, p_value)
      ON CONFLICT (company_id, target_type, target_id) DO UPDATE SET credit_note_reason = EXCLUDED.credit_note_reason
      RETURNING id INTO v_id;
    ELSIF p_target_type = 'supplier_invoice' THEN
      SELECT * INTO sinv FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.id = p_target_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF sinv.kind <> 'credit_note' OR p_value NOT IN ('return', 'discount') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF sinv.status::text NOT IN ('proposed', 'needs_check') THEN
        RAISE EXCEPTION 'already_decided';
      END IF;
      INSERT INTO public.ledger_document_options (company_id, target_type, target_id, credit_note_reason)
      VALUES (v_company, 'supplier_invoice', p_target_id, p_value)
      ON CONFLICT (company_id, target_type, target_id) DO UPDATE SET credit_note_reason = EXCLUDED.credit_note_reason
      RETURNING id INTO v_id;
    ELSIF p_target_type = 'invoice_line' THEN
      SELECT * INTO ln FROM public.invoice_lines x WHERE x.company_id = v_company AND x.id = p_target_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF p_value NOT IN ('art92_with_deduction', 'art94_suspension', 'art91_without_deduction', 'out_of_scope') OR ln.vat_rate_bp <> 0 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      SELECT * INTO inv FROM public.invoices x WHERE x.company_id = v_company AND x.id = ln.invoice_id FOR UPDATE;
      IF inv.status::text <> 'draft' THEN
        -- A posted invoice may be corrected until a declared return has counted it (verdict Task 13 F4): debit regime = a return ends
        -- on or after the invoice date; encaissement = a payment of it counted in a declared period.
        IF inv.status::text <> 'posted' THEN
          RAISE EXCEPTION 'already_decided';
        END IF;
        v_decl := app._ledger_vat_declared_through(v_company);
        v_reg := (app._ledger_vat_cfg(v_company, inv.invoice_date)).vat_regime;
        IF v_decl IS NOT NULL AND (
             (v_reg = 'debit' AND inv.invoice_date <= v_decl)
             OR (v_reg <> 'debit' AND EXISTS (SELECT 1 FROM public.payment_allocations al
                                               WHERE al.company_id = v_company AND al.invoice_id = inv.id
                                                 AND app._ledger_vat_pay_eff(al.company_id, al.payment_id) <= v_decl))) THEN
          RAISE EXCEPTION 'document_linked';
        END IF;
      END IF;
      -- The draft's lines are deleted and re-inserted at each save (0029): the option also remembers (invoice, position), and the
      -- VAT sheet joins it to the live line by id or by that pair (app._ledger_vat_exempt_kind).
      INSERT INTO public.ledger_document_options (company_id, target_type, target_id, exemption_kind, invoice_id, line_position, line_desc)
      VALUES (v_company, 'invoice_line', p_target_id, p_value, ln.invoice_id, ln.position, ln.description)
      ON CONFLICT (company_id, target_type, target_id) DO UPDATE SET exemption_kind = EXCLUDED.exemption_kind,
        invoice_id = EXCLUDED.invoice_id, line_position = EXCLUDED.line_position, line_desc = EXCLUDED.line_desc,
        created_at = now()
      RETURNING id INTO v_id;
    ELSIF p_target_type = 'expense' THEN
      -- The receipt number of an expense (the supplier's own document number), for the relevé. Frozen once a declared return
      -- ends on or after the expense date (verdict Task 13 F3).
      SELECT * INTO ex FROM public.expenses x WHERE x.company_id = v_company AND x.id = p_target_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF btrim(p_value) = '' OR length(p_value) > 100 OR ex.status::text NOT IN ('confirmed', 'cancelled') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_decl := app._ledger_vat_declared_through(v_company);
      IF v_decl IS NOT NULL AND v_decl >= ex.expense_date THEN
        RAISE EXCEPTION 'document_linked';
      END IF;
      INSERT INTO public.ledger_document_options (company_id, target_type, target_id, supplier_doc_ref)
      VALUES (v_company, 'expense', p_target_id, btrim(p_value))
      ON CONFLICT (company_id, target_type, target_id) DO UPDATE SET supplier_doc_ref = EXCLUDED.supplier_doc_ref
      RETURNING id INTO v_id;
    ELSE
      SELECT * INTO pay FROM public.payments x WHERE x.company_id = v_company AND x.id = p_target_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF pay.direction <> 'in' OR p_value !~ '^[0-9]{1,5}$' THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      -- Security read M1 / verdict F1 (Task 4): frozen once the payment is bounced / cancelled. No lock on ledger rows.
      IF pay.status IN ('bounced', 'cancelled') THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      v_rate := p_value::integer;
      IF NOT EXISTS (SELECT 1 FROM public.vat_rates r WHERE r.company_id = v_company AND r.rate_bp = v_rate AND r.active) THEN
        RAISE EXCEPTION 'invalid_rate';
      END IF;
      -- A declared VAT return that ends on or after the day the payment counts (cleared day, or recorded day when
      -- instrument_vat_date = recorded) has counted it: the rate is frozen (document_linked). Verdict F1 (Task 4) / security M1.
      v_decl := app._ledger_vat_declared_through(v_company);
      IF v_decl IS NOT NULL AND app._ledger_vat_pay_eff(v_company, pay.id) <= v_decl THEN
        RAISE EXCEPTION 'document_linked';
      END IF;
      INSERT INTO public.ledger_document_options (company_id, target_type, target_id, advance_vat_rate_bp)
      VALUES (v_company, 'payment', p_target_id, v_rate)
      ON CONFLICT (company_id, target_type, target_id) DO UPDATE SET advance_vat_rate_bp = EXCLUDED.advance_vat_rate_bp
      RETURNING id INTO v_id;
    END IF;
    RETURN app._event_end(p_event, 'ledger_document_option', h, v_id);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 10. A month whose VAT return is declared (replaces the stub of 0238)
-- ---------------------------------------------------------------------------------------------

-- True when a declared return's period overlaps the month. Used by unlock_period_once (document_linked).
CREATE OR REPLACE FUNCTION app._ledger_period_declared(p_company uuid, p_period_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (SELECT 1
                     FROM public.fiscal_periods p
                     JOIN public.vat_returns r ON r.company_id = p.company_id AND r.period_start <= p.end_date AND r.period_end >= p.start_date
                    WHERE p.company_id = p_company AND p.id = p_period_id)
  $$;

-- ---------------------------------------------------------------------------------------------
-- 11. Checks of this area (the lead adds one line to 0243)
-- ---------------------------------------------------------------------------------------------

-- Same columns as app.ledger_checks. diff = actual - expected. Nothing for a company whose ledger is off.
--   vat_returns_entry   blocking: declared returns with a non-zero settlement (expected) that have their entry (actual)
--   vat_withheld_account information: the account 34581 vs the VAT withheld at source (recorded, not cancelled) minus what
--                        declared returns took out of it
CREATE FUNCTION app._ledger_checks_vat(p_as_of date DEFAULT NULL)
  RETURNS TABLE (code text, label text, expected_centimes bigint, actual_centimes bigint, diff_centimes bigint, blocking boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_zero    uuid[] := app._ledger_zeroing_ids(app.current_company_id(), p_as_of);
    v_set     public.ledger_settings;
    v_exp     bigint;
    v_act     bigint;
    v_acc     uuid;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company;
    IF NOT FOUND OR NOT v_set.live THEN
      RETURN;
    END IF;
    -- A settlement entry exists whenever one line of the return is not zero (an advance moving 34582 to 4455 nets the totals to 0
    -- but still has lines), or a total is not zero.
    -- Per return: "should have an entry" must equal "has one" (two opposite faults can no longer offset each other).
    SELECT 0::bigint,
           count(*) FILTER (WHERE (r.collected_centimes <> 0 OR r.deductible_centimes <> 0 OR r.withheld_centimes <> 0 OR r.lost_centimes <> 0
                                   OR r.credit_used_centimes <> 0 OR r.due_centimes <> 0 OR r.credit_centimes <> 0
                                   OR EXISTS (SELECT 1 FROM jsonb_array_elements(r.lines) e
                                               WHERE e ->> 'side' IN ('collected', 'withheld', 'deductible', 'lost') AND coalesce((e ->> 'vat_centimes')::bigint, 0) <> 0))
                                  IS DISTINCT FROM (r.entry_id IS NOT NULL))
      INTO v_exp, v_act
      FROM public.vat_returns r WHERE r.company_id = v_company AND (p_as_of IS NULL OR r.period_end <= p_as_of);
    RETURN QUERY SELECT 'vat_returns_entry'::text, 'Déclarations de TVA : écriture de centralisation présente (écarts)'::text, v_exp, v_act, v_act - v_exp, true;

    v_acc := (app._ledger_rule(v_company, 'vat_withheld')).account_id;
    SELECT coalesce(sum(CASE WHEN w.withheld_on >= v_set.books_start AND (p_as_of IS NULL OR w.withheld_on <= p_as_of) THEN w.amount_centimes ELSE 0 END), 0)
           - coalesce(sum(CASE WHEN w.cancelled_on IS NOT NULL AND (p_as_of IS NULL OR w.cancelled_on <= p_as_of) THEN w.amount_centimes ELSE 0 END), 0)
      INTO v_exp FROM public.ledger_vat_withholdings w WHERE w.company_id = v_company;
    v_exp := v_exp - coalesce((SELECT sum(r.withheld_centimes) FROM public.vat_returns r
                                WHERE r.company_id = v_company AND (p_as_of IS NULL OR r.period_end <= p_as_of)), 0);
    SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) INTO v_act
      FROM public.ledger_lines l WHERE l.company_id = v_company AND l.account_id = v_acc
         AND (p_as_of IS NULL OR (l.entry_date <= p_as_of AND l.entry_id <> ALL (v_zero)));  -- as-of checks skip the year-end zeroing (3ded2abb)
    RETURN QUERY SELECT 'vat_withheld_account'::text, 'TVA retenue à la source : compte = retenues - déclarées (information)'::text,
                        v_exp, v_act, v_act - v_exp, false;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 12. Owners and grants (CREATE OR REPLACE keeps those of the restated functions)
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app._ledger_vat_split(bigint, bigint[]) OWNER TO app_owner;
ALTER FUNCTION app._ledger_vat_cfg(uuid, date) OWNER TO app_owner;
ALTER FUNCTION app._ledger_vat_declared_through(uuid) OWNER TO app_owner;
ALTER FUNCTION app._ledger_vat_pstart(text, integer, integer) OWNER TO app_owner;
ALTER FUNCTION app._ledger_vat_pend(text, integer, integer) OWNER TO app_owner;
ALTER FUNCTION app._ledger_vat_pay_eff(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app._ledger_vat_pay_end(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app._ledger_vat_exempt_kind(uuid, uuid, uuid, integer, text) OWNER TO app_owner;
ALTER FUNCTION app._ledger_vat_missing(uuid, uuid, text, boolean) OWNER TO app_owner;
ALTER FUNCTION app._ledger_vat_mode_code(text) OWNER TO app_owner;
ALTER FUNCTION app._ledger_vat_cash_over(uuid, uuid, date, timestamptz, uuid, bigint) OWNER TO app_owner;
ALTER FUNCTION app._ledger_vat_cash_over(uuid, uuid, date, timestamptz, uuid, bigint, date) OWNER TO app_owner;
ALTER FUNCTION app._ledger_vat_split_mono(bigint, bigint[]) OWNER TO app_owner;
ALTER FUNCTION app._ledger_vat_cfgs(uuid) OWNER TO app_owner;
ALTER FUNCTION app._ledger_vat_pays(uuid) OWNER TO app_owner;
ALTER FUNCTION app._ledger_vat_sales(uuid, date) OWNER TO app_owner;
ALTER FUNCTION app._ledger_vat_ded_rows(uuid, date) OWNER TO app_owner;
ALTER FUNCTION app._ledger_vat_ded_json(uuid, date) OWNER TO app_owner;
ALTER FUNCTION app._ledger_vat_cum(uuid, date, jsonb) OWNER TO app_owner;
ALTER FUNCTION app._ledger_vat_ded_period(uuid, date, date, jsonb, jsonb) OWNER TO app_owner;
ALTER FUNCTION app._ledger_vat_compute(uuid, integer, integer, text) OWNER TO app_owner;
ALTER FUNCTION app._ledger_mismatch_detail_vat(date) OWNER TO app_owner;
ALTER FUNCTION app._ledger_vat_figures(uuid, integer, integer, text) OWNER TO app_owner;
ALTER FUNCTION app._ledger_vat_deduction_items(uuid, integer, integer, text) OWNER TO app_owner;
ALTER FUNCTION app.ledger_vat_return(integer, integer, text) OWNER TO app_owner;
ALTER FUNCTION app.ledger_vat_deductions(integer, integer, text) OWNER TO app_owner;
ALTER FUNCTION app.ledger_vat_deductions_csv(integer, integer, text) OWNER TO app_owner;
ALTER FUNCTION app._ledger_csv_text(text) OWNER TO app_owner;
ALTER FUNCTION app._ledger_csv_amount(bigint) OWNER TO app_owner;
ALTER FUNCTION app.set_opening_vat_once(uuid, text, uuid, bigint, integer) OWNER TO app_owner;
ALTER FUNCTION app.declare_vat_return_once(uuid, integer, integer) OWNER TO app_owner;
ALTER FUNCTION app._ledger_period_declared(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app._ledger_checks_vat(date) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app._ledger_vat_split(bigint, bigint[]) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_vat_cfg(uuid, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_vat_declared_through(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_vat_pstart(text, integer, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_vat_pend(text, integer, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_vat_pay_eff(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_vat_pay_end(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_vat_exempt_kind(uuid, uuid, uuid, integer, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_vat_missing(uuid, uuid, text, boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_vat_mode_code(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_vat_cash_over(uuid, uuid, date, timestamptz, uuid, bigint) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_vat_cash_over(uuid, uuid, date, timestamptz, uuid, bigint, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_vat_split_mono(bigint, bigint[]) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_vat_cfgs(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_vat_pays(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_vat_sales(uuid, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_vat_ded_rows(uuid, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_vat_ded_json(uuid, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_vat_cum(uuid, date, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_vat_ded_period(uuid, date, date, jsonb, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_vat_compute(uuid, integer, integer, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_mismatch_detail_vat(date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_vat_figures(uuid, integer, integer, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_vat_deduction_items(uuid, integer, integer, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.ledger_vat_return(integer, integer, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.ledger_vat_deductions(integer, integer, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.ledger_vat_deductions_csv(integer, integer, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_csv_text(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_csv_amount(bigint) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_opening_vat_once(uuid, text, uuid, bigint, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.declare_vat_return_once(uuid, integer, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_checks_vat(date) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.ledger_vat_return(integer, integer, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.ledger_vat_deductions(integer, integer, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.ledger_vat_deductions_csv(integer, integer, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.set_opening_vat_once(uuid, text, uuid, bigint, integer) TO app_user;
GRANT EXECUTE ON FUNCTION app.declare_vat_return_once(uuid, integer, integer) TO app_user;
GRANT EXECUTE ON FUNCTION app._ledger_checks_vat(date) TO app_user;
