-- Payroll C6 (spec §3.4, §3.6, §4.5, §5.4): post a checked run, reverse a posted one, and its ONE ledger entry.
--
-- Post (app.payroll_run_post_once, payroll.post; the API asks for the PIN). In one transaction, locks in this order:
--   1. the run row FOR UPDATE (the month's run lock: a later C12 trigger on attendance corrections can rely on it);
--   2. under that lock: status must be verifie; app._payroll_run_fresh (0958) is run again (people, inputs, sources,
--      month parameters, and the engine giving the same lines and totals from the stored inputs and the stored p_params)
--      and app._payroll_run_warnings (rate signatures, blocked people, people left out who worked) must have no blocking
--      row: stale / run_blocked otherwise. An empty run (nobody paid) is refused (run_empty), and so is a run that takes
--      advances back (advances_unsupported) until C8 exists (salary_advances, outstanding balance, the 3431 check);
--   3. the document counters ('pay_run', then 'payslip', both of the run's year): gap-free numbers;
--   4. payslips + payslip_lines written from the STORED preview (pay_run_employees.result), never a new compute;
--   5. the ledger: ledger_settings FOR SHARE (and, when live, app._ledger_post's own share locks). Nothing payroll is
--      locked after it (the run row is already held). The run row is then moved to valide.
--   No employees row is ever locked: the pay terms / facts writers (0953, 0954) lock the employee and then, through the
--   stale triggers of 0958, wait on the run row. A posting that holds the run therefore never waits on them (payslips
--   reference pay_run_employees, not employees, so not even a key-share lock is taken on an employee). The writer that
--   waited finds the run valide after the commit; the stale triggers are restated here so that it then leaves the
--   posted run alone (status filter on their UPDATE) instead of failing on the 0956 guard.
-- Reverse (app.payroll_run_reverse_once, owner only, payroll.post; the API asks for the PIN): while no wage payment is
--   recorded and no declaration of the run is filed (C8 / C9 do not exist yet: they restate this function with their
--   refusals) and the ledger month is open. Payslips annule (numbers stay used), the mirror entry (reverses_id), the
--   run annule (the month can be opened again).
-- Ledger (§4.5): journal OD, origin auto, source type pay_run, events post / reverse, dated the last day of the pay
--   month, late = refuse (a locked month refuses the posting, never slides). One aggregated entry, no name, by rule key:
--     Dr payroll_wages / payroll_bonuses / payroll_allowances   the gain lines, by their rubric's ledger key
--     Dr payroll_social_employer (CNSS, allocations familiales, AMO), payroll_tfp, payroll_retirement_employer (CIMR)
--     Cr payroll_cnss        employee CNSS + AMO, and every employer line but CIMR (CNSS, AF, AMO, TFP)
--     Cr payroll_retirement  CIMR employee + employer
--     Cr payroll_ir          IR withheld
--     Cr payroll_advances    advances taken back (none before C8)
--     Cr payroll_net         net to pay
--   Ledger off (or paused): nothing posts and no source-event row is written (the 0305 pattern); the run's aggregated
--   lines wait in ledger_pay_run_events (0959) and app._ledger_pending_events lists them, so the activation replay (or a
--   resume) writes the entry. A run dated before books_start is refused (period_locked), like every source the pause
--   guard of 0307 covers.
-- Restated here (each from its highest definition, one change each, said at the function):
--   app._ledger_pending_events, app._ledger_event_post (0329), app.tg_payroll_profile_changed,
--   app.tg_payroll_settings_changed (0958). The ledger_account_rules key CHECK (0730).

-- ---------------------------------------------------------------------------------------------
-- 1. Rule keys (account numbers are data; all [Verify] with the accountant, spec §8 question 21)
-- ---------------------------------------------------------------------------------------------
-- Same guard as 0730: only once 0329 is installed (0329 restates the CHECK without later keys).
DO $key$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '0329') THEN RETURN; END IF;
  INSERT INTO public.ledger_rule_defaults (key, code, allowed_prefixes) VALUES
    ('payroll_wages', '61711', '{617}'),
    ('payroll_bonuses', '61712', '{617}'),
    ('payroll_allowances', '61713', '{617}'),
    ('payroll_social_employer', '61741', '{6174}'),
    -- Allocations familiales: with CNSS and AMO by default; the accountant may point it at 61744 (Fable C6 review).
    ('payroll_family_allowances', '61741', '{6174}'),
    -- UNCONFIRMED in the spec (61741 or 61678): 61741 by default, so every charge collected by the CNSS sits together;
    -- the accountant may point it at 61678 or a 6176 account (classes 6174, 6167, 6176 allowed).
    ('payroll_tfp', '61741', '{6174,6167,6176}'),
    ('payroll_retirement_employer', '61742', '{6174}'),
    ('payroll_net', '4432', '{443}'),
    ('payroll_cnss', '4441', '{444}'),
    ('payroll_retirement', '4443', '{444}'),
    ('payroll_ir', '44525', '{4452}'),
    ('payroll_advances', '3431', '{343}')
  ON CONFLICT (key) DO NOTHING;

  -- Restated from 0730_cost_basis_switch_ledger_and_projects.sql:35 (+ the eleven payroll keys).
  ALTER TABLE public.ledger_account_rules
    DROP CONSTRAINT ledger_account_rules_key_check,
    ADD CONSTRAINT ledger_account_rules_key_check CHECK (key IN (
      'customers', 'customer_notes', 'customer_holdbacks', 'suppliers', 'supplier_notes', 'supplier_accruals',
      'customer_advances', 'supplier_advances',
      'vat_collected', 'vat_deductible', 'vat_deductible_assets', 'vat_due', 'vat_credit', 'vat_withheld', 'vat_on_advances',
      'vat_withholding_payable', 'vat_lost_charge',
      'bank', 'cash', 'cheques_in_hand', 'cheques_deposited', 'notes_deposited', 'cheques_issued',
      'sales_goods', 'sales_finished', 'sales_no_item', 'sales_discount_goods', 'sales_discount_other',
      'purchase_discount_goods', 'purchase_discount_materials', 'purchase_goods', 'purchase_raw', 'purchase_consumable',
      'purchase_packaging', 'purchase_no_item',
      'stock_goods', 'stock_raw', 'stock_consumable', 'stock_packaging', 'stock_finished',
      'var_goods', 'var_raw', 'var_consumable', 'var_packaging', 'var_finished',
      'stock_correction_prior_years',
      'expense_default', 'contract_penalties', 'holdback_other', 'cash_shortage', 'cash_surplus',
      'opening_balance', 'result_profit', 'result_loss',
      'payroll_wages', 'payroll_bonuses', 'payroll_allowances', 'payroll_social_employer', 'payroll_family_allowances', 'payroll_tfp',
      'payroll_retirement_employer', 'payroll_net', 'payroll_cnss', 'payroll_retirement', 'payroll_ir', 'payroll_advances'));

  -- Existing companies (new ones are seeded from ledger_rule_defaults by the 0302 company trigger).
  INSERT INTO public.ledger_account_rules (company_id, key, account_id, from_seed)
  SELECT a.company_id, d.key, a.id, true
    FROM public.ledger_rule_defaults d
    JOIN public.ledger_accounts a ON a.code = d.code AND a.active AND NOT a.is_group
   WHERE d.key LIKE 'payroll\_%'
  ON CONFLICT DO NOTHING;
END
$key$;

-- The allocations familiales rubric posts to its own key (payroll_family_allowances). Restated from
-- 0952_payroll_settings_rubrics.sql:117 (app._payroll_rubric_seed): one change, the ledger key of
-- allocations_familiales. Existing companies' system rubric follows (migration login).
CREATE OR REPLACE FUNCTION app._payroll_rubric_seed()
  RETURNS TABLE (code text, label_fr text, label_ar text, kind text, in_cnss_base boolean, in_ir_base boolean,
                 in_seniority_base boolean, ledger_key text, active boolean, "position" smallint)
  LANGUAGE sql IMMUTABLE SET search_path = app, public, pg_temp AS $$
  SELECT r.code, r.label_fr, r.label_ar, r.kind, r.cnss, r.ir, r.seniority, r.ledger_key, r.active, r.pos::smallint
    FROM (VALUES
      ('base',                     'Salaire de base',                          'الأجر الأساسي',                          'gain',      true,  true,  true,  'payroll_wages',               true,  10),
      ('absence',                  'Absence non payée',                        'غياب غير مؤدى عنه',                      'gain',      true,  true,  true,  'payroll_wages',               true,  15),
      ('days',                     'Jours travaillés',                         'أيام العمل',                             'gain',      true,  true,  true,  'payroll_wages',               true,  20),
      ('hours',                    'Heures travaillées',                       'ساعات العمل',                            'gain',      true,  true,  true,  'payroll_wages',               true,  30),
      ('hs_day',                   'Heures supplémentaires de jour',           'ساعات إضافية نهارية',                    'gain',      true,  true,  true,  'payroll_wages',               true,  40),
      ('hs_night',                 'Heures supplémentaires de nuit',           'ساعات إضافية ليلية',                     'gain',      true,  true,  true,  'payroll_wages',               true,  50),
      ('hs_rest_day',              'Heures supplémentaires, repos, de jour',   'ساعات إضافية يوم الراحة نهارا',          'gain',      true,  true,  true,  'payroll_wages',               true,  60),
      ('hs_rest_night',            'Heures supplémentaires, repos, de nuit',   'ساعات إضافية يوم الراحة ليلا',           'gain',      true,  true,  true,  'payroll_wages',               true,  65),
      ('conge_paye',               'Congé payé',                               'عطلة مؤدى عنها',                         'gain',      true,  true,  true,  'payroll_wages',               true,  70),
      ('jour_ferie_paye',          'Jour férié payé',                          'يوم عطلة رسمية مؤدى عنه',                'gain',      true,  true,  true,  'payroll_wages',               true,  80),
      ('anciennete',               'Prime d''ancienneté',                      'منحة الأقدمية',                          'gain',      true,  true,  false, 'payroll_wages',               true,  90),
      ('prime_imposable',          'Prime imposable',                          'منحة خاضعة للضريبة',                     'gain',      true,  true,  false, 'payroll_bonuses',             true, 100),
      ('indemnite_transport',      'Indemnité de transport',                   'تعويض عن التنقل',                        'gain',      false, false, false, 'payroll_allowances',          false, 110),
      ('prime_panier',             'Prime de panier',                          'منحة السلة',                             'gain',      false, false, false, 'payroll_allowances',          false, 120),
      ('indemnite_representation', 'Indemnité de représentation',              'تعويض عن التمثيل',                       'gain',      false, false, false, 'payroll_allowances',          false, 130),
      ('cnss',                     'Cotisation CNSS',                          'اشتراك الضمان الاجتماعي',                'deduction', false, false, false, 'payroll_cnss',                true, 200),
      ('amo',                      'Cotisation AMO',                           'اشتراك التأمين الإجباري عن المرض',       'deduction', false, false, false, 'payroll_cnss',                true, 210),
      ('cimr',                     'Cotisation CIMR',                          'اشتراك التقاعد التكميلي',                 'deduction', false, false, false, 'payroll_retirement',          true, 220),
      ('ir',                       'Impôt sur le revenu (IR)',                 'الضريبة على الدخل',                      'deduction', false, false, false, 'payroll_ir',                  true, 230),
      ('avance',                   'Avance sur salaire',                       'تسبيق على الأجر',                        'deduction', false, false, false, 'payroll_advances',            true, 240),
      ('cnss_employer',            'CNSS part patronale',                      'حصة المشغل في الضمان الاجتماعي',         'employer',  false, false, false, 'payroll_social_employer',     true, 300),
      ('allocations_familiales',   'Allocations familiales',                   'التعويضات العائلية',                     'employer',  false, false, false, 'payroll_family_allowances',   true, 310),
      ('amo_employer',             'AMO part patronale',                       'حصة المشغل في التأمين الإجباري عن المرض', 'employer',  false, false, false, 'payroll_social_employer',     true, 320),
      ('tfp',                      'Taxe de formation professionnelle',        'رسم التكوين المهني',                     'employer',  false, false, false, 'payroll_tfp',                 true, 330),
      ('cimr_employer',            'CIMR part patronale',                      'حصة المشغل في التقاعد التكميلي',          'employer',  false, false, false, 'payroll_retirement_employer', true, 340)
    ) AS r (code, label_fr, label_ar, kind, cnss, ir, seniority, ledger_key, active, pos)
$$;
ALTER FUNCTION app._payroll_rubric_seed() OWNER TO app_owner;
ALTER FUNCTION app._payroll_rubric_seed() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_rubric_seed() FROM PUBLIC;
UPDATE public.pay_rubrics SET ledger_key = 'payroll_family_allowances'
 WHERE code = 'allocations_familiales' AND system AND ledger_key = 'payroll_social_employer';

-- ---------------------------------------------------------------------------------------------
-- 2. The run's aggregated lines by rule key (payroll side, walled)
-- ---------------------------------------------------------------------------------------------
-- From the payslip lines of the run's valid payslips: [{key, debit, credit}] netted per key (debits first, then credits,
-- each by key), whole centimes, balanced. Every money line must carry a key of its own kind (gain / refund: wages,
-- bonuses, allowances; deduction: cnss, retirement, ir, advances; employer: social_employer, tfp,
-- retirement_employer), else rule_missing: nothing is ever guessed.
CREATE FUNCTION app._payroll_run_ledger_lines(p_run uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  v_bad text;
  v jsonb;
  v_dr bigint;
  v_cr bigint;
BEGIN
  PERFORM app._payroll_wall();
  SELECT pl.rubric_code || ':' || coalesce(pl.ledger_key, '-') INTO v_bad
    FROM public.payslip_lines pl
    JOIN public.payslips p ON p.company_id = pl.company_id AND p.id = pl.payslip_id
   WHERE p.company_id = c AND p.run_id = p_run AND p.status = 'valide' AND pl.kind <> 'info'
     AND (pl.gain_centimes <> 0 OR pl.deduction_centimes <> 0 OR pl.employer_centimes <> 0)
     AND NOT coalesce(CASE pl.kind
           WHEN 'gain' THEN pl.ledger_key IN ('payroll_wages', 'payroll_bonuses', 'payroll_allowances')
           WHEN 'refund' THEN pl.ledger_key IN ('payroll_wages', 'payroll_bonuses', 'payroll_allowances')
           WHEN 'deduction' THEN pl.ledger_key IN ('payroll_cnss', 'payroll_retirement', 'payroll_ir', 'payroll_advances')
           WHEN 'employer' THEN pl.ledger_key IN ('payroll_social_employer', 'payroll_family_allowances', 'payroll_tfp',
                                                  'payroll_retirement_employer')
         END, false)
   ORDER BY pl.rubric_code LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'rule_missing' USING DETAIL = v_bad;
  END IF;
  WITH s AS (
    SELECT p.id, p.net_to_pay_centimes FROM public.payslips p
     WHERE p.company_id = c AND p.run_id = p_run AND p.status = 'valide'
  ), l AS (
    SELECT pl.ledger_key AS key,
           CASE WHEN pl.kind IN ('gain', 'refund') THEN pl.gain_centimes WHEN pl.kind = 'employer' THEN pl.employer_centimes ELSE 0 END AS dr,
           CASE WHEN pl.kind = 'deduction' THEN pl.deduction_centimes ELSE 0 END AS cr
      FROM public.payslip_lines pl JOIN s ON pl.company_id = c AND pl.payslip_id = s.id
     WHERE pl.kind <> 'info'
    UNION ALL
    -- The employer's contributions are owed: CIMR to the retirement fund, the rest to the CNSS (CNSS, AF, AMO, TFP).
    SELECT CASE WHEN pl.ledger_key = 'payroll_retirement_employer' THEN 'payroll_retirement' ELSE 'payroll_cnss' END, 0, pl.employer_centimes
      FROM public.payslip_lines pl JOIN s ON pl.company_id = c AND pl.payslip_id = s.id
     WHERE pl.kind = 'employer'
    UNION ALL
    SELECT 'payroll_net', 0, s.net_to_pay_centimes FROM s
  ), k AS (
    SELECT l.key, sum(l.dr)::bigint - sum(l.cr)::bigint AS net FROM l GROUP BY l.key
    HAVING sum(l.dr) - sum(l.cr) <> 0
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('key', k.key, 'debit', greatest(k.net, 0), 'credit', greatest(-k.net, 0))
                            ORDER BY (k.net < 0), k.key), '[]'::jsonb),
         coalesce(sum(greatest(k.net, 0)), 0), coalesce(sum(greatest(-k.net, 0)), 0)
    INTO v, v_dr, v_cr
    FROM k;
  IF v_dr <> v_cr THEN
    RAISE EXCEPTION 'unbalanced_entry';
  END IF;
  RETURN v;
END $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Ledger side: the builder and the poster of a pay_run event (no payroll table read)
-- ---------------------------------------------------------------------------------------------
-- The entry of one ledger_pay_run_events row: accounts from the company's rules now. A reversal without an original
-- entry to mirror (the post left no entry) posts the stored reverse lines, which are the post lines with sides swapped.
CREATE FUNCTION app._ledger_lines_pay_run(p_run uuid, p_event text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  e public.ledger_pay_run_events;
  v_lines jsonb;
BEGIN
  SELECT * INTO e FROM public.ledger_pay_run_events x WHERE x.run_id = p_run AND x.event = p_event;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  SELECT jsonb_agg(jsonb_build_object('account_id', (app._ledger_rule(e.company_id, l.key)).account_id,
                                      'debit', l.debit, 'credit', l.credit, 'label', e.label) ORDER BY el.n)
    INTO v_lines
    FROM jsonb_array_elements(e.lines) WITH ORDINALITY AS el (elem, n),
         LATERAL jsonb_to_record(el.elem) AS l (key text, debit bigint, credit bigint);
  RETURN jsonb_build_object('journal', 'OD', 'date', e.event_date, 'doc_date', e.event_date, 'origin', 'auto', 'late', 'refuse',
                            'label', e.label, 'lines', v_lines);
END $$;

-- Posts one event. post: through app._ledger_post (refuses a locked month or a date before books_start). reverse: the
-- mirror of the post's entry (app._ledger_reverse_entry: same journal, date and lines, sides swapped, reverses_id),
-- after the same checks a posting has (settings FOR SHARE, the month open: the insert guard of 0308 re-reads it under
-- its own share lock); when the post left no entry (zero), nothing to mirror: a skip row.
CREATE FUNCTION app._ledger_from_pay_run(p_run uuid, p_event text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  e public.ledger_pay_run_events;
  v jsonb;
  v_set public.ledger_settings;
  v_orig uuid;
  v_found boolean;
  v_pstatus text;
  v_ystatus text;
BEGIN
  IF p_event NOT IN ('post', 'reverse') THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  SELECT * INTO e FROM public.ledger_pay_run_events x WHERE x.run_id = p_run AND x.event = p_event;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF p_event = 'post' THEN
    v := app._ledger_lines_pay_run(p_run, 'post');
    RETURN app._ledger_post(e.company_id, v ->> 'journal', (v ->> 'date')::date, (v ->> 'doc_date')::date, v ->> 'origin',
                            'pay_run', p_run, 'post', v ->> 'label', v -> 'lines', v ->> 'late');
  END IF;
  SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = e.company_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  -- The same source event again: the first answer stands.
  IF EXISTS (SELECT 1 FROM public.ledger_source_events ev WHERE ev.company_id = e.company_id AND ev.source_type = 'pay_run'
                AND ev.source_id = p_run AND ev.source_event = 'reverse') THEN
    RETURN (SELECT ev.entry_id FROM public.ledger_source_events ev WHERE ev.company_id = e.company_id AND ev.source_type = 'pay_run'
               AND ev.source_id = p_run AND ev.source_event = 'reverse');
  END IF;
  IF v_set.books_start IS NOT NULL AND e.event_date < v_set.books_start THEN
    RAISE EXCEPTION 'period_locked';
  END IF;
  SELECT p.status, y.status INTO v_pstatus, v_ystatus
    FROM public.fiscal_periods p JOIN public.fiscal_years y ON y.company_id = p.company_id AND y.id = p.fiscal_year_id
   WHERE p.company_id = e.company_id AND e.event_date BETWEEN p.start_date AND p.end_date
     FOR SHARE OF p;
  IF v_ystatus = 'closed' THEN
    RAISE EXCEPTION 'year_closed';
  ELSIF v_pstatus IS DISTINCT FROM 'open' AND v_pstatus IS NOT NULL THEN
    RAISE EXCEPTION 'period_locked';
  END IF;
  SELECT ev.entry_id, true INTO v_orig, v_found FROM public.ledger_source_events ev
   WHERE ev.company_id = e.company_id AND ev.source_type = 'pay_run' AND ev.source_id = p_run AND ev.source_event = 'post';
  IF v_orig IS NOT NULL THEN
    RETURN app._ledger_reverse_entry(e.company_id, v_orig, 'pay_run', p_run, 'reverse', e.label, false);
  END IF;
  IF coalesce(v_found, false) THEN
    -- The post wrote no entry (zero lines): nothing to mirror.
    PERFORM app._ledger_skip(e.company_id, 'pay_run', p_run, 'reverse', 'zero');
    RETURN NULL;
  END IF;
  -- No post row at all (cannot happen in a replay, which posts the post first): post the stored mirror lines.
  v := app._ledger_lines_pay_run(p_run, 'reverse');
  RETURN app._ledger_post(e.company_id, v ->> 'journal', (v ->> 'date')::date, (v ->> 'doc_date')::date, v ->> 'origin',
                          'pay_run', p_run, 'reverse', v ->> 'label', v -> 'lines', v ->> 'late');
END $$;

ALTER FUNCTION app._payroll_run_ledger_lines(uuid) OWNER TO app_owner;
ALTER FUNCTION app._ledger_lines_pay_run(uuid, text) OWNER TO app_owner;
ALTER FUNCTION app._ledger_from_pay_run(uuid, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_run_ledger_lines(uuid), app._ledger_lines_pay_run(uuid, text),
  app._ledger_from_pay_run(uuid, text) FROM PUBLIC, app_user;

-- ---------------------------------------------------------------------------------------------
-- 4. Replay: pay_run events are sources like any other
-- ---------------------------------------------------------------------------------------------
-- Restated from 0329_settlement_journals_and_vat.sql:281 (app._ledger_pending_events). One change: + the pay_run events
-- of ledger_pay_run_events (post rank 0, reverse rank 1, dated the last day of the pay month).
-- Restated from 0329_settlement_journals_and_vat.sql:362 (app._ledger_event_post). One change: + the pay_run branch.
-- Upgrade paths (db/src/migrate.ts installs a published preview of 0325-0329 AFTER later files on some test
-- databases): both bodies need 0327-0329 (payment_allocations.fiscal_evidence, the CGI posters), so they are installed
-- only once 0329 is (the 0730 guard). If 0329 is ever applied after this file, it restores its own bodies without
-- the pay_run branch: app._ledger_pay_run_wired() then answers false and posting / reversing a run refuses
-- (invalid_event, detail ledger_upgrade_pending) instead of leaving a run the replay can never write. A later
-- migration that restates either function must keep the pay_run branch.
DO $replay$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '0329') THEN RETURN; END IF;
  EXECUTE $ddl$
CREATE OR REPLACE FUNCTION app._ledger_pending_events(p_company uuid)
  RETURNS TABLE (source_type text, source_id uuid, source_event text, event_date date, rnk integer, ord1 timestamptz, ord2 bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT x.source_type, x.source_id, x.source_event, x.event_date, x.rnk, x.ord1, x.ord2
      FROM (
        SELECT 'invoice'::text AS source_type, i.id AS source_id, 'post'::text AS source_event, i.invoice_date AS event_date,
               0 AS rnk, i.posted_at AS ord1, 0::bigint AS ord2
          FROM public.invoices i WHERE i.company_id = p_company AND i.status = 'posted'
        UNION ALL
        SELECT 'invoice_holdback', h.id, 'release', h.released_on, 0, h.created_at, 0
          FROM public.invoice_holdbacks h
         WHERE h.company_id = p_company AND h.kind = 'retenue_garantie' AND h.released_on IS NOT NULL
        UNION ALL
        SELECT 'supplier_invoice', s.id, 'confirm', s.invoice_date, 0, s.decided_at, 0
          FROM public.supplier_invoices s WHERE s.company_id = p_company AND s.status::text = 'confirmed'
        UNION ALL
        SELECT 'expense', e.id, 'confirm', e.expense_date, 0, e.decided_at, 0
          FROM public.expenses e WHERE e.company_id = p_company AND e.status::text IN ('confirmed', 'cancelled')
        UNION ALL
        SELECT 'expense', e.id, 'cancel', app._casablanca_day(e.cancelled_at), 1, e.cancelled_at, 0
          FROM public.expenses e WHERE e.company_id = p_company AND e.status::text = 'cancelled'
        UNION ALL
        SELECT 'payment', h.payment_id, 'status:' || h.seq::text, h.on_day, 0, h.changed_at, h.seq
          FROM public.payment_status_history h WHERE h.company_id = p_company
        UNION ALL
        SELECT 'cash_movement', m.id, 'move', m.occurred_on, 0, m.created_at, m.seq
          FROM public.cash_movements m WHERE m.company_id = p_company
        UNION ALL
        SELECT 'stock_movement', m.id, 'move', app._casablanca_day(m.occurred_at),
               CASE WHEN m.movement_type::text = 'reversal' THEN 1 ELSE 0 END, m.created_at, 0
          FROM public.stock_movements m WHERE m.company_id = p_company
        UNION ALL
        SELECT 'vat_withholding', w.id, 'record', w.withheld_on, 0, w.created_at, 0
          FROM public.ledger_vat_withholdings w WHERE w.company_id = p_company
        UNION ALL
        SELECT 'vat_withholding', w.id, 'cancel', w.cancelled_on, 1, w.cancelled_at, 0
          FROM public.ledger_vat_withholdings w WHERE w.company_id = p_company AND w.cancelled_at IS NOT NULL
        UNION ALL
        SELECT 'fiscal_allocation', a.id, z.event, z.day, z.rank, z.ts, 0
          FROM public.payment_allocations a JOIN public.payments p ON (p.company_id,p.id)=(a.company_id,a.payment_id)
          CROSS JOIN LATERAL (VALUES ('record',(a.fiscal_evidence->>'applied_on')::date,0,a.created_at),('release',a.released_on,1,a.released_at)) z(event,day,rank,ts)
         WHERE a.company_id=p_company AND a.direction='out' AND z.day IS NOT NULL
           AND ((a.fiscal_evidence->>'ras')::bigint>0 OR (a.fiscal_evidence->>'lost')::bigint>0)
        UNION ALL
        -- C6 (0960): a posted pay run and its reversal (aggregated lines kept in ledger_pay_run_events).
        SELECT 'pay_run', pr.run_id, pr.event, pr.event_date, CASE pr.event WHEN 'post' THEN 0 ELSE 1 END, pr.created_at, 0
          FROM public.ledger_pay_run_events pr WHERE pr.company_id = p_company
      ) x
     WHERE NOT EXISTS (SELECT 1 FROM public.ledger_source_events ev
                        WHERE ev.company_id = p_company AND ev.source_type = x.source_type AND ev.source_id = x.source_id
                          AND ev.source_event = x.source_event)
  $$
  $ddl$;
  EXECUTE $ddl$
CREATE OR REPLACE FUNCTION app._ledger_event_post(p_type text, p_id uuid, p_event text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_type='fiscal_allocation' THEN
      PERFORM app._cgi_post_allocation(p_id,p_event);
    ELSIF p_type = 'invoice' THEN
      PERFORM app._ledger_from_invoice(p_id);
    ELSIF p_type = 'invoice_holdback' THEN
      PERFORM app._ledger_from_holdback_release(p_id);
    ELSIF p_type = 'supplier_invoice' THEN
      PERFORM app._ledger_from_supplier_invoice(p_id);
    ELSIF p_type = 'expense' THEN
      PERFORM app._ledger_from_expense(p_id, p_event);
    ELSIF p_type = 'payment' THEN
      PERFORM app._ledger_from_payment_status(substr(p_event, 8)::bigint);
    ELSIF p_type = 'cash_movement' THEN
      PERFORM app._ledger_from_cash_movement(p_id);
    ELSIF p_type = 'stock_movement' THEN
      PERFORM app._ledger_from_stock_movement(p_id);
    ELSIF p_type = 'vat_withholding' THEN
      PERFORM app._ledger_from_vat_withholding(p_id, p_event);
    ELSIF p_type = 'pay_run' THEN
      PERFORM app._ledger_from_pay_run(p_id, p_event);
    ELSE
      RAISE EXCEPTION 'invalid_event';
    END IF;
  END
  $$
  $ddl$;
  EXECUTE 'ALTER FUNCTION app._ledger_pending_events(uuid) OWNER TO app_owner';
  EXECUTE 'ALTER FUNCTION app._ledger_event_post(text, uuid, text) OWNER TO app_owner';
  EXECUTE 'REVOKE EXECUTE ON FUNCTION app._ledger_pending_events(uuid) FROM PUBLIC';
  EXECUTE 'REVOKE EXECUTE ON FUNCTION app._ledger_event_post(text, uuid, text) FROM PUBLIC';
END
$replay$;

-- True when the replay knows pay runs (both functions carry the pay_run branch of this file).
CREATE FUNCTION app._ledger_pay_run_wired() RETURNS boolean
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
BEGIN
  RETURN position('''pay_run''' IN pg_get_functiondef('app._ledger_pending_events(uuid)'::regprocedure)) > 0
     AND position('''pay_run''' IN pg_get_functiondef('app._ledger_event_post(text,uuid,text)'::regprocedure)) > 0;
END $$;
ALTER FUNCTION app._ledger_pay_run_wired() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ledger_pay_run_wired() FROM PUBLIC, app_user;

-- ---------------------------------------------------------------------------------------------
-- 5. Post (payroll.post; PIN at the API)
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.payroll_run_post_once(p_event uuid, p_run uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'pay_run_post';
  h text;
  v uuid;
  r public.pay_runs%ROWTYPE;
  v_set public.ledger_settings;
  v_date date;
  v_run_no integer;
  v_no integer;
  v_slip uuid;
  v_lines jsonb;
  v_bad text;
  v_entry uuid;
  v_label text;
  v_pstatus text;
  v_ystatus text;
  pe record;
  t jsonb;
BEGIN
  PERFORM app._payroll_guard('payroll.post');
  IF NOT app._ledger_pay_run_wired() THEN
    RAISE EXCEPTION 'invalid_event' USING DETAIL = 'ledger_upgrade_pending';
  END IF;
  IF p_run IS NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  h := encode(sha256(convert_to(jsonb_build_array(p_run)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;

  -- 1. The month's run lock.
  SELECT * INTO r FROM public.pay_runs x WHERE x.company_id = c AND x.id = p_run FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF r.status IN ('valide', 'annule') THEN
    RAISE EXCEPTION 'already_decided';
  ELSIF r.status <> 'verifie' THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;

  -- 2. Under the lock: the checked preview is still exactly what a compute would write, and nothing blocks.
  IF NOT app._payroll_run_fresh(p_run) THEN
    RAISE EXCEPTION 'stale';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(app._payroll_run_warnings(p_run, true)) w WHERE (w ->> 'blocking')::boolean) THEN
    RAISE EXCEPTION 'run_blocked';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.pay_run_employees pe2
                  WHERE pe2.company_id = c AND pe2.run_id = p_run AND pe2.excluded_reason IS NULL) THEN
    RAISE EXCEPTION 'run_empty';
  END IF;
  -- Advances taken back need C8 (the advances themselves, their balance, the 3431 check): refused until then.
  IF EXISTS (SELECT 1 FROM public.pay_run_employees pe2
              WHERE pe2.company_id = c AND pe2.run_id = p_run
                AND (jsonb_array_length(coalesce(pe2.typed -> 'advances', '[]'::jsonb)) > 0
                     OR jsonb_array_length(coalesce(pe2.inputs -> 'advances', '[]'::jsonb)) > 0
                     OR coalesce((pe2.result -> 'totals' ->> 'advances_centimes')::bigint, 0) <> 0)) THEN
    RAISE EXCEPTION 'advances_unsupported';
  END IF;
  -- Every line of the preview names a rubric of the company (labels and ledger key come from it).
  SELECT l ->> 'rubric' INTO v_bad
    FROM public.pay_run_employees pe2
    CROSS JOIN LATERAL jsonb_array_elements(pe2.result -> 'lines') l
   WHERE pe2.company_id = c AND pe2.run_id = p_run AND pe2.excluded_reason IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.pay_rubrics rb WHERE rb.company_id = c AND rb.code = l ->> 'rubric')
   LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'rule_missing' USING DETAIL = v_bad;
  END IF;

  -- The entry date; a month before the books start is closed to postings (live or paused).
  v_date := (make_date(r.year, r.month, 1) + interval '1 month' - interval '1 day')::date;
  SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = c FOR SHARE;
  IF v_set.books_start IS NOT NULL AND v_date < v_set.books_start THEN
    RAISE EXCEPTION 'period_locked';
  END IF;
  -- A locked month or a closed year refuses too, live AND paused (Fable C6 review): a paused posting into a locked
  -- month would wait in ledger_pay_run_events and make every resume fail on period_locked.
  SELECT p.status, y.status INTO v_pstatus, v_ystatus
    FROM public.fiscal_periods p JOIN public.fiscal_years y ON y.company_id = p.company_id AND y.id = p.fiscal_year_id
   WHERE p.company_id = c AND v_date BETWEEN p.start_date AND p.end_date;
  IF v_ystatus = 'closed' THEN
    RAISE EXCEPTION 'year_closed';
  ELSIF v_pstatus IS NOT NULL AND v_pstatus <> 'open' THEN
    RAISE EXCEPTION 'period_locked';
  END IF;

  -- 3-4. Numbers, then the payslips from the stored preview (ordered by name, so the book reads in order).
  v_run_no := app.next_document_number(c, 'pay_run', r.year);
  FOR pe IN SELECT y.employee_id, y.inputs, y.source, y.result, y.params_snapshot
              FROM public.pay_run_employees y
              JOIN public.employees e ON e.company_id = y.company_id AND e.id = y.employee_id
             WHERE y.company_id = c AND y.run_id = p_run AND y.excluded_reason IS NULL
             ORDER BY lower(e.display_name), y.employee_id LOOP
    t := pe.result -> 'totals';
    v_no := app.next_document_number(c, 'payslip', r.year);
    INSERT INTO public.payslips (company_id, run_id, employee_id, year, month, number, display_number, pay_basis, pay_method,
                                 dependents, days_declared, totals, gross_centimes, cnss_base_centimes, net_taxable_centimes,
                                 ir_centimes, net_centimes, net_to_pay_centimes, employer_total_centimes, ir_annual_base_centimes,
                                 ir_annual_before_family_centimes, ir_annual_centimes, choices, params_snapshot)
    VALUES (c, p_run, pe.employee_id, r.year, r.month, v_no,
            'BP-' || r.year::text || '-' || lpad(v_no::text, greatest(4, length(v_no::text)), '0'),
            pe.inputs ->> 'pay_basis', pe.source -> 'profile' -> 'facts' ->> 'pay_method',
            coalesce((pe.inputs ->> 'dependents')::int, 0), (t ->> 'days_declared')::numeric::int, t,
            (t ->> 'gross_centimes')::bigint, (t ->> 'cnss_base_centimes')::bigint, (t ->> 'net_taxable_centimes')::bigint,
            (t ->> 'ir_centimes')::bigint, (t ->> 'net_centimes')::bigint, (t ->> 'net_to_pay_centimes')::bigint,
            (t ->> 'employer_total_centimes')::bigint, (t ->> 'ir_annual_base_centimes')::numeric,
            (t ->> 'ir_annual_before_family_centimes')::numeric, (t ->> 'ir_annual_centimes')::numeric,
            coalesce(pe.params_snapshot -> 'choices', '{}'::jsonb), pe.params_snapshot)
    RETURNING id INTO v_slip;
    INSERT INTO public.payslip_lines (company_id, payslip_id, position, rubric_code, kind, label_fr, label_ar, ledger_key, quantity,
                                      unit, base_centimes, rate_bp, gain_centimes, deduction_centimes, employer_centimes, ref)
    SELECT c, v_slip, (l ->> 'position')::smallint, l ->> 'rubric', l ->> 'kind', rb.label_fr, rb.label_ar, rb.ledger_key,
           (l ->> 'quantity')::numeric, l ->> 'unit', (l ->> 'base_centimes')::bigint, (l ->> 'rate_bp')::numeric,
           (l ->> 'gain_centimes')::bigint, (l ->> 'deduction_centimes')::bigint, (l ->> 'employer_centimes')::bigint, l ->> 'ref'
      FROM jsonb_array_elements(pe.result -> 'lines') l
      JOIN public.pay_rubrics rb ON rb.company_id = c AND rb.code = l ->> 'rubric';
  END LOOP;

  -- 5. The aggregated entry: kept on the ledger side, written now when the ledger is live (else at the replay).
  v_lines := app._payroll_run_ledger_lines(p_run);
  v_label := 'Paie ' || lpad(r.month::text, 2, '0') || '/' || r.year::text || ' PAIE-' || r.year::text || '-'
             || lpad(v_run_no::text, greatest(4, length(v_run_no::text)), '0');
  INSERT INTO public.ledger_pay_run_events (company_id, run_id, event, event_date, label, lines, total_centimes)
  VALUES (c, p_run, 'post', v_date, v_label, v_lines,
          (SELECT coalesce(sum((x ->> 'debit')::bigint), 0) FROM jsonb_array_elements(v_lines) x));
  IF coalesce(v_set.live, false) THEN
    v_entry := app._ledger_from_pay_run(p_run, 'post');
  END IF;

  UPDATE public.pay_runs x
     SET status = 'valide', number = 'PAIE-' || r.year::text || '-' || lpad(v_run_no::text, greatest(4, length(v_run_no::text)), '0'),
         posted_by = app.current_user_id(), posted_at = now(), ledger_entry_id = v_entry, updated_at = now()
   WHERE x.company_id = c AND x.id = p_run;
  RETURN app._event_end(p_event, k, h, p_run);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Reverse a posted run (owner only, payroll.post; PIN at the API)
-- ---------------------------------------------------------------------------------------------
-- Allowed while the ledger month is open. "No wage payment recorded, no declaration filed" (spec §3.6) cannot be
-- broken yet: pay_run_payments (C8) and pay_declarations (C9) do not exist; each of those blocks restates this function
-- with its refusal. Advances: none can be taken back before C8 (the post refuses them), so none to restore.
CREATE FUNCTION app.payroll_run_reverse_once(p_event uuid, p_run uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'pay_run_reverse';
  h text;
  v uuid;
  r public.pay_runs%ROWTYPE;
  v_reason text := btrim(p_reason);
  v_set public.ledger_settings;
  v_post public.ledger_pay_run_events;
  v_pstatus text;
  v_ystatus text;
  v_before boolean;
BEGIN
  PERFORM app._payroll_guard('payroll.post');
  IF NOT app.is_owner() THEN
    RAISE EXCEPTION 'forbidden_role';
  END IF;
  IF NOT app._ledger_pay_run_wired() THEN
    RAISE EXCEPTION 'invalid_event' USING DETAIL = 'ledger_upgrade_pending';
  END IF;
  IF p_run IS NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF v_reason IS NULL OR v_reason = '' THEN
    RAISE EXCEPTION 'reason_required';
  END IF;
  IF char_length(v_reason) > 300 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  h := encode(sha256(convert_to(jsonb_build_array(p_run, v_reason)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;
  SELECT * INTO r FROM public.pay_runs x WHERE x.company_id = c AND x.id = p_run FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF r.status = 'annule' THEN
    RAISE EXCEPTION 'already_decided';
  ELSIF r.status <> 'valide' THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;
  SELECT * INTO v_post FROM public.ledger_pay_run_events x WHERE x.company_id = c AND x.run_id = p_run AND x.event = 'post';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;

  -- The ledger month must be open (live or paused: never a locked month or a closed year). A run dated before the
  -- books start was posted before the ledger existed: its post event was carried in as before_start (no entry), so
  -- its reversal is the payroll side only with the same skip (Fable C6 review), never period_locked.
  SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = c FOR SHARE;
  v_before := v_set.books_start IS NOT NULL AND v_post.event_date < v_set.books_start
              AND NOT EXISTS (SELECT 1 FROM public.ledger_source_events ev
                               WHERE ev.company_id = c AND ev.source_type = 'pay_run' AND ev.source_id = p_run
                                 AND ev.source_event = 'post' AND ev.entry_id IS NOT NULL);
  -- A post that has an entry in a month now before the books start: the books cannot take its mirror.
  IF v_set.books_start IS NOT NULL AND v_post.event_date < v_set.books_start AND NOT v_before THEN
    RAISE EXCEPTION 'period_locked';
  END IF;
  SELECT p.status, y.status INTO v_pstatus, v_ystatus
    FROM public.fiscal_periods p JOIN public.fiscal_years y ON y.company_id = p.company_id AND y.id = p.fiscal_year_id
   WHERE p.company_id = c AND v_post.event_date BETWEEN p.start_date AND p.end_date;
  IF v_before THEN
    NULL;
  ELSIF v_ystatus = 'closed' THEN
    RAISE EXCEPTION 'year_closed';
  ELSIF v_pstatus IS NOT NULL AND v_pstatus <> 'open' THEN
    RAISE EXCEPTION 'period_locked';
  END IF;

  UPDATE public.payslips p SET status = 'annule', cancelled_at = now()
   WHERE p.company_id = c AND p.run_id = p_run AND p.status = 'valide';
  INSERT INTO public.ledger_pay_run_events (company_id, run_id, event, event_date, label, lines, total_centimes)
  VALUES (c, p_run, 'reverse', v_post.event_date, left('Annulation ' || v_post.label, 200),
          (SELECT jsonb_agg(jsonb_build_object('key', x ->> 'key', 'debit', (x ->> 'credit')::bigint, 'credit', (x ->> 'debit')::bigint) ORDER BY n)
             FROM jsonb_array_elements(v_post.lines) WITH ORDINALITY AS l (x, n)),
          v_post.total_centimes);
  IF v_before THEN
    PERFORM app._ledger_skip(c, 'pay_run', p_run, 'reverse', 'before_start');
  ELSIF coalesce(v_set.live, false) THEN
    PERFORM app._ledger_from_pay_run(p_run, 'reverse');
  END IF;
  UPDATE public.pay_runs x
     SET status = 'annule', reversed_by = app.current_user_id(), reversed_at = now(), reverse_reason = v_reason, updated_at = now()
   WHERE x.company_id = c AND x.id = p_run;
  RETURN app._event_end(p_event, k, h, p_run);
END $$;

ALTER FUNCTION app.payroll_run_post_once(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.payroll_run_reverse_once(uuid, uuid, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_run_post_once(uuid, uuid), app.payroll_run_reverse_once(uuid, uuid, text) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.payroll_run_post_once(uuid, uuid), app.payroll_run_reverse_once(uuid, uuid, text) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 7. Stale triggers: leave a posted run alone (restated from 0958_pay_run_check.sql:250 and :275)
-- ---------------------------------------------------------------------------------------------
-- One change each: the UPDATE also requires the run to be brouillon or verifie. A writer that read the run before a
-- posting and then waited on its row lock re-checks the row after the commit (READ COMMITTED): the run is valide, the
-- UPDATE skips it, and the pay terms / facts / settings write goes through (a change for a posted month is C12's).
CREATE OR REPLACE FUNCTION app.tg_payroll_profile_changed() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  x record;
  v_prof jsonb;
BEGIN
  FOR x IN SELECT r.id, make_date(r.year, r.month, 1) AS m, pe.source -> 'profile' AS prof
             FROM public.pay_runs r
             JOIN public.pay_run_employees pe ON pe.company_id = r.company_id AND pe.run_id = r.id
            WHERE r.company_id = NEW.company_id AND pe.employee_id = NEW.employee_id
              AND r.status IN ('brouillon', 'verifie') AND r.computed_at IS NOT NULL AND r.stale_at IS NULL
              AND make_date(r.year, r.month, 1) >= NEW.valid_from LOOP
    v_prof := app._payroll_profile(NEW.company_id, NEW.employee_id, x.m);
    IF (v_prof -> 'terms', v_prof -> 'facts') IS DISTINCT FROM (x.prof -> 'terms', x.prof -> 'facts') THEN
      UPDATE public.pay_runs r
         SET status = 'brouillon', checked_by = NULL, checked_at = NULL, self_checked = false,
             stale_at = now(), stale_reason = TG_TABLE_NAME, updated_at = now()
       WHERE r.company_id = NEW.company_id AND r.id = x.id AND r.status IN ('brouillon', 'verifie');
    END IF;
  END LOOP;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION app.tg_payroll_settings_changed() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  x record;
BEGIN
  FOR x IN SELECT r.id, make_date(r.year, r.month, 1) AS m, r.params_snapshot -> 'p_params' -> 'settings' AS settings
             FROM public.pay_runs r
            WHERE r.company_id = NEW.company_id AND r.status IN ('brouillon', 'verifie')
              AND r.computed_at IS NOT NULL AND r.stale_at IS NULL
              AND make_date(r.year, r.month, 1) >= NEW.valid_from LOOP
    IF app._payroll_settings_profile(NEW.company_id, x.m) IS DISTINCT FROM x.settings THEN
      UPDATE public.pay_runs r
         SET status = 'brouillon', checked_by = NULL, checked_at = NULL, self_checked = false,
             stale_at = now(), stale_reason = 'payroll_settings', updated_at = now()
       WHERE r.company_id = NEW.company_id AND r.id = x.id AND r.status IN ('brouillon', 'verifie');
    END IF;
  END LOOP;
  RETURN NULL;
END $$;
ALTER FUNCTION app.tg_payroll_profile_changed() OWNER TO app_owner;
ALTER FUNCTION app.tg_payroll_settings_changed() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_payroll_profile_changed(), app.tg_payroll_settings_changed() FROM PUBLIC, app_user;
