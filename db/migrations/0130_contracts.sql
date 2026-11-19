-- 0130: Marchés step MP3a — the won marché (contract): permissions, term sets, contracts, the frozen
-- price schedule, guarantees on a contract, the Checker subjects contract_terms / decompte_approved,
-- chatter wiring, project + Drive folder. Spec docs/superpowers/specs/2026-11-19-mp3-contracts-decomptes.md
-- (background plan-new-apps §6.1–6.5). REVIEW STOP: money rules on the contract, Checker gate.
--
-- NO legal figure lives in a function. Every rate / cap / period is a column of the contract, copied
-- from a term set (contract_term_sets, seeded per company: travaux_ccag_t_2016 filled with the CCAG-T
-- 2016 values, the three others EMPTY), typed from the CPS and approved by the Checker
-- (subject contract_terms, rev = terms_rev).
--
-- 1. Permissions contracts.view (read contracts, lines, events, décomptes, holdbacks, clocks),
--    contracts.manage (+ view: write them), contracts.post (+ manage: invoice from a décompte, PIN in
--    the API). Templates of NEW companies: admin all three; ventes view + manage; checker view.
--    Existing companies: owners only until the CEO ticks them (rule of 0012).
-- 2. contract_term_sets (per company, keys travaux_ccag_t_2016 | fournitures | services | prive),
--    to_check true until the company edits a set (app.contract_term_set_save, contracts.manage).
-- 3. contracts: direction 'sale' only (CHECK; 'purchase' opens in 0085). Every contract owns a
--    project (given, else one is made "Marché <number>"). initial_ht / vat / ttc frozen at creation
--    from the lines with the rule of app.tender_amounts: per lot and per VAT rate, VAT = round(sum of
--    line HT x rate / 10000), half away from zero. Terms nullable until filled; payment_decree is
--    forced false on a private contract (CHECK). Any terms edit bumps terms_rev and supersedes the
--    waiting contract_terms check. Terms complete = every term filled (revision_vat_rate_bp included;
--    defaulted to the lines' rate when they have exactly one) and one day of penalty <= the cap
--    (penalty_cap_bp x 100 >= penalty_per_day_millionths).
-- 4. contract_price_lines: frozen copy of the won tender lines (or of the typed lines of a contract
--    made alone); immutable for every role (trigger, immutable_row). amendment_id (FK in 0131) stays
--    NULL in v1 (amendments change amounts / days only).
-- 5. guarantees (0068 table): + contract_id, + expected_setup_on; guarantees_owner_check replaced by
--    CHECK (tender_id IS NOT NULL OR contract_id IS NOT NULL). A contract's guarantees carry
--    contract_id only (tender_id NULL), so app.guarantee_save (provisoire rule) never touches them;
--    app._guarantee_locked is restated (0068 body + one branch: no tender -> the contract is locked)
--    so guarantee_request_release / mark_released / mark_called / request_check work on them.
--    The définitive is prepared a_constituer at creation and kept in step with the terms while
--    a_constituer: amount = ceil(initial_ttc x caution_definitive_bp / 10000 / 100) x 100 (rounded UP
--    to the dirham), expected_setup_on = approval_notified_on + caution_definitive_days. A retenue
--    guarantee likewise when retenue_replaced_by_caution (amount = the retenue cap, 0131).
--    contract_guarantee_save (0131) writes them.
-- 6. text_checks subjects + contract_terms, decompte_approved (full list restated after 0100).
--    app.decide_text_check restated from the 0100 body + the two subjects in the "asker cannot
--    approve" branch, and (QA MEDIUM 5) the user who recorded a décompte's buyer figures cannot
--    approve its decompte_approved check (owner under app._owner_may_self_approve() excepted).
-- 7. Chatter: public_contract and decompte join app.chatter_require (contracts.view) and
--    app._chatter_table, restated from the 0068 bodies (the latest). The decompte branch reads
--    public.decomptes (0132), bound at run time.
-- 8. Drive: a contract made from a tender uses the tender's folder; alone: Marchés publics / <year> /
--    "Marché <number>" + seven sub-folders.
-- 9. client_events kinds contract_create, contract_from_tender (db/README.md).
--
-- Lock order: contract (FOR UPDATE) -> its lines / events / décomptes / guarantees -> text_checks.

-- ---------------------------------------------------------------------------------------------
-- 1. Permissions
-- ---------------------------------------------------------------------------------------------

INSERT INTO public.permissions (code, requires, shop_safe) VALUES
  ('contracts.view', '{}', false),
  ('contracts.manage', '{contracts.view}', false),
  ('contracts.post', '{contracts.manage}', false);
INSERT INTO public.template_role_permissions (template_key, permission_code) VALUES
  ('admin', 'contracts.view'),
  ('admin', 'contracts.manage'),
  ('admin', 'contracts.post'),
  ('ventes', 'contracts.view'),
  ('ventes', 'contracts.manage'),
  ('checker', 'contracts.view');

-- ---------------------------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.contract_term_sets (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id                  uuid NOT NULL REFERENCES public.companies (id),
  key                         text NOT NULL CHECK (key IN ('travaux_ccag_t_2016', 'fournitures', 'services', 'prive')),
  label                       text NOT NULL CHECK (label = btrim(label) AND length(label) BETWEEN 1 AND 120),
  caution_definitive_bp       integer CHECK (caution_definitive_bp BETWEEN 0 AND 10000),
  caution_definitive_days     integer CHECK (caution_definitive_days BETWEEN 0 AND 3650),
  retenue_bp                  integer CHECK (retenue_bp BETWEEN 0 AND 10000),
  retenue_cap_bp              integer CHECK (retenue_cap_bp BETWEEN 0 AND 10000),
  retenue_basis               text CHECK (retenue_basis IN ('ttc', 'ht')),
  retenue_replaced_by_caution boolean,
  penalty_per_day_millionths  integer CHECK (penalty_per_day_millionths BETWEEN 0 AND 1000000),
  penalty_cap_bp              integer CHECK (penalty_cap_bp BETWEEN 0 AND 10000),
  payment_days                integer CHECK (payment_days BETWEEN 0 AND 3650),
  guarantee_months            integer CHECK (guarantee_months BETWEEN 0 AND 240),
  revisable                   boolean,
  payment_decree              boolean,
  to_check                    boolean NOT NULL DEFAULT true,
  UNIQUE (company_id, id),
  UNIQUE (company_id, key)
);

CREATE TABLE public.contracts (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id                  uuid NOT NULL REFERENCES public.companies (id),
  number                      text NOT NULL CHECK (number = btrim(number) AND length(number) BETWEEN 1 AND 60),
  object                      text NOT NULL CHECK (object = btrim(object) AND length(object) BETWEEN 1 AND 2000),
  nature                      text NOT NULL CHECK (nature IN ('travaux', 'fournitures', 'services')),
  client_kind                 text NOT NULL CHECK (client_kind IN ('public', 'private')),
  direction                   text NOT NULL DEFAULT 'sale' CHECK (direction = 'sale'),
  customer_id                 uuid NOT NULL,
  tender_id                   uuid,
  lot_ids                     uuid[] NOT NULL DEFAULT '{}',
  project_id                  uuid NOT NULL,
  drive_folder_id             uuid,
  approval_notified_on        date,
  execution_days              integer NOT NULL CHECK (execution_days BETWEEN 1 AND 36500),
  initial_ht_centimes         bigint NOT NULL CHECK (initial_ht_centimes BETWEEN 0 AND 100000000000000),
  initial_vat_centimes        bigint NOT NULL CHECK (initial_vat_centimes BETWEEN 0 AND 100000000000000),
  initial_ttc_centimes        bigint NOT NULL,
  status                      text NOT NULL DEFAULT 'notifie'
                              CHECK (status IN ('notifie', 'en_cours', 'ajourne', 'recu_provisoire', 'recu_definitif', 'solde', 'resilie')),
  resiliation_note            text CHECK (resiliation_note IS NULL OR length(resiliation_note) BETWEEN 1 AND 500),
  term_set                    text CHECK (term_set IN ('travaux_ccag_t_2016', 'fournitures', 'services', 'prive')),
  caution_definitive_bp       integer CHECK (caution_definitive_bp BETWEEN 0 AND 10000),
  caution_definitive_days     integer CHECK (caution_definitive_days BETWEEN 0 AND 3650),
  retenue_bp                  integer CHECK (retenue_bp BETWEEN 0 AND 10000),
  retenue_cap_bp              integer CHECK (retenue_cap_bp BETWEEN 0 AND 10000),
  retenue_basis               text CHECK (retenue_basis IN ('ttc', 'ht')),
  retenue_replaced_by_caution boolean,
  penalty_per_day_millionths  integer CHECK (penalty_per_day_millionths BETWEEN 0 AND 1000000),
  penalty_cap_bp              integer CHECK (penalty_cap_bp BETWEEN 0 AND 10000),
  payment_days                integer CHECK (payment_days BETWEEN 0 AND 3650),
  guarantee_months            integer CHECK (guarantee_months BETWEEN 0 AND 240),
  revisable                   boolean,
  revision_formula            text CHECK (revision_formula IS NULL OR length(revision_formula) BETWEEN 1 AND 2000),
  advance_terms               text CHECK (advance_terms IS NULL OR length(advance_terms) BETWEEN 1 AND 2000),
  revision_vat_rate_bp        integer CHECK (revision_vat_rate_bp BETWEEN 0 AND 10000),
  payment_decree              boolean,
  terms_rev                   integer NOT NULL DEFAULT 1 CHECK (terms_rev >= 1),
  rev                         integer NOT NULL DEFAULT 1 CHECK (rev >= 1),
  created_by                  uuid NOT NULL,
  created_at                  timestamptz NOT NULL DEFAULT now(),
  updated_at                  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, number),
  CHECK (initial_ht_centimes + initial_vat_centimes = initial_ttc_centimes),
  CHECK (client_kind = 'public' OR payment_decree IS NOT TRUE),
  CHECK ((status = 'resilie') = (resiliation_note IS NOT NULL)),
  FOREIGN KEY (company_id, customer_id) REFERENCES public.customers (company_id, id),
  FOREIGN KEY (company_id, tender_id) REFERENCES public.tenders (company_id, id),
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id),
  FOREIGN KEY (company_id, drive_folder_id) REFERENCES public.drive_folders (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
-- One contract per won tender (a tender won on several lots makes one marché with lot_ids).
CREATE UNIQUE INDEX contracts_tender_uq ON public.contracts (company_id, tender_id) WHERE tender_id IS NOT NULL;
CREATE INDEX contracts_status_idx ON public.contracts (company_id, status);

CREATE TABLE public.contract_price_lines (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid NOT NULL REFERENCES public.companies (id),
  contract_id         uuid NOT NULL,
  lot_id              uuid,
  position            integer NOT NULL CHECK (position BETWEEN 1 AND 1000000),
  kind                text NOT NULL CHECK (kind IN ('section', 'prix')),
  price_no            text CHECK (price_no IS NULL OR (price_no = btrim(price_no) AND length(price_no) BETWEEN 1 AND 30)),
  designation         text NOT NULL CHECK (designation = btrim(designation) AND length(designation) BETWEEN 1 AND 2000),
  unit                text CHECK (unit IS NULL OR (unit = btrim(unit) AND length(unit) BETWEEN 1 AND 30)),
  quantity            numeric(14,3) CHECK (quantity > 0),
  unit_price_centimes bigint CHECK (unit_price_centimes BETWEEN 0 AND 100000000000000),
  vat_rate_bp         integer CHECK (vat_rate_bp BETWEEN 0 AND 10000),
  ht_centimes         bigint,
  amendment_id        uuid,
  UNIQUE (company_id, id),
  UNIQUE (company_id, contract_id, id),
  CHECK ((kind = 'prix') = (quantity IS NOT NULL AND unit_price_centimes IS NOT NULL AND vat_rate_bp IS NOT NULL AND ht_centimes IS NOT NULL)),
  CHECK (kind = 'prix' OR (quantity IS NULL AND unit_price_centimes IS NULL AND vat_rate_bp IS NULL AND ht_centimes IS NULL)),
  FOREIGN KEY (company_id, contract_id) REFERENCES public.contracts (company_id, id),
  FOREIGN KEY (company_id, lot_id) REFERENCES public.tender_lots (company_id, id)
);
CREATE INDEX contract_price_lines_contract_idx ON public.contract_price_lines (company_id, contract_id, position);

ALTER TABLE public.contract_term_sets OWNER TO app_owner;
ALTER TABLE public.contracts OWNER TO app_owner;
ALTER TABLE public.contract_price_lines OWNER TO app_owner;

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.contract_term_sets FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.contracts FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.contract_price_lines FOR EACH ROW EXECUTE FUNCTION app.audit_row();

ALTER TABLE public.contract_term_sets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contracts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contract_price_lines ENABLE ROW LEVEL SECURITY;

CREATE POLICY contract_term_sets_select ON public.contract_term_sets FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('contracts.view')));
CREATE POLICY contracts_select ON public.contracts FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('contracts.view')));
CREATE POLICY contract_price_lines_select ON public.contract_price_lines FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('contracts.view')));

