-- 0652: VAT 2026 allow list {0 %, 10 %, 20 %} on purchase orders and on Marchés (bordereau, contract,
-- avenant, décompte).
--
-- Trade swarm 2026-11-26 (BTP-002): a purchase order made from Chantiers -> Demandes -> Commander was
-- confirmed in November 2026 at "TVA 7 %", and a tender's bordereau des prix accepted 14 %, carried into the
-- marché and its décompte n° 1. 0650 / 0651 cover sales documents only. Same rule here, same code
-- 'vat_rate_retired' (app.vat_rate_retired of 0651: a rate outside 0 / 1000 / 2000 bp on a date on or after
-- 2026-01-01). Supplier bills are NOT checked (the supplier's printed invoice is what it is: the web warns).
--
-- Where, and the date each row is checked against:
--   * purchase_order_lines  BEFORE INSERT / UPDATE OF vat_rate_bp: the order's order_date, a draft (no number
--                           yet, no date): today. Every path that writes order lines goes through it
--                           (Achats create / update, Chantiers "Commander" app.create_purchase_order).
--                           A line typed as a total (price_source typed_total) has no rate: not checked.
--   * purchase_orders       BEFORE UPDATE OF status, draft -> sent ("Confirmer la commande"): every priced
--                           line against the date the order gets (a draft saved earlier is refused then).
--   * tender_price_lines    BEFORE INSERT / UPDATE OF vat_rate_bp: the tender's submission deadline
--                           (Casablanca day), none yet: today.
--   * contract_price_lines  BEFORE INSERT / UPDATE OF vat_rate_bp: an avenant's line its avenant's approval
--                           date (none yet: today); the marché's own lines its approval_notified_on (a marché
--                           notified in 2025 and typed in later keeps its 14 %), none: today.
--   * contract_amendments   BEFORE INSERT / UPDATE OF vat_rate_bp, amount_change_ht_centimes: the rate its VAT
--                           is worked out at (its own, else the marché's revision rate) against today in
--                           practice: app.amendment_save writes an avenant before its approval (approved_on is
--                           NULL at every save; coalesce(approved_on, today) only matters for a row written
--                           otherwise). An avenant of days only (no amount) is not checked.
--   * contracts             BEFORE INSERT / UPDATE OF revision_vat_rate_bp: approval_notified_on, none: today.
--   * decomptes             BEFORE INSERT, and BEFORE UPDATE OF status to 'propose': greatest(period_to, today);
--                           refused when a prix line of the marché, or (revisable marché) the revision VAT
--                           rate, is outside the allow list on that date. A décompte is invoiced the day it is
--                           made, not on its period end, and the 0650 invoice_lines trigger refuses a retired
--                           rate on an invoice dated from 2026: checking period_to alone let a décompte of a
--                           2025 period be made now and then die at its invoice (review of PR #61). The web says
--                           what to do (the revision rate is changed in Conditions; a bordereau line of a
--                           marché has no edit path: support).
-- Triggers, not restated functions: one rule for every path, and no overlap with the lanes that restate the
-- purchase / décompte functions (W2-B 0660+). Rows dated before 2026 are never touched or re-checked.
-- (Review fixes of PR #61 edited this file in place before merge: décompte date, avenant wording.)

-- purchase_order_lines: the order's date (a draft: today).
CREATE FUNCTION app.tg_po_line_vat_2026() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_date date;
  BEGIN
    IF app.vat_2026_rate_ok(NEW.vat_rate_bp) THEN
      RETURN NEW;
    END IF;
    SELECT o.order_date INTO v_date FROM public.purchase_orders o
     WHERE o.company_id = NEW.company_id AND o.id = NEW.purchase_order_id;
    IF app.vat_rate_retired(NEW.vat_rate_bp, coalesce(v_date, app.today())) THEN
      RAISE EXCEPTION 'vat_rate_retired';
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_po_line_vat_2026() OWNER TO app_owner;

-- purchase_orders: draft -> sent, every priced line against the date the order gets.
CREATE FUNCTION app.tg_po_send_vat_2026() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF OLD.status = 'draft' AND NEW.status = 'sent' AND EXISTS (
         SELECT 1 FROM public.purchase_order_lines l
          WHERE l.company_id = NEW.company_id AND l.purchase_order_id = NEW.id
            AND app.vat_rate_retired(l.vat_rate_bp, coalesce(NEW.order_date, app.today()))) THEN
      RAISE EXCEPTION 'vat_rate_retired';
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_po_send_vat_2026() OWNER TO app_owner;

-- tender_price_lines: the tender's submission deadline (Casablanca day), none: today.
CREATE FUNCTION app.tg_tender_line_vat_2026() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_date date;
  BEGIN
    IF app.vat_2026_rate_ok(NEW.vat_rate_bp) THEN
      RETURN NEW;
    END IF;
    SELECT app._casablanca_day(t.submission_deadline) INTO v_date FROM public.tenders t
     WHERE t.company_id = NEW.company_id AND t.id = NEW.tender_id;
    IF app.vat_rate_retired(NEW.vat_rate_bp, coalesce(v_date, app.today())) THEN
      RAISE EXCEPTION 'vat_rate_retired';
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_tender_line_vat_2026() OWNER TO app_owner;

-- contract_price_lines: an avenant line its avenant's approval date, a marché line its notification date.
CREATE FUNCTION app.tg_contract_line_vat_2026() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_date date;
  BEGIN
    IF app.vat_2026_rate_ok(NEW.vat_rate_bp) THEN
      RETURN NEW;
    END IF;
    IF NEW.amendment_id IS NOT NULL THEN
      SELECT a.approved_on INTO v_date FROM public.contract_amendments a
       WHERE a.company_id = NEW.company_id AND a.id = NEW.amendment_id;
    ELSE
      SELECT c.approval_notified_on INTO v_date FROM public.contracts c
       WHERE c.company_id = NEW.company_id AND c.id = NEW.contract_id;
    END IF;
    IF app.vat_rate_retired(NEW.vat_rate_bp, coalesce(v_date, app.today())) THEN
      RAISE EXCEPTION 'vat_rate_retired';
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_contract_line_vat_2026() OWNER TO app_owner;

-- contract_amendments: the rate the avenant's VAT is worked out at (its own, else the marché's revision rate,
-- as app.amendment_save does) against its approval date, none yet: today. An avenant that changes no amount
-- (days only) carries no VAT: not checked.
CREATE FUNCTION app.tg_contract_amendment_vat_2026() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_rate integer := NEW.vat_rate_bp;
  BEGIN
    IF NEW.amount_change_ht_centimes = 0 THEN
      RETURN NEW;
    END IF;
    IF v_rate IS NULL THEN
      SELECT c.revision_vat_rate_bp INTO v_rate FROM public.contracts c
       WHERE c.company_id = NEW.company_id AND c.id = NEW.contract_id;
    END IF;
    IF app.vat_rate_retired(v_rate, coalesce(NEW.approved_on, app.today())) THEN
      RAISE EXCEPTION 'vat_rate_retired';
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_contract_amendment_vat_2026() OWNER TO app_owner;

-- contracts: the revision VAT rate against the notification date, none: today.
CREATE FUNCTION app.tg_contract_revision_vat_2026() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF app.vat_rate_retired(NEW.revision_vat_rate_bp, coalesce(NEW.approval_notified_on, app.today())) THEN
      RAISE EXCEPTION 'vat_rate_retired';
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_contract_revision_vat_2026() OWNER TO app_owner;

-- decomptes: created, or proposed to the buyer: the marché's rates against the day its invoice will carry at the
-- earliest (greatest of the period end and today).
CREATE FUNCTION app.tg_decompte_vat_2026() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF TG_OP = 'UPDATE' AND NOT (NEW.status = 'propose' AND OLD.status IS DISTINCT FROM 'propose') THEN
      RETURN NEW;
    END IF;
    IF EXISTS (
         SELECT 1 FROM public.contract_price_lines l
          WHERE l.company_id = NEW.company_id AND l.contract_id = NEW.contract_id AND l.kind = 'prix'
            AND app.vat_rate_retired(l.vat_rate_bp, greatest(NEW.period_to, app.today())))
       OR EXISTS (
         SELECT 1 FROM public.contracts c
          WHERE c.company_id = NEW.company_id AND c.id = NEW.contract_id AND c.revisable IS TRUE
            AND app.vat_rate_retired(c.revision_vat_rate_bp, greatest(NEW.period_to, app.today()))) THEN
      RAISE EXCEPTION 'vat_rate_retired';
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_decompte_vat_2026() OWNER TO app_owner;

CREATE TRIGGER vat_2026 BEFORE INSERT OR UPDATE OF vat_rate_bp ON public.purchase_order_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_po_line_vat_2026();
CREATE TRIGGER vat_2026 BEFORE UPDATE OF status ON public.purchase_orders
  FOR EACH ROW EXECUTE FUNCTION app.tg_po_send_vat_2026();
CREATE TRIGGER vat_2026 BEFORE INSERT OR UPDATE OF vat_rate_bp ON public.tender_price_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_tender_line_vat_2026();
CREATE TRIGGER vat_2026 BEFORE INSERT OR UPDATE OF vat_rate_bp ON public.contract_price_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_contract_line_vat_2026();
CREATE TRIGGER vat_2026 BEFORE INSERT OR UPDATE OF vat_rate_bp, amount_change_ht_centimes ON public.contract_amendments
  FOR EACH ROW EXECUTE FUNCTION app.tg_contract_amendment_vat_2026();
CREATE TRIGGER vat_2026 BEFORE INSERT OR UPDATE OF revision_vat_rate_bp ON public.contracts
  FOR EACH ROW EXECUTE FUNCTION app.tg_contract_revision_vat_2026();
CREATE TRIGGER vat_2026 BEFORE INSERT OR UPDATE OF status ON public.decomptes
  FOR EACH ROW EXECUTE FUNCTION app.tg_decompte_vat_2026();

-- Definer functions: nobody calls them directly (triggers only).
REVOKE ALL ON FUNCTION app.tg_po_line_vat_2026() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.tg_po_send_vat_2026() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.tg_tender_line_vat_2026() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.tg_contract_line_vat_2026() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.tg_contract_amendment_vat_2026() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.tg_contract_revision_vat_2026() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.tg_decompte_vat_2026() FROM PUBLIC;
