-- 0651: VAT 2026 — an allow list {0 %, 10 %, 20 %} instead of the 7 % / 14 % deny list of 0650.
--
-- Trade swarm 2026-11-26 (EPI-007): a company could create "TVA 13 %" in Taxes and a 2026 sales quote at
-- 13 % saved without a word, because 0650 refused only 700 and 1400 bp. From 2026-01-01 the Moroccan VAT
-- rates are 20 % (2000 bp) and 10 % (1000 bp), plus exempt / 0 % operations (finance law 2024, DGI note
-- circulaire 737); any other rate on an operation dated from 2026 is refused, with the same code
-- 'vat_rate_retired' (its FR / AR words already say "only 20 %, 10 % and 0 % from 2026-01-01").
--
-- 1. app.vat_2026_rate_ok(rate): NULL (no rate on the line, e.g. a section line) or 0 / 1000 / 2000.
-- 2. app.vat_rate_retired(rate, date) restated from 0650: true when the rate is NOT in the allow list and the
--    date (NULL = 2026-01-01) is on or after 2026-01-01. Same name and signature: the quote send and invoice
--    post triggers of 0650 call it and follow without a restatement.
-- 3. The three line triggers of 0650 (quote_lines, sales_order_lines, invoice_lines) restated: their early
--    "not 700 / 1400 -> nothing to check" becomes "in the allow list -> nothing to check". Everything else
--    unchanged: the document's own date (a draft without one: app.today()), opening rows never checked, a
--    credit note follows its original invoice (app._vat_rate_history_allowed, any rate that invoice carries).
-- Documents dated before 2026 are untouched; no row, rate list or VAT figure changes here.

CREATE FUNCTION app.vat_2026_rate_ok(p_rate_bp integer) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT p_rate_bp IS NULL OR p_rate_bp IN (0, 1000, 2000)
  $$;
ALTER FUNCTION app.vat_2026_rate_ok(integer) OWNER TO app_owner;
GRANT EXECUTE ON FUNCTION app.vat_2026_rate_ok(integer) TO app_user;

CREATE OR REPLACE FUNCTION app.vat_rate_retired(p_rate_bp integer, p_date date) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT NOT app.vat_2026_rate_ok(p_rate_bp) AND coalesce(p_date, DATE '2026-01-01') >= DATE '2026-01-01'
  $$;

-- quote_lines: the quote's date (a draft: today). 0650's body; the allow list first.
CREATE OR REPLACE FUNCTION app.tg_quote_line_vat_2026() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_date date;
  BEGIN
    IF app.vat_2026_rate_ok(NEW.vat_rate_bp) THEN
      RETURN NEW;
    END IF;
    SELECT q.quote_date INTO v_date FROM public.quotes q WHERE q.company_id = NEW.company_id AND q.id = NEW.quote_id;
    IF app.vat_rate_retired(NEW.vat_rate_bp, coalesce(v_date, app.today())) THEN
      RAISE EXCEPTION 'vat_rate_retired';
    END IF;
    RETURN NEW;
  END
  $$;

-- sales_order_lines: the order's date. 0650's body; the allow list first.
CREATE OR REPLACE FUNCTION app.tg_sales_order_line_vat_2026() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_date date;
  BEGIN
    IF app.vat_2026_rate_ok(NEW.vat_rate_bp) THEN
      RETURN NEW;
    END IF;
    SELECT o.order_date INTO v_date FROM public.sales_orders o
     WHERE o.company_id = NEW.company_id AND o.id = NEW.sales_order_id;
    IF app.vat_rate_retired(NEW.vat_rate_bp, coalesce(v_date, app.today())) THEN
      RAISE EXCEPTION 'vat_rate_retired';
    END IF;
    RETURN NEW;
  END
  $$;

-- invoice_lines: the invoice's date (a draft without one: today), with the history exceptions. 0650's body;
-- the allow list first.
CREATE OR REPLACE FUNCTION app.tg_invoice_line_vat_2026() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    i record;
  BEGIN
    IF app.vat_2026_rate_ok(NEW.vat_rate_bp) THEN
      RETURN NEW;
    END IF;
    SELECT x.kind, x.invoice_date, x.corrects_invoice_id INTO i
      FROM public.invoices x WHERE x.company_id = NEW.company_id AND x.id = NEW.invoice_id;
    IF NOT FOUND THEN
      RETURN NEW;
    END IF;
    IF app.vat_rate_retired(NEW.vat_rate_bp, coalesce(i.invoice_date, app.today()))
       AND NOT app._vat_rate_history_allowed(NEW.company_id, i.kind, i.corrects_invoice_id, NEW.vat_rate_bp) THEN
      RAISE EXCEPTION 'vat_rate_retired';
    END IF;
    RETURN NEW;
  END
  $$;