GRANT SELECT ON public.contract_term_sets, public.contracts, public.contract_price_lines TO app_user;

-- Frozen schedule: no change, no delete, for every role (definer functions included).
CREATE FUNCTION app.tg_contract_price_lines_frozen() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    RAISE EXCEPTION 'immutable_row';
  END
  $$;
CREATE TRIGGER contract_price_lines_frozen BEFORE UPDATE OR DELETE ON public.contract_price_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_contract_price_lines_frozen();

-- ---------------------------------------------------------------------------------------------
-- 3. Guarantees learn the contract
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.guarantees
  ADD COLUMN contract_id uuid,
  ADD COLUMN expected_setup_on date,
  DROP CONSTRAINT guarantees_owner_check,
  ADD CONSTRAINT guarantees_owner_check CHECK (tender_id IS NOT NULL OR contract_id IS NOT NULL),
  ADD CONSTRAINT guarantees_contract_fk FOREIGN KEY (company_id, contract_id) REFERENCES public.contracts (company_id, id);
-- One live définitive / retenue guarantee per contract.
CREATE UNIQUE INDEX guarantees_live_contract_uq ON public.guarantees (contract_id, kind)
  WHERE contract_id IS NOT NULL AND kind IN ('definitive', 'retenue') AND status IN ('a_constituer', 'active');
CREATE INDEX guarantees_contract_idx ON public.guarantees (company_id, contract_id) WHERE contract_id IS NOT NULL;

-- ---------------------------------------------------------------------------------------------
-- 4. Checker subjects (full list: 0100 + two)
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  r record;
  v_dropped integer := 0;
BEGIN
  FOR r IN SELECT c.conname FROM pg_constraint c
            WHERE c.conrelid = 'public.text_checks'::regclass AND c.contype = 'c'
              AND pg_get_constraintdef(c.oid) LIKE '%subject_type%' LOOP
    EXECUTE format('ALTER TABLE public.text_checks DROP CONSTRAINT %I', r.conname);
    v_dropped := v_dropped + 1;
  END LOOP;
  IF v_dropped <> 1 THEN
    RAISE EXCEPTION '0130: expected one subject_type CHECK on text_checks, found %', v_dropped;
  END IF;
END
$$;
ALTER TABLE public.text_checks ADD CONSTRAINT text_checks_subject_type_check
  CHECK (subject_type IN ('company_legal', 'customer', 'supplier', 'invoice', 'supplier_invoice', 'worker_identity',
                          'tender_bid', 'guarantee', 'company_qualification', 'contract_terms', 'decompte_approved'));

