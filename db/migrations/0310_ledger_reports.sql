-- 0240: ledger reports (plan docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md, Task 12; normal review, the accountant signs the layout).
--
-- Read functions over ledger_lines, all SECURITY DEFINER, STABLE, permission ledger.view, company filtered inside:
--   app.ledger_trial_balance(p_from, p_to, p_level)             balance generale
--   app.ledger_account_lines(account, from, to, after, limit)   grand livre with running balance, text cursor
--   app.ledger_entries_list(journal, from, to, after, limit)    journal / livre-journal listing (journal NULL = all, legal-number order)
--   app.ledger_entry(id)                                        one entry with its lines (jsonb)
--   app.ledger_partner_lines(kind, partner, from, to)           livre des tiers, running balance
--   app.ledger_balance_sheet(as_of), app.ledger_cpc(from, to)   bilan and CPC working views from cgnc_report_lines
-- None of them locks, writes or creates a row (no FOR SHARE, no lazy year creation): they run in READ ONLY
-- transactions. They use the two indexes of 0230 (company, account, entry_date) and (company, entry).
--
-- AS-OF RULES (D5 / D7):
--  * Balance-sheet classes (1-5, 8) are cumulative from the first entry (books_start); classes 6 and 7 count
--    from the start of the fiscal year of the period start (bilan: of the as-of date).
--  * The yearly a-nouveaux PAIR is left out of every balance and movement: the zeroing entry of the last day
--    and the opening entry of the first day (journal AN). A balance carries over unchanged and is the "opening
--    of the year" by itself; the pair would only add and remove the same amount. The pair is: origin
--    'carry_forward' (either entry), or origin 'opening' in journal AN dated on the first day of a fiscal year
--    after books_start. The go-live opening (origin 'opening', dated books_start) is NOT the pair: it counts.
--    The livre-journal listing and ledger_entry show every entry, the pair included (legal record).
--  * Closing entries (origin 'closing') count in the trial balance and the bilan (1191 / 1199 carries a closed
--    year's result; a closed year's classes 6 and 7 net to zero) and are left out of the CPC.
--  * The result of years that have no closing entry is the bilan line "resultat des exercices non clotures"
--    (and a row RNC in the trial balance, so debits still equal credits).
--  * Partner accounts are never netted: per customer / supplier, a balance on the wrong side moves to its mirror
--    line of the bilan (customer credit -> 442, supplier debit -> 341 ...). Bank accounts with a credit balance
--    show on 554. The opening account 8900 shows on its own line while it is not zero.
-- [Verify] the bilan / CPC layout (cgnc_report_lines) with the accountant: working views, not the official
-- liasse fiscale forms.

-- ---------------------------------------------------------------------------------------------
-- 1. cgnc_report_lines (global reference, like cgnc_accounts: RLS on, no policy, no grant to app_user)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.cgnc_report_lines (
  statement text NOT NULL CHECK (statement IN ('bilan_actif', 'bilan_passif', 'cpc')),
  ord       integer NOT NULL CHECK (ord > 0),
  label     text NOT NULL CHECK (label = btrim(label) AND length(label) BETWEEN 1 AND 200),
  -- line: sum of the pieces matched by prefixes; subtotal / total: calc over earlier ords;
  -- unmapped: pieces no line matched; result_current / result_prior: bilan result lines (computed)
  kind      text NOT NULL CHECK (kind IN ('line', 'subtotal', 'total', 'unmapped', 'result_current', 'result_prior')),
  -- orientation of the amount: actif / charge = debit - credit; passif / produit = credit - debit
  side      text NOT NULL CHECK (side IN ('actif', 'passif', 'produit', 'charge')),
  -- which pieces a line takes: debit balances only, credit balances only, or both
  mode      text NOT NULL DEFAULT 'any' CHECK (mode IN ('debit', 'credit', 'any')),
  prefixes  text[] NOT NULL DEFAULT '{}',
  calc      jsonb,
  hide_zero boolean NOT NULL DEFAULT false,
  PRIMARY KEY (statement, ord),
  CHECK ((kind IN ('subtotal', 'total')) = (calc IS NOT NULL))
);
ALTER TABLE public.cgnc_report_lines OWNER TO app_owner;
ALTER TABLE public.cgnc_report_lines ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER cgnc_report_lines_immutable BEFORE UPDATE OR DELETE ON public.cgnc_report_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_cgnc_immutable();

