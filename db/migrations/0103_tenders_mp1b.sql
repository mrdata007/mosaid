-- 0103: Marchés publics step MP1b — the bordereau PDF and the gaps the Marchés web (W10a) found
-- (web/replica-spec/M-MP-00-marches.gaps.md). Number 0103: 0101 is the RH-folder fix (in progress),
-- 0102 is SP1.
--
-- 1. Amounts in words (Ali, open point (a): built). app.number_in_words(n) and app.amount_in_words(c):
--    French words of a whole number and of an amount in centimes, as written on Moroccan public
--    papers ("Arrêté le présent bordereau à la somme de ..."). Pure functions (no table, no
--    permission), granted to app_user: the bordereau PDF uses them now; contracts, décomptes and
--    invoices reuse them later. Rules (traditional spelling, the one of the Moroccan acte
--    d'engagement; no 1990 hyphens between every word):
--      - 21 31 41 51 61 = "vingt et un" ... "soixante et un", 71 = "soixante et onze"; 81 / 91 have no
--        "et": "quatre-vingt-un", "quatre-vingt-onze"; 70 = "soixante-dix", 90 = "quatre-vingt-dix";
--      - "quatre-vingts" and "deux cents" take their s only at the end of the number or before
--        million / milliard (nouns): "quatre-vingts", "deux cents millions", but "quatre-vingt mille",
--        "deux cent mille", "deux cent un", "quatre-vingt-trois";
--      - "mille" never takes an s and has no "un" in front; million / milliard take an s from 2;
--      - an amount that ends on million(s) / milliard(s) says "de dirhams" ("un million de dirhams");
--      - 0 dirham, 1 dirham, 2 dirhams; centimes after "et": "... dirhams et quarante centimes";
--        no centimes -> nothing after the dirhams; less than one dirham -> the centimes alone.
--    Limits: 0 .. 999 999 999 999 999 (whole numbers); a negative amount -> invalid_amount.
-- 2. app.record_activity_states (0057, the list clock in one call per page) restated from the 0057
--    body + 'tender' and 'guarantee' (tenders.view): the tenders list carries activityState.
-- 3. app.marches_check_redo(subject, id): "vérification à refaire" — the current revision was never
--    asked (state none) AND an older revision of the same record was approved. Lets the screens tell
--    "an edit after approval" apart from "never asked" (both are 'none' in app._check_state).
-- 4. app._drive_check_link restated from its only body (0064, grep 0064..0102): a Drive document may
--    now be linked to a 'tender' or a 'guarantee' (the portal receipt goes into the tender's folder
--    LINKED). The record rule is unchanged: app.chatter_require (0068 body) needs tenders.view and
--    the record in the caller's company, and a document linked to a tender is visible only to
--    tenders.view holders (app.drive_doc_visible -> app._chatter_visible, untouched). drive_level
--    (RH root, marches root) is not restated here. The other types without a table stay refused.
-- 5. app.decide_text_check_at(check, approve, note, expected_rev) (QA of the Checker screens): the
--    Checker's page sends the revision it shows; when given and the subject's CURRENT revision differs
--    (tender_bid: tenders.bid_rev, guarantee / company_qualification: rev, locked FOR SHARE so no edit
--    slips in between; any other subject: the check's own subject_rev) -> 'stale', nothing written.
--    Then app.decide_text_check (0100 body, NOT restated: self-approval and every other rule kept).
--    NULL expected_rev = app.decide_text_check exactly as before.

-- ---------------------------------------------------------------------------------------------
-- 1. Amounts in words
-- ---------------------------------------------------------------------------------------------

-- 0 .. 99 (0 -> ''). p_end: nothing but a noun follows (end of the number, or million / milliard),
-- so "quatre-vingts" keeps its s.
CREATE FUNCTION app._fr_words_99(n integer, p_end boolean) RETURNS text
  LANGUAGE plpgsql IMMUTABLE STRICT
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_units text[] := ARRAY['un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf', 'dix', 'onze', 'douze',
                            'treize', 'quatorze', 'quinze', 'seize', 'dix-sept', 'dix-huit', 'dix-neuf'];
    v_tens text[] := ARRAY['dix', 'vingt', 'trente', 'quarante', 'cinquante', 'soixante'];
    t integer := n / 10;
    u integer := n % 10;
  BEGIN
    IF n < 0 OR n > 99 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF n = 0 THEN
      RETURN '';
    END IF;
    IF n < 20 THEN
      RETURN v_units[n];
    END IF;
    IF t <= 6 THEN
      RETURN v_tens[t] || CASE WHEN u = 0 THEN '' WHEN u = 1 THEN ' et un' ELSE '-' || v_units[u] END;
    END IF;
    IF t = 7 THEN
      RETURN 'soixante' || CASE WHEN u = 1 THEN ' et onze' ELSE '-' || v_units[10 + u] END;
    END IF;
    IF t = 8 THEN
      RETURN 'quatre-vingt' || CASE WHEN u = 0 THEN CASE WHEN p_end THEN 's' ELSE '' END ELSE '-' || v_units[u] END;
    END IF;
    RETURN 'quatre-vingt-' || v_units[10 + u];
  END
  $$;

-- 0 .. 999 (0 -> ''). "cent" / "cents" as above.
CREATE FUNCTION app._fr_words_999(n integer, p_end boolean) RETURNS text
  LANGUAGE plpgsql IMMUTABLE STRICT
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    h integer := n / 100;
    r integer := n % 100;
    v_head text;
  BEGIN
    IF n < 0 OR n > 999 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF h = 0 THEN
      RETURN app._fr_words_99(r, p_end);
    END IF;
    v_head := CASE WHEN h = 1 THEN 'cent' ELSE app._fr_words_99(h, false) || ' cent' END;
    IF r = 0 THEN
      RETURN v_head || CASE WHEN h > 1 AND p_end THEN 's' ELSE '' END;
    END IF;
    RETURN v_head || ' ' || app._fr_words_99(r, p_end);
  END
  $$;

-- French words of a whole number 0 .. 999 999 999 999 999 ("zéro" for 0). NULL -> NULL; out of range ->
-- invalid_amount.
CREATE FUNCTION app.number_in_words(p bigint) RETURNS text
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_bn bigint;
    v_mn integer;
    v_th integer;
    v_rest integer;
    v_parts text[] := ARRAY[]::text[];
  BEGIN
    IF p IS NULL THEN
      RETURN NULL;
    END IF;
    IF p < 0 OR p > 999999999999999 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p = 0 THEN
      RETURN 'zéro';
    END IF;
    v_bn := p / 1000000000;
    v_mn := ((p / 1000000) % 1000)::integer;
    v_th := ((p / 1000) % 1000)::integer;
    v_rest := (p % 1000)::integer;
    IF v_bn > 0 THEN
      -- Up to 999 999 milliards: "mille milliards", "deux cent mille milliards" (milliard is a noun:
      -- the last group of its count keeps its plural s).
      v_parts := v_parts || ((CASE WHEN v_bn >= 1000 THEN
                                CASE WHEN v_bn / 1000 = 1 THEN 'mille' ELSE app._fr_words_999((v_bn / 1000)::integer, false) || ' mille' END
                                || CASE WHEN v_bn % 1000 > 0 THEN ' ' || app._fr_words_999((v_bn % 1000)::integer, true) ELSE '' END
                              ELSE app._fr_words_999(v_bn::integer, true) END)
                             || ' milliard' || CASE WHEN v_bn > 1 THEN 's' ELSE '' END);
    END IF;
    IF v_mn > 0 THEN
      v_parts := v_parts || (app._fr_words_999(v_mn, true) || ' million' || CASE WHEN v_mn > 1 THEN 's' ELSE '' END);
    END IF;
    IF v_th > 0 THEN
      v_parts := v_parts || (CASE WHEN v_th = 1 THEN 'mille' ELSE app._fr_words_999(v_th, false) || ' mille' END);
    END IF;
    IF v_rest > 0 THEN
      v_parts := v_parts || app._fr_words_999(v_rest, true);
    END IF;
    RETURN array_to_string(v_parts, ' ');
  END
  $$;

-- An amount in centimes in French words, dirhams then centimes (see the header). NULL -> NULL.
--   100 -> 'un dirham'; 0 -> 'zéro dirham'; 40 -> 'quarante centimes';
--   123456789 -> 'un million deux cent trente-quatre mille cinq cent soixante-sept dirhams et quatre-vingt-neuf centimes';
--   100000000 -> 'un million de dirhams'.
CREATE FUNCTION app.amount_in_words(p_centimes bigint) RETURNS text
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_dh bigint;
    v_ct integer;
    v_words text;
    v_out text;
  BEGIN
    IF p_centimes IS NULL THEN
      RETURN NULL;
    END IF;
    IF p_centimes < 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    v_dh := p_centimes / 100;
    v_ct := (p_centimes % 100)::integer;
    v_words := app.number_in_words(v_dh);
    IF v_dh = 0 AND v_ct > 0 THEN
      v_out := NULL;
    ELSE
      v_out := v_words || CASE WHEN v_dh <= 1 THEN ' dirham'
                               WHEN v_words ~ ' (millions?|milliards?)$' THEN ' de dirhams'
                               ELSE ' dirhams' END;
    END IF;
    IF v_ct > 0 THEN
      v_out := CASE WHEN v_out IS NULL THEN '' ELSE v_out || ' et ' END
               || app.number_in_words(v_ct) || CASE WHEN v_ct = 1 THEN ' centime' ELSE ' centimes' END;
    END IF;
    RETURN v_out;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. The list clock: app.record_activity_states, 0057 body + tender / guarantee (tenders.view)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.record_activity_states(p_type app.chatter_record_type, p_ids uuid[])
  RETURNS TABLE (record_id uuid, activity_state text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid := app.current_company_id();
    v_code text;
  BEGIN
    IF c IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF p_type IS NULL OR p_ids IS NULL OR cardinality(p_ids) > 1000 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_code := CASE p_type
                WHEN 'quote' THEN 'sales.view' WHEN 'sales_order' THEN 'sales.view'
                WHEN 'delivery_note' THEN 'sales.view' WHEN 'invoice' THEN 'sales.view'
                WHEN 'customer' THEN 'partners.view' WHEN 'supplier' THEN 'partners.view'
                WHEN 'purchase_order' THEN 'purchases.view' WHEN 'receipt' THEN 'purchases.view'
                WHEN 'supplier_invoice' THEN 'purchases.view'
                WHEN 'expense' THEN 'expenses.view' WHEN 'project' THEN 'projects.manage' WHEN 'employee' THEN 'employees.view'
                WHEN 'tender' THEN 'tenders.view' WHEN 'guarantee' THEN 'tenders.view'
              END;
    IF v_code IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- Once for the whole page (forbidden_role without it).
    PERFORM app.require_permission(v_code);
    RETURN QUERY
      WITH ids AS (
        SELECT DISTINCT u.id FROM unnest(p_ids) AS u(id) WHERE u.id IS NOT NULL
      ),
      known AS (
        SELECT i.id FROM ids i
         WHERE CASE p_type
                 WHEN 'quote' THEN EXISTS (SELECT 1 FROM public.quotes x WHERE x.company_id = c AND x.id = i.id)
                 WHEN 'sales_order' THEN EXISTS (SELECT 1 FROM public.sales_orders x WHERE x.company_id = c AND x.id = i.id)
                 WHEN 'delivery_note' THEN EXISTS (SELECT 1 FROM public.delivery_notes x WHERE x.company_id = c AND x.id = i.id)
                 WHEN 'invoice' THEN EXISTS (SELECT 1 FROM public.invoices x WHERE x.company_id = c AND x.id = i.id)
                 WHEN 'customer' THEN EXISTS (SELECT 1 FROM public.customers x WHERE x.company_id = c AND x.id = i.id)
                 WHEN 'supplier' THEN EXISTS (SELECT 1 FROM public.suppliers x WHERE x.company_id = c AND x.id = i.id)
                 WHEN 'purchase_order' THEN EXISTS (SELECT 1 FROM public.purchase_orders x WHERE x.company_id = c AND x.id = i.id)
                 WHEN 'receipt' THEN EXISTS (SELECT 1 FROM public.receipts x WHERE x.company_id = c AND x.id = i.id)
                 WHEN 'supplier_invoice' THEN EXISTS (SELECT 1 FROM public.supplier_invoices x WHERE x.company_id = c AND x.id = i.id)
                 WHEN 'expense' THEN EXISTS (SELECT 1 FROM public.expenses x WHERE x.company_id = c AND x.id = i.id)
                 WHEN 'project' THEN EXISTS (SELECT 1 FROM public.projects x WHERE x.company_id = c AND x.id = i.id)
                 WHEN 'employee' THEN EXISTS (SELECT 1 FROM public.employees x WHERE x.company_id = c AND x.id = i.id)
                 WHEN 'tender' THEN EXISTS (SELECT 1 FROM public.tenders x WHERE x.company_id = c AND x.id = i.id)
                 WHEN 'guarantee' THEN EXISTS (SELECT 1 FROM public.guarantees x WHERE x.company_id = c AND x.id = i.id)
                 ELSE false
               END
      ),
      worst AS (
        SELECT a.record_id AS rid,
               min(CASE app._due_state(a.due_date) WHEN 'overdue' THEN 1 WHEN 'today' THEN 2 ELSE 3 END) AS w
          FROM public.record_activities a
         WHERE a.company_id = c AND a.record_type = p_type AND a.record_id = ANY (p_ids) AND a.state = 'planned'
         GROUP BY a.record_id
      )
      SELECT k.id, CASE w.w WHEN 1 THEN 'overdue' WHEN 2 THEN 'today' WHEN 3 THEN 'planned' ELSE 'none' END
        FROM known k LEFT JOIN worst w ON w.rid = k.id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. "Vérification à refaire"
-- ---------------------------------------------------------------------------------------------

-- tenders.view. true = the current revision of the bid / guarantee / qualification row has no check
-- (state none) and an OLDER revision was approved: an edit after the approval, the Checker must look
-- again. false otherwise (never asked, waiting, approved, rejected); NULL for an unknown id.
CREATE FUNCTION app.marches_check_redo(p_subject_type text, p_id uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_rev integer;
  BEGIN
    PERFORM app.require_permission('tenders.view');
    IF p_subject_type = 'guarantee' THEN
      SELECT x.rev INTO v_rev FROM public.guarantees x WHERE x.company_id = c AND x.id = p_id;
    ELSIF p_subject_type = 'company_qualification' THEN
      SELECT x.rev INTO v_rev FROM public.company_qualifications x WHERE x.company_id = c AND x.id = p_id;
    ELSIF p_subject_type = 'tender_bid' THEN
      SELECT x.bid_rev INTO v_rev FROM public.tenders x WHERE x.company_id = c AND x.id = p_id;
    ELSE
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_rev IS NULL THEN
      RETURN NULL;
    END IF;
    RETURN app._check_state(p_subject_type, p_id, v_rev) = 'none'
       AND EXISTS (SELECT 1 FROM public.text_checks k
                    WHERE k.company_id = c AND k.subject_type = p_subject_type AND k.subject_id = p_id
                      AND k.subject_rev < v_rev AND k.status = 'approved');
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Drive links to a tender / a guarantee: app._drive_check_link, 0064 body (its only one) with
--    'tender' and 'guarantee' taken out of the refused list
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._drive_check_link(p_type app.chatter_record_type, p_id uuid) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF (p_type IS NULL) <> (p_id IS NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_type IS NULL THEN
      RETURN;
    END IF;
    IF p_type IN ('drive_document', 'project_task', 'opportunity', 'public_contract', 'decompte', 'inbox_item') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app.chatter_require(p_type, p_id, false);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. A decision against the revision the Checker saw
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.decide_text_check_at(p_check_id uuid, p_approve boolean, p_note text, p_expected_rev integer) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_type text;
    v_subject uuid;
    v_asked integer;
    v_rev integer;
  BEGIN
    PERFORM app.require_permission('text.check');
    IF p_expected_rev IS NOT NULL THEN
      SELECT k.subject_type, k.subject_id, k.subject_rev INTO v_type, v_subject, v_asked
        FROM public.text_checks k WHERE k.company_id = c AND k.id = p_check_id;
      IF FOUND THEN
        IF v_type = 'tender_bid' THEN
          SELECT x.bid_rev INTO v_rev FROM public.tenders x WHERE x.company_id = c AND x.id = v_subject FOR SHARE;
        ELSIF v_type = 'guarantee' THEN
          SELECT x.rev INTO v_rev FROM public.guarantees x WHERE x.company_id = c AND x.id = v_subject FOR SHARE;
        ELSIF v_type = 'company_qualification' THEN
          SELECT x.rev INTO v_rev FROM public.company_qualifications x WHERE x.company_id = c AND x.id = v_subject FOR SHARE;
        ELSE
          v_rev := v_asked;
        END IF;
        IF v_rev IS DISTINCT FROM p_expected_rev THEN
          RAISE EXCEPTION 'stale';
        END IF;
      END IF;
      -- Unknown / another company's check: app.decide_text_check answers not_found as before.
    END IF;
    PERFORM app.decide_text_check(p_check_id, p_approve, p_note);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Ownership and EXECUTE grants (record_activity_states and _drive_check_link keep theirs: CREATE
--    OR REPLACE does not change them)
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  -- The two word helpers are pure (no table) and run as the caller of number_in_words: granted too.
  FOREACH f IN ARRAY ARRAY['app._fr_words_99(integer, boolean)', 'app._fr_words_999(integer, boolean)', 'app.number_in_words(bigint)', 'app.amount_in_words(bigint)', 'app.marches_check_redo(text, uuid)',
                           'app.decide_text_check_at(uuid, boolean, text, integer)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;