-- app.decide_text_check restated from the 0100 body (the latest) + 'contract_terms' and
-- 'decompte_approved' in the asker-cannot-approve branch. Everything else unchanged.
CREATE OR REPLACE FUNCTION app.decide_text_check(p_check_id uuid, p_approve boolean, p_note text DEFAULT NULL) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_status app.check_status;
    v_type text;
    v_subject uuid;
    v_requested_by uuid;
    v_me uuid;
  BEGIN
    PERFORM app.require_permission('text.check');
    SELECT c.status, c.subject_type, c.subject_id, c.requested_by INTO v_status, v_type, v_subject, v_requested_by
      FROM public.text_checks c
     WHERE c.company_id = app.current_company_id() AND c.id = p_check_id
       FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status <> 'waiting' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF p_approve IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_me := app.current_user_id();
    IF v_type = 'supplier_invoice'
       AND (v_requested_by = v_me
            OR EXISTS (SELECT 1 FROM public.supplier_invoices s
                        WHERE s.company_id = app.current_company_id() AND s.id = v_subject AND s.proposed_by = v_me))
       AND NOT (app.is_owner() AND app._owner_may_self_approve()) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF v_type = 'worker_identity'
       AND (v_requested_by = v_me
            OR EXISTS (SELECT 1 FROM public.worker_proposals w
                        WHERE w.company_id = app.current_company_id() AND w.employee_id = v_subject AND w.proposed_by = v_me))
       AND NOT (app.is_owner() AND app._owner_may_self_approve()) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF v_type IN ('tender_bid', 'guarantee', 'company_qualification', 'contract_terms', 'decompte_approved') AND v_requested_by = v_me
       AND NOT (app.is_owner() AND app._owner_may_self_approve()) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    -- QA fix (MEDIUM 5): who recorded the buyer's figures (0132 decomptes.recorded_by) cannot approve them.
    IF v_type = 'decompte_approved'
       AND EXISTS (SELECT 1 FROM public.decomptes d
                    WHERE d.company_id = app.current_company_id() AND d.id = v_subject AND d.recorded_by = v_me)
       AND NOT (app.is_owner() AND app._owner_may_self_approve()) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    UPDATE public.text_checks
       SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END::app.check_status,
           decided_by = v_me, decided_at = now(), note = nullif(btrim(p_note), '')
     WHERE id = p_check_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Term sets: seeded for every company (new ones by trigger)
-- ---------------------------------------------------------------------------------------------