INSERT INTO public.cgnc_report_lines (statement, ord, label, kind, side, mode, prefixes, calc, hide_zero) VALUES
  -- Bilan, actif (net values: the contra lines carry the amortisations and provisions as negatives)
  ('bilan_actif', 10, 'Immobilisation en non-valeurs', 'line', 'actif', 'debit', '{21}', NULL, false),
  ('bilan_actif', 11, 'Immobilisations incorporelles', 'line', 'actif', 'debit', '{22}', NULL, false),
  ('bilan_actif', 12, 'Immobilisations corporelles', 'line', 'actif', 'debit', '{23}', NULL, false),
  ('bilan_actif', 13, 'Immobilisations financières', 'line', 'actif', 'debit', '{24,25}', NULL, false),
  ('bilan_actif', 14, 'Écarts de conversion actif (financement permanent)', 'line', 'actif', 'debit', '{27}', NULL, false),
  ('bilan_actif', 15, '(-) Amortissements des immobilisations', 'line', 'actif', 'credit', '{28}', NULL, false),
  ('bilan_actif', 16, '(-) Provisions pour dépréciation des immobilisations', 'line', 'actif', 'credit', '{29}', NULL, false),
  ('bilan_actif', 19, 'Total actif immobilisé', 'subtotal', 'actif', 'any', '{}', '[[10,1],[11,1],[12,1],[13,1],[14,1],[15,1],[16,1]]', false),
  ('bilan_actif', 20, 'Stocks', 'line', 'actif', 'debit', '{31}', NULL, false),
  ('bilan_actif', 21, 'Créances de l''actif circulant', 'line', 'actif', 'debit', '{34}', NULL, false),
  ('bilan_actif', 22, 'Titres et valeurs de placement', 'line', 'actif', 'debit', '{35}', NULL, false),
  ('bilan_actif', 23, 'Écarts de conversion actif (éléments circulants)', 'line', 'actif', 'debit', '{37}', NULL, false),
  ('bilan_actif', 24, '(-) Provisions pour dépréciation de l''actif circulant', 'line', 'actif', 'credit', '{39}', NULL, false),
  ('bilan_actif', 29, 'Total actif circulant', 'subtotal', 'actif', 'any', '{}', '[[20,1],[21,1],[22,1],[23,1],[24,1]]', false),
  ('bilan_actif', 30, 'Chèques et valeurs à encaisser', 'line', 'actif', 'debit', '{511}', NULL, false),
  ('bilan_actif', 31, 'Banques, trésorerie générale et chèques postaux', 'line', 'actif', 'debit', '{514}', NULL, false),
  ('bilan_actif', 32, 'Caisses, régies d''avances et accréditifs', 'line', 'actif', 'debit', '{516}', NULL, false),
  ('bilan_actif', 33, '(-) Chèques émis non débités', 'line', 'actif', 'credit', '{51419}', NULL, false),
  ('bilan_actif', 34, '(-) Provisions pour dépréciation des comptes de trésorerie', 'line', 'actif', 'credit', '{59}', NULL, false),
  ('bilan_actif', 39, 'Total trésorerie actif', 'subtotal', 'actif', 'any', '{}', '[[30,1],[31,1],[32,1],[33,1],[34,1]]', false),
  ('bilan_actif', 80, 'Soldes débiteurs à classer', 'unmapped', 'actif', 'any', '{}', NULL, true),
  ('bilan_actif', 90, 'TOTAL ACTIF', 'total', 'actif', 'any', '{}', '[[19,1],[29,1],[39,1],[80,1]]', false),
  -- Bilan, passif
  ('bilan_passif', 10, 'Capital social ou personnel', 'line', 'passif', 'any', '{111}', NULL, false),
  ('bilan_passif', 11, 'Primes d''émission, de fusion et d''apport', 'line', 'passif', 'any', '{112}', NULL, false),
  ('bilan_passif', 12, 'Écarts de réévaluation', 'line', 'passif', 'any', '{113}', NULL, false),
  ('bilan_passif', 13, 'Réserve légale', 'line', 'passif', 'any', '{114}', NULL, false),
  ('bilan_passif', 14, 'Autres réserves', 'line', 'passif', 'any', '{115}', NULL, false),
  ('bilan_passif', 15, 'Report à nouveau', 'line', 'passif', 'any', '{116}', NULL, false),
  ('bilan_passif', 16, 'Résultats nets en instance d''affectation', 'line', 'passif', 'any', '{118}', NULL, false),
  ('bilan_passif', 17, 'Résultat net des exercices clôturés', 'line', 'passif', 'any', '{119}', NULL, false),
  ('bilan_passif', 18, 'Résultat de l''exercice en cours', 'result_current', 'passif', 'any', '{}', NULL, false),
  ('bilan_passif', 19, 'Résultat des exercices non clôturés', 'result_prior', 'passif', 'any', '{}', NULL, true),
  ('bilan_passif', 20, 'Total capitaux propres', 'subtotal', 'passif', 'any', '{}', '[[10,1],[11,1],[12,1],[13,1],[14,1],[15,1],[16,1],[17,1],[18,1],[19,1]]', false),
  ('bilan_passif', 21, 'Subventions d''investissement', 'line', 'passif', 'any', '{131}', NULL, false),
  ('bilan_passif', 22, 'Provisions réglementées', 'line', 'passif', 'any', '{135}', NULL, false),
  ('bilan_passif', 26, 'Écart d''ouverture', 'line', 'passif', 'any', '{8900}', NULL, true),
  ('bilan_passif', 29, 'Total capitaux propres et assimilés', 'subtotal', 'passif', 'any', '{}', '[[20,1],[21,1],[22,1],[26,1]]', false),
  ('bilan_passif', 30, 'Dettes de financement', 'line', 'passif', 'any', '{14}', NULL, false),
  ('bilan_passif', 31, 'Provisions durables pour risques et charges', 'line', 'passif', 'any', '{15}', NULL, false),
  ('bilan_passif', 32, 'Comptes de liaison des établissements et succursales', 'line', 'passif', 'any', '{16}', NULL, false),
  ('bilan_passif', 33, 'Écarts de conversion passif (financement permanent)', 'line', 'passif', 'any', '{17}', NULL, false),
  ('bilan_passif', 39, 'Total financement permanent', 'subtotal', 'passif', 'any', '{}', '[[29,1],[30,1],[31,1],[32,1],[33,1]]', false),
  ('bilan_passif', 40, 'Fournisseurs et comptes rattachés', 'line', 'passif', 'credit', '{441}', NULL, false),
  ('bilan_passif', 41, 'Clients créditeurs, avances et acomptes', 'line', 'passif', 'credit', '{442}', NULL, false),
  ('bilan_passif', 42, 'Personnel - créditeur', 'line', 'passif', 'credit', '{443}', NULL, false),
  ('bilan_passif', 43, 'Organismes sociaux', 'line', 'passif', 'credit', '{444}', NULL, false),
  ('bilan_passif', 44, 'État - créditeur', 'line', 'passif', 'credit', '{445}', NULL, false),
  ('bilan_passif', 45, 'Comptes d''associés - créditeurs', 'line', 'passif', 'credit', '{446}', NULL, false),
  ('bilan_passif', 46, 'Autres créanciers', 'line', 'passif', 'credit', '{448}', NULL, false),
  ('bilan_passif', 47, 'Comptes de régularisation - passif', 'line', 'passif', 'credit', '{449}', NULL, false),
  ('bilan_passif', 48, 'Autres provisions pour risques et charges', 'line', 'passif', 'credit', '{45}', NULL, false),
  ('bilan_passif', 49, 'Écarts de conversion passif (éléments circulants)', 'line', 'passif', 'credit', '{47}', NULL, false),
  ('bilan_passif', 50, 'Total passif circulant', 'subtotal', 'passif', 'any', '{}', '[[40,1],[41,1],[42,1],[43,1],[44,1],[45,1],[46,1],[47,1],[48,1],[49,1]]', false),
  ('bilan_passif', 60, 'Crédits d''escompte', 'line', 'passif', 'credit', '{552}', NULL, false),
  ('bilan_passif', 61, 'Crédits de trésorerie', 'line', 'passif', 'credit', '{553}', NULL, false),
  ('bilan_passif', 62, 'Banques (soldes créditeurs)', 'line', 'passif', 'credit', '{554}', NULL, false),
  ('bilan_passif', 69, 'Total trésorerie passif', 'subtotal', 'passif', 'any', '{}', '[[60,1],[61,1],[62,1]]', false),
  ('bilan_passif', 80, 'Soldes créditeurs à classer', 'unmapped', 'passif', 'any', '{}', NULL, true),
  ('bilan_passif', 90, 'TOTAL PASSIF', 'total', 'passif', 'any', '{}', '[[39,1],[50,1],[69,1],[80,1]]', false),
  -- CPC (produits and charges by nature; the standard result lines)
  ('cpc', 5, 'Non classé (produits - charges)', 'unmapped', 'produit', 'any', '{}', NULL, true),
  ('cpc', 10, 'Ventes de marchandises', 'line', 'produit', 'any', '{711}', NULL, false),
  ('cpc', 11, 'Ventes de biens et services produits', 'line', 'produit', 'any', '{712}', NULL, false),
  ('cpc', 12, 'Variation des stocks de produits', 'line', 'produit', 'any', '{713}', NULL, false),
  ('cpc', 13, 'Immobilisations produites par l''entreprise pour elle-même', 'line', 'produit', 'any', '{714}', NULL, false),
  ('cpc', 14, 'Subventions d''exploitation', 'line', 'produit', 'any', '{716}', NULL, false),
  ('cpc', 15, 'Autres produits d''exploitation', 'line', 'produit', 'any', '{718}', NULL, false),
  ('cpc', 16, 'Reprises d''exploitation, transferts de charges', 'line', 'produit', 'any', '{719}', NULL, false),
  ('cpc', 19, 'I. Produits d''exploitation', 'subtotal', 'produit', 'any', '{}', '[[10,1],[11,1],[12,1],[13,1],[14,1],[15,1],[16,1]]', false),
  ('cpc', 20, 'Achats revendus de marchandises', 'line', 'charge', 'any', '{611}', NULL, false),
  ('cpc', 21, 'Achats consommés de matières et de fournitures', 'line', 'charge', 'any', '{612}', NULL, false),
  ('cpc', 22, 'Autres charges externes', 'line', 'charge', 'any', '{613,614}', NULL, false),
  ('cpc', 23, 'Impôts et taxes', 'line', 'charge', 'any', '{616}', NULL, false),
  ('cpc', 24, 'Charges de personnel', 'line', 'charge', 'any', '{617}', NULL, false),
  ('cpc', 25, 'Autres charges d''exploitation', 'line', 'charge', 'any', '{618}', NULL, false),
  ('cpc', 26, 'Dotations d''exploitation', 'line', 'charge', 'any', '{619}', NULL, false),
  ('cpc', 29, 'II. Charges d''exploitation', 'subtotal', 'charge', 'any', '{}', '[[20,1],[21,1],[22,1],[23,1],[24,1],[25,1],[26,1]]', false),
  ('cpc', 30, 'III. Résultat d''exploitation (I - II)', 'subtotal', 'produit', 'any', '{}', '[[19,1],[29,-1]]', false),
  ('cpc', 31, 'Produits financiers', 'line', 'produit', 'any', '{73}', NULL, false),
  ('cpc', 32, 'IV. Total produits financiers', 'subtotal', 'produit', 'any', '{}', '[[31,1]]', false),
  ('cpc', 33, 'Charges financières', 'line', 'charge', 'any', '{63}', NULL, false),
  ('cpc', 34, 'V. Total charges financières', 'subtotal', 'charge', 'any', '{}', '[[33,1]]', false),
  ('cpc', 35, 'VI. Résultat financier (IV - V)', 'subtotal', 'produit', 'any', '{}', '[[32,1],[34,-1]]', false),
  ('cpc', 36, 'VII. Résultat courant (III + VI)', 'subtotal', 'produit', 'any', '{}', '[[30,1],[35,1]]', false),
  ('cpc', 40, 'Produits non courants', 'line', 'produit', 'any', '{75}', NULL, false),
  ('cpc', 41, 'VIII. Total produits non courants', 'subtotal', 'produit', 'any', '{}', '[[40,1]]', false),
  ('cpc', 42, 'Charges non courantes', 'line', 'charge', 'any', '{65}', NULL, false),
  ('cpc', 43, 'IX. Total charges non courantes', 'subtotal', 'charge', 'any', '{}', '[[42,1]]', false),
  ('cpc', 44, 'X. Résultat non courant (VIII - IX)', 'subtotal', 'produit', 'any', '{}', '[[41,1],[43,-1]]', false),
  ('cpc', 45, 'XI. Résultat avant impôts (VII + X)', 'subtotal', 'produit', 'any', '{}', '[[36,1],[44,1],[5,1]]', false),
  ('cpc', 46, 'Impôts sur les résultats', 'line', 'charge', 'any', '{67}', NULL, false),
  ('cpc', 47, 'XII. Résultat net (XI - impôts)', 'total', 'produit', 'any', '{}', '[[45,1],[46,-1]]', false);

