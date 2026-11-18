-- 0099: Achats A3d — what the Achats screens need from the database (web/replica-spec/A-00-achats.gaps.md,
-- "missing" items). REVIEW STOP: money (order line amounts, bills made from an order) and stock (none moved here).
--
-- 1. ORDER LINES PRICED AS ODOO. A purchase order line is typed as a unit price (per unit of the line's
--    unit) + quantity + unit + VAT rate. The amounts are made by ONE function, app._line_amounts (0028, the
--    quote / invoice line maths, line-by-line rounding), with the order's prices_include_vat: a new header
--    column copied from the company when the order is created (as quotes copy it; companies created since
--    0036 default to prices WITHOUT VAT, so the unit price is HT there). The BEFORE trigger
--    purchase_order_lines_amounts fills line_total_centimes (TTC) and vat_centimes from the unit price on
--    every insert / update of a priced line, so a stored priced line can only hold app._line_amounts' result.
--    line_total_centimes / vat_centimes stay the stored figures every reader uses (receipts price their
--    lines from them pro rata, 0025; lists sum them), so nothing downstream changes.
--    price_source: 'unit_price' (unit_price_centimes and vat_rate_bp set, amounts computed) or
--    'typed_total' (both NULL: the TTC total and VAT typed as the supplier printed them, the 0025 way).
--    Existing lines: each is tried once against the company's VAT rates (active or not) with the order's
--    prices_include_vat: unit price = round(TTC / qty) (prices with VAT) or round(HT / qty) (without);
--    when EXACTLY ONE rate gives back the stored TTC and VAT to the centime through app._line_amounts, the
--    line becomes 'unit_price' with that price and rate (its amounts do not change). Otherwise (no rate
--    fits — a total that is not a whole-centime price x qty, a rate the company never listed — or two
--    rates fit) it stays 'typed_total' with its amounts untouched: that is the flag. Sent / closed orders
--    are filled too (the 0025 immutability triggers are set aside for these two statements only).
--    Writes: app._insert_po_lines (restated) takes either { item_id, unit_id, qty, unit_price_centimes,
--    vat_rate_bp } (rate active in the company list, else invalid_rate; price < 0 -> invalid_amount) or the
--    old { item_id, unit_id, qty, line_total_centimes, vat_centimes } (kept for site requests 0079 and the
--    web until it moves); a mix of both, or neither -> invalid_event. price x qty above 10^12 centimes ->
--    invalid_amount (checked before the insert and again in the amounts trigger, never an overflow).
--    app._po_typed_lines_allowed() (true here) is the switch of the op path: false -> the create / update
--    wrappers refuse typed lines (invalid_event); a later migration flips it when the web has moved.
-- 2. PRINTED NUMBERS. app._doc_prefix (0056) gains purchase_order 'BCF' (bon de commande fournisseur:
--    'BC' is the sales order) and receipt 'BRF' (bon de réception fournisseur: 'BR-' is reserved by the
--    wholesale plan for its "bon de retour"). Same shape as DV / BC / BL: PREFIX-YYYY-NNNN. A draft
--    (a "demande de prix") has no number, so no printed number: the order is numbered once, when it is
--    confirmed (one series 'purchase_order', 0025); a separate DA- series for requests would need its own
--    gap-free counter for documents that are mostly thrown away. app._doc_number_matches accepts a 2- or
--    3-letter prefix (still only the prefix of the kind asked).
-- 3. SUPPLIER REFERENCE. purchase_orders.supplier_ref (Odoo "Référence fournisseur"): trimmed, 1..100
--    characters, or NULL. Set by the create / update wrappers (drafts) and by
--    app.set_purchase_order_supplier_ref (purchases.manage; draft or sent, else invalid_transition): the
--    supplier's confirmation often arrives after ours. The header immutability trigger now lets
--    supplier_ref change on a non-draft row (the function decides when).
--    app.create_purchase_order_once / app.update_purchase_order_once (0052) are replaced by versions with
--    p_supplier_ref (the replay hash includes it). app.create_purchase_order / update_purchase_order
--    (0025) keep their signatures (0079 calls the first).
-- 4. BILL FROM AN ORDER (Odoo "Créer une facture", billing on received quantities):
--    app.propose_supplier_bill_once(event, file, kind, header, lines, po_id) — the 0075 op path with one
--    more argument. po_id NULL -> exactly the 0075 function. Otherwise (purchases.draft AND purchases.view;
--    kind 'invoice', no lines given, header supplier = the order's supplier, no corrects_id, else
--    invalid_event; a draft order -> invalid_transition): the order row is locked, then one bill line per
--    posted receipt line of the order with something left to bill:
--      left = received base qty (its stock movement) - qty on the order's bills not rejected
--             (confirmed: matched_qty_base as 0030 counts it; proposed / needs_check: their quantity in
--             base units — as Odoo counts draft bills, so a second click makes no second copy).
--    Per order line, the amounts of all it has left (L, base units) are made once:
--      priced line   app._line_amounts(L x qty / qty_base, unit price, rate, order's prices_include_vat)
--                    (L = everything ordered -> exactly the order line's amounts)
--      typed line    round(TTC x L / qty_base), round(VAT x L / qty_base) (0025's receipt rule)
--    and shared over its receipt lines by cumulative rounding (the shares add up to the line's amounts to
--    the centime). Bill line = item, item's base unit, qty = left (base), the share, the rate (priced),
--    receipt_line_id. Nothing left -> empty_document. Header: as given; when total_centimes and
--    vat_centimes are BOTH null they are set to the sums of the lines (the person still checks them
--    against the paper and types the reference / date before bills.confirm). Replay: the 0047 event
--    (kind 'bill_propose') hashes the INPUT (file, kind, header, po_id), so a replay returns the first
--    bill even after its lines were taken. Every other bill path naming receipt lines takes the same
--    order lock (section 6b): the line trigger and app.confirm_supplier_invoice (0030 body restated).
-- 5. Reads that need no SQL here: activityState of the order list (app.record_activity_states,
--    'purchase_order', 0057), list filters waiting / late and receipts.list's purchaseOrderId filter are
--    API statements (api/src/registry/purchasing.ts).

-- ---------------------------------------------------------------------------------------------
-- 1. Printed numbers
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._doc_prefix(p_kind text) RETURNS text
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    RETURN CASE p_kind WHEN 'quote' THEN 'DV' WHEN 'sales_order' THEN 'BC' WHEN 'delivery_note' THEN 'BL'
                       WHEN 'purchase_order' THEN 'BCF' WHEN 'receipt' THEN 'BRF' END;
  END
  $$;

CREATE OR REPLACE FUNCTION app._doc_number_matches(p_kind text, p_year integer, p_number integer, p_text text) RETURNS boolean
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    t text := upper(btrim(coalesce(p_text, '')));
    m text[];
  BEGIN
    IF p_number IS NULL OR p_year IS NULL THEN
      RETURN false;
    END IF;
    IF t ~ '^[0-9]{1,9}$' THEN
      RETURN t::integer = p_number;
    END IF;
    m := regexp_match(t, '^(?:([A-Z]{2,3})-)?([0-9]{4})-([0-9]{1,9})$');
    IF m IS NULL OR (m[1] IS NOT NULL AND m[1] IS DISTINCT FROM app._doc_prefix(p_kind)) THEN
      RETURN false;
    END IF;
    RETURN m[2]::integer = p_year AND m[3]::integer = p_number;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Columns
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.purchase_orders
  ADD COLUMN supplier_ref text CHECK (supplier_ref IS NULL OR (supplier_ref = btrim(supplier_ref) AND supplier_ref <> '' AND length(supplier_ref) <= 100)),
  ADD COLUMN prices_include_vat boolean;

ALTER TABLE public.purchase_order_lines
  ADD COLUMN unit_price_centimes bigint CHECK (unit_price_centimes >= 0 AND unit_price_centimes <= 1000000000000),
  ADD COLUMN vat_rate_bp integer CHECK (vat_rate_bp >= 0 AND vat_rate_bp <= 10000),
  ADD COLUMN price_source text NOT NULL DEFAULT 'typed_total' CHECK (price_source IN ('unit_price', 'typed_total'));
ALTER TABLE public.purchase_order_lines
  ADD CONSTRAINT purchase_order_lines_price_source CHECK (
    (unit_price_centimes IS NULL) = (vat_rate_bp IS NULL)
    AND (unit_price_centimes IS NOT NULL) = (price_source = 'unit_price'));

-- Back-fill (see the header, 1). The immutability triggers are set aside for these statements only.
ALTER TABLE public.purchase_orders DISABLE TRIGGER purchase_orders_immutable;
UPDATE public.purchase_orders o SET prices_include_vat = c.prices_include_vat
  FROM public.companies c WHERE c.id = o.company_id;
ALTER TABLE public.purchase_orders ENABLE TRIGGER purchase_orders_immutable;
ALTER TABLE public.purchase_orders ALTER COLUMN prices_include_vat SET NOT NULL;

ALTER TABLE public.purchase_order_lines DISABLE TRIGGER purchase_order_lines_immutable;
WITH cand AS (
  SELECT l.id, l.qty, l.line_total_centimes, l.vat_centimes, o.prices_include_vat AS incl, r.rate_bp,
         round(CASE WHEN o.prices_include_vat THEN l.line_total_centimes ELSE l.line_total_centimes - l.vat_centimes END / l.qty)::bigint AS price
    FROM public.purchase_order_lines l
    JOIN public.purchase_orders o ON o.id = l.purchase_order_id
    JOIN (SELECT DISTINCT v.company_id, v.rate_bp FROM public.vat_rates v) r ON r.company_id = l.company_id
),
fit AS (
  SELECT c.id, c.price, c.rate_bp
    FROM cand c
    CROSS JOIN LATERAL app._line_amounts(c.qty, c.price, c.rate_bp, c.incl) a
   WHERE a.ttc = c.line_total_centimes AND a.vat = c.vat_centimes
),
one AS (
  SELECT f.id, min(f.price) AS price, min(f.rate_bp) AS rate_bp FROM fit f GROUP BY f.id HAVING count(*) = 1
)
UPDATE public.purchase_order_lines l
   SET unit_price_centimes = one.price, vat_rate_bp = one.rate_bp, price_source = 'unit_price'
  FROM one
 WHERE l.id = one.id;
ALTER TABLE public.purchase_order_lines ENABLE TRIGGER purchase_order_lines_immutable;
ALTER TABLE public.purchase_order_lines ALTER COLUMN price_source DROP DEFAULT;

-- supplier_ref may change on a sent order (app.set_purchase_order_supplier_ref decides when).
DROP TRIGGER purchase_orders_immutable ON public.purchase_orders;
CREATE TRIGGER purchase_orders_immutable BEFORE UPDATE OR DELETE ON public.purchase_orders
  FOR EACH ROW EXECUTE FUNCTION app.tg_posted_immutable('header', 'draft', 'status', 'supplier_ref');

-- ---------------------------------------------------------------------------------------------
-- 3. Triggers: the order copies the company setting; a priced line's amounts come from app._line_amounts
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.tg_po_prices_include_vat() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NEW.prices_include_vat IS NULL THEN
      SELECT c.prices_include_vat INTO NEW.prices_include_vat FROM public.companies c WHERE c.id = NEW.company_id;
    END IF;
    RETURN NEW;
  END
  $$;

CREATE FUNCTION app.tg_po_line_amounts() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_incl boolean;
    a record;
  BEGIN
    IF NEW.price_source = 'unit_price' THEN
      -- price x qty above 10^12 centimes (the contract's Money bound) would overflow the bigint maths.
      IF NEW.unit_price_centimes::numeric * NEW.qty > 1000000000000 THEN
        RAISE EXCEPTION 'invalid_amount';
      END IF;
      SELECT o.prices_include_vat INTO v_incl FROM public.purchase_orders o WHERE o.id = NEW.purchase_order_id;
      SELECT * INTO a FROM app._line_amounts(NEW.qty, NEW.unit_price_centimes, NEW.vat_rate_bp, v_incl);
      NEW.line_total_centimes := a.ttc;
      NEW.vat_centimes := a.vat;
    END IF;
    RETURN NEW;
  END
  $$;

ALTER FUNCTION app.tg_po_prices_include_vat() OWNER TO app_owner;
ALTER FUNCTION app.tg_po_line_amounts() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_po_prices_include_vat() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_po_line_amounts() FROM PUBLIC;

CREATE TRIGGER purchase_orders_prices_include_vat BEFORE INSERT ON public.purchase_orders
  FOR EACH ROW EXECUTE FUNCTION app.tg_po_prices_include_vat();
-- Named so it fires before purchase_order_lines_immutable (triggers fire in name order).
CREATE TRIGGER purchase_order_lines_amounts BEFORE INSERT OR UPDATE ON public.purchase_order_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_po_line_amounts();

-- ---------------------------------------------------------------------------------------------
-- 4. Order lines (0025 restated: priced or typed lines)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._insert_po_lines(p_po_id uuid, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    l jsonb;
    pos integer := 0;
    v_item uuid;
    v_unit uuid;
    v_qty numeric;
    v_qty_base numeric(14,3);
    v_total bigint;
    v_vat bigint;
    v_price bigint;
    v_rate integer;
    v_priced boolean;
  BEGIN
    PERFORM app._json_array(p_lines);
    FOR l IN SELECT e FROM jsonb_array_elements(p_lines) AS e LOOP
      pos := pos + 1;
      PERFORM app._json_keys(l, ARRAY['item_id', 'unit_id', 'qty', 'unit_price_centimes', 'vat_rate_bp', 'line_total_centimes', 'vat_centimes']);
      v_priced := l ? 'unit_price_centimes' OR l ? 'vat_rate_bp';
      IF v_priced = (l ? 'line_total_centimes' OR l ? 'vat_centimes') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_item := app._j_uuid(l, 'item_id');
      v_unit := app._j_uuid(l, 'unit_id');
      v_qty := app._j_num(l, 'qty');
      v_total := app._j_bigint(l, 'line_total_centimes');
      v_vat := app._j_bigint(l, 'vat_centimes');
      v_price := app._j_bigint(l, 'unit_price_centimes');
      v_rate := app._j_int(l, 'vat_rate_bp');
      IF v_item IS NULL OR v_unit IS NULL OR v_qty IS NULL
         OR (v_priced AND (v_price IS NULL OR v_rate IS NULL))
         OR (NOT v_priced AND (v_total IS NULL OR v_vat IS NULL)) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = v_company AND i.id = v_item)
         OR NOT EXISTS (SELECT 1 FROM public.units u WHERE u.company_id = v_company AND u.id = v_unit) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF v_qty <= 0 OR v_qty >= 100000000000 OR v_qty::numeric(14,3) <= 0 THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      v_qty_base := app.to_base_qty(v_item, v_unit, v_qty);
      IF v_qty_base <= 0 THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      IF v_priced THEN
        IF v_price < 0 OR v_price > 1000000000000 OR v_price::numeric * v_qty::numeric(14,3) > 1000000000000 THEN
          RAISE EXCEPTION 'invalid_amount';
        END IF;
        IF NOT app._rate_active(v_rate) THEN
          RAISE EXCEPTION 'invalid_rate';
        END IF;
        -- line_total_centimes / vat_centimes: filled by purchase_order_lines_amounts (app._line_amounts).
        INSERT INTO public.purchase_order_lines (company_id, purchase_order_id, position, item_id, unit_id, qty, qty_base,
                                                 unit_price_centimes, vat_rate_bp, price_source)
        VALUES (v_company, p_po_id, pos, v_item, v_unit, v_qty, v_qty_base, v_price, v_rate, 'unit_price');
      ELSE
        IF v_total < 0 OR v_vat < 0 OR v_vat > v_total THEN
          RAISE EXCEPTION 'invalid_amount';
        END IF;
        INSERT INTO public.purchase_order_lines (company_id, purchase_order_id, position, item_id, unit_id, qty, qty_base,
                                                 line_total_centimes, vat_centimes, price_source)
        VALUES (v_company, p_po_id, pos, v_item, v_unit, v_qty, v_qty_base, v_total, v_vat, 'typed_total');
      END IF;
    END LOOP;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Supplier reference; create / update with it (0052 wrappers replaced)
-- ---------------------------------------------------------------------------------------------

-- The op switch for typed lines (see the header, 1): true = purchase_orders.create / update still accept
-- { line_total_centimes, vat_centimes } lines; once the web sends priced lines only, a later migration
-- replaces this function by one returning false and the two wrappers refuse them (invalid_event). Company
-- independent on purpose. app.create_purchase_order itself (site requests 0079) is not affected.
CREATE FUNCTION app._po_typed_lines_allowed() RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$ SELECT true $$;

-- Internal: refuses typed lines when the switch is off.
CREATE FUNCTION app._po_check_typed(p_lines jsonb) RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NOT app._po_typed_lines_allowed() AND jsonb_typeof(p_lines) = 'array' AND EXISTS (
         SELECT 1 FROM jsonb_array_elements(p_lines) e
          WHERE jsonb_typeof(e) = 'object' AND (e ? 'line_total_centimes' OR e ? 'vat_centimes')) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
  END
  $$;

-- Internal: NULL stays NULL; trimmed; empty or over 100 characters -> invalid_event.
CREATE FUNCTION app._clean_supplier_ref(p_ref text) RETURNS text
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_ref IS NULL THEN
      RETURN NULL;
    END IF;
    IF btrim(p_ref) = '' OR length(btrim(p_ref)) > 100 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN btrim(p_ref);
  END
  $$;

-- purchases.manage. Draft or sent order: sets (NULL clears) the supplier's reference. Otherwise
-- invalid_transition. Setting the same value again changes nothing.
CREATE FUNCTION app.set_purchase_order_supplier_ref(p_po_id uuid, p_ref text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_status app.po_status;
    v_ref text;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    v_ref := app._clean_supplier_ref(p_ref);
    SELECT p.status INTO v_status FROM public.purchase_orders p
     WHERE p.company_id = app.current_company_id() AND p.id = p_po_id FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status NOT IN ('draft', 'sent') THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    UPDATE public.purchase_orders SET supplier_ref = v_ref
     WHERE id = p_po_id AND supplier_ref IS DISTINCT FROM v_ref;
  END
  $$;

DROP FUNCTION app.create_purchase_order_once(uuid, uuid, jsonb, date);
DROP FUNCTION app.update_purchase_order_once(uuid, uuid, jsonb, date);

CREATE FUNCTION app.create_purchase_order_once(p_event uuid, p_supplier_id uuid, p_lines jsonb, p_expected_date date, p_supplier_ref text)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
    v_ref text;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    h := md5(jsonb_build_array(p_supplier_id, p_lines, p_expected_date, p_supplier_ref)::text);
    v := app._event_begin(p_event, 'po_create', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v_ref := app._clean_supplier_ref(p_supplier_ref);
    PERFORM app._po_check_typed(p_lines);
    v := app.create_purchase_order(p_supplier_id, p_lines, p_expected_date);
    IF v_ref IS NOT NULL THEN
      UPDATE public.purchase_orders SET supplier_ref = v_ref WHERE id = v;
    END IF;
    RETURN app._event_end(p_event, 'po_create', h, v);
  END
  $$;

CREATE FUNCTION app.update_purchase_order_once(p_event uuid, p_po_id uuid, p_lines jsonb, p_expected_date date, p_supplier_ref text)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
    v_ref text;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    h := md5(jsonb_build_array(p_po_id, p_lines, p_expected_date, p_supplier_ref)::text);
    v := app._event_begin(p_event, 'po_update', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v_ref := app._clean_supplier_ref(p_supplier_ref);
    PERFORM app._po_check_typed(p_lines);
    PERFORM app.update_purchase_order(p_po_id, p_lines, p_expected_date);
    UPDATE public.purchase_orders SET supplier_ref = v_ref WHERE id = p_po_id AND supplier_ref IS DISTINCT FROM v_ref;
    RETURN app._event_end(p_event, 'po_update', h, p_po_id);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Bill from an order (see the header, 4)
-- ---------------------------------------------------------------------------------------------

-- Internal: the bill lines of what the order has received and not billed (jsonb array, possibly empty).
-- The caller holds the order row lock.
CREATE FUNCTION app._po_bill_lines(p_po_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_incl boolean;
    pl record;
    a record;
    i integer;
    v_ids uuid[];
    v_qtys numeric[];
    v_out jsonb := '[]'::jsonb;
    v_left numeric;
    v_ttc bigint;
    v_vat bigint;
    v_cum numeric;
    v_prev_ttc bigint;
    v_prev_vat bigint;
    v_cum_ttc bigint;
    v_cum_vat bigint;
  BEGIN
    SELECT o.prices_include_vat INTO v_incl FROM public.purchase_orders o WHERE o.company_id = c AND o.id = p_po_id;
    FOR pl IN
      SELECT l.id, l.item_id, l.qty, l.qty_base, l.unit_price_centimes, l.vat_rate_bp, l.price_source,
             l.line_total_centimes, l.vat_centimes, i.base_unit_id
        FROM public.purchase_order_lines l
        JOIN public.items i ON i.company_id = l.company_id AND i.id = l.item_id
       WHERE l.company_id = c AND l.purchase_order_id = p_po_id
       ORDER BY l.position
    LOOP
      -- Receipt lines of this order line with what each has left to bill, oldest first.
      SELECT coalesce(array_agg(x.id ORDER BY x.receipt_date, x.number, x.position, x.id), '{}'),
             coalesce(array_agg(x.received - x.billed ORDER BY x.receipt_date, x.number, x.position, x.id), '{}'),
             coalesce(sum(x.received - x.billed), 0)
        INTO v_ids, v_qtys, v_left
        FROM (
          SELECT rl.id, rc.receipt_date, rc.number, rl.position, m.qty_base AS received,
                 coalesce((
                   SELECT sum(CASE WHEN si.status = 'confirmed' THEN coalesce(il.matched_qty_base, m.qty_base)
                                   ELSE app.to_base_qty(il.item_id, coalesce(il.unit_id, pl.base_unit_id), il.qty) END)
                     FROM public.supplier_invoice_lines il
                     JOIN public.supplier_invoices si ON si.company_id = il.company_id AND si.id = il.supplier_invoice_id
                    WHERE il.company_id = c AND il.receipt_line_id = rl.id AND si.kind = 'invoice'
                      AND (si.status = 'confirmed' OR (si.status IN ('proposed', 'needs_check') AND il.qty IS NOT NULL))), 0) AS billed
            FROM public.receipt_lines rl
            JOIN public.receipts rc ON rc.company_id = rl.company_id AND rc.id = rl.receipt_id
            JOIN public.stock_movements m ON m.id = rl.stock_movement_id
           WHERE rl.company_id = c AND rl.po_line_id = pl.id AND rc.status = 'posted'
        ) x
       WHERE x.received - x.billed > 0;
      CONTINUE WHEN v_left <= 0;

      IF pl.price_source = 'unit_price' THEN
        SELECT * INTO a FROM app._line_amounts(v_left * pl.qty / pl.qty_base, pl.unit_price_centimes, pl.vat_rate_bp, v_incl);
        v_ttc := a.ttc;
        v_vat := a.vat;
      ELSE
        v_ttc := round(pl.line_total_centimes::numeric * v_left / pl.qty_base)::bigint;
        v_vat := round(pl.vat_centimes::numeric * v_left / pl.qty_base)::bigint;
      END IF;

      v_cum := 0;
      v_prev_ttc := 0;
      v_prev_vat := 0;
      FOR i IN 1 .. cardinality(v_ids) LOOP
        v_cum := v_cum + v_qtys[i];
        v_cum_ttc := round(v_ttc::numeric * v_cum / v_left)::bigint;
        v_cum_vat := round(v_vat::numeric * v_cum / v_left)::bigint;
        v_out := v_out || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
          'item_id', pl.item_id, 'unit_id', pl.base_unit_id, 'qty', v_qtys[i],
          'line_total_centimes', v_cum_ttc - v_prev_ttc, 'vat_centimes', v_cum_vat - v_prev_vat,
          'vat_rate_bp', pl.vat_rate_bp, 'receipt_line_id', v_ids[i])));
        v_prev_ttc := v_cum_ttc;
        v_prev_vat := v_cum_vat;
      END LOOP;
    END LOOP;
    RETURN v_out;
  END
  $$;

-- purchases.draft (+ purchases.view with an order). See the header (4).
CREATE FUNCTION app.propose_supplier_bill_once(p_event uuid, p_file_id uuid, p_kind app.payable_kind, p_header jsonb, p_lines jsonb,
                                               p_po_id uuid)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v uuid;
    h text;
    po public.purchase_orders;
    v_lines jsonb;
    v_header jsonb;
  BEGIN
    IF p_po_id IS NULL THEN
      RETURN app.propose_supplier_bill_once(p_event, p_file_id, p_kind, p_header, p_lines);
    END IF;
    PERFORM app.require_permission('purchases.draft');
    PERFORM app.require_permission('purchases.view');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_file_id, p_kind, p_header, p_lines, p_po_id)::text);
    v := app._event_begin(p_event, 'bill_propose', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF p_kind IS DISTINCT FROM 'invoice' OR p_header IS NULL OR jsonb_typeof(p_header) <> 'object'
       OR p_lines IS NULL OR p_lines <> '[]'::jsonb THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._json_keys(p_header, ARRAY['supplier_id', 'supplier_ref', 'invoice_date', 'due_date', 'total_centimes',
                                           'vat_centimes', 'corrects_id']);
    IF p_file_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.files f WHERE f.company_id = c AND f.id = p_file_id AND f.kind = 'document') THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_file_id IS NOT NULL AND app._file_in_use(c, 'file:' || p_file_id::text, NULL) THEN
      RAISE EXCEPTION 'file_in_use';
    END IF;
    IF EXISTS (SELECT 1 FROM public.supplier_invoices s WHERE s.company_id = c AND s.client_event_id = p_event) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO po FROM public.purchase_orders o WHERE o.company_id = c AND o.id = p_po_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF po.status = 'draft' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF app._j_uuid(p_header, 'supplier_id') IS DISTINCT FROM po.supplier_id OR app._j_uuid(p_header, 'corrects_id') IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_lines := app._po_bill_lines(p_po_id);
    IF jsonb_array_length(v_lines) = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    v_header := p_header;
    IF app._j_bigint(p_header, 'total_centimes') IS NULL AND app._j_bigint(p_header, 'vat_centimes') IS NULL THEN
      v_header := v_header || jsonb_build_object(
        'total_centimes', (SELECT sum((e ->> 'line_total_centimes')::bigint) FROM jsonb_array_elements(v_lines) e),
        'vat_centimes', (SELECT sum((e ->> 'vat_centimes')::bigint) FROM jsonb_array_elements(v_lines) e));
    END IF;
    v := app.propose_supplier_invoice(p_event, CASE WHEN p_file_id IS NULL THEN NULL ELSE 'file:' || p_file_id::text END, NULL,
                                      v_header, v_lines, 'invoice');
    RETURN app._event_end(p_event, 'bill_propose', h, v);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6b. One order lock for every bill path that names receipt lines (review fix)
-- ---------------------------------------------------------------------------------------------
-- What an order has left to bill is read under its row lock (app.propose_supplier_bill_once with an
-- order). Every other path that adds or changes a bill line on a receipt line of an order takes the
-- same lock first, so two bills can never both count the same received quantity:
--   * BEFORE INSERT / UPDATE OF receipt_line_id on supplier_invoice_lines (proposals by hand or by
--     photo, app.update_supplier_invoice, the bill from an order itself: already held, no wait);
--   * app.confirm_supplier_invoice (0030 body, restated word for word with one line added after the
--     status check): the orders of all its receipt lines, before the over_invoiced check.
-- Lock order: bill row -> orders (by id) -> what 0030 locks next. The bill from an order locks the order
-- and then only inserts a NEW bill, so the two orders cannot cross.

-- Internal: locks (FOR UPDATE, by id) the orders whose lines the receipt lines point at — of bill p_invoice
-- (all its lines), or of the one receipt line p_receipt_line.
CREATE FUNCTION app._lock_bill_orders(p_invoice uuid, p_receipt_line uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM 1 FROM public.purchase_orders o
     WHERE o.id IN (
             SELECT pl.purchase_order_id
               FROM public.receipt_lines rl
               JOIN public.purchase_order_lines pl ON pl.id = rl.po_line_id
              WHERE rl.id = p_receipt_line
                 OR rl.id IN (SELECT il.receipt_line_id FROM public.supplier_invoice_lines il
                               WHERE p_invoice IS NOT NULL AND il.supplier_invoice_id = p_invoice))
     ORDER BY o.id
       FOR UPDATE;
  END
  $$;

CREATE FUNCTION app.tg_bill_line_order_lock() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NEW.receipt_line_id IS NOT NULL THEN
      PERFORM app._lock_bill_orders(NULL, NEW.receipt_line_id);
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER supplier_invoice_lines_order_lock BEFORE INSERT OR UPDATE OF receipt_line_id ON public.supplier_invoice_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_bill_line_order_lock();

CREATE OR REPLACE FUNCTION app.confirm_supplier_invoice(p_id uuid, p_receive_location_id uuid DEFAULT NULL) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_basis app.cost_basis;
    s public.supplier_invoices%ROWTYPE;
    l public.supplier_invoice_lines%ROWTYPE;
    rl public.receipt_lines%ROWTYPE;
    v_location uuid;
    v_sum bigint;
    v_vat bigint;
    v_nulls integer;
    v_n integer;
    v_corrected_total bigint;
    v_credited bigint;
    v_rc_status app.receipt_status;
    v_rc_supplier uuid;
    v_tracks boolean;
    v_qty_base numeric(14,3);
    v_received numeric;
    v_this numeric;
    v_year integer;
    v_number integer;
    v_receipt uuid;
    v_rline uuid;
    v_rpos integer := 0;
    v_rvalue bigint;
    v_receipt_value bigint;
    v_invoice_value bigint;
    v_diff bigint;
    v_posted bigint;
    v_unposted bigint;
    v_unposted_reason text;
    v_onhand numeric;
    v_item_value bigint;
    v_move uuid;
    v_matched uuid[];
  BEGIN
    PERFORM app.require_permission('purchases.post');
    v_company := app.current_company_id();
    SELECT * INTO s FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF s.status NOT IN ('proposed', 'needs_check') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    -- 0099: the orders behind its receipt lines, the lock app._po_bill_lines' callers take (ids in order).
    PERFORM app._lock_bill_orders(s.id, NULL);
    IF p_receive_location_id IS NOT NULL THEN
      SELECT x.id INTO v_location FROM public.locations x WHERE x.company_id = v_company AND x.id = p_receive_location_id;
      IF v_location IS NULL THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    ELSE
      SELECT x.id INTO v_location FROM public.locations x WHERE x.company_id = v_company AND x.is_default;
    END IF;

    -- Header checks.
    IF s.supplier_id IS NULL OR s.supplier_ref IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF s.invoice_date IS NULL OR s.invoice_date > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    SELECT count(*), sum(x.line_total_centimes), sum(x.vat_centimes),
           count(*) FILTER (WHERE x.line_total_centimes IS NULL OR x.vat_centimes IS NULL)
      INTO v_n, v_sum, v_vat, v_nulls
      FROM public.supplier_invoice_lines x WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id;
    IF v_n = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    IF s.total_centimes IS NULL OR s.vat_centimes IS NULL OR v_nulls > 0
       OR v_sum <> s.total_centimes OR v_vat <> s.vat_centimes THEN
      RAISE EXCEPTION 'totals_mismatch';
    END IF;
    IF EXISTS (
         SELECT 1 FROM public.supplier_invoices d
          WHERE d.company_id = v_company AND d.supplier_id = s.supplier_id AND d.kind = s.kind AND d.status = 'confirmed'
            AND d.id <> s.id AND lower(btrim(d.supplier_ref)) = lower(btrim(s.supplier_ref))) THEN
      RAISE EXCEPTION 'duplicate_document';
    END IF;
    IF s.corrects_id IS NOT NULL THEN
      SELECT x.total_centimes INTO v_corrected_total FROM public.supplier_invoices x
       WHERE x.company_id = v_company AND x.id = s.corrects_id AND x.kind = 'invoice' AND x.status = 'confirmed'
         AND x.supplier_id = s.supplier_id
         FOR UPDATE;
      IF v_corrected_total IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      SELECT coalesce(sum(x.total_centimes), 0) INTO v_credited FROM public.supplier_invoices x
       WHERE x.company_id = v_company AND x.corrects_id = s.corrects_id AND x.status = 'confirmed';
      IF v_credited + s.total_centimes > v_corrected_total THEN
        RAISE EXCEPTION 'over_credit';
      END IF;
    END IF;

    -- Line checks (no write yet).
    FOR l IN SELECT * FROM public.supplier_invoice_lines x WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id ORDER BY x.position LOOP
      PERFORM app._require_open_project(l.project_id);
      IF s.kind = 'invoice' AND l.return_qty IS NOT NULL OR s.kind = 'credit_note' AND l.receipt_line_id IS NOT NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF l.item_id IS NULL THEN
        CONTINUE;
      END IF;
      SELECT i.tracks_batches INTO v_tracks FROM public.items i WHERE i.company_id = v_company AND i.id = l.item_id;
      IF s.kind = 'invoice' AND l.receipt_line_id IS NOT NULL THEN
        SELECT * INTO rl FROM public.receipt_lines x WHERE x.company_id = v_company AND x.id = l.receipt_line_id;
        SELECT rc.status, rc.supplier_id INTO v_rc_status, v_rc_supplier
          FROM public.receipts rc WHERE rc.company_id = v_company AND rc.id = rl.receipt_id
           FOR SHARE;
        IF v_rc_status IS DISTINCT FROM 'posted' OR v_rc_supplier IS DISTINCT FROM s.supplier_id OR rl.item_id IS DISTINCT FROM l.item_id
           OR rl.stock_movement_id IS NULL THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        -- Serialises two invoices matching the same receipt line.
        PERFORM 1 FROM public.receipt_lines x WHERE x.id = rl.id FOR UPDATE;
        IF l.qty IS NULL OR l.unit_id IS NULL THEN
          RAISE EXCEPTION 'invalid_quantity';
        END IF;
        v_qty_base := app.to_base_qty(l.item_id, l.unit_id, l.qty);
        IF v_qty_base <= 0 THEN
          RAISE EXCEPTION 'invalid_quantity';
        END IF;
        SELECT m.qty_base INTO v_received FROM public.stock_movements m WHERE m.id = rl.stock_movement_id;
        SELECT coalesce(sum(app.to_base_qty(o.item_id, o.unit_id, o.qty)), 0) INTO v_this
          FROM public.supplier_invoice_lines o
         WHERE o.company_id = v_company AND o.supplier_invoice_id = s.id AND o.receipt_line_id = rl.id
           AND o.qty IS NOT NULL AND o.unit_id IS NOT NULL;
        IF app._receipt_line_invoiced_qty(rl.id) + v_this > v_received THEN
          RAISE EXCEPTION 'over_invoiced';
        END IF;
      ELSIF s.kind = 'invoice' OR l.return_qty IS NOT NULL THEN
        -- Received now (invoice) or sent back (credit note): needs a quantity, a conversion, no batch.
        IF coalesce(l.return_qty, l.qty) IS NULL OR l.unit_id IS NULL THEN
          RAISE EXCEPTION 'invalid_quantity';
        END IF;
        v_qty_base := app.to_base_qty(l.item_id, l.unit_id, coalesce(l.return_qty, l.qty));
        IF v_qty_base <= 0 THEN
          RAISE EXCEPTION 'invalid_quantity';
        END IF;
        IF v_tracks THEN
          RAISE EXCEPTION 'batch_required';
        END IF;
        IF v_location IS NULL THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
      END IF;
    END LOOP;

    -- Our number (lock order: document rows -> counters -> item_costs).
    v_year := extract(year FROM app.today())::integer;
    v_number := app.next_document_number(v_company, 'supplier_invoice', v_year);

    -- Effects. First the goods received now (their receipt takes the 'receipt' counter before any
    -- item_costs lock), then the price differences and the returns.
    SELECT coalesce(array_agg(x.id), '{}') INTO v_matched
      FROM public.supplier_invoice_lines x
     WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id AND x.receipt_line_id IS NOT NULL;

    IF s.kind = 'invoice' THEN
      FOR l IN SELECT * FROM public.supplier_invoice_lines x
                WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id AND x.item_id IS NOT NULL
                  AND x.receipt_line_id IS NULL
                ORDER BY x.position LOOP
        IF v_receipt IS NULL THEN
          INSERT INTO public.receipts (company_id, supplier_id, receipt_date, supplier_ref, location_id, drafted_by)
          VALUES (v_company, s.supplier_id, s.invoice_date, s.supplier_ref, v_location, app.current_user_id())
          RETURNING id INTO v_receipt;
        END IF;
        v_rpos := v_rpos + 1;
        INSERT INTO public.receipt_lines (company_id, receipt_id, position, item_id, description, unit_id, qty,
                                          line_total_centimes, vat_centimes)
        VALUES (v_company, v_receipt, v_rpos, l.item_id, l.description, l.unit_id, l.qty, l.line_total_centimes, l.vat_centimes)
        RETURNING id INTO v_rline;
        UPDATE public.supplier_invoice_lines SET receipt_line_id = v_rline WHERE id = l.id;
      END LOOP;
      IF v_receipt IS NOT NULL THEN
        PERFORM app._post_receipt(v_receipt);
        UPDATE public.supplier_invoice_lines il
           SET stock_movement_id = x.stock_movement_id, matched_qty_base = m.qty_base
          FROM public.receipt_lines x JOIN public.stock_movements m ON m.id = x.stock_movement_id
         WHERE x.id = il.receipt_line_id AND x.receipt_id = v_receipt AND il.supplier_invoice_id = s.id;
      END IF;
    END IF;

    SELECT c.cost_basis INTO v_basis FROM public.companies c WHERE c.id = v_company;
    FOR l IN SELECT * FROM public.supplier_invoice_lines x
              WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id AND x.item_id IS NOT NULL
              ORDER BY x.position LOOP
      IF s.kind = 'invoice' AND l.id = ANY (v_matched) THEN
        v_qty_base := app.to_base_qty(l.item_id, l.unit_id, l.qty);
        SELECT m.value_centimes, m.qty_base INTO v_rvalue, v_received
          FROM public.receipt_lines x JOIN public.stock_movements m ON m.id = x.stock_movement_id
         WHERE x.company_id = v_company AND x.id = l.receipt_line_id;
        -- The receipt's value of the quantity invoiced: receipt unit price x invoiced qty.
        v_receipt_value := round(v_rvalue::numeric * v_qty_base / v_received)::bigint;
        v_invoice_value := CASE WHEN v_basis = 'ht' THEN l.line_total_centimes - l.vat_centimes ELSE l.line_total_centimes END;
        v_diff := v_invoice_value - v_receipt_value;
        v_move := NULL;
        v_unposted := NULL;
        v_unposted_reason := NULL;
        IF v_diff <> 0 THEN
          -- Same order as app._post_revaluation: company row (share) -> item_costs.
          PERFORM 1 FROM public.companies c WHERE c.id = v_company FOR SHARE;
          SELECT o_qty, o_value INTO v_onhand, v_item_value FROM app._lock_item_costs(v_company, l.item_id);
          v_posted := round(v_diff::numeric * least(greatest(v_onhand, 0), v_qty_base) / v_qty_base)::bigint;
          IF v_posted <> 0 THEN
            v_move := app._post_revaluation(l.item_id, v_posted, 'supplier_invoice_line', l.id, 'supplier_invoice');
          END IF;
          IF v_move IS NOT NULL THEN
            v_unposted := v_diff - v_posted;
            v_unposted_reason := CASE WHEN v_unposted <> 0 THEN 'consumed' END;
          ELSE
            v_unposted := v_diff;
            v_unposted_reason := CASE WHEN v_posted <> 0 THEN 'negative_value' ELSE 'consumed' END;
          END IF;
        END IF;
        UPDATE public.supplier_invoice_lines
           SET matched_qty_base = v_qty_base,
               price_diff_centimes = v_diff,
               price_diff_posted = CASE WHEN v_diff = 0 THEN NULL ELSE v_move IS NOT NULL END,
               price_diff_unposted_centimes = v_unposted,
               price_diff_unposted_reason = v_unposted_reason,
               stock_movement_id = v_move
         WHERE id = l.id;
      ELSIF s.kind = 'credit_note' AND l.return_qty IS NOT NULL THEN
        v_qty_base := app.to_base_qty(l.item_id, l.unit_id, l.return_qty);
        v_move := app._post_stock_movement(
          l.item_id, v_location, NULL, 'supplier_return', v_qty_base, NULL,
          'supplier_invoice_line', l.id, NULL, now(), 0);
        UPDATE public.supplier_invoice_lines SET stock_movement_id = v_move WHERE id = l.id;
      END IF;
    END LOOP;

    UPDATE public.supplier_invoices
       SET status = 'confirmed', check_reason = NULL, number = v_number, year = v_year,
           decided_by = app.current_user_id(), decided_at = now()
     WHERE id = s.id;
    IF s.ai_proposal_id IS NOT NULL THEN
      UPDATE public.ai_proposals
         SET status = 'confirmed', decided_by = app.current_user_id(), decided_at = now()
       WHERE company_id = v_company AND id = s.ai_proposal_id AND status = 'proposed';
    END IF;
    RETURN v_number;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Owners and grants
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app._clean_supplier_ref(text)',
    'app._po_bill_lines(uuid)',
    'app._po_typed_lines_allowed()',
    'app._po_check_typed(jsonb)',
    'app._lock_bill_orders(uuid,uuid)',
    'app.tg_bill_line_order_lock()'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app.set_purchase_order_supplier_ref(uuid,text)',
    'app.create_purchase_order_once(uuid,uuid,jsonb,date,text)',
    'app.update_purchase_order_once(uuid,uuid,jsonb,date,text)',
    'app.propose_supplier_bill_once(uuid,uuid,app.payable_kind,jsonb,jsonb,uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;