-- The CCAG-T 2016 values (art. 15, 16/64, 65, 75; décret 2-16-344 art. 2) live HERE as seed rows of a
-- company table, never in a function. The other three sets ship empty.
CREATE FUNCTION app._seed_contract_term_sets(p_company uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    INSERT INTO public.contract_term_sets (company_id, key, label, caution_definitive_bp, caution_definitive_days, retenue_bp,
                                           retenue_cap_bp, retenue_basis, retenue_replaced_by_caution, penalty_per_day_millionths,
                                           penalty_cap_bp, payment_days, guarantee_months, revisable, payment_decree)
    VALUES (p_company, 'travaux_ccag_t_2016', 'Travaux — CCAG-T 2016', 300, 20, 1000, 700, 'ttc', false, 1000, 800, 60, 12, false, true)
    ON CONFLICT DO NOTHING;
    INSERT INTO public.contract_term_sets (company_id, key, label)
    VALUES (p_company, 'fournitures', 'Fournitures'), (p_company, 'services', 'Services'), (p_company, 'prive', 'Marché privé')
    ON CONFLICT DO NOTHING;
  $$;

CREATE FUNCTION app.tg_company_contract_term_sets() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._seed_contract_term_sets(NEW.id);
    RETURN NULL;
  END
  $$;
CREATE TRIGGER companies_contract_term_sets AFTER INSERT ON public.companies
  FOR EACH ROW EXECUTE FUNCTION app.tg_company_contract_term_sets();

SELECT app._seed_contract_term_sets(c.id) FROM public.companies c;

-- ---------------------------------------------------------------------------------------------
-- 6. Helpers
-- ---------------------------------------------------------------------------------------------

-- The contract of the company, locked. Another company's / unknown -> not_found.
CREATE FUNCTION app._contract_locked(p_contract uuid) RETURNS public.contracts
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    k public.contracts%ROWTYPE;
  BEGIN
    SELECT * INTO k FROM public.contracts x WHERE x.company_id = app.current_company_id() AND x.id = p_contract FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN k;
  END
  $$;

-- A closed contract (soldé / résilié) takes no more writes.
CREATE FUNCTION app._contract_require_open(p_status text) RETURNS void
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_status IN ('solde', 'resilie') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
  END
  $$;

-- Every term filled, and one day of penalty not above the cap.
CREATE FUNCTION app._contract_terms_complete(k public.contracts) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT k.caution_definitive_bp IS NOT NULL AND k.caution_definitive_days IS NOT NULL AND k.retenue_bp IS NOT NULL
       AND k.retenue_cap_bp IS NOT NULL AND k.retenue_basis IS NOT NULL AND k.retenue_replaced_by_caution IS NOT NULL
       AND k.penalty_per_day_millionths IS NOT NULL AND k.penalty_cap_bp IS NOT NULL AND k.payment_days IS NOT NULL
       AND k.guarantee_months IS NOT NULL AND k.revisable IS NOT NULL AND k.revision_vat_rate_bp IS NOT NULL
       AND k.payment_decree IS NOT NULL
       AND k.penalty_cap_bp::bigint * 100 >= k.penalty_per_day_millionths
  $$;

-- Internal. THE contract amounts from its lines (rule of app.tender_amounts): per lot and VAT rate,
-- HT = sum of line HT, VAT = round(HT x rate / 10000).
CREATE FUNCTION app._contract_line_amounts(p_contract uuid)
  RETURNS TABLE (lot_id uuid, rate_bp integer, ht_centimes bigint, vat_centimes bigint)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT g.lid, g.rate, g.ht, round(g.ht::numeric * g.rate / 10000)::bigint
      FROM (SELECT x.lot_id AS lid, x.vat_rate_bp AS rate, sum(x.ht_centimes)::bigint AS ht
              FROM public.contract_price_lines x
             WHERE x.contract_id = p_contract AND x.kind = 'prix'
             GROUP BY x.lot_id, x.vat_rate_bp) g
  $$;

-- A terms change: next terms revision, the waiting contract_terms check superseded.
-- QA fix (HIGH 1): the contract's décomptes not invoiced yet are computed from the live terms, so
-- each gets a new rev and its waiting decompte_approved check is superseded (app._contract_touch_decomptes,
-- 0132, bound at run time). Invoiced décomptes keep their frozen figures (0133).
CREATE FUNCTION app._contract_touch_terms(p_contract uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    UPDATE public.contracts SET terms_rev = terms_rev + 1, updated_at = now() WHERE id = p_contract;
    UPDATE public.text_checks SET status = 'superseded'
     WHERE company_id = app.current_company_id() AND subject_type = 'contract_terms' AND subject_id = p_contract AND status = 'waiting';
    PERFORM app._contract_touch_decomptes(p_contract);
  END
  $$;

-- The définitive caution the rule asks: ceil(initial_ttc x bp / 10000 / 100) x 100 (up to the
-- dirham). NULL when the rate is not filled or 0.
CREATE FUNCTION app._definitive_rule(k public.contracts) RETURNS bigint
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE WHEN coalesce(k.caution_definitive_bp, 0) = 0 THEN NULL
                ELSE nullif((ceil(k.initial_ttc_centimes::numeric * k.caution_definitive_bp / 1000000) * 100)::bigint, 0) END
  $$;

-- Internal. The contract's définitive (and, from 0131, retenue) guarantees kept in step with the
-- terms while a_constituer (and without a typed reason): created when missing, amount and expected
-- set-up date updated, deleted when the rule went away. 0131 restates it with the retenue branch.
CREATE FUNCTION app._contract_sync_guarantees(p_contract uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    k public.contracts%ROWTYPE;
    v_amt bigint;
    v_setup date;
  BEGIN
    SELECT * INTO k FROM public.contracts x WHERE x.id = p_contract;
    IF k.status IN ('recu_definitif', 'solde', 'resilie') THEN
      RETURN;
    END IF;
    v_amt := app._definitive_rule(k);
    v_setup := k.approval_notified_on + k.caution_definitive_days;
    IF v_amt IS NULL THEN
      DELETE FROM public.guarantees g WHERE g.contract_id = k.id AND g.kind = 'definitive' AND g.status = 'a_constituer';
    ELSIF EXISTS (SELECT 1 FROM public.guarantees g WHERE g.contract_id = k.id AND g.kind = 'definitive' AND g.status IN ('a_constituer', 'active')) THEN
      UPDATE public.guarantees g SET amount_centimes = v_amt, expected_setup_on = v_setup, rev = g.rev + 1
       WHERE g.contract_id = k.id AND g.kind = 'definitive' AND g.status = 'a_constituer' AND g.amount_reason IS NULL
         AND (g.amount_centimes, g.expected_setup_on) IS DISTINCT FROM (v_amt, v_setup);
    ELSE
      INSERT INTO public.guarantees (company_id, contract_id, kind, amount_centimes, expected_setup_on, created_by)
      VALUES (k.company_id, k.id, 'definitive', v_amt, v_setup, app.current_user_id());
    END IF;
  END
  $$;

-- Internal. Copies the 12 terms of a set onto the contract row (payment_decree false when private).
CREATE FUNCTION app._contract_apply_set(k public.contracts, p_key text) RETURNS public.contracts
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    s public.contract_term_sets%ROWTYPE;
  BEGIN
    SELECT * INTO s FROM public.contract_term_sets x WHERE x.company_id = app.current_company_id() AND x.key = p_key;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    k.term_set := s.key;
    k.caution_definitive_bp := s.caution_definitive_bp;
    k.caution_definitive_days := s.caution_definitive_days;
    k.retenue_bp := s.retenue_bp;
    k.retenue_cap_bp := s.retenue_cap_bp;
    k.retenue_basis := s.retenue_basis;
    k.retenue_replaced_by_caution := s.retenue_replaced_by_caution;
    k.penalty_per_day_millionths := s.penalty_per_day_millionths;
    k.penalty_cap_bp := s.penalty_cap_bp;
    k.payment_days := s.payment_days;
    k.guarantee_months := s.guarantee_months;
    k.revisable := s.revisable;
    k.payment_decree := CASE WHEN k.client_kind = 'private' AND s.payment_decree IS NOT NULL THEN false ELSE s.payment_decree END;
    RETURN k;
  END
  $$;

-- Internal. The term keys of p_fields applied to k (absent = unchanged; term_set first, the typed
-- keys over it). Bad value -> invalid_event.
CREATE FUNCTION app._contract_apply_terms(k public.contracts, p_fields jsonb) RETURNS public.contracts
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v integer;
  BEGIN
    PERFORM app._json_keys(p_fields, ARRAY['term_set', 'caution_definitive_bp', 'caution_definitive_days', 'retenue_bp', 'retenue_cap_bp',
                                           'retenue_basis', 'retenue_replaced_by_caution', 'penalty_per_day_millionths', 'penalty_cap_bp',
                                           'payment_days', 'guarantee_months', 'revisable', 'revision_formula', 'advance_terms',
                                           'revision_vat_rate_bp', 'payment_decree']);
    IF p_fields ? 'term_set' THEN
      k := app._contract_apply_set(k, app._j_text(p_fields, 'term_set'));
    END IF;
    IF p_fields ? 'caution_definitive_bp' THEN
      v := app._j_int(p_fields, 'caution_definitive_bp');
      IF v NOT BETWEEN 0 AND 10000 THEN RAISE EXCEPTION 'invalid_event'; END IF;
      k.caution_definitive_bp := v;
    END IF;
    IF p_fields ? 'caution_definitive_days' THEN
      v := app._j_int(p_fields, 'caution_definitive_days');
      IF v NOT BETWEEN 0 AND 3650 THEN RAISE EXCEPTION 'invalid_event'; END IF;
      k.caution_definitive_days := v;
    END IF;
    IF p_fields ? 'retenue_bp' THEN
      v := app._j_int(p_fields, 'retenue_bp');
      IF v NOT BETWEEN 0 AND 10000 THEN RAISE EXCEPTION 'invalid_event'; END IF;
      k.retenue_bp := v;
    END IF;
    IF p_fields ? 'retenue_cap_bp' THEN
      v := app._j_int(p_fields, 'retenue_cap_bp');
      IF v NOT BETWEEN 0 AND 10000 THEN RAISE EXCEPTION 'invalid_event'; END IF;
      k.retenue_cap_bp := v;
    END IF;
    IF p_fields ? 'retenue_basis' THEN
      k.retenue_basis := app._j_text(p_fields, 'retenue_basis');
      IF k.retenue_basis NOT IN ('ttc', 'ht') THEN RAISE EXCEPTION 'invalid_event'; END IF;
    END IF;
    IF p_fields ? 'retenue_replaced_by_caution' THEN k.retenue_replaced_by_caution := app._j_bool(p_fields, 'retenue_replaced_by_caution'); END IF;
    IF p_fields ? 'penalty_per_day_millionths' THEN
      v := app._j_int(p_fields, 'penalty_per_day_millionths');
      IF v NOT BETWEEN 0 AND 1000000 THEN RAISE EXCEPTION 'invalid_event'; END IF;
      k.penalty_per_day_millionths := v;
    END IF;
    IF p_fields ? 'penalty_cap_bp' THEN
      v := app._j_int(p_fields, 'penalty_cap_bp');
      IF v NOT BETWEEN 0 AND 10000 THEN RAISE EXCEPTION 'invalid_event'; END IF;
      k.penalty_cap_bp := v;
    END IF;
    IF p_fields ? 'payment_days' THEN
      v := app._j_int(p_fields, 'payment_days');
      IF v NOT BETWEEN 0 AND 3650 THEN RAISE EXCEPTION 'invalid_event'; END IF;
      k.payment_days := v;
    END IF;
    IF p_fields ? 'guarantee_months' THEN
      v := app._j_int(p_fields, 'guarantee_months');
      IF v NOT BETWEEN 0 AND 240 THEN RAISE EXCEPTION 'invalid_event'; END IF;
      k.guarantee_months := v;
    END IF;
    IF p_fields ? 'revisable' THEN k.revisable := app._j_bool(p_fields, 'revisable'); END IF;
    IF p_fields ? 'revision_formula' THEN
      k.revision_formula := app._j_text(p_fields, 'revision_formula');
      IF length(k.revision_formula) > 2000 THEN RAISE EXCEPTION 'invalid_event'; END IF;
    END IF;
    IF p_fields ? 'advance_terms' THEN
      k.advance_terms := app._j_text(p_fields, 'advance_terms');
      IF length(k.advance_terms) > 2000 THEN RAISE EXCEPTION 'invalid_event'; END IF;
    END IF;
    IF p_fields ? 'revision_vat_rate_bp' THEN
      v := app._j_int(p_fields, 'revision_vat_rate_bp');
      IF v IS NOT NULL AND NOT app._rate_active(v) THEN RAISE EXCEPTION 'invalid_rate'; END IF;
      k.revision_vat_rate_bp := v;
    END IF;
    IF p_fields ? 'payment_decree' THEN
      k.payment_decree := app._j_bool(p_fields, 'payment_decree');
    END IF;
    IF k.client_kind = 'private' AND k.payment_decree IS NOT NULL THEN
      k.payment_decree := false;
    END IF;
    RETURN k;
  END
  $$;

-- Internal. Writes the 16 term columns of k; true when one changed.
CREATE FUNCTION app._contract_write_terms(k public.contracts) RETURNS boolean
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    UPDATE public.contracts x
       SET term_set = k.term_set, caution_definitive_bp = k.caution_definitive_bp, caution_definitive_days = k.caution_definitive_days,
           retenue_bp = k.retenue_bp, retenue_cap_bp = k.retenue_cap_bp, retenue_basis = k.retenue_basis,
           retenue_replaced_by_caution = k.retenue_replaced_by_caution, penalty_per_day_millionths = k.penalty_per_day_millionths,
           penalty_cap_bp = k.penalty_cap_bp, payment_days = k.payment_days, guarantee_months = k.guarantee_months,
           revisable = k.revisable, revision_formula = k.revision_formula, advance_terms = k.advance_terms,
           revision_vat_rate_bp = k.revision_vat_rate_bp, payment_decree = k.payment_decree, updated_at = now()
     WHERE x.id = k.id
       AND (x.term_set, x.caution_definitive_bp, x.caution_definitive_days, x.retenue_bp, x.retenue_cap_bp, x.retenue_basis,
            x.retenue_replaced_by_caution, x.penalty_per_day_millionths, x.penalty_cap_bp, x.payment_days, x.guarantee_months,
            x.revisable, x.revision_formula, x.advance_terms, x.revision_vat_rate_bp, x.payment_decree)
           IS DISTINCT FROM
           (k.term_set, k.caution_definitive_bp, k.caution_definitive_days, k.retenue_bp, k.retenue_cap_bp, k.retenue_basis,
            k.retenue_replaced_by_caution, k.penalty_per_day_millionths, k.penalty_cap_bp, k.payment_days, k.guarantee_months,
            k.revisable, k.revision_formula, k.advance_terms, k.revision_vat_rate_bp, k.payment_decree);
    RETURN FOUND;
  END
  $$;

-- What the Checker compares with the CPS.
CREATE FUNCTION app._contract_terms_snapshot(p_contract uuid) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT jsonb_build_object(
      'number', k.number, 'object', k.object, 'client_kind', k.client_kind, 'approval_notified_on', k.approval_notified_on,
      'execution_days', k.execution_days, 'initial_ht_centimes', k.initial_ht_centimes, 'initial_vat_centimes', k.initial_vat_centimes,
      'initial_ttc_centimes', k.initial_ttc_centimes, 'term_set', k.term_set, 'caution_definitive_bp', k.caution_definitive_bp,
      'caution_definitive_days', k.caution_definitive_days, 'retenue_bp', k.retenue_bp, 'retenue_cap_bp', k.retenue_cap_bp,
      'retenue_basis', k.retenue_basis, 'retenue_replaced_by_caution', k.retenue_replaced_by_caution,
      'penalty_per_day_millionths', k.penalty_per_day_millionths, 'penalty_cap_bp', k.penalty_cap_bp, 'payment_days', k.payment_days,
      'guarantee_months', k.guarantee_months, 'revisable', k.revisable, 'revision_formula', k.revision_formula,
      'advance_terms', k.advance_terms, 'revision_vat_rate_bp', k.revision_vat_rate_bp, 'payment_decree', k.payment_decree)
      FROM public.contracts k WHERE k.id = p_contract
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Drive folder and project
-- ---------------------------------------------------------------------------------------------

-- Internal. Marchés publics / <year of approval, else now> / "Marché <number>" + seven sub-folders.
CREATE FUNCTION app._contract_make_folder(p_contract uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    k public.contracts%ROWTYPE;
    v_root uuid;
    v_year uuid;
    v_year_name text;
    v_folder uuid;
    v_name text;
  BEGIN
    SELECT * INTO k FROM public.contracts x WHERE x.id = p_contract;
    SELECT f.id INTO v_root FROM public.drive_folders f WHERE f.company_id = c AND f.system_key = 'marches';
    IF v_root IS NULL THEN
      RETURN NULL;
    END IF;
    v_year_name := extract(year FROM coalesce(k.approval_notified_on, app._casablanca_day(now())))::int::text;
    INSERT INTO public.drive_folders (company_id, parent_id, name, position)
    VALUES (c, v_root, v_year_name, 0)
    ON CONFLICT (company_id, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name)) WHERE NOT archived DO NOTHING;
    SELECT f.id INTO v_year FROM public.drive_folders f
     WHERE f.company_id = c AND f.parent_id = v_root AND lower(f.name) = lower(v_year_name) AND NOT f.archived;
    v_name := left('Marché ' || regexp_replace(k.number, '[/\\]', '-', 'g'), 100);
    INSERT INTO public.drive_folders (company_id, parent_id, name, position, created_by)
    VALUES (c, v_year, v_name, 0, app.current_user_id())
    ON CONFLICT (company_id, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name)) WHERE NOT archived DO NOTHING
    RETURNING id INTO v_folder;
    IF v_folder IS NULL THEN
      INSERT INTO public.drive_folders (company_id, parent_id, name, position, created_by)
      VALUES (c, v_year, v_name || ' · ' || left(k.id::text, 8), 0, app.current_user_id())
      RETURNING id INTO v_folder;
    END IF;
    INSERT INTO public.drive_folders (company_id, parent_id, name, position, created_by)
    SELECT c, v_folder, s.name, s.pos, app.current_user_id()
      FROM (VALUES ('1 Marché notifié', 1), ('2 Ordres de service', 2), ('3 Attachements et décomptes', 3), ('4 Cautions', 4),
                   ('5 Avenants', 5), ('6 Réceptions', 6), ('7 Courriers', 7))
           AS s (name, pos);
    RETURN v_folder;
  END
  $$;

-- Internal. A new project "Marché <number>" for the contract's customer (numbered like
-- app.create_project, gap-free per year).
CREATE FUNCTION app._contract_new_project(p_number text, p_customer uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_year integer := extract(year FROM app._casablanca_day(now()))::integer;
    v uuid;
  BEGIN
    INSERT INTO public.projects (company_id, number, year, name, photo_path, customer_id, created_by)
    VALUES (c, app.next_document_number(c, 'project', v_year), v_year, left('Marché ' || p_number, 200), 'placeholder:web',
            p_customer, app.current_user_id())
    RETURNING id INTO v;
    RETURN v;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8. Create (alone / from a won tender), update, terms, check, status
-- ---------------------------------------------------------------------------------------------

-- Internal. Validates one typed line (keys kind, price_no, designation, unit, quantity,
-- unit_price_centimes, vat_rate_bp) and appends it to the contract.
CREATE FUNCTION app._contract_add_line(p_contract uuid, p_lot uuid, l jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_kind text;
    v_qty numeric;
    v_price bigint;
    v_rate integer;
    v_ht bigint;
  BEGIN
    IF jsonb_typeof(l) <> 'object' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._json_keys(l, ARRAY['kind', 'price_no', 'designation', 'unit', 'quantity', 'unit_price_centimes', 'vat_rate_bp']);
    v_kind := coalesce(app._j_text(l, 'kind'), 'prix');
    IF v_kind NOT IN ('section', 'prix') OR app._j_text(l, 'designation') IS NULL OR length(app._j_text(l, 'designation')) > 2000
       OR length(app._j_text(l, 'price_no')) > 30 OR length(app._j_text(l, 'unit')) > 30 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_kind = 'prix' THEN
      v_qty := app._j_num(l, 'quantity');
      v_price := app._j_bigint(l, 'unit_price_centimes');
      v_rate := app._j_int(l, 'vat_rate_bp');
      IF v_qty IS NULL OR v_qty <= 0 OR v_qty >= 100000000000 OR v_qty::numeric(14,3) <= 0 THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      IF v_price IS NULL OR v_price NOT BETWEEN 0 AND 100000000000000 THEN
        RAISE EXCEPTION 'invalid_amount';
      END IF;
      IF v_rate IS NULL OR NOT app._rate_active(v_rate) THEN
        RAISE EXCEPTION 'invalid_rate';
      END IF;
      v_ht := (app._line_amounts(v_qty::numeric(14,3), v_price, v_rate, false)).ht;
    ELSIF l ? 'quantity' OR l ? 'unit_price_centimes' OR l ? 'vat_rate_bp' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    INSERT INTO public.contract_price_lines (company_id, contract_id, lot_id, position, kind, price_no, designation, unit, quantity,
                                             unit_price_centimes, vat_rate_bp, ht_centimes)
    VALUES (app.current_company_id(), p_contract, p_lot,
            coalesce((SELECT max(x.position) FROM public.contract_price_lines x WHERE x.contract_id = p_contract), 0) + 1,
            v_kind, app._j_text(l, 'price_no'), app._j_text(l, 'designation'), app._j_text(l, 'unit'),
            CASE WHEN v_kind = 'prix' THEN v_qty::numeric(14,3) END, v_price, v_rate, v_ht);
  END
  $$;

-- Internal. The header of a new contract (keys of create / create_from_tender) inserted with
-- placeholder amounts; the caller adds the lines then calls app._contract_finish.
CREATE FUNCTION app._contract_insert(p_fields jsonb, p_tender uuid, p_default_customer uuid, p_default_object text,
                                     p_default_nature text, p_default_project uuid, p_lots uuid[], p_folder uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v uuid;
    v_number text := app._j_text(p_fields, 'number');
    v_object text := coalesce(app._j_text(p_fields, 'object'), p_default_object);
    v_nature text := coalesce(app._j_text(p_fields, 'nature'), p_default_nature);
    v_customer uuid := coalesce(app._j_uuid(p_fields, 'customer_id'), p_default_customer);
    v_kind text := app._j_text(p_fields, 'client_kind');
    v_days integer := app._j_int(p_fields, 'execution_days');
    v_notified date := app._j_date(p_fields, 'approval_notified_on');
    v_project uuid := coalesce(app._j_uuid(p_fields, 'project_id'), p_default_project);
  BEGIN
    IF v_number IS NULL OR length(v_number) > 60 OR v_object IS NULL OR length(v_object) > 2000
       OR v_nature IS NULL OR v_nature NOT IN ('travaux', 'fournitures', 'services')
       OR v_days IS NULL OR v_days NOT BETWEEN 1 AND 36500 OR v_customer IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.customers x WHERE x.company_id = c AND x.id = v_customer) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_kind IS NULL THEN
      v_kind := CASE WHEN (SELECT x.is_public_buyer FROM public.customers x WHERE x.id = v_customer) OR p_tender IS NOT NULL
                     THEN 'public' ELSE 'private' END;
    ELSIF v_kind NOT IN ('public', 'private') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_notified > app._casablanca_day(now()) THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF v_project IS NOT NULL THEN
      PERFORM app._require_open_project(v_project);
    ELSE
      v_project := app._contract_new_project(v_number, v_customer);
    END IF;
    BEGIN
      INSERT INTO public.contracts (company_id, number, object, nature, client_kind, customer_id, tender_id, lot_ids, project_id,
                                    drive_folder_id, approval_notified_on, execution_days, initial_ht_centimes, initial_vat_centimes,
                                    initial_ttc_centimes, created_by)
      VALUES (c, v_number, v_object, v_nature, v_kind, v_customer, p_tender, coalesce(p_lots, '{}'), v_project, p_folder, v_notified,
              v_days, 0, 0, 0, app.current_user_id())
      RETURNING id INTO v;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'duplicate_document';
    END;
    RETURN v;
  END
  $$;

-- Internal. After the lines: initial amounts frozen, terms from the set (default by nature / kind,
-- or the term_set key) then the typed term keys, revision VAT rate defaulted to the only line rate,
-- the guarantees prepared, the Drive folder made when none.
CREATE FUNCTION app._contract_finish(p_contract uuid, p_fields jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    k public.contracts%ROWTYPE;
    v_ht bigint;
    v_vat bigint;
    v_terms jsonb;
  BEGIN
    SELECT coalesce(sum(a.ht_centimes), 0)::bigint, coalesce(sum(a.vat_centimes), 0)::bigint INTO v_ht, v_vat
      FROM app._contract_line_amounts(p_contract) a;
    IF NOT EXISTS (SELECT 1 FROM public.contract_price_lines x WHERE x.contract_id = p_contract AND x.kind = 'prix') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.contracts SET initial_ht_centimes = v_ht, initial_vat_centimes = v_vat, initial_ttc_centimes = v_ht + v_vat
     WHERE id = p_contract;
    SELECT * INTO k FROM public.contracts x WHERE x.id = p_contract;
    k := app._contract_apply_set(k, CASE WHEN k.client_kind = 'private' THEN 'prive'
                                         WHEN k.nature = 'travaux' THEN 'travaux_ccag_t_2016' ELSE k.nature END);
    IF (SELECT count(DISTINCT x.vat_rate_bp) FROM public.contract_price_lines x WHERE x.contract_id = p_contract AND x.kind = 'prix') = 1 THEN
      k.revision_vat_rate_bp := (SELECT min(x.vat_rate_bp) FROM public.contract_price_lines x WHERE x.contract_id = p_contract AND x.kind = 'prix');
    END IF;
    v_terms := coalesce((SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(p_fields) e
                          WHERE e.key IN ('term_set', 'caution_definitive_bp', 'caution_definitive_days', 'retenue_bp', 'retenue_cap_bp',
                                          'retenue_basis', 'retenue_replaced_by_caution', 'penalty_per_day_millionths', 'penalty_cap_bp',
                                          'payment_days', 'guarantee_months', 'revisable', 'revision_formula', 'advance_terms',
                                          'revision_vat_rate_bp', 'payment_decree')), '{}'::jsonb);
    k := app._contract_apply_terms(k, v_terms);
    PERFORM app._contract_write_terms(k);
    UPDATE public.contracts SET terms_rev = 1, drive_folder_id = coalesce(drive_folder_id, app._contract_make_folder(p_contract))
     WHERE id = p_contract;
    PERFORM app._contract_sync_guarantees(p_contract);
  END
  $$;

-- The keys a create takes (header + terms).
CREATE FUNCTION app._contract_create_keys() RETURNS text[]
  LANGUAGE sql IMMUTABLE
  AS $$ SELECT ARRAY['number', 'object', 'nature', 'client_kind', 'customer_id', 'approval_notified_on', 'execution_days', 'project_id',
                     'term_set', 'caution_definitive_bp', 'caution_definitive_days', 'retenue_bp', 'retenue_cap_bp', 'retenue_basis',
                     'retenue_replaced_by_caution', 'penalty_per_day_millionths', 'penalty_cap_bp', 'payment_days', 'guarantee_months',
                     'revisable', 'revision_formula', 'advance_terms', 'revision_vat_rate_bp', 'payment_decree'] $$;

-- contracts.manage. A contract made alone (a marché running at go-live, a bon de commande): header
-- keys number, object, nature, customer_id, execution_days (required), client_kind (default: public
-- for a public buyer), approval_notified_on, project_id (else a new project), term keys, and lines
-- (array, at least one prix line). Same event + same content -> the first id; other -> invalid_event.
CREATE FUNCTION app.contract_create_once(p_event uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
    l jsonb;
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    h := md5(jsonb_build_array(p_fields)::text);
    v := app._event_begin(p_event, 'contract_create', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF p_fields IS NULL OR jsonb_typeof(p_fields) <> 'object' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._json_keys(p_fields, app._contract_create_keys() || ARRAY['lines']);
    PERFORM app._json_array(p_fields -> 'lines');
    IF jsonb_array_length(p_fields -> 'lines') NOT BETWEEN 1 AND 2000 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v := app._contract_insert(p_fields - 'lines', NULL, NULL, NULL, NULL, NULL, '{}', NULL);
    FOR l IN SELECT e FROM jsonb_array_elements(p_fields -> 'lines') e LOOP
      PERFORM app._contract_add_line(v, NULL, l);
    END LOOP;
    PERFORM app._contract_finish(v, p_fields);
    RETURN app._event_end(p_event, 'contract_create', h, v);
  END
  $$;

-- contracts.manage AND tenders.view. "Créer le marché" on a WON tender (else invalid_transition):
-- the won lots (result gagne; the lines without a lot when the tender has none) are copied frozen,
-- customer = the tender's buyer customer unless given (none -> invalid_event), object / nature /
-- project / Drive folder from the tender. Keys: number, execution_days (required),
-- approval_notified_on, customer_id, client_kind, object, project_id, term keys. A tender already
-- made into a contract -> duplicate_document.
CREATE FUNCTION app.contract_create_from_tender_once(p_event uuid, p_tender uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    t public.tenders%ROWTYPE;
    v uuid;
    h text;
    v_lots uuid[];
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    PERFORM app.require_permission('tenders.view');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_tender, p_fields)::text);
    v := app._event_begin(p_event, 'contract_from_tender', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF p_fields IS NULL OR jsonb_typeof(p_fields) <> 'object' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._json_keys(p_fields, app._contract_create_keys());
    IF p_fields ? 'nature' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    t := app._tender_locked(p_tender);
    IF t.stage <> 'gagne' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    v_lots := ARRAY(SELECT l.id FROM public.tender_lots l WHERE l.tender_id = t.id AND l.result = 'gagne' ORDER BY l.lot_no);
    v := app._contract_insert(p_fields, t.id, t.buyer_customer_id, t.object, t.nature, t.project_id, v_lots, t.drive_folder_id);
    INSERT INTO public.contract_price_lines (company_id, contract_id, lot_id, position, kind, price_no, designation, unit, quantity,
                                             unit_price_centimes, vat_rate_bp, ht_centimes)
    SELECT c, v, x.lot_id, row_number() OVER (ORDER BY ln.lot_no NULLS FIRST, x.position, x.id)::int, x.kind, x.price_no, x.designation,
           x.unit, CASE WHEN x.kind = 'prix' THEN x.quantity END, CASE WHEN x.kind = 'prix' THEN x.unit_price_centimes END,
           CASE WHEN x.kind = 'prix' THEN x.vat_rate_bp END, CASE WHEN x.kind = 'prix' THEN x.ht_centimes END
      FROM public.tender_price_lines x
      LEFT JOIN public.tender_lots ln ON ln.id = x.lot_id
     WHERE x.tender_id = t.id
       AND ((cardinality(v_lots) = 0 AND x.lot_id IS NULL) OR x.lot_id = ANY (v_lots))
       AND (x.kind = 'section' OR x.ht_centimes IS NOT NULL);
    PERFORM app._contract_finish(v, p_fields);
    RETURN app._event_end(p_event, 'contract_from_tender', h, v);
  END
  $$;

-- contracts.manage. Header keys: number, object, approval_notified_on, execution_days. A change of
-- one of them is a new terms revision (the Checker saw them); the définitive's expected set-up date
-- follows. Closed contract -> already_decided. Amounts and lines never change here.
CREATE FUNCTION app.contract_update(p_contract uuid, p_fields jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    k public.contracts%ROWTYPE;
    o public.contracts%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    k := app._contract_locked(p_contract);
    PERFORM app._contract_require_open(k.status);
    PERFORM app._json_keys(p_fields, ARRAY['number', 'object', 'approval_notified_on', 'execution_days']);
    o := k;
    IF p_fields ? 'number' THEN
      k.number := app._j_text(p_fields, 'number');
      IF k.number IS NULL OR length(k.number) > 60 THEN RAISE EXCEPTION 'invalid_event'; END IF;
    END IF;
    IF p_fields ? 'object' THEN
      k.object := app._j_text(p_fields, 'object');
      IF k.object IS NULL OR length(k.object) > 2000 THEN RAISE EXCEPTION 'invalid_event'; END IF;
    END IF;
    IF p_fields ? 'approval_notified_on' THEN
      k.approval_notified_on := app._j_date(p_fields, 'approval_notified_on');
      IF k.approval_notified_on > app._casablanca_day(now()) THEN RAISE EXCEPTION 'invalid_date'; END IF;
    END IF;
    IF p_fields ? 'execution_days' THEN
      k.execution_days := app._j_int(p_fields, 'execution_days');
      IF k.execution_days IS NULL OR k.execution_days NOT BETWEEN 1 AND 36500 THEN RAISE EXCEPTION 'invalid_event'; END IF;
    END IF;
    IF (k.number, k.object, k.approval_notified_on, k.execution_days) IS NOT DISTINCT FROM (o.number, o.object, o.approval_notified_on, o.execution_days) THEN
      RETURN;
    END IF;
    BEGIN
      UPDATE public.contracts
         SET number = k.number, object = k.object, approval_notified_on = k.approval_notified_on, execution_days = k.execution_days,
             updated_at = now()
       WHERE id = k.id;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'duplicate_document';
    END;
    PERFORM app._contract_touch_terms(k.id);
    PERFORM app._contract_sync_guarantees(k.id);
  END
  $$;

-- contracts.manage. The terms (keys of app._contract_apply_terms; term_set copies a set first). Any
-- change -> new terms revision, waiting check superseded, guarantees kept in step. Closed contract
-- -> already_decided.
CREATE FUNCTION app.contract_update_terms(p_contract uuid, p_fields jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    k public.contracts%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    k := app._contract_locked(p_contract);
    PERFORM app._contract_require_open(k.status);
    IF p_fields IS NULL OR jsonb_typeof(p_fields) <> 'object' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    k := app._contract_apply_terms(k, p_fields);
    IF app._contract_write_terms(k) THEN
      PERFORM app._contract_touch_terms(k.id);
      PERFORM app._contract_sync_guarantees(k.id);
    END IF;
  END
  $$;

-- contracts.manage. Asks the Checker to compare the terms with the CPS. Terms incomplete ->
-- terms_incomplete. Same revision waiting -> the same check; approved -> already_decided; rejected
-- -> a new revision is opened.
CREATE FUNCTION app.contract_request_terms_check(p_contract uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    k public.contracts%ROWTYPE;
    v uuid;
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    k := app._contract_locked(p_contract);
    IF NOT app._contract_terms_complete(k) THEN
      RAISE EXCEPTION 'terms_incomplete';
    END IF;
    v := app._open_check_at('contract_terms', k.id, k.terms_rev, app._contract_terms_snapshot(k.id));
    IF v IS NULL THEN
      PERFORM app._contract_touch_terms(k.id);
      v := app._open_text_check('contract_terms', k.id, k.terms_rev + 1, app._contract_terms_snapshot(k.id));
    END IF;
    RETURN v;
  END
  $$;

-- contracts.view. The current check of a contract's terms / a décompte (0132): none | waiting |
-- approved | rejected; NULL for an unknown id. Other subjects -> invalid_event.
CREATE FUNCTION app.contract_check_state(p_subject_type text, p_id uuid) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_rev integer;
  BEGIN
    PERFORM app.require_permission('contracts.view');
    IF p_subject_type = 'contract_terms' THEN
      SELECT x.terms_rev INTO v_rev FROM public.contracts x WHERE x.company_id = app.current_company_id() AND x.id = p_id;
    ELSIF p_subject_type = 'decompte_approved' THEN
      EXECUTE 'SELECT x.rev FROM public.decomptes x WHERE x.company_id = app.current_company_id() AND x.id = $1' INTO v_rev USING p_id;
    ELSE
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_rev IS NULL THEN
      RETURN NULL;
    END IF;
    RETURN app._check_state(p_subject_type, p_id, v_rev);
  END
  $$;

-- contracts.manage. The moves no event drives: recu_definitif -> solde; any open status -> resilie
-- (note 1..500 required). Anything else -> invalid_transition.
CREATE FUNCTION app.contract_set_status(p_contract uuid, p_status text, p_note text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    k public.contracts%ROWTYPE;
    v_note text := nullif(btrim(p_note), '');
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    k := app._contract_locked(p_contract);
    IF p_status = 'solde' AND k.status = 'recu_definitif' THEN
      UPDATE public.contracts SET status = 'solde', updated_at = now() WHERE id = k.id;
    ELSIF p_status = 'resilie' AND k.status IN ('notifie', 'en_cours', 'ajourne', 'recu_provisoire') THEN
      IF v_note IS NULL OR length(v_note) > 500 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      UPDATE public.contracts SET status = 'resilie', resiliation_note = v_note, updated_at = now() WHERE id = k.id;
    ELSE
      RAISE EXCEPTION 'invalid_transition';
    END IF;
  END
  $$;

-- contracts.manage. Edits a term set of the company (its terms only); clears to_check.
CREATE FUNCTION app.contract_term_set_save(p_key text, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    s public.contract_term_sets%ROWTYPE;
    k public.contracts%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    SELECT * INTO s FROM public.contract_term_sets x WHERE x.company_id = app.current_company_id() AND x.key = p_key FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_fields IS NULL OR jsonb_typeof(p_fields) <> 'object' OR p_fields ?| ARRAY['term_set', 'revision_formula', 'advance_terms', 'revision_vat_rate_bp']
       OR p_fields ? 'label' AND (app._j_text(p_fields, 'label') IS NULL OR length(app._j_text(p_fields, 'label')) > 120) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- The same validation as a contract's terms (a public row: payment_decree kept as typed).
    k.client_kind := 'public';
    k.caution_definitive_bp := s.caution_definitive_bp; k.caution_definitive_days := s.caution_definitive_days;
    k.retenue_bp := s.retenue_bp; k.retenue_cap_bp := s.retenue_cap_bp; k.retenue_basis := s.retenue_basis;
    k.retenue_replaced_by_caution := s.retenue_replaced_by_caution; k.penalty_per_day_millionths := s.penalty_per_day_millionths;
    k.penalty_cap_bp := s.penalty_cap_bp; k.payment_days := s.payment_days; k.guarantee_months := s.guarantee_months;
    k.revisable := s.revisable; k.payment_decree := s.payment_decree;
    k := app._contract_apply_terms(k, p_fields - 'label');
    UPDATE public.contract_term_sets
       SET label = coalesce(app._j_text(p_fields, 'label'), label), caution_definitive_bp = k.caution_definitive_bp,
           caution_definitive_days = k.caution_definitive_days, retenue_bp = k.retenue_bp, retenue_cap_bp = k.retenue_cap_bp,
           retenue_basis = k.retenue_basis, retenue_replaced_by_caution = k.retenue_replaced_by_caution,
           penalty_per_day_millionths = k.penalty_per_day_millionths, penalty_cap_bp = k.penalty_cap_bp, payment_days = k.payment_days,
           guarantee_months = k.guarantee_months, revisable = k.revisable, payment_decree = k.payment_decree, to_check = false
     WHERE id = s.id;
    RETURN s.id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 9. Guarantees: _guarantee_locked restated (0068 body + the contract branch)
-- ---------------------------------------------------------------------------------------------

-- Internal: the guarantee, its tender (or, without tender, its contract) locked first.
CREATE OR REPLACE FUNCTION app._guarantee_locked(p_id uuid) RETURNS public.guarantees
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_tender uuid;
    v_contract uuid;
    g public.guarantees%ROWTYPE;
  BEGIN
    SELECT x.tender_id, x.contract_id INTO v_tender, v_contract
      FROM public.guarantees x WHERE x.company_id = app.current_company_id() AND x.id = p_id;
    IF v_tender IS NULL AND v_contract IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_tender IS NOT NULL THEN
      PERFORM app._tender_locked(v_tender);
    ELSE
      PERFORM app._contract_locked(v_contract);
    END IF;
    SELECT * INTO g FROM public.guarantees x WHERE x.id = p_id FOR UPDATE;
    RETURN g;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 10. Chatter: public_contract, decompte (0068 bodies + two branches)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.chatter_require(p_type app.chatter_record_type, p_id uuid, p_write boolean) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_found boolean;
    v_code text;
    v_dir text;
    v_extra boolean := true;
  BEGIN
    IF c IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF p_type IS NULL OR p_id IS NULL OR p_write IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    CASE p_type
      WHEN 'quote' THEN v_found := EXISTS (SELECT 1 FROM public.quotes x WHERE x.company_id = c AND x.id = p_id); v_code := 'sales.view';
      WHEN 'sales_order' THEN v_found := EXISTS (SELECT 1 FROM public.sales_orders x WHERE x.company_id = c AND x.id = p_id); v_code := 'sales.view';
      WHEN 'delivery_note' THEN v_found := EXISTS (SELECT 1 FROM public.delivery_notes x WHERE x.company_id = c AND x.id = p_id); v_code := 'sales.view';
      WHEN 'invoice' THEN v_found := EXISTS (SELECT 1 FROM public.invoices x WHERE x.company_id = c AND x.id = p_id); v_code := 'sales.view';
      WHEN 'customer' THEN v_found := EXISTS (SELECT 1 FROM public.customers x WHERE x.company_id = c AND x.id = p_id); v_code := 'partners.view';
      WHEN 'supplier' THEN v_found := EXISTS (SELECT 1 FROM public.suppliers x WHERE x.company_id = c AND x.id = p_id); v_code := 'partners.view';
      WHEN 'purchase_order' THEN v_found := EXISTS (SELECT 1 FROM public.purchase_orders x WHERE x.company_id = c AND x.id = p_id); v_code := 'purchases.view';
      WHEN 'receipt' THEN v_found := EXISTS (SELECT 1 FROM public.receipts x WHERE x.company_id = c AND x.id = p_id); v_code := 'purchases.view';
      WHEN 'supplier_invoice' THEN v_found := EXISTS (SELECT 1 FROM public.supplier_invoices x WHERE x.company_id = c AND x.id = p_id); v_code := 'purchases.view';
      WHEN 'payment' THEN
        SELECT x.direction::text INTO v_dir FROM public.payments x WHERE x.company_id = c AND x.id = p_id;
        v_found := v_dir IS NOT NULL;
        v_code := CASE WHEN v_dir = 'in' THEN 'payments.view' ELSE 'supplier_payments.view' END;
      WHEN 'expense' THEN v_found := EXISTS (SELECT 1 FROM public.expenses x WHERE x.company_id = c AND x.id = p_id); v_code := 'expenses.view';
      WHEN 'product' THEN v_found := EXISTS (SELECT 1 FROM public.products x WHERE x.company_id = c AND x.id = p_id); v_code := NULL;
      WHEN 'item' THEN v_found := EXISTS (SELECT 1 FROM public.items x WHERE x.company_id = c AND x.id = p_id); v_code := NULL;
      WHEN 'production_run' THEN v_found := EXISTS (SELECT 1 FROM public.production_runs x WHERE x.company_id = c AND x.id = p_id); v_code := NULL;
      WHEN 'project' THEN v_found := EXISTS (SELECT 1 FROM public.projects x WHERE x.company_id = c AND x.id = p_id); v_code := 'projects.manage';
      WHEN 'employee' THEN v_found := EXISTS (SELECT 1 FROM public.employees x WHERE x.company_id = c AND x.id = p_id); v_code := 'employees.view';
      WHEN 'drive_document' THEN
        v_found := EXISTS (SELECT 1 FROM public.drive_documents x WHERE x.company_id = c AND x.id = p_id);
        v_code := 'drive.view';
        v_extra := v_found AND app.drive_can_read(p_id);
      WHEN 'project_task' THEN
        v_found := EXISTS (SELECT 1 FROM public.project_tasks x WHERE x.company_id = c AND x.id = p_id);
        v_code := 'tasks.manage';
      WHEN 'tender' THEN
        v_found := EXISTS (SELECT 1 FROM public.tenders x WHERE x.company_id = c AND x.id = p_id);
        v_code := 'tenders.view';
      WHEN 'guarantee' THEN
        v_found := EXISTS (SELECT 1 FROM public.guarantees x WHERE x.company_id = c AND x.id = p_id);
        v_code := 'tenders.view';
      WHEN 'public_contract' THEN
        v_found := EXISTS (SELECT 1 FROM public.contracts x WHERE x.company_id = c AND x.id = p_id);
        v_code := 'contracts.view';
      WHEN 'decompte' THEN
        v_found := EXISTS (SELECT 1 FROM public.decomptes x WHERE x.company_id = c AND x.id = p_id);
        v_code := 'contracts.view';
      ELSE
        -- 0063 values whose table does not exist yet.
        v_found := false;
    END CASE;
    IF NOT v_found THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF (v_code IS NOT NULL AND NOT app.has_permission(v_code)) OR NOT v_extra THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_write THEN
      PERFORM app.require_permission('chatter.post');
    END IF;
  END
  $$;

CREATE OR REPLACE FUNCTION app._chatter_table(p_type app.chatter_record_type) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE p_type
      WHEN 'quote' THEN 'quotes' WHEN 'sales_order' THEN 'sales_orders' WHEN 'delivery_note' THEN 'delivery_notes'
      WHEN 'invoice' THEN 'invoices' WHEN 'customer' THEN 'customers' WHEN 'supplier' THEN 'suppliers'
      WHEN 'purchase_order' THEN 'purchase_orders' WHEN 'receipt' THEN 'receipts' WHEN 'supplier_invoice' THEN 'supplier_invoices'
      WHEN 'payment' THEN 'payments' WHEN 'expense' THEN 'expenses' WHEN 'product' THEN 'products' WHEN 'item' THEN 'items'
      WHEN 'production_run' THEN 'production_runs' WHEN 'project' THEN 'projects' WHEN 'employee' THEN 'employees'
      WHEN 'project_task' THEN 'project_tasks' WHEN 'tender' THEN 'tenders' WHEN 'guarantee' THEN 'guarantees'
      WHEN 'public_contract' THEN 'contracts' WHEN 'decompte' THEN 'decomptes' END
  $$;

INSERT INTO public.chatter_tracked_fields (record_type, column_name, label_key, value_kind, needs_permission) VALUES
  ('public_contract', 'status', 'status', 'status', NULL),
  ('public_contract', 'number', 'reference', 'text', NULL);

-- ---------------------------------------------------------------------------------------------
-- 11. Ownership and EXECUTE grants
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.tg_contract_price_lines_frozen()',
    'app._seed_contract_term_sets(uuid)',
    'app.tg_company_contract_term_sets()',
    'app._contract_locked(uuid)',
    'app._contract_require_open(text)',
    'app._contract_terms_complete(public.contracts)',
    'app._contract_line_amounts(uuid)',
    'app._contract_touch_terms(uuid)',
    'app._definitive_rule(public.contracts)',
    'app._contract_sync_guarantees(uuid)',
    'app._contract_apply_set(public.contracts, text)',
    'app._contract_apply_terms(public.contracts, jsonb)',
    'app._contract_write_terms(public.contracts)',
    'app._contract_terms_snapshot(uuid)',
    'app._contract_make_folder(uuid)',
    'app._contract_new_project(text, uuid)',
    'app._contract_add_line(uuid, uuid, jsonb)',
    'app._contract_insert(jsonb, uuid, uuid, text, text, uuid, uuid[], uuid)',
    'app._contract_finish(uuid, jsonb)',
    'app._contract_create_keys()'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app.contract_create_once(uuid, jsonb)',
    'app.contract_create_from_tender_once(uuid, uuid, jsonb)',
    'app.contract_update(uuid, jsonb)',
    'app.contract_update_terms(uuid, jsonb)',
    'app.contract_request_terms_check(uuid)',
    'app.contract_check_state(text, uuid)',
    'app.contract_set_status(uuid, text, text)',
    'app.contract_term_set_save(text, jsonb)'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;