-- ---------------------------------------------------------------------------------------------
-- 2. Internal helpers (not granted to app_user)
-- ---------------------------------------------------------------------------------------------

-- Is this entry one of the yearly a-nouveaux pair (see the header)? SQL, so the planner can inline it.
CREATE FUNCTION app._ledger_is_pair(p_company uuid, p_origin text, p_journal text, p_date date) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$
    SELECT p_origin = 'carry_forward'
        OR (p_origin = 'opening' AND p_journal = 'AN'
            AND EXISTS (SELECT 1 FROM public.fiscal_years y WHERE y.company_id = p_company AND y.start_date = p_date)
            AND p_date > coalesce((SELECT s.books_start FROM public.ledger_settings s WHERE s.company_id = p_company), '-infinity'::date))
  $$;

-- Every line of the company with its entry, journal and account facts, and the pair flag. Filter outside.
CREATE FUNCTION app._ledger_rep_lines(p_company uuid)
  RETURNS TABLE (entry_id uuid, line_id uuid, line_no integer, seq bigint, entry_date date, journal text, origin text,
                 number integer, account_id uuid, code text, partner_kind text, customer_id uuid, supplier_id uuid,
                 debit bigint, credit bigint, label text, pair boolean)
  LANGUAGE sql STABLE
  AS $$
    SELECT l.entry_id, l.id, l.line_no, e.seq, l.entry_date, j.code, e.origin, e.number, l.account_id, a.code, a.partner_kind,
           l.customer_id, l.supplier_id, l.debit_centimes, l.credit_centimes, l.label,
           app._ledger_is_pair(l.company_id, e.origin, j.code, e.entry_date)
      FROM public.ledger_lines l
      JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
      JOIN public.ledger_journals j ON j.company_id = e.company_id AND j.id = e.journal_id
      JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
     WHERE l.company_id = p_company
  $$;

-- Turns the computed amounts of a statement ({ord: amount}) into its rows: subtotals and totals are summed from
-- the layout's calc (earlier ords only), lines marked hide_zero vanish at zero.
CREATE FUNCTION app._ledger_report_rows(p_statement text, p_amounts jsonb)
  RETURNS TABLE (section text, ord integer, label text, kind text, amount bigint)
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    r      public.cgnc_report_lines;
    v_vals jsonb := '{}'::jsonb;
    v_amt  bigint;
    c      jsonb;
  BEGIN
    FOR r IN SELECT * FROM public.cgnc_report_lines l WHERE l.statement = p_statement ORDER BY l.ord LOOP
      IF r.calc IS NOT NULL THEN
        v_amt := 0;
        FOR c IN SELECT jsonb_array_elements(r.calc) LOOP
          v_amt := v_amt + coalesce((v_vals ->> (c ->> 0))::bigint, 0) * (c ->> 1)::integer;
        END LOOP;
      ELSE
        v_amt := coalesce((p_amounts ->> r.ord::text)::bigint, 0);
      END IF;
      v_vals := v_vals || jsonb_build_object(r.ord::text, v_amt);
      IF r.hide_zero AND v_amt = 0 THEN
        CONTINUE;
      END IF;
      section := r.statement;
      ord := r.ord;
      label := r.label;
      kind := r.kind;
      amount := v_amt;
      RETURN NEXT;
    END LOOP;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Balance generale
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.ledger_trial_balance(p_from date, p_to date, p_level integer DEFAULT NULL)
  RETURNS TABLE (account_code text, account_name text, opening_debit bigint, opening_credit bigint,
                 period_debit bigint, period_credit bigint, closing_debit bigint, closing_credit bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_fsm     integer;
    v_fy      date;
    v_rnc     bigint;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    IF p_from IS NULL OR p_to IS NULL OR p_from > p_to OR (p_level IS NOT NULL AND p_level NOT BETWEEN 1 AND 10) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT s.fiscal_start_month INTO v_fsm FROM public.ledger_settings s WHERE s.company_id = v_company;
    v_fy := app._ledger_year_start(coalesce(v_fsm, 1), p_from);
    -- Result of the years before this one that have no closing entry (nets to 0 once closed).
    SELECT coalesce(sum(x.debit - x.credit), 0) INTO v_rnc
      FROM app._ledger_rep_lines(v_company) x
     WHERE NOT x.pair AND x.entry_date < v_fy AND left(x.code, 1) IN ('6', '7');
    RETURN QUERY
    SELECT q.account_code, q.account_name, q.opening_debit, q.opening_credit, q.period_debit, q.period_credit,
           q.closing_debit, q.closing_credit
      FROM (
        SELECT g.k AS account_code, coalesce(a.name, 'Compte ' || g.k) AS account_name,
               greatest(g.o_net, 0) AS opening_debit, greatest(-g.o_net, 0) AS opening_credit,
               g.pd AS period_debit, g.pc AS period_credit,
               greatest(g.o_net + g.pd - g.pc, 0) AS closing_debit, greatest(-(g.o_net + g.pd - g.pc), 0) AS closing_credit
          FROM (
            SELECT CASE WHEN p_level IS NULL THEN x.code ELSE left(x.code, p_level) END AS k,
                   coalesce(sum(CASE WHEN x.entry_date < p_from AND (x.entry_date >= v_fy OR left(x.code, 1) NOT IN ('6', '7'))
                                     THEN x.debit - x.credit END), 0)::bigint AS o_net,
                   coalesce(sum(CASE WHEN x.entry_date >= p_from THEN x.debit END), 0)::bigint AS pd,
                   coalesce(sum(CASE WHEN x.entry_date >= p_from THEN x.credit END), 0)::bigint AS pc
              FROM app._ledger_rep_lines(v_company) x
             WHERE NOT x.pair AND x.entry_date <= p_to
             GROUP BY 1
          ) g
          LEFT JOIN public.ledger_accounts a ON a.company_id = v_company AND a.code = g.k
         WHERE g.o_net <> 0 OR g.pd <> 0 OR g.pc <> 0
        UNION ALL
        SELECT 'RNC'::text, 'Résultat des exercices non clôturés'::text,
               greatest(v_rnc, 0), greatest(-v_rnc, 0), 0::bigint, 0::bigint, greatest(v_rnc, 0), greatest(-v_rnc, 0)
         WHERE v_rnc <> 0
      ) q
     ORDER BY q.account_code COLLATE "C";
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Grand livre (one account), running balance, exact text cursor
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.ledger_account_lines(p_account_id uuid, p_from date, p_to date, p_after text DEFAULT NULL, p_limit integer DEFAULT 200)
  RETURNS TABLE (row_cursor text, entry_id uuid, line_id uuid, line_no integer, entry_date date, seq bigint, journal text,
                 number integer, label text, debit_centimes bigint, credit_centimes bigint, running_centimes bigint,
                 customer_id uuid, supplier_id uuid)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_code    text;
    v_fsm     integer;
    v_fy      date;
    v_open    bigint;
    v_limit   integer := coalesce(p_limit, 200);
  BEGIN
    PERFORM app.require_permission('ledger.view');
    IF p_from IS NULL OR p_to IS NULL OR p_from > p_to OR v_limit NOT BETWEEN 1 AND 1000
       OR (p_after IS NOT NULL AND p_after !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}\|[0-9]{19}\|[0-9]{6}$') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT a.code INTO v_code FROM public.ledger_accounts a WHERE a.company_id = v_company AND a.id = p_account_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT s.fiscal_start_month INTO v_fsm FROM public.ledger_settings s WHERE s.company_id = v_company;
    v_fy := app._ledger_year_start(coalesce(v_fsm, 1), p_from);
    SELECT coalesce(sum(x.debit - x.credit), 0)::bigint INTO v_open
      FROM app._ledger_rep_lines(v_company) x
     WHERE x.account_id = p_account_id AND NOT x.pair AND x.entry_date < p_from
       AND (left(v_code, 1) NOT IN ('6', '7') OR x.entry_date >= v_fy);
    RETURN QUERY
    WITH k AS (
      SELECT x.*, to_char(x.entry_date, 'YYYY-MM-DD') || '|' || lpad(x.seq::text, 19, '0') || '|' || lpad(x.line_no::text, 6, '0') AS key
        FROM app._ledger_rep_lines(v_company) x
       WHERE x.account_id = p_account_id AND NOT x.pair AND x.entry_date BETWEEN p_from AND p_to
    ), run AS (
      SELECT k.*, v_open + sum(k.debit - k.credit) OVER (ORDER BY k.key COLLATE "C") AS running
        FROM k
    )
    SELECT run.key, run.entry_id, run.line_id, run.line_no, run.entry_date, run.seq, run.journal, run.number, run.label,
           run.debit, run.credit, run.running::bigint, run.customer_id, run.supplier_id
      FROM run
     WHERE p_after IS NULL OR run.key COLLATE "C" > p_after COLLATE "C"
     ORDER BY run.key COLLATE "C"
     LIMIT v_limit;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Journal / livre-journal listing, one entry
-- ---------------------------------------------------------------------------------------------

-- One journal, or (p_journal NULL) every journal in legal-number order: fixed journal order, then fiscal year,
-- then legal number; entries without a number yet (open months) come last in (date, seq) order.
CREATE FUNCTION app.ledger_entries_list(p_journal text, p_from date, p_to date, p_after text DEFAULT NULL, p_limit integer DEFAULT 200)
  RETURNS TABLE (row_cursor text, entry_id uuid, seq bigint, journal text, number integer, fiscal_year_start date,
                 entry_date date, doc_date date, origin text, label text, total_centimes bigint, source_type text,
                 source_id uuid, source_event text, reverses_id uuid, crossed_year boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_limit   integer := coalesce(p_limit, 200);
    v_jid     uuid;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    IF p_from IS NULL OR p_to IS NULL OR p_from > p_to OR v_limit NOT BETWEEN 1 AND 1000
       OR (p_after IS NOT NULL AND p_after !~ '^[0-9]\|[0-9]{4}-[0-9]{2}-[0-9]{2}\|[0-9]{9}\|[0-9]{4}-[0-9]{2}-[0-9]{2}\|[0-9]{19}$') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_journal IS NOT NULL THEN
      SELECT j.id INTO v_jid FROM public.ledger_journals j WHERE j.company_id = v_company AND j.code = p_journal;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    END IF;
    RETURN QUERY
    WITH k AS (
      SELECT e.id AS eid, e.seq AS eseq, j.code AS jcode, e.number AS enumber, y.start_date AS ystart,
             e.entry_date AS edate, e.doc_date AS ddate, e.origin AS eorigin, e.label AS elabel, e.total_centimes AS etotal,
             e.source_type AS stype, e.source_id AS sid, e.source_event AS sevent, e.reverses_id AS erev, e.crossed_year AS ecross,
             array_position(ARRAY['VT', 'AC', 'BQ', 'CS', 'ST', 'OD', 'AN'], j.code)::text || '|'
               || coalesce(to_char(y.start_date, 'YYYY-MM-DD'), '9999-12-31') || '|'
               || lpad(coalesce(e.number, 999999999)::text, 9, '0') || '|'
               || to_char(e.entry_date, 'YYYY-MM-DD') || '|' || lpad(e.seq::text, 19, '0') AS key
        FROM public.ledger_entries e
        JOIN public.ledger_journals j ON j.company_id = e.company_id AND j.id = e.journal_id
        LEFT JOIN public.fiscal_years y ON y.company_id = e.company_id AND y.id = e.fiscal_year_id
       WHERE e.company_id = v_company AND e.entry_date BETWEEN p_from AND p_to
         AND (v_jid IS NULL OR e.journal_id = v_jid)
    )
    SELECT k.key, k.eid, k.eseq, k.jcode, k.enumber, k.ystart, k.edate, k.ddate, k.eorigin, k.elabel, k.etotal, k.stype,
           k.sid, k.sevent, k.erev, k.ecross
      FROM k
     WHERE p_after IS NULL OR k.key COLLATE "C" > p_after COLLATE "C"
     ORDER BY k.key COLLATE "C"
     LIMIT v_limit;
  END
  $$;

CREATE FUNCTION app.ledger_entry(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_out     jsonb;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    SELECT jsonb_build_object(
             'id', e.id, 'seq', e.seq, 'journal', j.code, 'number', e.number, 'fiscal_year_start', y.start_date,
             'entry_date', e.entry_date, 'doc_date', e.doc_date, 'origin', e.origin, 'label', e.label,
             'total_centimes', e.total_centimes, 'source_type', e.source_type, 'source_id', e.source_id,
             'source_event', e.source_event, 'reverses_id', e.reverses_id, 'crossed_year', e.crossed_year,
             'created_at', e.created_at,
             'lines', coalesce((
               SELECT jsonb_agg(jsonb_build_object(
                        'line_no', l.line_no, 'account_id', l.account_id, 'account_code', a.code, 'account_name', a.name,
                        'debit_centimes', l.debit_centimes, 'credit_centimes', l.credit_centimes, 'label', l.label,
                        'customer_id', l.customer_id, 'supplier_id', l.supplier_id, 'project_id', l.project_id,
                        'cash_register_id', l.cash_register_id, 'vat_rate_bp', l.vat_rate_bp,
                        'vat_base_centimes', l.vat_base_centimes) ORDER BY l.line_no)
                 FROM public.ledger_lines l
                 JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
                WHERE l.company_id = e.company_id AND l.entry_id = e.id), '[]'::jsonb))
      INTO v_out
      FROM public.ledger_entries e
      JOIN public.ledger_journals j ON j.company_id = e.company_id AND j.id = e.journal_id
      LEFT JOIN public.fiscal_years y ON y.company_id = e.company_id AND y.id = e.fiscal_year_id
     WHERE e.company_id = v_company AND e.id = p_id;
    IF v_out IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN v_out;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Livre des tiers (one customer or supplier, every account), running balance (debit - credit)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.ledger_partner_lines(p_kind text, p_partner_id uuid, p_from date, p_to date)
  RETURNS TABLE (entry_id uuid, line_id uuid, line_no integer, seq bigint, entry_date date, journal text, number integer,
                 origin text, account_code text, account_name text, label text, debit_centimes bigint, credit_centimes bigint,
                 running_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_open    bigint;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    IF p_kind IS NULL OR p_kind NOT IN ('customer', 'supplier') OR p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_kind = 'customer' AND NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.company_id = v_company AND c.id = p_partner_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_kind = 'supplier' AND NOT EXISTS (SELECT 1 FROM public.suppliers s WHERE s.company_id = v_company AND s.id = p_partner_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT coalesce(sum(x.debit - x.credit), 0)::bigint INTO v_open
      FROM app._ledger_rep_lines(v_company) x
     WHERE NOT x.pair AND x.entry_date < p_from
       AND ((p_kind = 'customer' AND x.customer_id = p_partner_id) OR (p_kind = 'supplier' AND x.supplier_id = p_partner_id));
    RETURN QUERY
    WITH k AS (
      SELECT x.*, to_char(x.entry_date, 'YYYY-MM-DD') || '|' || lpad(x.seq::text, 19, '0') || '|' || lpad(x.line_no::text, 6, '0') AS key
        FROM app._ledger_rep_lines(v_company) x
       WHERE NOT x.pair AND x.entry_date BETWEEN p_from AND p_to
         AND ((p_kind = 'customer' AND x.customer_id = p_partner_id) OR (p_kind = 'supplier' AND x.supplier_id = p_partner_id))
    ), run AS (
      SELECT k.*, v_open + sum(k.debit - k.credit) OVER (ORDER BY k.key COLLATE "C") AS running
        FROM k
    )
    SELECT run.entry_id, run.line_id, run.line_no, run.seq, run.entry_date, run.journal, run.number, run.origin,
           run.code, a.name, run.label, run.debit, run.credit, run.running::bigint
      FROM run
      JOIN public.ledger_accounts a ON a.company_id = v_company AND a.id = run.account_id
     ORDER BY run.key COLLATE "C";
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Bilan and CPC (working views from cgnc_report_lines)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.ledger_balance_sheet(p_as_of date)
  RETURNS TABLE (section text, ord integer, label text, kind text, amount bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_fsm     integer;
    v_fy      date;
    v_act     jsonb;
    v_pas     jsonb;
    v_cur     bigint;
    v_prior   bigint;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    IF p_as_of IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT s.fiscal_start_month INTO v_fsm FROM public.ledger_settings s WHERE s.company_id = v_company;
    v_fy := app._ledger_year_start(coalesce(v_fsm, 1), p_as_of);

    -- Result (credit positive = profit): this fiscal year so far, and earlier years with no closing entry.
    SELECT coalesce(sum(CASE WHEN x.entry_date >= v_fy THEN x.credit - x.debit END), 0),
           coalesce(sum(CASE WHEN x.entry_date < v_fy THEN x.credit - x.debit END), 0)
      INTO v_cur, v_prior
      FROM app._ledger_rep_lines(v_company) x
     WHERE NOT x.pair AND x.entry_date <= p_as_of AND left(x.code, 1) IN ('6', '7');

    -- Pieces: per account, and per partner on partner accounts (never netted). A partner piece on the wrong side
    -- of its account, and a bank in credit, move to their mirror prefix.
    WITH base AS (
      SELECT x.code, x.partner_kind,
             CASE x.partner_kind WHEN 'customer' THEN x.customer_id WHEN 'supplier' THEN x.supplier_id END AS partner,
             sum(x.debit - x.credit) AS net
        FROM app._ledger_rep_lines(v_company) x
       WHERE NOT x.pair AND x.entry_date <= p_as_of AND left(x.code, 1) IN ('1', '2', '3', '4', '5', '8')
       GROUP BY x.code, x.partner_kind, 3
      HAVING sum(x.debit - x.credit) <> 0
    ), eff AS (
      SELECT b.net,
             CASE WHEN b.partner_kind = 'customer' AND left(b.code, 1) = '3' AND b.net < 0 THEN '442'
                  WHEN b.partner_kind = 'customer' AND left(b.code, 1) = '4' AND b.net > 0 THEN '342'
                  WHEN b.partner_kind = 'supplier' AND left(b.code, 1) = '4' AND b.net > 0 THEN '341'
                  WHEN b.partner_kind = 'supplier' AND left(b.code, 1) = '3' AND b.net < 0 THEN '441'
                  WHEN left(b.code, 2) = '51' AND b.code NOT LIKE '51419%' AND b.net < 0 THEN '554'
                  ELSE b.code END AS ecode
        FROM base b
    ), mapped AS (
      SELECT e.net, coalesce(m.statement, u.statement) AS statement, coalesce(m.ord, u.ord) AS ord,
             coalesce(m.side, u.side) AS side
        FROM eff e
        LEFT JOIN LATERAL (
          SELECT l.statement, l.ord, l.side
            FROM public.cgnc_report_lines l, unnest(l.prefixes) AS p
           WHERE l.statement IN ('bilan_actif', 'bilan_passif') AND e.ecode LIKE p || '%'
             AND (l.mode = 'any' OR (l.mode = 'debit' AND e.net > 0) OR (l.mode = 'credit' AND e.net < 0))
           ORDER BY length(p) DESC, l.ord
           LIMIT 1
        ) m ON true
        LEFT JOIN public.cgnc_report_lines u
          ON u.kind = 'unmapped' AND u.statement = CASE WHEN e.net > 0 THEN 'bilan_actif' ELSE 'bilan_passif' END
    ), sums AS (
      SELECT mp.statement, mp.ord, sum(CASE mp.side WHEN 'actif' THEN mp.net ELSE -mp.net END)::bigint AS amt
        FROM mapped mp
       GROUP BY mp.statement, mp.ord
    )
    SELECT coalesce(jsonb_object_agg(s.ord::text, s.amt) FILTER (WHERE s.statement = 'bilan_actif'), '{}'::jsonb),
           coalesce(jsonb_object_agg(s.ord::text, s.amt) FILTER (WHERE s.statement = 'bilan_passif'), '{}'::jsonb)
      INTO v_act, v_pas
      FROM sums s;

    v_pas := v_pas
      || jsonb_build_object((SELECT l.ord::text FROM public.cgnc_report_lines l WHERE l.statement = 'bilan_passif' AND l.kind = 'result_current'), v_cur)
      || jsonb_build_object((SELECT l.ord::text FROM public.cgnc_report_lines l WHERE l.statement = 'bilan_passif' AND l.kind = 'result_prior'), v_prior);

    RETURN QUERY SELECT r.section, r.ord, r.label, r.kind, r.amount FROM app._ledger_report_rows('bilan_actif', v_act) r;
    RETURN QUERY SELECT r.section, r.ord, r.label, r.kind, r.amount FROM app._ledger_report_rows('bilan_passif', v_pas) r;
  END
  $$;

CREATE FUNCTION app.ledger_cpc(p_from date, p_to date)
  RETURNS TABLE (section text, ord integer, label text, kind text, amount bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_amounts jsonb;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    IF p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- Classes 6 and 7 of the period; closing entries and the a-nouveaux pair are left out.
    WITH base AS (
      SELECT x.code, sum(x.debit - x.credit) AS net
        FROM app._ledger_rep_lines(v_company) x
       WHERE NOT x.pair AND x.origin <> 'closing' AND x.entry_date BETWEEN p_from AND p_to AND left(x.code, 1) IN ('6', '7')
       GROUP BY x.code
      HAVING sum(x.debit - x.credit) <> 0
    ), mapped AS (
      SELECT b.net, coalesce(m.ord, u.ord) AS ord, coalesce(m.side, u.side) AS side
        FROM base b
        LEFT JOIN LATERAL (
          SELECT l.ord, l.side
            FROM public.cgnc_report_lines l, unnest(l.prefixes) AS p
           WHERE l.statement = 'cpc' AND b.code LIKE p || '%'
           ORDER BY length(p) DESC, l.ord
           LIMIT 1
        ) m ON true
        LEFT JOIN public.cgnc_report_lines u ON u.statement = 'cpc' AND u.kind = 'unmapped'
    )
    SELECT coalesce(jsonb_object_agg(s.ord::text, s.amt), '{}'::jsonb)
      INTO v_amounts
      FROM (
        SELECT mp.ord, sum(CASE mp.side WHEN 'charge' THEN mp.net ELSE -mp.net END)::bigint AS amt
          FROM mapped mp
         GROUP BY mp.ord
      ) s;
    RETURN QUERY SELECT r.section, r.ord, r.label, r.kind, r.amount FROM app._ledger_report_rows('cpc', v_amounts) r;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8. Owners and grants (helpers: no grant, only the definer functions above call them)
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app._ledger_is_pair(uuid, text, text, date) OWNER TO app_owner;
ALTER FUNCTION app._ledger_rep_lines(uuid) OWNER TO app_owner;
ALTER FUNCTION app._ledger_report_rows(text, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.ledger_trial_balance(date, date, integer) OWNER TO app_owner;
ALTER FUNCTION app.ledger_account_lines(uuid, date, date, text, integer) OWNER TO app_owner;
ALTER FUNCTION app.ledger_entries_list(text, date, date, text, integer) OWNER TO app_owner;
ALTER FUNCTION app.ledger_entry(uuid) OWNER TO app_owner;
ALTER FUNCTION app.ledger_partner_lines(text, uuid, date, date) OWNER TO app_owner;
ALTER FUNCTION app.ledger_balance_sheet(date) OWNER TO app_owner;
ALTER FUNCTION app.ledger_cpc(date, date) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app._ledger_is_pair(uuid, text, text, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_rep_lines(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_report_rows(text, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.ledger_trial_balance(date, date, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.ledger_account_lines(uuid, date, date, text, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.ledger_entries_list(text, date, date, text, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.ledger_entry(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.ledger_partner_lines(text, uuid, date, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.ledger_balance_sheet(date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.ledger_cpc(date, date) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.ledger_trial_balance(date, date, integer) TO app_user;
GRANT EXECUTE ON FUNCTION app.ledger_account_lines(uuid, date, date, text, integer) TO app_user;
GRANT EXECUTE ON FUNCTION app.ledger_entries_list(text, date, date, text, integer) TO app_user;
GRANT EXECUTE ON FUNCTION app.ledger_entry(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.ledger_partner_lines(text, uuid, date, date) TO app_user;
GRANT EXECUTE ON FUNCTION app.ledger_balance_sheet(date) TO app_user;
GRANT EXECUTE ON FUNCTION app.ledger_cpc(date, date) TO app_user;
