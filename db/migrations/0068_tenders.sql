-- 0068: Marchés publics, the "win" half — tenders (appels d'offres), lots, papers checklist, price
-- schedule (bordereau des prix) on the quote engine's maths, the caution provisoire, the Checker gate,
-- company qualification certificates (construction plan C-11). Slice MP1 of
-- docs/superpowers/plans/2026-11-18-plan-new-apps.md §6 (+ §6.10 ideas 1, 3, 4, 5).
-- REVIEW STOP: rights, owner-only costs, Checker gate, caution amounts.
--
-- NO legal figure lives here. The caution provisoire is an AMOUNT typed from the notice (the "at most
-- 2 % of the estimate" rule is a secondary source [Verify]), checked by the Checker. The deadline chip
-- thresholds (14 / 7 / 2 days) are Ali's screen rule (§6.10 idea 1), not law.
--
-- 1. Permissions tenders.view (read tenders, lots, papers, lines without cost, guarantees,
--    qualifications), tenders.manage (+ view: write them), tenders.submit (+ manage: go / no-go and
--    "Marquer déposé", the latter with a fresh PIN in the API). Templates of NEW companies: admin all
--    three; ventes view + manage; checker view (the Checker reads what it approves, never a cost).
--    Existing companies: owners only until the CEO ticks them (rule of 0012).
-- 2. customers: is_public_buyer + buyer_type (etat | collectivite | etablissement_public | autre),
--    written by app.customer_set_public_buyer (partners.edit). Read with the customer (partners.view).
-- 3. tenders: one per bid. stage repere -> etude -> preparation (free moves, the board's drag) ->
--    depose (app.tender_mark_submitted only) -> gagne | perdu; annule from any open stage (cancel,
--    no-go). Deadlines are timestamptz, typed and shown in Africa/Casablanca. The portal link is
--    stored, never fetched (host allow-list www.marchespublics.gov.ma, https); its stable key
--    refConsultation + orgAcronyme is unique per company (a company follows a notice once; MI1's
--    tenders.notice_id plugs in beside it). bid_rev counts revisions of what the Checker approves:
--    header (reference, object, buyer, deadline, estimate, caution), lots, the papers LIST, the
--    price lines; each change supersedes a waiting check. Bids are HT only (Verdict MP1 F1:
--    prices_include_vat stays as a column, CHECK false; the acte d'engagement and the bordereau are HT).
-- 4. tender_lots (no. per tender, estimate, caution provisoire, we bid yes / no, result).
-- 5. tender_requirements: the papers checklist per envelope (administratif | technique | additif |
--    offre_technique | offre_financiere), asked from tous | attributaire. State is COMPUTED on the
--    submission day (Casablanca; today when no deadline): sans_objet (marked) / the attached Drive
--    document, else the best company paper of the same doc_type the caller can read, valid that day
--    -> pret, expired that day -> expire (orange: renewable), none -> manquant (red); a paper with no
--    doc_type may be ticked ready by hand. tender_requirement_templates per nature, seeded for
--    travaux (MP0a: works first) and marked to_check ("to check against the decree"); fournitures and
--    services ship empty. A new tender gets its nature's template at once.
-- 6. tender_price_lines: section | prix; price no., designation, unit text, quantity, unit price,
--    VAT rate (active in the company's list, app._rate_active), line HT from app._line_amounts (the
--    one place a sales amount is split, 0028: HT = round(qty x unit price), half away from zero); the
--    line's own VAT / TTC columns are stored but NEVER summed. Bid amounts (Verdict MP1 F1, ruling 1):
--    per lot and per VAT rate, VAT = round(sum of line HT x rate / 10000); lot TTC = lot HT + lot VAT;
--    tender = sum of the lots (lines without a lot = one group); one function app.tender_amounts used
--    by app.tender_totals, the won amount and the Checker's snapshot; item / product NULL; estimated_cost_centimes NOT GRANTED (costs.view only:
--    app.tender_line_costs, app.tender_totals). Writing a cost needs costs.view;
--    app.tender_line_price_from_estimate uses app.estimate_product_cost (owner) and the margin formula
--    of app.create_quote_from_estimate: HT = round(cost x 10000 / (10000 - margin)), unit price =
--    round(HT x (10000 + rate) / 10000 / qty) with VAT inside, round(HT / qty) without.
-- 7. guarantees (cautions): MP1 writes kind provisoire only, always on a tender (CHECK
--    guarantees_owner_check: 0070 drops it when it adds contract_id). status a_constituer -> active
--    -> a_liberer -> mainlevee_demandee -> liberee; active / a_liberer / mainlevee_demandee -> saisie.
--    Machine check: amount = the rule (the lot's caution, else the tender's) or a typed reason.
--    A tender (or lot) with a caution gets its provisoire prepared as a_constituer (kept in step with
--    the caution while still a_constituer). Lost / cancelled tender: a_constituer provisoires are
--    deleted, active ones go a_liberer and the activity "Récupérer la caution provisoire" is planned.
--    "Argent bloqué en banque" = active + a_liberer + mainlevee_demandee (app.guarantees_blocked).
-- 8. company_qualifications (C-11): what the certificate prints (sector, qualification, class,
--    number, dates, Drive paper). Shown beside the notice's text; never an automatic "you qualify".
-- 9. text_checks subjects tender_bid (rev = bid_rev), guarantee, company_qualification (the CHECK list
--    itself in 0100, see section 2). "Marquer déposé" needs an APPROVED tender_bid check of the current
--    bid_rev (check_required).
-- 10. app.tender_mark_submitted refuses (tender_not_ready) unless: stage preparation, go decided,
--    every "tous" paper of the bid lots pret or sans_objet on the submission day, the lines ready
--    (with lots: every bid lot has a price line, all priced, no price line without a lot; without
--    lots: at least one, all priced), every caution asked held by an ACTIVE provisoire; then the bid
--    check of the current bid_rev (check_required), then each such provisoire approved by the Checker
--    at its current revision (check_required; F4, Ali). After the deadline (F5) a filing may still be
--    recorded with a stated Casablanca time <= the deadline, a note of 10 to 500 characters and the
--    portal receipt (else deadline_passed): submitted_late_entry + submitted_note, and a chatter line
--    "Dépôt saisi après la date limite".
-- 11. Drive: each tender gets a folder Marchés publics / <year> / <reference> with nine fixed
--    sub-folders. app.drive_level restated (0064 body + one rule): the marches system root without
--    any rule is closed to whoever lacks tenders.view (as RH with employees.view, verdict D1 F2).
-- 12. Chatter: tender and guarantee join app.chatter_require (tenders.view) and app._chatter_table
--    (both restated from the 0066 body). Tracked: tender stage / reference, guarantee status / amount.
-- 13. client_events kind tender_create (db/README.md).
--
-- Lock order: tender (FOR UPDATE) -> its lots / lines / requirements / guarantees -> text_checks.

-- ---------------------------------------------------------------------------------------------
-- 1. Permissions
-- ---------------------------------------------------------------------------------------------

INSERT INTO public.permissions (code, requires, shop_safe) VALUES
  ('tenders.view', '{}', false),
  ('tenders.manage', '{tenders.view}', false),
  ('tenders.submit', '{tenders.manage}', false);
INSERT INTO public.template_role_permissions (template_key, permission_code) VALUES
  ('admin', 'tenders.view'),
  ('admin', 'tenders.manage'),
  ('admin', 'tenders.submit'),
  ('ventes', 'tenders.view'),
  ('ventes', 'tenders.manage'),
  ('checker', 'tenders.view');

-- ---------------------------------------------------------------------------------------------
-- 2. Public buyers
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.customers
  ADD COLUMN is_public_buyer boolean NOT NULL DEFAULT false,
  ADD COLUMN buyer_type      text CHECK (buyer_type IN ('etat', 'collectivite', 'etablissement_public', 'autre')),
  ADD CONSTRAINT customers_public_buyer_check CHECK (buyer_type IS NULL OR is_public_buyer);

-- The text_checks subject list (tender_bid, guarantee, company_qualification) is widened in
-- 0100_tender_check_subjects: 0075 (merged, applied AFTER this file on an empty database) drops and
-- re-adds that CHECK with its own list, so the widening must run after 0075.

-- ---------------------------------------------------------------------------------------------
-- 3. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.tenders (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id                 uuid NOT NULL REFERENCES public.companies (id),
  reference                  text NOT NULL CHECK (reference = btrim(reference) AND length(reference) BETWEEN 1 AND 100),
  buyer_customer_id          uuid,
  buyer_name                 text NOT NULL CHECK (buyer_name = btrim(buyer_name) AND length(buyer_name) BETWEEN 1 AND 200),
  object                     text NOT NULL CHECK (object = btrim(object) AND length(object) BETWEEN 1 AND 2000),
  nature                     text NOT NULL CHECK (nature IN ('travaux', 'fournitures', 'services')),
  procedure                  text CHECK (procedure IN ('aoo', 'aor', 'concours', 'consultation', 'bon_de_commande', 'autre')),
  portal_url                 text CHECK (portal_url ~ '^https://(www\.)?marchespublics\.gov\.ma/' AND length(portal_url) <= 500),
  portal_ref                 text CHECK (portal_ref ~ '^[0-9]{1,20}$'),
  portal_org                 text CHECK (portal_org ~ '^[A-Za-z0-9_-]{1,40}$'),
  estimate_centimes          bigint CHECK (estimate_centimes BETWEEN 0 AND 100000000000000),
  caution_centimes           bigint CHECK (caution_centimes BETWEEN 0 AND 100000000000000),
  submission_deadline        timestamptz,
  opening_at                 timestamptz,
  site_visit_at              timestamptz,
  questions_deadline         timestamptz,
  offer_validity_days        integer CHECK (offer_validity_days BETWEEN 1 AND 3650),
  place                      text CHECK (place IS NULL OR (place = btrim(place) AND length(place) BETWEEN 1 AND 200)),
  qualification_text         text CHECK (qualification_text IS NULL OR (qualification_text = btrim(qualification_text) AND length(qualification_text) BETWEEN 1 AND 1000)),
  stage                      text NOT NULL DEFAULT 'repere'
                             CHECK (stage IN ('repere', 'etude', 'preparation', 'depose', 'gagne', 'perdu', 'annule')),
  go_decision                text CHECK (go_decision IN ('go', 'no_go')),
  go_decided_by              uuid,
  go_decided_at              timestamptz,
  go_note                    text CHECK (length(go_note) <= 500),
  responsible_user_id        uuid,
  project_id                 uuid,
  prices_include_vat         boolean NOT NULL DEFAULT false CHECK (NOT prices_include_vat),
  bid_rev                    integer NOT NULL DEFAULT 1 CHECK (bid_rev >= 1),
  submitted_at               timestamptz,
  submitted_by               uuid,
  submitted_rev              integer,
  portal_receipt_document_id uuid,
  submitted_late_entry       boolean NOT NULL DEFAULT false,
  submitted_note             text CHECK (submitted_note IS NULL OR length(submitted_note) BETWEEN 1 AND 500),
  winner_name                text CHECK (winner_name IS NULL OR (winner_name = btrim(winner_name) AND length(winner_name) BETWEEN 1 AND 200)),
  winning_amount_centimes    bigint CHECK (winning_amount_centimes BETWEEN 0 AND 100000000000000),
  our_rank                   integer CHECK (our_rank BETWEEN 1 AND 1000),
  lost_reason                text CHECK (length(lost_reason) <= 500),
  result_at                  timestamptz,
  cancel_reason              text CHECK (length(cancel_reason) <= 500),
  drive_folder_id            uuid,
  created_by                 uuid NOT NULL,
  created_at                 timestamptz NOT NULL DEFAULT now(),
  updated_at                 timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  CHECK ((portal_ref IS NULL) = (portal_org IS NULL)),
  CHECK ((go_decision IS NULL) = (go_decided_at IS NULL AND go_decided_by IS NULL)),
  CHECK ((stage IN ('depose', 'gagne', 'perdu')) = (submitted_at IS NOT NULL AND submitted_by IS NOT NULL AND submitted_rev IS NOT NULL)
         OR (stage = 'annule' AND submitted_at IS NOT NULL AND submitted_by IS NOT NULL AND submitted_rev IS NOT NULL)),
  CHECK ((stage IN ('gagne', 'perdu')) = (result_at IS NOT NULL)),
  CHECK ((stage = 'annule') = (cancel_reason IS NOT NULL)),
  FOREIGN KEY (company_id, buyer_customer_id) REFERENCES public.customers (company_id, id),
  FOREIGN KEY (company_id, go_decided_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, responsible_user_id) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id),
  FOREIGN KEY (company_id, submitted_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, portal_receipt_document_id) REFERENCES public.drive_documents (company_id, id),
  FOREIGN KEY (company_id, drive_folder_id) REFERENCES public.drive_folders (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE UNIQUE INDEX tenders_portal_uq ON public.tenders (company_id, portal_org, portal_ref) WHERE portal_ref IS NOT NULL;
CREATE INDEX tenders_stage_idx ON public.tenders (company_id, stage);
CREATE INDEX tenders_deadline_idx ON public.tenders (company_id, submission_deadline);

CREATE TABLE public.tender_lots (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id        uuid NOT NULL REFERENCES public.companies (id),
  tender_id         uuid NOT NULL,
  lot_no            integer NOT NULL CHECK (lot_no BETWEEN 1 AND 999),
  object            text NOT NULL CHECK (object = btrim(object) AND length(object) BETWEEN 1 AND 1000),
  estimate_centimes bigint CHECK (estimate_centimes BETWEEN 0 AND 100000000000000),
  caution_centimes  bigint CHECK (caution_centimes BETWEEN 0 AND 100000000000000),
  we_bid            boolean NOT NULL DEFAULT true,
  result            text CHECK (result IN ('gagne', 'perdu')),
  UNIQUE (company_id, id),
  UNIQUE (company_id, tender_id, id),
  UNIQUE (tender_id, lot_no),
  FOREIGN KEY (company_id, tender_id) REFERENCES public.tenders (company_id, id)
);

CREATE TABLE public.tender_requirement_templates (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies (id),
  nature     text NOT NULL CHECK (nature IN ('travaux', 'fournitures', 'services')),
  envelope   text NOT NULL CHECK (envelope IN ('administratif', 'technique', 'additif', 'offre_technique', 'offre_financiere')),
  label      text NOT NULL CHECK (label = btrim(label) AND length(label) BETWEEN 1 AND 300),
  asked_from text NOT NULL CHECK (asked_from IN ('tous', 'attributaire')),
  doc_type   text CHECK (doc_type ~ '^[a-z][a-z0-9_]{0,39}$'),
  position   integer NOT NULL CHECK (position BETWEEN 0 AND 100000),
  to_check   boolean NOT NULL DEFAULT true,
  active     boolean NOT NULL DEFAULT true,
  UNIQUE (company_id, id)
);
CREATE UNIQUE INDEX tender_requirement_templates_label_uq ON public.tender_requirement_templates (company_id, nature, lower(label));

CREATE TABLE public.tender_requirements (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id        uuid NOT NULL REFERENCES public.companies (id),
  tender_id         uuid NOT NULL,
  lot_id            uuid,
  envelope          text NOT NULL CHECK (envelope IN ('administratif', 'technique', 'additif', 'offre_technique', 'offre_financiere')),
  label             text NOT NULL CHECK (label = btrim(label) AND length(label) BETWEEN 1 AND 300),
  asked_from        text NOT NULL CHECK (asked_from IN ('tous', 'attributaire')),
  doc_type          text CHECK (doc_type ~ '^[a-z][a-z0-9_]{0,39}$'),
  drive_document_id uuid,
  marked_ready      boolean NOT NULL DEFAULT false,
  not_applicable    boolean NOT NULL DEFAULT false,
  position          integer NOT NULL CHECK (position BETWEEN 0 AND 100000),
  UNIQUE (company_id, id),
  CHECK (NOT (marked_ready AND doc_type IS NOT NULL)),
  FOREIGN KEY (company_id, tender_id) REFERENCES public.tenders (company_id, id),
  FOREIGN KEY (company_id, tender_id, lot_id) REFERENCES public.tender_lots (company_id, tender_id, id),
  FOREIGN KEY (company_id, drive_document_id) REFERENCES public.drive_documents (company_id, id)
);
CREATE INDEX tender_requirements_tender_idx ON public.tender_requirements (company_id, tender_id, position);

CREATE TABLE public.tender_price_lines (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id              uuid NOT NULL REFERENCES public.companies (id),
  tender_id               uuid NOT NULL,
  lot_id                  uuid,
  position                integer NOT NULL CHECK (position BETWEEN 1 AND 1000000),
  kind                    text NOT NULL CHECK (kind IN ('section', 'prix')),
  price_no                text CHECK (price_no IS NULL OR (price_no = btrim(price_no) AND length(price_no) BETWEEN 1 AND 30)),
  designation             text NOT NULL CHECK (designation = btrim(designation) AND length(designation) BETWEEN 1 AND 2000),
  unit                    text CHECK (unit IS NULL OR (unit = btrim(unit) AND length(unit) BETWEEN 1 AND 30)),
  quantity                numeric(14,3) CHECK (quantity > 0),
  unit_price_centimes     bigint CHECK (unit_price_centimes BETWEEN 0 AND 100000000000000),
  vat_rate_bp             integer CHECK (vat_rate_bp BETWEEN 0 AND 10000),
  ht_centimes             bigint,
  vat_centimes            bigint,
  ttc_centimes            bigint,
  item_id                 uuid,
  product_id              uuid,
  estimated_cost_centimes bigint CHECK (estimated_cost_centimes BETWEEN 0 AND 100000000000000),
  UNIQUE (company_id, id),
  CHECK (kind = 'prix' OR (quantity IS NULL AND unit_price_centimes IS NULL AND vat_rate_bp IS NULL AND item_id IS NULL
                           AND product_id IS NULL AND estimated_cost_centimes IS NULL)),
  CHECK ((ht_centimes IS NULL) = (quantity IS NULL OR unit_price_centimes IS NULL OR vat_rate_bp IS NULL)),
  CHECK ((ht_centimes IS NULL) = (vat_centimes IS NULL) AND (ht_centimes IS NULL) = (ttc_centimes IS NULL)),
  CHECK (ht_centimes IS NULL OR ht_centimes + vat_centimes = ttc_centimes),
  FOREIGN KEY (company_id, tender_id) REFERENCES public.tenders (company_id, id),
  FOREIGN KEY (company_id, tender_id, lot_id) REFERENCES public.tender_lots (company_id, tender_id, id),
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id),
  FOREIGN KEY (company_id, product_id) REFERENCES public.products (company_id, id)
);
CREATE INDEX tender_price_lines_tender_idx ON public.tender_price_lines (company_id, tender_id, position);

CREATE TABLE public.guarantees (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid NOT NULL REFERENCES public.companies (id),
  tender_id           uuid,
  lot_id              uuid,
  kind                text NOT NULL CHECK (kind IN ('provisoire', 'definitive', 'retenue', 'avance', 'autre')),
  form                text NOT NULL DEFAULT 'caution_bancaire' CHECK (form IN ('caution_bancaire', 'depot', 'retenue_sur_acomptes')),
  bank                text CHECK (bank IS NULL OR (bank = btrim(bank) AND length(bank) BETWEEN 1 AND 120)),
  reference           text CHECK (reference IS NULL OR (reference = btrim(reference) AND length(reference) BETWEEN 1 AND 120)),
  amount_centimes     bigint NOT NULL CHECK (amount_centimes BETWEEN 1 AND 100000000000000),
  amount_reason       text CHECK (amount_reason IS NULL OR (amount_reason = btrim(amount_reason) AND length(amount_reason) BETWEEN 1 AND 500)),
  issued_on           date,
  expected_release_on date,
  release_asked_on    date,
  released_on         date,
  called_on           date,
  call_note           text CHECK (length(call_note) <= 500),
  status              text NOT NULL DEFAULT 'a_constituer'
                      CHECK (status IN ('a_constituer', 'active', 'a_liberer', 'mainlevee_demandee', 'liberee', 'saisie')),
  document_id         uuid,
  rev                 integer NOT NULL DEFAULT 1 CHECK (rev >= 1),
  created_by          uuid NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  CONSTRAINT guarantees_owner_check CHECK (tender_id IS NOT NULL),
  CHECK (lot_id IS NULL OR tender_id IS NOT NULL),
  CHECK (status = 'a_constituer' OR issued_on IS NOT NULL),
  CHECK (status = 'a_constituer' OR form <> 'caution_bancaire' OR (bank IS NOT NULL AND reference IS NOT NULL)),
  CHECK ((status = 'liberee') = (released_on IS NOT NULL)),
  CHECK ((status = 'saisie') = (called_on IS NOT NULL)),
  CHECK (status NOT IN ('mainlevee_demandee', 'liberee') OR release_asked_on IS NOT NULL OR status = 'liberee'),
  FOREIGN KEY (company_id, tender_id) REFERENCES public.tenders (company_id, id),
  FOREIGN KEY (company_id, tender_id, lot_id) REFERENCES public.tender_lots (company_id, tender_id, id),
  FOREIGN KEY (company_id, document_id) REFERENCES public.drive_documents (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
-- One live provisoire per tender / lot.
CREATE UNIQUE INDEX guarantees_live_provisoire_uq ON public.guarantees
  (tender_id, coalesce(lot_id, '00000000-0000-0000-0000-000000000000'::uuid))
  WHERE kind = 'provisoire' AND status IN ('a_constituer', 'active');
CREATE INDEX guarantees_tender_idx ON public.guarantees (company_id, tender_id);
CREATE INDEX guarantees_status_idx ON public.guarantees (company_id, status);

CREATE TABLE public.company_qualifications (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid NOT NULL REFERENCES public.companies (id),
  sector_code         text NOT NULL CHECK (sector_code = btrim(sector_code) AND length(sector_code) BETWEEN 1 AND 20),
  sector_label        text CHECK (sector_label IS NULL OR (sector_label = btrim(sector_label) AND length(sector_label) BETWEEN 1 AND 200)),
  qualification_code  text CHECK (qualification_code IS NULL OR (qualification_code = btrim(qualification_code) AND length(qualification_code) BETWEEN 1 AND 20)),
  qualification_label text CHECK (qualification_label IS NULL OR (qualification_label = btrim(qualification_label) AND length(qualification_label) BETWEEN 1 AND 300)),
  class               text CHECK (class IS NULL OR (class = btrim(class) AND length(class) BETWEEN 1 AND 20)),
  certificate_no      text CHECK (certificate_no IS NULL OR (certificate_no = btrim(certificate_no) AND length(certificate_no) BETWEEN 1 AND 60)),
  issued_on           date,
  expires_on          date,
  drive_document_id   uuid,
  rev                 integer NOT NULL DEFAULT 1 CHECK (rev >= 1),
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  CHECK (expires_on IS NULL OR issued_on IS NULL OR expires_on >= issued_on),
  FOREIGN KEY (company_id, drive_document_id) REFERENCES public.drive_documents (company_id, id)
);

ALTER TABLE public.tenders OWNER TO app_owner;
ALTER TABLE public.tender_lots OWNER TO app_owner;
ALTER TABLE public.tender_requirement_templates OWNER TO app_owner;
ALTER TABLE public.tender_requirements OWNER TO app_owner;
ALTER TABLE public.tender_price_lines OWNER TO app_owner;
ALTER TABLE public.guarantees OWNER TO app_owner;
ALTER TABLE public.company_qualifications OWNER TO app_owner;

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.tenders FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.tender_lots FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.tender_requirements FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.tender_price_lines FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.guarantees FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.company_qualifications FOR EACH ROW EXECUTE FUNCTION app.audit_row();

ALTER TABLE public.tenders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tender_lots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tender_requirement_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tender_requirements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tender_price_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.guarantees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_qualifications ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenders_select ON public.tenders FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('tenders.view')));
CREATE POLICY tender_lots_select ON public.tender_lots FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('tenders.view')));
CREATE POLICY tender_requirement_templates_select ON public.tender_requirement_templates FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('tenders.view')));
CREATE POLICY tender_requirements_select ON public.tender_requirements FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('tenders.view')));
CREATE POLICY tender_price_lines_select ON public.tender_price_lines FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('tenders.view')));
CREATE POLICY guarantees_select ON public.guarantees FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('tenders.view')));
CREATE POLICY company_qualifications_select ON public.company_qualifications FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('tenders.view')));

GRANT SELECT ON public.tenders, public.tender_lots, public.tender_requirement_templates, public.tender_requirements,
                public.guarantees, public.company_qualifications TO app_user;
-- estimated_cost_centimes is not granted (costs.view only, through app.tender_line_costs / app.tender_totals).
GRANT SELECT (id, company_id, tender_id, lot_id, position, kind, price_no, designation, unit, quantity, unit_price_centimes,
              vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes, item_id, product_id) ON public.tender_price_lines TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 4. Requirement templates: travaux seeded for every company (new ones by trigger), all to_check
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._seed_tender_templates(p_company uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    INSERT INTO public.tender_requirement_templates (company_id, nature, envelope, label, asked_from, doc_type, position)
    SELECT p_company, 'travaux', s.envelope, s.label, s.asked_from, s.doc_type, s.pos
      FROM (VALUES
        ('administratif', 'Déclaration sur l''honneur', 'tous', NULL, 10),
        ('administratif', 'Pièces justifiant les pouvoirs du signataire', 'tous', 'pouvoirs', 20),
        ('administratif', 'Récépissé de la caution provisoire', 'tous', NULL, 30),
        ('administratif', 'Certificat de qualification et de classification', 'tous', 'certificat_qualification', 40),
        ('administratif', 'Attestation de situation fiscale', 'attributaire', 'attestation_fiscale', 50),
        ('administratif', 'Attestation CNSS', 'attributaire', 'attestation_cnss', 60),
        ('administratif', 'Certificat d''immatriculation au registre de commerce', 'attributaire', 'registre_commerce', 70),
        ('technique', 'Note sur les moyens humains et techniques', 'tous', NULL, 80),
        ('technique', 'Attestations de références', 'tous', 'references', 90),
        ('offre_financiere', 'Acte d''engagement', 'tous', NULL, 100),
        ('offre_financiere', 'Bordereau des prix — détail estimatif', 'tous', NULL, 110))
        AS s (envelope, label, asked_from, doc_type, pos)
    ON CONFLICT DO NOTHING
  $$;

CREATE FUNCTION app.tg_company_tender_templates() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._seed_tender_templates(NEW.id);
    RETURN NULL;
  END
  $$;
CREATE TRIGGER companies_tender_templates AFTER INSERT ON public.companies
  FOR EACH ROW EXECUTE FUNCTION app.tg_company_tender_templates();

SELECT app._seed_tender_templates(c.id) FROM public.companies c;

-- ---------------------------------------------------------------------------------------------
-- 5. Small helpers
-- ---------------------------------------------------------------------------------------------

-- 'YYYY-MM-DDTHH:MM' read as Casablanca wall-clock time. NULL -> NULL; any other shape -> invalid_event.
CREATE FUNCTION app._casablanca_ts(p text) RETURNS timestamptz
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p IS NULL THEN
      RETURN NULL;
    END IF;
    IF p !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    BEGIN
      RETURN (replace(p, 'T', ' ')::timestamp AT TIME ZONE 'Africa/Casablanca');
    EXCEPTION WHEN data_exception THEN
      RAISE EXCEPTION 'invalid_event';
    END;
  END
  $$;

-- The same instant as Casablanca wall-clock text 'YYYY-MM-DDTHH:MM' (what the screens print).
CREATE FUNCTION app.casablanca_local(p timestamptz) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$ SELECT to_char(p AT TIME ZONE 'Africa/Casablanca', 'YYYY-MM-DD"T"HH24:MI') $$;

-- The J-n chip (§6.10 idea 1): days = Casablanca date of the deadline - Casablanca today. grey when the
-- deadline passed or the bid is no longer open (p_open false); else green above 14 days, neutral 8 to
-- 14, orange 3 to 7, red 2 and under. No deadline -> (NULL, NULL).
CREATE FUNCTION app.deadline_chip(p_deadline timestamptz, p_open boolean, OUT days_left integer, OUT chip text)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT d, CASE WHEN p_deadline IS NULL THEN NULL
                   WHEN p_deadline <= now() OR NOT coalesce(p_open, false) THEN 'grey'
                   WHEN d > 14 THEN 'green' WHEN d >= 8 THEN 'neutral' WHEN d >= 3 THEN 'orange' ELSE 'red' END
      FROM (SELECT ((p_deadline AT TIME ZONE 'Africa/Casablanca')::date - (now() AT TIME ZONE 'Africa/Casablanca')::date)::integer AS d) x
  $$;

-- The day papers must be valid on: the submission day (Casablanca), else today.
CREATE FUNCTION app._tender_paper_day(p_deadline timestamptz) RETURNS date
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$ SELECT app._casablanca_day(coalesce(p_deadline, now())) $$;

-- The tender of the company, locked. Another company's / unknown -> not_found.
CREATE FUNCTION app._tender_locked(p_tender uuid) RETURNS public.tenders
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    t public.tenders%ROWTYPE;
  BEGIN
    SELECT * INTO t FROM public.tenders x WHERE x.company_id = app.current_company_id() AND x.id = p_tender FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN t;
  END
  $$;

-- The bid content may change only while the tender is open (repere / etude / preparation).
CREATE FUNCTION app._tender_require_open(p_stage text) RETURNS void
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_stage NOT IN ('repere', 'etude', 'preparation') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
  END
  $$;

-- A change to what the Checker approves: next bid revision, the waiting check superseded.
CREATE FUNCTION app._tender_touch(p_tender uuid) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
    UPDATE public.tenders SET bid_rev = bid_rev + 1, updated_at = now() WHERE id = p_tender;
    UPDATE public.text_checks SET status = 'superseded'
     WHERE company_id = app.current_company_id() AND subject_type = 'tender_bid' AND subject_id = p_tender AND status = 'waiting';
  $$;

-- Same for a guarantee / a qualification row (subject = their own table).
CREATE FUNCTION app._check_touch(p_subject_type text, p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_subject_type = 'guarantee' THEN
      UPDATE public.guarantees SET rev = rev + 1 WHERE id = p_id;
    ELSIF p_subject_type = 'company_qualification' THEN
      UPDATE public.company_qualifications SET rev = rev + 1 WHERE id = p_id;
    ELSE
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.text_checks SET status = 'superseded'
     WHERE company_id = app.current_company_id() AND subject_type = p_subject_type AND subject_id = p_id AND status = 'waiting';
  END
  $$;

-- Opens (or returns) the check of revision p_rev: waiting -> the same id; approved -> already_decided;
-- rejected / superseded at that revision -> the caller must bump the revision first (p_bump).
CREATE FUNCTION app._open_check_at(p_subject_type text, p_id uuid, p_rev integer, p_snapshot jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_status app.check_status;
    v_id uuid;
  BEGIN
    SELECT c.status, c.id INTO v_status, v_id FROM public.text_checks c
     WHERE c.company_id = app.current_company_id() AND c.subject_type = p_subject_type AND c.subject_id = p_id AND c.subject_rev = p_rev;
    IF v_status = 'waiting' THEN
      RETURN v_id;
    END IF;
    IF v_status = 'approved' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF v_status IS NOT NULL THEN
      RETURN NULL;
    END IF;
    RETURN app._open_text_check(p_subject_type, p_id, p_rev, p_snapshot);
  END
  $$;

-- Status of the CURRENT revision: none | waiting | approved | rejected (a superseded or older check
-- counts as none: the current revision was never asked).
CREATE FUNCTION app._check_state(p_subject_type text, p_id uuid, p_rev integer) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce((SELECT CASE WHEN c.status = 'superseded' THEN 'none' ELSE c.status::text END
                       FROM public.text_checks c
                      WHERE c.company_id = app.current_company_id() AND c.subject_type = p_subject_type
                        AND c.subject_id = p_id AND c.subject_rev = p_rev), 'none')
  $$;

-- Portal link: https, host www.marchespublics.gov.ma only (never fetched). Returns the stable key
-- (refConsultation, orgAcronyme) when the link carries both, else NULLs.
CREATE FUNCTION app._tender_portal_key(p_url text, OUT ref text, OUT org text)
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_url IS NULL THEN
      RETURN;
    END IF;
    IF p_url !~ '^https://(www\.)?marchespublics\.gov\.ma/' OR length(p_url) > 500 OR p_url ~ '\s' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    ref := substring(p_url FROM '[?&]refConsultation=([0-9]{1,20})(&|$|#)');
    org := substring(p_url FROM '[?&]orgAcronyme=([A-Za-z0-9_-]{1,40})(&|$|#)');
    IF ref IS NULL OR org IS NULL THEN
      ref := NULL;
      org := NULL;
    END IF;
  END
  $$;

-- A Drive document the caller can read (else not_found). NULL passes.
CREATE FUNCTION app._readable_document(p_document uuid) RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_document IS NOT NULL AND NOT app.drive_can_read(p_document) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Requirement state (computed on the submission day)
-- ---------------------------------------------------------------------------------------------

-- Internal. One requirement's state on p_day. Documents are those the CALLER can read (Drive rules).
CREATE FUNCTION app._requirement_state(r public.tender_requirements, p_day date) RETURNS text
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_exp date;
    v_found boolean;
  BEGIN
    IF r.not_applicable THEN
      RETURN 'sans_objet';
    END IF;
    IF r.drive_document_id IS NOT NULL THEN
      SELECT true, d.expires_on INTO v_found, v_exp FROM public.drive_documents d
       WHERE d.company_id = r.company_id AND d.id = r.drive_document_id AND d.trashed_at IS NULL
         AND app.drive_can_read(d.id);
      IF v_found THEN
        RETURN CASE WHEN v_exp IS NOT NULL AND v_exp < p_day THEN 'expire' ELSE 'pret' END;
      END IF;
    END IF;
    IF r.doc_type IS NOT NULL THEN
      -- The best paper of that type the caller can read: one valid on the day wins.
      SELECT bool_or(d.expires_on IS NULL OR d.expires_on >= p_day) INTO v_found
        FROM (SELECT x.id, x.expires_on FROM public.drive_documents x
               WHERE x.company_id = r.company_id AND x.doc_type = r.doc_type AND x.trashed_at IS NULL) d
       WHERE app.drive_can_read(d.id);
      IF v_found THEN
        RETURN 'pret';
      ELSIF v_found IS NOT NULL THEN
        RETURN 'expire';
      END IF;
      RETURN 'manquant';
    END IF;
    RETURN CASE WHEN r.marked_ready THEN 'pret' ELSE 'manquant' END;
  END
  $$;

-- tenders.view. Every requirement of a tender with its state on the submission day, and the attached
-- document's name / expiry when the caller can read it.
CREATE FUNCTION app.tender_requirement_states(p_tender uuid)
  RETURNS TABLE (requirement_id uuid, state text, document_name text, document_expires_on date)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_day date;
  BEGIN
    PERFORM app.require_permission('tenders.view');
    SELECT app._tender_paper_day(t.submission_deadline) INTO v_day FROM public.tenders t WHERE t.company_id = c AND t.id = p_tender;
    IF v_day IS NULL THEN
      RETURN;
    END IF;
    RETURN QUERY
      SELECT r.id, app._requirement_state(r, v_day),
             CASE WHEN app.drive_can_read(r.drive_document_id) THEN d.name END,
             CASE WHEN app.drive_can_read(r.drive_document_id) THEN d.expires_on END
        FROM public.tender_requirements r
        LEFT JOIN public.drive_documents d ON d.company_id = r.company_id AND d.id = r.drive_document_id
       WHERE r.company_id = c AND r.tender_id = p_tender;
  END
  $$;

-- tenders.view. The papers ring of each tender (§6.10 idea 3): requirements asked from "tous" of the
-- bid lots (lot NULL or we_bid), sans_objet left out. ring: green = all pret, red = one manquant,
-- orange = none missing but one expire; NULL when there is nothing to count.
CREATE FUNCTION app.tender_papers(p_tenders uuid[])
  RETURNS TABLE (tender_id uuid, ready integer, total integer, expired integer, missing integer, ring text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
  BEGIN
    PERFORM app.require_permission('tenders.view');
    RETURN QUERY
      WITH s AS (
        SELECT r.tender_id AS tid, app._requirement_state(r, app._tender_paper_day(t.submission_deadline)) AS st
          FROM public.tender_requirements r
          JOIN public.tenders t ON t.company_id = r.company_id AND t.id = r.tender_id
          LEFT JOIN public.tender_lots l ON l.company_id = r.company_id AND l.id = r.lot_id
         WHERE r.company_id = c AND r.tender_id = ANY (p_tenders) AND r.asked_from = 'tous' AND coalesce(l.we_bid, true)
      ),
      n AS (
        SELECT s.tid, count(*) FILTER (WHERE s.st = 'pret')::int AS ready,
               count(*) FILTER (WHERE s.st <> 'sans_objet')::int AS total,
               count(*) FILTER (WHERE s.st = 'expire')::int AS expired,
               count(*) FILTER (WHERE s.st = 'manquant')::int AS missing
          FROM s GROUP BY s.tid
      )
      SELECT x.id, coalesce(n.ready, 0), coalesce(n.total, 0), coalesce(n.expired, 0), coalesce(n.missing, 0),
             CASE WHEN coalesce(n.total, 0) = 0 THEN NULL WHEN n.missing > 0 THEN 'red' WHEN n.expired > 0 THEN 'orange' ELSE 'green' END
        FROM unnest(p_tenders) x(id)
        LEFT JOIN n ON n.tid = x.id
       WHERE EXISTS (SELECT 1 FROM public.tenders t WHERE t.company_id = c AND t.id = x.id);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Totals and costs
-- ---------------------------------------------------------------------------------------------

-- Internal (no permission: callers check theirs). THE bid amounts (Verdict MP1 F1): per lot (NULL =
-- the lines without a lot) and per VAT rate of the priced price lines: HT = sum of the line HT (each
-- round(qty x unit price), app._line_amounts), VAT = round(HT x rate / 10000) half away from zero.
-- Lot VAT = sum over its rates; lot TTC = lot HT + lot VAT; tender = sum of the lots.
CREATE FUNCTION app.tender_amounts(p_tender uuid)
  RETURNS TABLE (lot_id uuid, rate_bp integer, ht_centimes bigint, vat_centimes bigint)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT g.lid, g.rate, g.ht, round(g.ht::numeric * g.rate / 10000)::bigint
      FROM (SELECT x.lot_id AS lid, x.vat_rate_bp AS rate, sum(x.ht_centimes)::bigint AS ht
              FROM public.tender_price_lines x
             WHERE x.tender_id = p_tender AND x.kind = 'prix' AND x.ht_centimes IS NOT NULL
             GROUP BY x.lot_id, x.vat_rate_bp) g
  $$;

-- tenders.view. The bid figure of each tender (lists, cards, tenders.get): the lots we bid on (and the
-- lines without a lot), each lot's HT + VAT from app.tender_amounts, summed. A lot not bid is left out.
CREATE FUNCTION app.tender_bid_amounts(p_tenders uuid[])
  RETURNS TABLE (tender_id uuid, ht_centimes bigint, vat_centimes bigint, ttc_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
  BEGIN
    PERFORM app.require_permission('tenders.view');
    RETURN QUERY
      SELECT t.id, coalesce(sum(a.ht_centimes), 0)::bigint, coalesce(sum(a.vat_centimes), 0)::bigint,
             coalesce(sum(a.ht_centimes + a.vat_centimes), 0)::bigint
        FROM public.tenders t
        LEFT JOIN LATERAL app.tender_amounts(t.id) a ON true
        LEFT JOIN public.tender_lots l ON l.id = a.lot_id
       WHERE t.company_id = c AND t.id = ANY (p_tenders) AND (a.lot_id IS NULL OR l.we_bid)
       GROUP BY t.id;
  END
  $$;

-- tenders.view. Per lot (lot_id NULL = lines without a lot) and the whole tender (is_total): HT, VAT
-- and TTC from app.tender_amounts (VAT per lot and rate, never the sum of the lines' VAT), the split
-- by rate (vat_by_rate: [{rateBp, htCentimes, vatCentimes}]; on the total row the lots' figures added
-- per rate), number of price lines, unpriced ones; cost and margin only with costs.view (else NULL).
-- margin_bp = (HT - cost) x 10000 / HT on the priced lines that carry a cost; NULL without HT.
CREATE FUNCTION app.tender_totals(p_tender uuid)
  RETURNS TABLE (lot_id uuid, is_total boolean, ht_centimes bigint, vat_centimes bigint, ttc_centimes bigint,
                 price_lines integer, unpriced_lines integer, cost_centimes bigint, margin_bp integer, vat_by_rate jsonb)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_costs boolean;
  BEGIN
    PERFORM app.require_permission('tenders.view');
    IF NOT EXISTS (SELECT 1 FROM public.tenders t WHERE t.company_id = c AND t.id = p_tender) THEN
      RETURN;
    END IF;
    v_costs := app.has_permission('costs.view');
    RETURN QUERY
      WITH l AS (SELECT * FROM public.tender_price_lines x WHERE x.company_id = c AND x.tender_id = p_tender AND x.kind = 'prix'),
      a AS (SELECT * FROM app.tender_amounts(p_tender)),
      figures AS (
        SELECT k.lid, false AS tot,
               coalesce((SELECT sum(a.ht_centimes) FROM a WHERE a.lot_id IS NOT DISTINCT FROM k.lid), 0)::bigint AS ht,
               coalesce((SELECT sum(a.vat_centimes) FROM a WHERE a.lot_id IS NOT DISTINCT FROM k.lid), 0)::bigint AS vat,
               coalesce((SELECT jsonb_agg(jsonb_build_object('rateBp', a.rate_bp, 'htCentimes', a.ht_centimes, 'vatCentimes', a.vat_centimes)
                                          ORDER BY a.rate_bp)
                           FROM a WHERE a.lot_id IS NOT DISTINCT FROM k.lid), '[]'::jsonb) AS by_rate
          FROM (SELECT DISTINCT l.lot_id AS lid FROM l) k
        UNION ALL
        SELECT NULL::uuid, true,
               coalesce((SELECT sum(a.ht_centimes) FROM a), 0)::bigint,
               coalesce((SELECT sum(a.vat_centimes) FROM a), 0)::bigint,
               coalesce((SELECT jsonb_agg(jsonb_build_object('rateBp', r.rate_bp, 'htCentimes', r.ht, 'vatCentimes', r.vat) ORDER BY r.rate_bp)
                           FROM (SELECT a.rate_bp, sum(a.ht_centimes)::bigint AS ht, sum(a.vat_centimes)::bigint AS vat FROM a GROUP BY a.rate_bp) r),
                        '[]'::jsonb)
      )
      SELECT f.lid, f.tot, f.ht, f.vat, f.ht + f.vat,
             (SELECT count(*)::int FROM l WHERE f.tot OR l.lot_id IS NOT DISTINCT FROM f.lid),
             (SELECT count(*)::int FROM l WHERE (f.tot OR l.lot_id IS NOT DISTINCT FROM f.lid) AND l.ht_centimes IS NULL),
             CASE WHEN v_costs THEN (SELECT sum(l.estimated_cost_centimes)::bigint FROM l WHERE f.tot OR l.lot_id IS NOT DISTINCT FROM f.lid) END,
             CASE WHEN v_costs THEN (
               SELECT CASE WHEN sum(l.ht_centimes) > 0
                           THEN round((sum(l.ht_centimes) - sum(l.estimated_cost_centimes))::numeric * 10000 / sum(l.ht_centimes))::int END
                 FROM l WHERE (f.tot OR l.lot_id IS NOT DISTINCT FROM f.lid) AND l.ht_centimes IS NOT NULL
                              AND l.estimated_cost_centimes IS NOT NULL) END,
             f.by_rate
        FROM figures f;
  END
  $$;

-- tenders.view. The cost column of every line of a tender, for costs.view only (owner-only figure; the
-- Checker never holds it): without costs.view NO ROW (not an error, so the line list can always join it).
CREATE FUNCTION app.tender_line_costs(p_tender uuid) RETURNS TABLE (line_id uuid, estimated_cost_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('tenders.view');
    IF NOT app.has_permission('costs.view') THEN
      RETURN;
    END IF;
    RETURN QUERY
      SELECT l.id, l.estimated_cost_centimes FROM public.tender_price_lines l
       WHERE l.company_id = app.current_company_id() AND l.tender_id = p_tender;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8. Guarantees kept in step with the tender
-- ---------------------------------------------------------------------------------------------

-- The amount the rule asks for a provisoire: the lot's caution, else the tender's (NULL = none asked).
CREATE FUNCTION app._provisoire_rule(p_tender uuid, p_lot uuid) RETURNS bigint
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE WHEN p_lot IS NOT NULL
                THEN (SELECT nullif(l.caution_centimes, 0) FROM public.tender_lots l WHERE l.id = p_lot AND l.tender_id = p_tender)
                ELSE (SELECT nullif(t.caution_centimes, 0) FROM public.tenders t WHERE t.id = p_tender) END
  $$;

-- Internal. Each caution asked (tender, and each bid lot) has its provisoire: created a_constituer when
-- missing, its amount kept equal to the caution while still a_constituer (and without a typed reason);
-- an a_constituer provisoire whose caution went away is deleted.
CREATE FUNCTION app._tender_sync_provisoire(p_tender uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    t public.tenders%ROWTYPE;
    s record;
  BEGIN
    SELECT * INTO t FROM public.tenders x WHERE x.id = p_tender;
    IF t.stage NOT IN ('repere', 'etude', 'preparation') THEN
      RETURN;
    END IF;
    FOR s IN
      SELECT NULL::uuid AS lot, nullif(t.caution_centimes, 0) AS amt
      UNION ALL
      SELECT l.id, CASE WHEN l.we_bid THEN nullif(l.caution_centimes, 0) END FROM public.tender_lots l WHERE l.tender_id = t.id
    LOOP
      IF s.amt IS NULL THEN
        DELETE FROM public.guarantees g
         WHERE g.tender_id = t.id AND g.lot_id IS NOT DISTINCT FROM s.lot AND g.kind = 'provisoire' AND g.status = 'a_constituer';
      ELSIF EXISTS (SELECT 1 FROM public.guarantees g WHERE g.tender_id = t.id AND g.lot_id IS NOT DISTINCT FROM s.lot
                                                       AND g.kind = 'provisoire' AND g.status IN ('a_constituer', 'active')) THEN
        UPDATE public.guarantees g SET amount_centimes = s.amt, rev = g.rev + 1
         WHERE g.tender_id = t.id AND g.lot_id IS NOT DISTINCT FROM s.lot AND g.kind = 'provisoire' AND g.status = 'a_constituer'
           AND g.amount_reason IS NULL AND g.amount_centimes <> s.amt;
      ELSE
        INSERT INTO public.guarantees (company_id, tender_id, lot_id, kind, amount_centimes, created_by)
        VALUES (t.company_id, t.id, s.lot, 'provisoire', s.amt, app.current_user_id());
      END IF;
    END LOOP;
  END
  $$;

-- Internal. A lost / cancelled tender: provisoires still to set up are deleted; active ones are to be
-- released, and one activity "Récupérer la caution provisoire" is planned for the responsible person
-- (else the caller), due today (Casablanca).
CREATE FUNCTION app._tender_release_provisoires(p_tender uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_n integer;
    v_type uuid;
    v_user uuid;
  BEGIN
    DELETE FROM public.guarantees g WHERE g.company_id = c AND g.tender_id = p_tender AND g.kind = 'provisoire' AND g.status = 'a_constituer';
    UPDATE public.guarantees g SET status = 'a_liberer'
     WHERE g.company_id = c AND g.tender_id = p_tender AND g.kind = 'provisoire' AND g.status = 'active';
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n > 0 THEN
      SELECT a.id INTO v_type FROM public.activity_types a WHERE a.company_id = c AND a.key = 'todo';
      SELECT coalesce((SELECT t.responsible_user_id FROM public.tenders t
                        JOIN public.memberships m ON m.company_id = t.company_id AND m.user_id = t.responsible_user_id AND m.active
                       WHERE t.id = p_tender), app.current_user_id())
        INTO v_user;
      IF v_type IS NOT NULL THEN
        INSERT INTO public.record_activities (company_id, record_type, record_id, activity_type_id, summary, due_date, assigned_user_id, created_by)
        VALUES (c, 'tender', p_tender, v_type, 'Récupérer la caution provisoire', app._casablanca_day(now()), v_user, app.current_user_id());
      END IF;
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 9. Drive folder of a tender
-- ---------------------------------------------------------------------------------------------

-- Internal. Marchés publics / <year> / <reference> + nine sub-folders. A reference already used under
-- that year gets the tender's short id appended.
CREATE FUNCTION app._tender_make_folder(p_tender uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    t public.tenders%ROWTYPE;
    v_root uuid;
    v_year uuid;
    v_year_name text;
    v_folder uuid;
    v_name text;
  BEGIN
    SELECT * INTO t FROM public.tenders x WHERE x.id = p_tender;
    SELECT f.id INTO v_root FROM public.drive_folders f WHERE f.company_id = c AND f.system_key = 'marches';
    IF v_root IS NULL THEN
      RETURN NULL;
    END IF;
    v_year_name := extract(year FROM coalesce(t.submission_deadline, now()) AT TIME ZONE 'Africa/Casablanca')::int::text;
    INSERT INTO public.drive_folders (company_id, parent_id, name, position)
    VALUES (c, v_root, v_year_name, 0)
    ON CONFLICT (company_id, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name)) WHERE NOT archived DO NOTHING;
    SELECT f.id INTO v_year FROM public.drive_folders f
     WHERE f.company_id = c AND f.parent_id = v_root AND lower(f.name) = lower(v_year_name) AND NOT f.archived;
    v_name := left(regexp_replace(t.reference, '[/\\]', '-', 'g'), 100);
    INSERT INTO public.drive_folders (company_id, parent_id, name, position, created_by)
    VALUES (c, v_year, v_name, 0, app.current_user_id())
    ON CONFLICT (company_id, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name)) WHERE NOT archived DO NOTHING
    RETURNING id INTO v_folder;
    IF v_folder IS NULL THEN
      INSERT INTO public.drive_folders (company_id, parent_id, name, position, created_by)
      VALUES (c, v_year, v_name || ' · ' || left(t.id::text, 8), 0, app.current_user_id())
      RETURNING id INTO v_folder;
    END IF;
    INSERT INTO public.drive_folders (company_id, parent_id, name, position, created_by)
    SELECT c, v_folder, s.name, s.pos, app.current_user_id()
      FROM (VALUES ('1 Dossier d''appel d''offres', 1), ('2 Soumission', 2), ('3 Marché notifié', 3), ('4 Ordres de service', 4),
                   ('5 Attachements et décomptes', 5), ('6 Cautions', 6), ('7 Avenants', 7), ('8 Réceptions', 8), ('9 Courriers', 9))
           AS s (name, pos);
    RETURN v_folder;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 10. Tenders: create, update, stages
-- ---------------------------------------------------------------------------------------------

-- Internal. The optional keys of a create / update (absent key = unchanged). Returns true when a field
-- the Checker approves changed (reference, buyer, object, deadline, estimate, caution).
CREATE FUNCTION app._tender_apply_fields(p_tender uuid, p_fields jsonb) RETURNS boolean
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    t public.tenders%ROWTYPE;
    o public.tenders%ROWTYPE;
    v_n numeric;
  BEGIN
    PERFORM app._json_keys(p_fields, ARRAY['reference', 'buyer_name', 'buyer_customer_id', 'object', 'nature', 'procedure', 'portal_url',
                                           'estimate_centimes', 'caution_centimes', 'submission_deadline', 'opening_at', 'site_visit_at',
                                           'questions_deadline', 'offer_validity_days', 'place', 'qualification_text',
                                           'responsible_user_id', 'project_id']);
    SELECT * INTO t FROM public.tenders x WHERE x.id = p_tender;
    o := t;
    -- After filing only the people / project links move.
    IF t.stage NOT IN ('repere', 'etude', 'preparation')
       AND EXISTS (SELECT 1 FROM jsonb_object_keys(p_fields) x WHERE x NOT IN ('responsible_user_id', 'project_id')) THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF p_fields ? 'reference' THEN
      t.reference := app._j_text(p_fields, 'reference');
      IF t.reference IS NULL OR length(t.reference) > 100 THEN RAISE EXCEPTION 'invalid_event'; END IF;
    END IF;
    IF p_fields ? 'buyer_name' THEN
      t.buyer_name := app._j_text(p_fields, 'buyer_name');
      IF t.buyer_name IS NULL OR length(t.buyer_name) > 200 THEN RAISE EXCEPTION 'invalid_event'; END IF;
    END IF;
    IF p_fields ? 'buyer_customer_id' THEN
      t.buyer_customer_id := app._j_uuid(p_fields, 'buyer_customer_id');
      IF t.buyer_customer_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM public.customers x WHERE x.company_id = c AND x.id = t.buyer_customer_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    IF p_fields ? 'object' THEN
      t.object := app._j_text(p_fields, 'object');
      IF t.object IS NULL OR length(t.object) > 2000 THEN RAISE EXCEPTION 'invalid_event'; END IF;
    END IF;
    IF p_fields ? 'nature' THEN
      t.nature := app._j_text(p_fields, 'nature');
      IF t.nature IS NULL OR t.nature NOT IN ('travaux', 'fournitures', 'services') THEN RAISE EXCEPTION 'invalid_event'; END IF;
    END IF;
    IF p_fields ? 'procedure' THEN
      t.procedure := app._j_text(p_fields, 'procedure');
      IF t.procedure NOT IN ('aoo', 'aor', 'concours', 'consultation', 'bon_de_commande', 'autre') THEN RAISE EXCEPTION 'invalid_event'; END IF;
    END IF;
    IF p_fields ? 'portal_url' THEN
      t.portal_url := app._j_text(p_fields, 'portal_url');
      SELECT k2.ref, k2.org INTO t.portal_ref, t.portal_org FROM app._tender_portal_key(t.portal_url) k2;
    END IF;
    IF p_fields ? 'estimate_centimes' THEN
      t.estimate_centimes := app._j_bigint(p_fields, 'estimate_centimes');
      IF t.estimate_centimes < 0 OR t.estimate_centimes > 100000000000000 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
    END IF;
    IF p_fields ? 'caution_centimes' THEN
      t.caution_centimes := app._j_bigint(p_fields, 'caution_centimes');
      IF t.caution_centimes < 0 OR t.caution_centimes > 100000000000000 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
    END IF;
    IF p_fields ? 'submission_deadline' THEN
      t.submission_deadline := app._casablanca_ts(app._j_text(p_fields, 'submission_deadline'));
      -- Machine check (§6.5): a deadline typed now is in the future.
      IF t.submission_deadline IS DISTINCT FROM o.submission_deadline AND t.submission_deadline <= now() THEN
        RAISE EXCEPTION 'invalid_date';
      END IF;
    END IF;
    IF p_fields ? 'opening_at' THEN t.opening_at := app._casablanca_ts(app._j_text(p_fields, 'opening_at')); END IF;
    IF p_fields ? 'site_visit_at' THEN t.site_visit_at := app._casablanca_ts(app._j_text(p_fields, 'site_visit_at')); END IF;
    IF p_fields ? 'questions_deadline' THEN t.questions_deadline := app._casablanca_ts(app._j_text(p_fields, 'questions_deadline')); END IF;
    IF p_fields ? 'offer_validity_days' THEN
      v_n := app._j_int(p_fields, 'offer_validity_days');
      IF v_n IS NOT NULL AND v_n NOT BETWEEN 1 AND 3650 THEN RAISE EXCEPTION 'invalid_event'; END IF;
      t.offer_validity_days := v_n::integer;
    END IF;
    IF p_fields ? 'place' THEN
      t.place := app._j_text(p_fields, 'place');
      IF length(t.place) > 200 THEN RAISE EXCEPTION 'invalid_event'; END IF;
    END IF;
    IF p_fields ? 'qualification_text' THEN
      t.qualification_text := app._j_text(p_fields, 'qualification_text');
      IF length(t.qualification_text) > 1000 THEN RAISE EXCEPTION 'invalid_event'; END IF;
    END IF;
    IF p_fields ? 'responsible_user_id' THEN
      t.responsible_user_id := app._j_uuid(p_fields, 'responsible_user_id');
      IF t.responsible_user_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.company_id = c AND m.user_id = t.responsible_user_id AND m.active) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    IF p_fields ? 'project_id' THEN
      t.project_id := app._j_uuid(p_fields, 'project_id');
      IF t.project_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.projects x WHERE x.company_id = c AND x.id = t.project_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    BEGIN
      UPDATE public.tenders
         SET reference = t.reference, buyer_name = t.buyer_name, buyer_customer_id = t.buyer_customer_id, object = t.object,
             nature = t.nature, procedure = t.procedure, portal_url = t.portal_url, portal_ref = t.portal_ref, portal_org = t.portal_org,
             estimate_centimes = t.estimate_centimes, caution_centimes = t.caution_centimes,
             submission_deadline = t.submission_deadline, opening_at = t.opening_at, site_visit_at = t.site_visit_at,
             questions_deadline = t.questions_deadline, offer_validity_days = t.offer_validity_days, place = t.place,
             qualification_text = t.qualification_text, responsible_user_id = t.responsible_user_id, project_id = t.project_id,
             updated_at = now()
       WHERE id = t.id
         AND (reference, buyer_name, buyer_customer_id, object, nature, procedure, portal_url, estimate_centimes, caution_centimes,
              submission_deadline, opening_at, site_visit_at, questions_deadline, offer_validity_days, place, qualification_text,
              responsible_user_id, project_id)
             IS DISTINCT FROM
             (t.reference, t.buyer_name, t.buyer_customer_id, t.object, t.nature, t.procedure, t.portal_url, t.estimate_centimes,
              t.caution_centimes, t.submission_deadline, t.opening_at, t.site_visit_at, t.questions_deadline, t.offer_validity_days,
              t.place, t.qualification_text, t.responsible_user_id, t.project_id);
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'duplicate_document';
    END;
    IF t.caution_centimes IS DISTINCT FROM o.caution_centimes THEN
      PERFORM app._tender_sync_provisoire(t.id);
    END IF;
    RETURN (t.reference, t.buyer_name, t.buyer_customer_id, t.object, t.submission_deadline, t.estimate_centimes, t.caution_centimes)
           IS DISTINCT FROM
           (o.reference, o.buyer_name, o.buyer_customer_id, o.object, o.submission_deadline, o.estimate_centimes, o.caution_centimes);
  END
  $$;

-- Internal. Copies the nature's active templates not already on the tender (same label, any case).
CREATE FUNCTION app._tender_apply_template(p_tender uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_n integer;
  BEGIN
    INSERT INTO public.tender_requirements (company_id, tender_id, envelope, label, asked_from, doc_type, position)
    SELECT c, t.id, m.envelope, m.label, m.asked_from, m.doc_type,
           coalesce((SELECT max(r.position) FROM public.tender_requirements r WHERE r.tender_id = t.id), 0)
             + row_number() OVER (ORDER BY m.position, m.id)::int
      FROM public.tenders t
      JOIN public.tender_requirement_templates m ON m.company_id = t.company_id AND m.nature = t.nature AND m.active
     WHERE t.id = p_tender
       AND NOT EXISTS (SELECT 1 FROM public.tender_requirements r WHERE r.tender_id = t.id AND lower(r.label) = lower(m.label));
    GET DIAGNOSTICS v_n = ROW_COUNT;
    RETURN v_n;
  END
  $$;

-- tenders.manage. A new tender at stage repere: the nature's paper template applied, the provisoire
-- prepared when a caution is asked, its Drive folder made. Required keys: reference, buyer_name,
-- object, nature. Same event + same content -> the first id. Same portal notice twice -> duplicate_document.
CREATE FUNCTION app.tender_create_once(p_event uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_fields)::text);
    v := app._event_begin(p_event, 'tender_create', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    PERFORM app._json_keys(p_fields, ARRAY['reference', 'buyer_name', 'buyer_customer_id', 'object', 'nature', 'procedure', 'portal_url',
                                           'estimate_centimes', 'caution_centimes', 'submission_deadline', 'opening_at', 'site_visit_at',
                                           'questions_deadline', 'offer_validity_days', 'place', 'qualification_text',
                                           'responsible_user_id', 'project_id']);
    IF app._j_text(p_fields, 'reference') IS NULL OR app._j_text(p_fields, 'buyer_name') IS NULL
       OR app._j_text(p_fields, 'object') IS NULL OR app._j_text(p_fields, 'nature') IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    INSERT INTO public.tenders (company_id, reference, buyer_name, object, nature, responsible_user_id, created_by)
    VALUES (c, '-', '-', '-', 'travaux', app.current_user_id(), app.current_user_id())
    RETURNING id INTO v;
    PERFORM app._tender_apply_fields(v, p_fields);
    PERFORM app._tender_sync_provisoire(v);
    PERFORM app._tender_apply_template(v);
    UPDATE public.tenders SET drive_folder_id = app._tender_make_folder(v), bid_rev = 1 WHERE id = v;
    RETURN app._event_end(p_event, 'tender_create', h, v);
  END
  $$;

-- tenders.manage. A key absent = unchanged. After filing only responsible_user_id / project_id.
CREATE FUNCTION app.tender_update(p_tender uuid, p_fields jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    PERFORM app._tender_locked(p_tender);
    IF app._tender_apply_fields(p_tender, p_fields) THEN
      PERFORM app._tender_touch(p_tender);
    END IF;
  END
  $$;

-- tenders.manage. The board's drag between repere, etude and preparation (the other stages have their
-- own functions -> invalid_transition).
CREATE FUNCTION app.tender_set_stage(p_tender uuid, p_stage text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    t public.tenders%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    t := app._tender_locked(p_tender);
    IF p_stage IS NULL OR p_stage NOT IN ('repere', 'etude', 'preparation') OR t.stage NOT IN ('repere', 'etude', 'preparation') THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    UPDATE public.tenders SET stage = p_stage, updated_at = now() WHERE id = t.id AND stage <> p_stage;
  END
  $$;

-- tenders.submit. Go / no-go (the owner's call, who sees the cost and margin). Go on repere / etude
-- moves to preparation; no-go cancels the tender (reason "no-go") and releases its provisoires.
CREATE FUNCTION app.tender_decide_go(p_tender uuid, p_go boolean, p_note text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    t public.tenders%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('tenders.submit');
    t := app._tender_locked(p_tender);
    IF p_go IS NULL OR length(p_note) > 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._tender_require_open(t.stage);
    UPDATE public.tenders
       SET go_decision = CASE WHEN p_go THEN 'go' ELSE 'no_go' END, go_decided_by = app.current_user_id(), go_decided_at = now(),
           go_note = nullif(btrim(p_note), ''),
           stage = CASE WHEN NOT p_go THEN 'annule' WHEN stage IN ('repere', 'etude') THEN 'preparation' ELSE stage END,
           cancel_reason = CASE WHEN NOT p_go THEN coalesce('no_go: ' || nullif(btrim(p_note), ''), 'no_go') END,
           updated_at = now()
     WHERE id = t.id;
    IF NOT p_go THEN
      PERFORM app._tender_release_provisoires(t.id);
    END IF;
  END
  $$;

-- Internal. What the Checker approves (no cost, no margin): header, lots, the papers list, the lines.
CREATE FUNCTION app._tender_snapshot(p_tender uuid) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT jsonb_build_object(
      'reference', t.reference, 'buyer_name', t.buyer_name, 'object', t.object, 'nature', t.nature,
      'submission_deadline', app.casablanca_local(t.submission_deadline), 'estimate_centimes', t.estimate_centimes,
      'caution_centimes', t.caution_centimes, 'prices_include_vat', t.prices_include_vat,
      'lots', coalesce((SELECT jsonb_agg(jsonb_build_object('lot_no', l.lot_no, 'object', l.object, 'estimate_centimes', l.estimate_centimes,
                                                            'caution_centimes', l.caution_centimes, 'we_bid', l.we_bid) ORDER BY l.lot_no)
                          FROM public.tender_lots l WHERE l.tender_id = t.id), '[]'::jsonb),
      'papers', coalesce((SELECT jsonb_agg(jsonb_build_object('envelope', r.envelope, 'label', r.label, 'asked_from', r.asked_from,
                                                              'lot_no', (SELECT l.lot_no FROM public.tender_lots l WHERE l.id = r.lot_id))
                                           ORDER BY r.position, r.id)
                            FROM public.tender_requirements r WHERE r.tender_id = t.id), '[]'::jsonb),
      'lines', coalesce((SELECT jsonb_agg(jsonb_build_object('lot_no', (SELECT l.lot_no FROM public.tender_lots l WHERE l.id = x.lot_id),
                                                             'kind', x.kind, 'price_no', x.price_no, 'designation', x.designation,
                                                             'unit', x.unit, 'quantity', x.quantity, 'unit_price_centimes', x.unit_price_centimes,
                                                             'vat_rate_bp', x.vat_rate_bp, 'ht_centimes', x.ht_centimes)
                                          ORDER BY x.position, x.id)
                           FROM public.tender_price_lines x WHERE x.tender_id = t.id), '[]'::jsonb),
      'amounts', coalesce((SELECT jsonb_agg(jsonb_build_object('lot_no', s.lot_no, 'ht_centimes', s.ht, 'vat_centimes', s.vat,
                                                               'ttc_centimes', s.ht + s.vat) ORDER BY s.lot_no NULLS FIRST)
                             FROM (SELECT (SELECT l.lot_no FROM public.tender_lots l WHERE l.id = a.lot_id) AS lot_no,
                                          sum(a.ht_centimes)::bigint AS ht, sum(a.vat_centimes)::bigint AS vat
                                     FROM app.tender_amounts(t.id) a GROUP BY a.lot_id) s), '[]'::jsonb))
      FROM public.tenders t WHERE t.id = p_tender
  $$;

-- tenders.manage. Asks the Checker to approve the current bid revision (header, papers list, lines).
-- Machine checks first (§6.5): a deadline in the future; at least one price line in the bid lots and
-- every one priced -> else tender_not_ready. Same revision already waiting -> the same check id;
-- approved -> already_decided; rejected -> a new revision is opened.
CREATE FUNCTION app.tender_request_check(p_tender uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    t public.tenders%ROWTYPE;
    v uuid;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    t := app._tender_locked(p_tender);
    PERFORM app._tender_require_open(t.stage);
    IF t.submission_deadline IS NULL THEN
      RAISE EXCEPTION 'tender_not_ready';
    END IF;
    IF t.submission_deadline <= now() THEN
      RAISE EXCEPTION 'deadline_passed';
    END IF;
    IF NOT app._tender_lines_ready(t.id) THEN
      RAISE EXCEPTION 'tender_not_ready';
    END IF;
    v := app._open_check_at('tender_bid', t.id, t.bid_rev, app._tender_snapshot(t.id));
    IF v IS NULL THEN
      PERFORM app._tender_touch(t.id);
      SELECT x.bid_rev INTO t.bid_rev FROM public.tenders x WHERE x.id = t.id;
      v := app._open_text_check('tender_bid', t.id, t.bid_rev, app._tender_snapshot(t.id));
    END IF;
    RETURN v;
  END
  $$;

-- Internal. The lines are ready to file (Verdict MP1 F2). Without lots: at least one price line, all
-- priced. With lots: every bid lot has at least one price line, those are all priced, and no price
-- line is left without a lot.
CREATE FUNCTION app._tender_lines_ready(p_tender uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE
      WHEN NOT EXISTS (SELECT 1 FROM public.tender_lots l WHERE l.tender_id = p_tender) THEN
        (SELECT count(*) > 0 AND bool_and(x.ht_centimes IS NOT NULL)
           FROM public.tender_price_lines x WHERE x.tender_id = p_tender AND x.kind = 'prix')
      ELSE
        EXISTS (SELECT 1 FROM public.tender_lots l WHERE l.tender_id = p_tender AND l.we_bid)
        AND NOT EXISTS (SELECT 1 FROM public.tender_price_lines x WHERE x.tender_id = p_tender AND x.kind = 'prix' AND x.lot_id IS NULL)
        AND NOT EXISTS (SELECT 1 FROM public.tender_lots l
                         WHERE l.tender_id = p_tender AND l.we_bid
                           AND NOT EXISTS (SELECT 1 FROM public.tender_price_lines x WHERE x.lot_id = l.id AND x.kind = 'prix'))
        AND NOT EXISTS (SELECT 1 FROM public.tender_price_lines x JOIN public.tender_lots l ON l.id = x.lot_id
                         WHERE x.tender_id = p_tender AND x.kind = 'prix' AND l.we_bid AND x.ht_centimes IS NULL)
    END
  $$;

-- tenders.view. The current bid revision's check: none | waiting | approved | rejected.
CREATE FUNCTION app.tender_check_state(p_tender uuid) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_rev integer;
  BEGIN
    PERFORM app.require_permission('tenders.view');
    SELECT t.bid_rev INTO v_rev FROM public.tenders t WHERE t.company_id = app.current_company_id() AND t.id = p_tender;
    IF v_rev IS NULL THEN
      RETURN NULL;
    END IF;
    RETURN app._check_state('tender_bid', p_tender, v_rev);
  END
  $$;

-- Internal. The cautions asked (the tender's, and each bid lot's) with the ACTIVE provisoire holding
-- each; guarantee_id NULL = a caution asked with no active provisoire.
CREATE FUNCTION app._tender_required_provisoires(p_tender uuid) RETURNS TABLE (guarantee_id uuid, rev integer)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT g.id, g.rev
      FROM (SELECT NULL::uuid AS lot FROM public.tenders t WHERE t.id = p_tender AND nullif(t.caution_centimes, 0) IS NOT NULL
            UNION ALL
            SELECT l.id FROM public.tender_lots l WHERE l.tender_id = p_tender AND l.we_bid AND nullif(l.caution_centimes, 0) IS NOT NULL) need
      LEFT JOIN public.guarantees g ON g.tender_id = p_tender AND g.lot_id IS NOT DISTINCT FROM need.lot
                                   AND g.kind = 'provisoire' AND g.status = 'active'
  $$;

-- tenders.submit (+ a fresh PIN, API). "Marquer déposé": the bid was filed on the portal. See the
-- header (10). p_submitted_at_local = the filing time as Casablanca wall-clock 'YYYY-MM-DDTHH:MM'
-- (NULL = now), never later than now or the deadline. Before the deadline the receipt (a Drive
-- document the caller can read) and the note are optional; after it (F5) the stated time, a note of
-- 10 to 500 characters and the receipt are all required (else deadline_passed), the filing is flagged
-- submitted_late_entry and a chatter line says so (updated_at and the audit row keep the real time).
CREATE FUNCTION app.tender_mark_submitted(p_tender uuid, p_submitted_at_local text, p_note text, p_receipt uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    t public.tenders%ROWTYPE;
    v_at timestamptz;
    v_day date;
    v_note text := nullif(btrim(p_note), '');
    v_late boolean;
  BEGIN
    PERFORM app.require_permission('tenders.submit');
    c := app.current_company_id();
    t := app._tender_locked(p_tender);
    IF t.stage <> 'preparation' THEN
      RAISE EXCEPTION '%', CASE WHEN t.stage IN ('repere', 'etude') THEN 'tender_not_ready' ELSE 'already_decided' END;
    END IF;
    IF t.submission_deadline IS NULL OR t.go_decision IS DISTINCT FROM 'go' THEN
      RAISE EXCEPTION 'tender_not_ready';
    END IF;
    IF length(v_note) > 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_at := coalesce(app._casablanca_ts(p_submitted_at_local), now());
    IF v_at > now() + interval '1 minute' THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF v_at > t.submission_deadline THEN
      RAISE EXCEPTION 'deadline_passed';
    END IF;
    -- Typed after the deadline (F5): the stated time, a reason and the portal receipt, all three.
    v_late := now() > t.submission_deadline;
    IF v_late AND (p_submitted_at_local IS NULL OR v_note IS NULL OR length(v_note) < 10 OR p_receipt IS NULL) THEN
      RAISE EXCEPTION 'deadline_passed';
    END IF;
    PERFORM app._readable_document(p_receipt);
    v_day := app._tender_paper_day(t.submission_deadline);
    -- Every "tous" paper of the bid lots ready (or not applicable) on the submission day.
    IF EXISTS (SELECT 1 FROM public.tender_requirements r
                LEFT JOIN public.tender_lots l ON l.id = r.lot_id
               WHERE r.company_id = c AND r.tender_id = t.id AND r.asked_from = 'tous' AND coalesce(l.we_bid, true)
                 AND app._requirement_state(r, v_day) NOT IN ('pret', 'sans_objet')) THEN
      RAISE EXCEPTION 'tender_not_ready';
    END IF;
    IF NOT app._tender_lines_ready(t.id) THEN
      RAISE EXCEPTION 'tender_not_ready';
    END IF;
    -- Every caution asked held by an active provisoire.
    IF EXISTS (SELECT 1 FROM app._tender_required_provisoires(t.id) p WHERE p.guarantee_id IS NULL) THEN
      RAISE EXCEPTION 'tender_not_ready';
    END IF;
    IF app._check_state('tender_bid', t.id, t.bid_rev) <> 'approved' THEN
      RAISE EXCEPTION 'check_required';
    END IF;
    -- F4 (Ali): each of those provisoires approved by the Checker at its CURRENT revision.
    IF EXISTS (SELECT 1 FROM app._tender_required_provisoires(t.id) p
                WHERE app._check_state('guarantee', p.guarantee_id, p.rev) <> 'approved') THEN
      RAISE EXCEPTION 'check_required';
    END IF;
    UPDATE public.tenders
       SET stage = 'depose', submitted_at = v_at, submitted_by = app.current_user_id(), submitted_rev = t.bid_rev,
           portal_receipt_document_id = p_receipt, submitted_late_entry = v_late, submitted_note = v_note, updated_at = now()
     WHERE id = t.id;
    IF v_late THEN
      INSERT INTO public.record_notes (company_id, record_type, record_id, kind, author_user_id, body)
      VALUES (c, 'tender', t.id, 'note', app.current_user_id(), 'Dépôt saisi après la date limite — ' || v_note);
    END IF;
  END
  $$;

-- tenders.manage. Filed -> won. p_lots NULL = every bid lot (each must be a bid lot of the tender);
-- the other bid lots are lost. Winning amount NULL = our TTC on the won lots from app.tender_amounts
-- (the lines without a lot when the tender has no lot). Our rank = 1.
CREATE FUNCTION app.tender_mark_won(p_tender uuid, p_lots uuid[], p_amount bigint) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    t public.tenders%ROWTYPE;
    v_lots uuid[];
    v_amount bigint;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    t := app._tender_locked(p_tender);
    IF t.stage <> 'depose' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF p_amount IS NOT NULL AND (p_amount < 0 OR p_amount > 100000000000000) THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_lots IS NULL THEN
      v_lots := ARRAY(SELECT l.id FROM public.tender_lots l WHERE l.tender_id = t.id AND l.we_bid);
    ELSE
      v_lots := ARRAY(SELECT DISTINCT x FROM unnest(p_lots) x);
      IF cardinality(v_lots) = 0 OR EXISTS (SELECT 1 FROM unnest(v_lots) x(id)
                    WHERE NOT EXISTS (SELECT 1 FROM public.tender_lots l WHERE l.tender_id = t.id AND l.id = x.id AND l.we_bid)) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    UPDATE public.tender_lots l SET result = CASE WHEN l.id = ANY (v_lots) THEN 'gagne' ELSE 'perdu' END
     WHERE l.tender_id = t.id AND l.we_bid;
    v_amount := coalesce(p_amount, (SELECT coalesce(sum(a.ht_centimes + a.vat_centimes), 0)::bigint FROM app.tender_amounts(t.id) a
                                     WHERE a.lot_id = ANY (v_lots) OR (a.lot_id IS NULL AND cardinality(v_lots) = 0)));
    UPDATE public.tenders
       SET stage = 'gagne', result_at = now(), our_rank = 1, winning_amount_centimes = v_amount, winner_name = NULL, updated_at = now()
     WHERE id = t.id;
  END
  $$;

-- tenders.manage. Filed -> lost (winner, winning price, our rank, reason: the Lost dialog M-MP-11);
-- the provisoires go to release (header 7).
CREATE FUNCTION app.tender_mark_lost(p_tender uuid, p_winner text, p_amount bigint, p_rank integer, p_reason text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    t public.tenders%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    t := app._tender_locked(p_tender);
    IF t.stage <> 'depose' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF length(btrim(p_winner)) > 200 OR length(p_reason) > 500 OR (p_rank IS NOT NULL AND p_rank NOT BETWEEN 1 AND 1000) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_amount IS NOT NULL AND (p_amount < 0 OR p_amount > 100000000000000) THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    UPDATE public.tender_lots l SET result = 'perdu' WHERE l.tender_id = t.id AND l.we_bid;
    UPDATE public.tenders
       SET stage = 'perdu', result_at = now(), winner_name = nullif(btrim(p_winner), ''), winning_amount_centimes = p_amount,
           our_rank = p_rank, lost_reason = nullif(btrim(p_reason), ''), updated_at = now()
     WHERE id = t.id;
    PERFORM app._tender_release_provisoires(t.id);
  END
  $$;

-- tenders.manage. Any open or filed tender -> annule (reason required); provisoires released.
CREATE FUNCTION app.tender_cancel(p_tender uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    t public.tenders%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    t := app._tender_locked(p_tender);
    IF p_reason IS NULL OR btrim(p_reason) = '' OR length(p_reason) > 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF t.stage NOT IN ('repere', 'etude', 'preparation', 'depose') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    UPDATE public.tenders SET stage = 'annule', cancel_reason = btrim(p_reason), updated_at = now() WHERE id = t.id;
    PERFORM app._tender_release_provisoires(t.id);
  END
  $$;

-- partners.edit. Marks a customer as a public buyer (type) or not (type NULL).
CREATE FUNCTION app.customer_set_public_buyer(p_customer uuid, p_is_public boolean, p_type text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('partners.edit');
    IF p_is_public IS NULL OR (p_type IS NOT NULL AND (NOT p_is_public OR p_type NOT IN ('etat', 'collectivite', 'etablissement_public', 'autre'))) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.customers SET is_public_buyer = p_is_public, buyer_type = p_type
     WHERE company_id = app.current_company_id() AND id = p_customer
       AND (is_public_buyer, buyer_type) IS DISTINCT FROM (p_is_public, p_type);
    IF NOT FOUND AND NOT EXISTS (SELECT 1 FROM public.customers x WHERE x.company_id = app.current_company_id() AND x.id = p_customer) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 11. Lots
-- ---------------------------------------------------------------------------------------------

-- tenders.manage. New lot (p_id NULL) or change. Keys: lot_no, object, estimate_centimes,
-- caution_centimes, we_bid. Open tender only. Same lot no. -> code_taken.
CREATE FUNCTION app.tender_lot_save(p_tender uuid, p_id uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    t public.tenders%ROWTYPE;
    l public.tender_lots%ROWTYPE;
    o public.tender_lots%ROWTYPE;
    v_n numeric;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    c := app.current_company_id();
    t := app._tender_locked(p_tender);
    PERFORM app._tender_require_open(t.stage);
    PERFORM app._json_keys(p_fields, ARRAY['lot_no', 'object', 'estimate_centimes', 'caution_centimes', 'we_bid']);
    IF p_id IS NULL THEN
      l.id := gen_random_uuid();
      l.we_bid := true;
    ELSE
      SELECT * INTO l FROM public.tender_lots x WHERE x.company_id = c AND x.tender_id = t.id AND x.id = p_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    o := l;
    IF p_fields ? 'lot_no' THEN
      v_n := app._j_int(p_fields, 'lot_no');
      IF v_n IS NULL OR v_n NOT BETWEEN 1 AND 999 THEN RAISE EXCEPTION 'invalid_event'; END IF;
      l.lot_no := v_n::integer;
    END IF;
    IF p_fields ? 'object' THEN
      l.object := app._j_text(p_fields, 'object');
      IF l.object IS NULL OR length(l.object) > 1000 THEN RAISE EXCEPTION 'invalid_event'; END IF;
    END IF;
    IF p_fields ? 'estimate_centimes' THEN
      l.estimate_centimes := app._j_bigint(p_fields, 'estimate_centimes');
      IF l.estimate_centimes NOT BETWEEN 0 AND 100000000000000 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
    END IF;
    IF p_fields ? 'caution_centimes' THEN
      l.caution_centimes := app._j_bigint(p_fields, 'caution_centimes');
      IF l.caution_centimes NOT BETWEEN 0 AND 100000000000000 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
    END IF;
    IF p_fields ? 'we_bid' THEN
      l.we_bid := app._j_bool(p_fields, 'we_bid');
      IF l.we_bid IS NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
    END IF;
    IF l.lot_no IS NULL OR l.object IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    BEGIN
      IF p_id IS NULL THEN
        INSERT INTO public.tender_lots (id, company_id, tender_id, lot_no, object, estimate_centimes, caution_centimes, we_bid)
        VALUES (l.id, c, t.id, l.lot_no, l.object, l.estimate_centimes, l.caution_centimes, l.we_bid);
      ELSE
        UPDATE public.tender_lots
           SET lot_no = l.lot_no, object = l.object, estimate_centimes = l.estimate_centimes, caution_centimes = l.caution_centimes, we_bid = l.we_bid
         WHERE id = l.id
           AND (lot_no, object, estimate_centimes, caution_centimes, we_bid)
               IS DISTINCT FROM (l.lot_no, l.object, l.estimate_centimes, l.caution_centimes, l.we_bid);
      END IF;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'code_taken';
    END;
    IF p_id IS NULL OR (l.lot_no, l.object, l.estimate_centimes, l.caution_centimes, l.we_bid)
                       IS DISTINCT FROM (o.lot_no, o.object, o.estimate_centimes, o.caution_centimes, o.we_bid) THEN
      PERFORM app._tender_sync_provisoire(t.id);
      PERFORM app._tender_touch(t.id);
    END IF;
    RETURN l.id;
  END
  $$;

-- tenders.manage. A lot used by a line, a paper or a guarantee that is not a_constituer -> document_linked.
CREATE FUNCTION app.tender_lot_delete(p_lot uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v_tender uuid;
    t public.tenders%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    c := app.current_company_id();
    SELECT l.tender_id INTO v_tender FROM public.tender_lots l WHERE l.company_id = c AND l.id = p_lot;
    IF v_tender IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    t := app._tender_locked(v_tender);
    PERFORM app._tender_require_open(t.stage);
    IF EXISTS (SELECT 1 FROM public.tender_price_lines x WHERE x.lot_id = p_lot)
       OR EXISTS (SELECT 1 FROM public.tender_requirements x WHERE x.lot_id = p_lot)
       OR EXISTS (SELECT 1 FROM public.guarantees x WHERE x.lot_id = p_lot AND x.status <> 'a_constituer') THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    DELETE FROM public.guarantees x WHERE x.lot_id = p_lot;
    DELETE FROM public.tender_lots x WHERE x.id = p_lot;
    PERFORM app._tender_touch(t.id);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 12. Papers
-- ---------------------------------------------------------------------------------------------

-- tenders.manage. New paper (p_id NULL) or change. Keys: lot_id, envelope, label, asked_from,
-- doc_type, marked_ready (papers without doc_type only), not_applicable. Changing the LIST (lot,
-- envelope, label, asked from, doc type) is a new bid revision; ticking ready / not applicable is not.
CREATE FUNCTION app.tender_requirement_save(p_tender uuid, p_id uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    t public.tenders%ROWTYPE;
    r public.tender_requirements%ROWTYPE;
    o public.tender_requirements%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    c := app.current_company_id();
    t := app._tender_locked(p_tender);
    PERFORM app._tender_require_open(t.stage);
    PERFORM app._json_keys(p_fields, ARRAY['lot_id', 'envelope', 'label', 'asked_from', 'doc_type', 'marked_ready', 'not_applicable']);
    IF p_id IS NULL THEN
      r.id := gen_random_uuid();
      r.asked_from := 'tous';
      r.marked_ready := false;
      r.not_applicable := false;
    ELSE
      SELECT * INTO r FROM public.tender_requirements x WHERE x.company_id = c AND x.tender_id = t.id AND x.id = p_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    o := r;
    IF p_fields ? 'lot_id' THEN
      r.lot_id := app._j_uuid(p_fields, 'lot_id');
      IF r.lot_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.tender_lots l WHERE l.tender_id = t.id AND l.id = r.lot_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    IF p_fields ? 'envelope' THEN r.envelope := app._j_text(p_fields, 'envelope'); END IF;
    IF p_fields ? 'label' THEN r.label := app._j_text(p_fields, 'label'); END IF;
    IF p_fields ? 'asked_from' THEN r.asked_from := app._j_text(p_fields, 'asked_from'); END IF;
    IF p_fields ? 'doc_type' THEN r.doc_type := app._j_text(p_fields, 'doc_type'); END IF;
    IF p_fields ? 'marked_ready' THEN r.marked_ready := app._j_bool(p_fields, 'marked_ready'); END IF;
    IF p_fields ? 'not_applicable' THEN r.not_applicable := app._j_bool(p_fields, 'not_applicable'); END IF;
    IF r.envelope IS NULL OR r.envelope NOT IN ('administratif', 'technique', 'additif', 'offre_technique', 'offre_financiere')
       OR r.label IS NULL OR length(r.label) > 300 OR r.asked_from IS NULL OR r.asked_from NOT IN ('tous', 'attributaire')
       OR (r.doc_type IS NOT NULL AND r.doc_type !~ '^[a-z][a-z0-9_]{0,39}$')
       OR r.marked_ready IS NULL OR r.not_applicable IS NULL OR (r.marked_ready AND r.doc_type IS NOT NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_id IS NULL THEN
      INSERT INTO public.tender_requirements (id, company_id, tender_id, lot_id, envelope, label, asked_from, doc_type, marked_ready,
                                              not_applicable, position)
      VALUES (r.id, c, t.id, r.lot_id, r.envelope, r.label, r.asked_from, r.doc_type, r.marked_ready, r.not_applicable,
              coalesce((SELECT max(x.position) FROM public.tender_requirements x WHERE x.tender_id = t.id), 0) + 1);
    ELSE
      UPDATE public.tender_requirements
         SET lot_id = r.lot_id, envelope = r.envelope, label = r.label, asked_from = r.asked_from, doc_type = r.doc_type,
             marked_ready = r.marked_ready, not_applicable = r.not_applicable
       WHERE id = r.id
         AND (lot_id, envelope, label, asked_from, doc_type, marked_ready, not_applicable)
             IS DISTINCT FROM (r.lot_id, r.envelope, r.label, r.asked_from, r.doc_type, r.marked_ready, r.not_applicable);
    END IF;
    IF p_id IS NULL OR (r.lot_id, r.envelope, r.label, r.asked_from, r.doc_type) IS DISTINCT FROM (o.lot_id, o.envelope, o.label, o.asked_from, o.doc_type) THEN
      PERFORM app._tender_touch(t.id);
    END IF;
    RETURN r.id;
  END
  $$;

-- tenders.manage. Removes a paper from the list (new bid revision). Open tender only.
CREATE FUNCTION app.tender_requirement_delete(p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_tender uuid;
    t public.tenders%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    SELECT r.tender_id INTO v_tender FROM public.tender_requirements r WHERE r.company_id = app.current_company_id() AND r.id = p_id;
    IF v_tender IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    t := app._tender_locked(v_tender);
    PERFORM app._tender_require_open(t.stage);
    DELETE FROM public.tender_requirements WHERE id = p_id;
    PERFORM app._tender_touch(t.id);
  END
  $$;

-- tenders.manage. Attaches a Drive document the caller can read (else not_found), or detaches (NULL).
-- Allowed until the result (papers asked from the winner come after the filing).
CREATE FUNCTION app.tender_requirement_attach(p_id uuid, p_document uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_tender uuid;
    t public.tenders%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    SELECT r.tender_id INTO v_tender FROM public.tender_requirements r WHERE r.company_id = app.current_company_id() AND r.id = p_id;
    IF v_tender IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    t := app._tender_locked(v_tender);
    IF t.stage IN ('perdu', 'annule') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    PERFORM app._readable_document(p_document);
    UPDATE public.tender_requirements SET drive_document_id = p_document WHERE id = p_id AND drive_document_id IS DISTINCT FROM p_document;
  END
  $$;

-- tenders.manage. The nature's template again (only the papers not on the list yet). Returns how many.
CREATE FUNCTION app.tender_apply_template(p_tender uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    t public.tenders%ROWTYPE;
    v_n integer;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    t := app._tender_locked(p_tender);
    PERFORM app._tender_require_open(t.stage);
    v_n := app._tender_apply_template(t.id);
    IF v_n > 0 THEN
      PERFORM app._tender_touch(t.id);
    END IF;
    RETURN v_n;
  END
  $$;

-- tenders.manage. A template paper (p_id NULL = new). Keys: nature, envelope, label, asked_from,
-- doc_type, position, active. A company's own edit clears to_check (it is now its own list).
CREATE FUNCTION app.tender_template_save(p_id uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    m public.tender_requirement_templates%ROWTYPE;
    v_n numeric;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    c := app.current_company_id();
    PERFORM app._json_keys(p_fields, ARRAY['nature', 'envelope', 'label', 'asked_from', 'doc_type', 'position', 'active']);
    IF p_id IS NULL THEN
      m.id := gen_random_uuid();
      m.asked_from := 'tous';
      m.active := true;
      m.position := 1000;
    ELSE
      SELECT * INTO m FROM public.tender_requirement_templates x WHERE x.company_id = c AND x.id = p_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    IF p_fields ? 'nature' THEN m.nature := app._j_text(p_fields, 'nature'); END IF;
    IF p_fields ? 'envelope' THEN m.envelope := app._j_text(p_fields, 'envelope'); END IF;
    IF p_fields ? 'label' THEN m.label := app._j_text(p_fields, 'label'); END IF;
    IF p_fields ? 'asked_from' THEN m.asked_from := app._j_text(p_fields, 'asked_from'); END IF;
    IF p_fields ? 'doc_type' THEN m.doc_type := app._j_text(p_fields, 'doc_type'); END IF;
    IF p_fields ? 'position' THEN
      v_n := app._j_int(p_fields, 'position');
      IF v_n IS NULL OR v_n NOT BETWEEN 0 AND 100000 THEN RAISE EXCEPTION 'invalid_event'; END IF;
      m.position := v_n::integer;
    END IF;
    IF p_fields ? 'active' THEN m.active := app._j_bool(p_fields, 'active'); END IF;
    IF m.nature IS NULL OR m.nature NOT IN ('travaux', 'fournitures', 'services')
       OR m.envelope IS NULL OR m.envelope NOT IN ('administratif', 'technique', 'additif', 'offre_technique', 'offre_financiere')
       OR m.label IS NULL OR length(m.label) > 300 OR m.asked_from IS NULL OR m.asked_from NOT IN ('tous', 'attributaire')
       OR (m.doc_type IS NOT NULL AND m.doc_type !~ '^[a-z][a-z0-9_]{0,39}$') OR m.active IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    BEGIN
      INSERT INTO public.tender_requirement_templates (id, company_id, nature, envelope, label, asked_from, doc_type, position, to_check, active)
      VALUES (m.id, c, m.nature, m.envelope, m.label, m.asked_from, m.doc_type, m.position, false, m.active)
      ON CONFLICT (id) DO UPDATE
        SET nature = EXCLUDED.nature, envelope = EXCLUDED.envelope, label = EXCLUDED.label, asked_from = EXCLUDED.asked_from,
            doc_type = EXCLUDED.doc_type, position = EXCLUDED.position, to_check = false, active = EXCLUDED.active;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'code_taken';
    END;
    RETURN m.id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 13. Price lines (the quote engine's maths)
-- ---------------------------------------------------------------------------------------------

-- Internal. Applies the keys of one line to r (absent = unchanged) and recomputes its amounts with
-- app._line_amounts. Keys: lot_id, kind, price_no, designation, unit, quantity, unit_price_centimes,
-- vat_rate_bp, item_id, product_id, estimated_cost_centimes (costs.view, checked by the caller).
CREATE FUNCTION app._tender_line_apply(r public.tender_price_lines, p_fields jsonb, p_include_vat boolean) RETURNS public.tender_price_lines
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_qty numeric;
    a record;
  BEGIN
    PERFORM app._json_keys(p_fields, ARRAY['lot_id', 'kind', 'price_no', 'designation', 'unit', 'quantity', 'unit_price_centimes',
                                           'vat_rate_bp', 'item_id', 'product_id', 'estimated_cost_centimes']);
    IF p_fields ? 'lot_id' THEN
      r.lot_id := app._j_uuid(p_fields, 'lot_id');
      IF r.lot_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.tender_lots l WHERE l.company_id = c AND l.tender_id = r.tender_id AND l.id = r.lot_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    IF p_fields ? 'kind' THEN r.kind := app._j_text(p_fields, 'kind'); END IF;
    IF p_fields ? 'price_no' THEN r.price_no := app._j_text(p_fields, 'price_no'); END IF;
    IF p_fields ? 'designation' THEN r.designation := app._j_text(p_fields, 'designation'); END IF;
    IF p_fields ? 'unit' THEN r.unit := app._j_text(p_fields, 'unit'); END IF;
    IF p_fields ? 'quantity' THEN
      v_qty := app._j_num(p_fields, 'quantity');
      IF v_qty IS NOT NULL AND (v_qty <= 0 OR v_qty >= 100000000000 OR v_qty::numeric(14,3) <= 0) THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      r.quantity := v_qty::numeric(14,3);
    END IF;
    IF p_fields ? 'unit_price_centimes' THEN
      r.unit_price_centimes := app._j_bigint(p_fields, 'unit_price_centimes');
      IF r.unit_price_centimes NOT BETWEEN 0 AND 100000000000000 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
    END IF;
    IF p_fields ? 'vat_rate_bp' THEN
      r.vat_rate_bp := app._j_int(p_fields, 'vat_rate_bp');
      IF r.vat_rate_bp IS NOT NULL AND NOT app._rate_active(r.vat_rate_bp) THEN
        RAISE EXCEPTION 'invalid_rate';
      END IF;
    END IF;
    IF p_fields ? 'item_id' THEN
      r.item_id := app._j_uuid(p_fields, 'item_id');
      IF r.item_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.items x WHERE x.company_id = c AND x.id = r.item_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    IF p_fields ? 'product_id' THEN
      r.product_id := app._j_uuid(p_fields, 'product_id');
      IF r.product_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.products x WHERE x.company_id = c AND x.id = r.product_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    IF p_fields ? 'estimated_cost_centimes' THEN
      r.estimated_cost_centimes := app._j_bigint(p_fields, 'estimated_cost_centimes');
      IF r.estimated_cost_centimes NOT BETWEEN 0 AND 100000000000000 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
    END IF;
    IF r.kind IS NULL OR r.kind NOT IN ('section', 'prix') OR r.designation IS NULL OR length(r.designation) > 2000
       OR length(r.price_no) > 30 OR length(r.unit) > 30 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF r.kind = 'section' THEN
      IF r.quantity IS NOT NULL OR r.unit_price_centimes IS NOT NULL OR r.vat_rate_bp IS NOT NULL OR r.item_id IS NOT NULL
         OR r.product_id IS NOT NULL OR r.estimated_cost_centimes IS NOT NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    END IF;
    IF r.quantity IS NOT NULL AND r.unit_price_centimes IS NOT NULL AND r.vat_rate_bp IS NOT NULL THEN
      SELECT * INTO a FROM app._line_amounts(r.quantity, r.unit_price_centimes, r.vat_rate_bp, p_include_vat);
      r.ht_centimes := a.ht;
      r.vat_centimes := a.vat;
      r.ttc_centimes := a.ttc;
    ELSE
      r.ht_centimes := NULL;
      r.vat_centimes := NULL;
      r.ttc_centimes := NULL;
    END IF;
    RETURN r;
  END
  $$;

-- Internal: writes r (insert at the end when new). The bid content changed -> new revision unless only
-- the cost moved.
CREATE FUNCTION app._tender_line_write(r public.tender_price_lines, p_new boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    o public.tender_price_lines%ROWTYPE;
  BEGIN
    IF p_new THEN
      INSERT INTO public.tender_price_lines (id, company_id, tender_id, lot_id, position, kind, price_no, designation, unit, quantity,
                                             unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes, item_id, product_id,
                                             estimated_cost_centimes)
      VALUES (r.id, r.company_id, r.tender_id, r.lot_id,
              coalesce((SELECT max(x.position) FROM public.tender_price_lines x WHERE x.tender_id = r.tender_id), 0) + 1,
              r.kind, r.price_no, r.designation, r.unit, r.quantity, r.unit_price_centimes, r.vat_rate_bp, r.ht_centimes, r.vat_centimes,
              r.ttc_centimes, r.item_id, r.product_id, r.estimated_cost_centimes);
      PERFORM app._tender_touch(r.tender_id);
      RETURN;
    END IF;
    SELECT * INTO o FROM public.tender_price_lines x WHERE x.id = r.id;
    UPDATE public.tender_price_lines
       SET lot_id = r.lot_id, kind = r.kind, price_no = r.price_no, designation = r.designation, unit = r.unit, quantity = r.quantity,
           unit_price_centimes = r.unit_price_centimes, vat_rate_bp = r.vat_rate_bp, ht_centimes = r.ht_centimes,
           vat_centimes = r.vat_centimes, ttc_centimes = r.ttc_centimes, item_id = r.item_id, product_id = r.product_id,
           estimated_cost_centimes = r.estimated_cost_centimes
     WHERE id = r.id
       AND (r.lot_id, r.kind, r.price_no, r.designation, r.unit, r.quantity, r.unit_price_centimes, r.vat_rate_bp, r.item_id, r.product_id,
            r.estimated_cost_centimes)
           IS DISTINCT FROM
           (o.lot_id, o.kind, o.price_no, o.designation, o.unit, o.quantity, o.unit_price_centimes, o.vat_rate_bp, o.item_id, o.product_id,
            o.estimated_cost_centimes);
    IF (r.lot_id, r.kind, r.price_no, r.designation, r.unit, r.quantity, r.unit_price_centimes, r.vat_rate_bp)
       IS DISTINCT FROM (o.lot_id, o.kind, o.price_no, o.designation, o.unit, o.quantity, o.unit_price_centimes, o.vat_rate_bp) THEN
      PERFORM app._tender_touch(r.tender_id);
    END IF;
  END
  $$;

-- tenders.manage. One line: new (p_id NULL, at the end) or change. Sending estimated_cost_centimes
-- needs costs.view (else forbidden_role, nothing written). Open tender only.
CREATE FUNCTION app.tender_line_save(p_tender uuid, p_id uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    t public.tenders%ROWTYPE;
    r public.tender_price_lines%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    IF p_fields ? 'estimated_cost_centimes' THEN
      PERFORM app.require_permission('costs.view');
    END IF;
    c := app.current_company_id();
    t := app._tender_locked(p_tender);
    PERFORM app._tender_require_open(t.stage);
    IF p_id IS NULL THEN
      r.id := gen_random_uuid();
      r.company_id := c;
      r.tender_id := t.id;
      r.kind := 'prix';
    ELSE
      SELECT * INTO r FROM public.tender_price_lines x WHERE x.company_id = c AND x.tender_id = t.id AND x.id = p_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    r := app._tender_line_apply(r, p_fields, t.prices_include_vat);
    PERFORM app._tender_line_write(r, p_id IS NULL);
    RETURN r.id;
  END
  $$;

-- tenders.manage. Removes one line (new bid revision). Open tender only.
CREATE FUNCTION app.tender_line_delete(p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_tender uuid;
    t public.tenders%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    SELECT x.tender_id INTO v_tender FROM public.tender_price_lines x WHERE x.company_id = app.current_company_id() AND x.id = p_id;
    IF v_tender IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    t := app._tender_locked(v_tender);
    PERFORM app._tender_require_open(t.stage);
    DELETE FROM public.tender_price_lines WHERE id = p_id;
    PERFORM app._tender_touch(t.id);
  END
  $$;

-- tenders.manage. Appends up to 500 lines (pasted / CSV read by the web), all or nothing; each line
-- takes p_lot when it names none. A cost in any line needs costs.view. Returns how many.
CREATE FUNCTION app.tender_lines_import(p_tender uuid, p_lot uuid, p_lines jsonb) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    t public.tenders%ROWTYPE;
    r public.tender_price_lines%ROWTYPE;
    empty public.tender_price_lines%ROWTYPE;
    l jsonb;
    n integer := 0;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    c := app.current_company_id();
    PERFORM app._json_array(p_lines);
    IF jsonb_array_length(p_lines) NOT BETWEEN 1 AND 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) e WHERE jsonb_typeof(e) = 'object' AND e ? 'estimated_cost_centimes') THEN
      PERFORM app.require_permission('costs.view');
    END IF;
    t := app._tender_locked(p_tender);
    PERFORM app._tender_require_open(t.stage);
    IF p_lot IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.tender_lots x WHERE x.company_id = c AND x.tender_id = t.id AND x.id = p_lot) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    FOR l IN SELECT e FROM jsonb_array_elements(p_lines) e LOOP
      r := empty;
      r.id := gen_random_uuid();
      r.company_id := c;
      r.tender_id := t.id;
      r.lot_id := p_lot;
      r.kind := 'prix';
      r := app._tender_line_apply(r, l, t.prices_include_vat);
      PERFORM app._tender_line_write(r, true);
      n := n + 1;
    END LOOP;
    RETURN n;
  END
  $$;

-- Owner only (tenders.manage + costs.view checked, then is_owner). Prices one line of a product from
-- the company's cost history and a margin (0..9999 bp), with the formula of
-- app.create_quote_from_estimate; the line keeps the estimate as its cost. Needs product, quantity and
-- an active rate on the line (invalid_event), an estimate (no_estimate). Returns the unit price.
CREATE FUNCTION app.tender_line_price_from_estimate(p_id uuid, p_margin_bp integer) RETURNS bigint
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v_tender uuid;
    t public.tenders%ROWTYPE;
    r public.tender_price_lines%ROWTYPE;
    est app.cost_estimate;
    v_ht numeric;
    v_price bigint;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    PERFORM app.require_permission('costs.view');
    -- Owner only (Verdict MP1 ruling 2), whatever codes a custom role holds.
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    c := app.current_company_id();
    SELECT x.tender_id INTO v_tender FROM public.tender_price_lines x WHERE x.company_id = c AND x.id = p_id;
    IF v_tender IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    t := app._tender_locked(v_tender);
    PERFORM app._tender_require_open(t.stage);
    SELECT * INTO r FROM public.tender_price_lines x WHERE x.id = p_id FOR UPDATE;
    IF p_margin_bp IS NULL OR p_margin_bp < 0 OR p_margin_bp > 9999 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF r.kind <> 'prix' OR r.product_id IS NULL OR r.quantity IS NULL OR r.vat_rate_bp IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    est := app.estimate_product_cost(r.product_id, r.quantity);
    IF coalesce(est.n_runs, 0) = 0 OR est.total_centimes IS NULL THEN
      RAISE EXCEPTION 'no_estimate';
    END IF;
    v_ht := round(est.total_centimes::numeric * 10000 / (10000 - p_margin_bp));
    -- Bids are HT only (F1): the unit price is HT.
    v_price := round(v_ht / r.quantity)::bigint;
    r := app._tender_line_apply(r, jsonb_build_object('unit_price_centimes', v_price, 'estimated_cost_centimes', est.total_centimes),
                                t.prices_include_vat);
    PERFORM app._tender_line_write(r, false);
    RETURN v_price;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 14. Guarantees (MP1: provisoire)
-- ---------------------------------------------------------------------------------------------

-- tenders.manage. New provisoire (p_id NULL; keys tender_id required, lot_id) or change while
-- a_constituer / active. Keys: form, bank, reference, amount_centimes, amount_reason, issued_on,
-- expected_release_on, document_id, status ('a_constituer' | 'active'). Machine check: the amount
-- equals the rule (the lot's caution, else the tender's) or carries a typed reason (invalid_amount).
-- Active needs issued_on, and bank + reference for a bank guarantee (invalid_event). A change of
-- form / bank / reference / amount / issue date is a new revision for the Checker.
CREATE FUNCTION app.guarantee_save(p_id uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    g public.guarantees%ROWTYPE;
    o public.guarantees%ROWTYPE;
    t public.tenders%ROWTYPE;
    v_rule bigint;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    c := app.current_company_id();
    PERFORM app._json_keys(p_fields, ARRAY['tender_id', 'lot_id', 'form', 'bank', 'reference', 'amount_centimes', 'amount_reason',
                                           'issued_on', 'expected_release_on', 'document_id', 'status']);
    IF p_id IS NULL THEN
      g.tender_id := app._j_uuid(p_fields, 'tender_id');
      IF g.tender_id IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      t := app._tender_locked(g.tender_id);
      g.id := gen_random_uuid();
      g.company_id := c;
      g.kind := 'provisoire';
      g.form := 'caution_bancaire';
      g.status := 'a_constituer';
      g.lot_id := app._j_uuid(p_fields, 'lot_id');
      IF g.lot_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.tender_lots l WHERE l.tender_id = t.id AND l.id = g.lot_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    ELSE
      IF p_fields ? 'tender_id' OR p_fields ? 'lot_id' THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      SELECT x.tender_id INTO g.tender_id FROM public.guarantees x WHERE x.company_id = c AND x.id = p_id;
      IF g.tender_id IS NULL THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      t := app._tender_locked(g.tender_id);
      SELECT * INTO g FROM public.guarantees x WHERE x.id = p_id FOR UPDATE;
      IF g.status NOT IN ('a_constituer', 'active') THEN
        RAISE EXCEPTION 'already_decided';
      END IF;
    END IF;
    IF t.stage IN ('perdu', 'annule') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    o := g;
    IF p_fields ? 'form' THEN g.form := app._j_text(p_fields, 'form'); END IF;
    IF p_fields ? 'bank' THEN g.bank := app._j_text(p_fields, 'bank'); END IF;
    IF p_fields ? 'reference' THEN g.reference := app._j_text(p_fields, 'reference'); END IF;
    IF p_fields ? 'amount_centimes' THEN g.amount_centimes := app._j_bigint(p_fields, 'amount_centimes'); END IF;
    IF p_fields ? 'amount_reason' THEN g.amount_reason := app._j_text(p_fields, 'amount_reason'); END IF;
    IF p_fields ? 'issued_on' THEN g.issued_on := app._j_date(p_fields, 'issued_on'); END IF;
    IF p_fields ? 'expected_release_on' THEN g.expected_release_on := app._j_date(p_fields, 'expected_release_on'); END IF;
    IF p_fields ? 'document_id' THEN
      g.document_id := app._j_uuid(p_fields, 'document_id');
      PERFORM app._readable_document(g.document_id);
    END IF;
    IF p_fields ? 'status' THEN
      g.status := app._j_text(p_fields, 'status');
      IF g.status IS NULL OR g.status NOT IN ('a_constituer', 'active') THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
    END IF;
    IF g.form IS NULL OR g.form NOT IN ('caution_bancaire', 'depot', 'retenue_sur_acomptes')
       OR length(g.bank) > 120 OR length(g.reference) > 120 OR length(g.amount_reason) > 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF g.amount_centimes IS NULL OR g.amount_centimes NOT BETWEEN 1 AND 100000000000000 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    v_rule := app._provisoire_rule(g.tender_id, g.lot_id);
    IF (v_rule IS NULL OR g.amount_centimes <> v_rule) AND g.amount_reason IS NULL THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF g.status = 'active' AND (g.issued_on IS NULL OR (g.form = 'caution_bancaire' AND (g.bank IS NULL OR g.reference IS NULL))) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF g.issued_on > app._casablanca_day(now()) THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    BEGIN
      IF p_id IS NULL THEN
        INSERT INTO public.guarantees (id, company_id, tender_id, lot_id, kind, form, bank, reference, amount_centimes, amount_reason,
                                       issued_on, expected_release_on, status, document_id, created_by)
        VALUES (g.id, c, g.tender_id, g.lot_id, 'provisoire', g.form, g.bank, g.reference, g.amount_centimes, g.amount_reason,
                g.issued_on, g.expected_release_on, g.status, g.document_id, app.current_user_id());
      ELSE
        UPDATE public.guarantees
           SET form = g.form, bank = g.bank, reference = g.reference, amount_centimes = g.amount_centimes, amount_reason = g.amount_reason,
               issued_on = g.issued_on, expected_release_on = g.expected_release_on, status = g.status, document_id = g.document_id
         WHERE id = g.id
           AND (form, bank, reference, amount_centimes, amount_reason, issued_on, expected_release_on, status, document_id)
               IS DISTINCT FROM (g.form, g.bank, g.reference, g.amount_centimes, g.amount_reason, g.issued_on, g.expected_release_on,
                                 g.status, g.document_id);
        IF (g.form, g.bank, g.reference, g.amount_centimes, g.issued_on) IS DISTINCT FROM (o.form, o.bank, o.reference, o.amount_centimes, o.issued_on) THEN
          PERFORM app._check_touch('guarantee', g.id);
        END IF;
      END IF;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'duplicate_document';
    END;
    RETURN g.id;
  END
  $$;

-- Internal: the guarantee, its tender locked first.
CREATE FUNCTION app._guarantee_locked(p_id uuid) RETURNS public.guarantees
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_tender uuid;
    g public.guarantees%ROWTYPE;
  BEGIN
    SELECT x.tender_id INTO v_tender FROM public.guarantees x WHERE x.company_id = app.current_company_id() AND x.id = p_id;
    IF v_tender IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._tender_locked(v_tender);
    SELECT * INTO g FROM public.guarantees x WHERE x.id = p_id FOR UPDATE;
    RETURN g;
  END
  $$;

-- tenders.manage. The release asked from the buyer (mainlevée): active / a_liberer -> mainlevee_demandee.
-- p_on NULL = today; never in the future.
CREATE FUNCTION app.guarantee_request_release(p_id uuid, p_on date) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    g public.guarantees%ROWTYPE;
    v_on date := coalesce(p_on, app._casablanca_day(now()));
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    g := app._guarantee_locked(p_id);
    IF g.status NOT IN ('active', 'a_liberer') THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF v_on > app._casablanca_day(now()) OR v_on < g.issued_on THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    UPDATE public.guarantees SET status = 'mainlevee_demandee', release_asked_on = v_on WHERE id = g.id;
  END
  $$;

-- tenders.manage. Given back by the bank: active / a_liberer / mainlevee_demandee -> liberee.
CREATE FUNCTION app.guarantee_mark_released(p_id uuid, p_on date) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    g public.guarantees%ROWTYPE;
    v_on date := coalesce(p_on, app._casablanca_day(now()));
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    g := app._guarantee_locked(p_id);
    IF g.status NOT IN ('active', 'a_liberer', 'mainlevee_demandee') THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF v_on > app._casablanca_day(now()) OR v_on < g.issued_on OR v_on < g.release_asked_on THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    UPDATE public.guarantees SET status = 'liberee', released_on = v_on WHERE id = g.id;
  END
  $$;

-- tenders.manage. Called by the buyer (saisie): active / a_liberer / mainlevee_demandee -> saisie.
CREATE FUNCTION app.guarantee_mark_called(p_id uuid, p_on date, p_note text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    g public.guarantees%ROWTYPE;
    v_on date := coalesce(p_on, app._casablanca_day(now()));
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    g := app._guarantee_locked(p_id);
    IF g.status NOT IN ('active', 'a_liberer', 'mainlevee_demandee') THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF length(p_note) > 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_on > app._casablanca_day(now()) OR v_on < g.issued_on THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    UPDATE public.guarantees SET status = 'saisie', called_on = v_on, call_note = nullif(btrim(p_note), '') WHERE id = g.id;
  END
  $$;

-- tenders.manage. The Checker compares amount, bank and reference with the bank's paper. Not for a
-- guarantee still to set up (invalid_transition).
CREATE FUNCTION app.guarantee_request_check(p_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    g public.guarantees%ROWTYPE;
    v uuid;
    v_snap jsonb;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    g := app._guarantee_locked(p_id);
    IF g.status = 'a_constituer' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    v_snap := jsonb_build_object('form', g.form, 'bank', g.bank, 'reference', g.reference, 'amount_centimes', g.amount_centimes,
                                 'amount_reason', g.amount_reason, 'issued_on', g.issued_on,
                                 'rule_centimes', app._provisoire_rule(g.tender_id, g.lot_id));
    v := app._open_check_at('guarantee', g.id, g.rev, v_snap);
    IF v IS NULL THEN
      PERFORM app._check_touch('guarantee', g.id);
      v := app._open_text_check('guarantee', g.id, g.rev + 1, v_snap);
    END IF;
    RETURN v;
  END
  $$;

-- tenders.view. "Argent bloqué en banque" (§6.10 idea 4): active + to release + release asked, and
-- the amount still to set up.
CREATE FUNCTION app.guarantees_blocked(OUT blocked_centimes bigint, OUT to_set_up_centimes bigint, OUT blocked_count integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('tenders.view');
    SELECT coalesce(sum(g.amount_centimes) FILTER (WHERE g.status IN ('active', 'a_liberer', 'mainlevee_demandee')), 0)::bigint,
           coalesce(sum(g.amount_centimes) FILTER (WHERE g.status = 'a_constituer'), 0)::bigint,
           (count(*) FILTER (WHERE g.status IN ('active', 'a_liberer', 'mainlevee_demandee')))::int
      INTO blocked_centimes, to_set_up_centimes, blocked_count
      FROM public.guarantees g WHERE g.company_id = app.current_company_id();
  END
  $$;

-- tenders.view. The current revision's check of a guarantee / a qualification row: none | waiting |
-- approved | rejected (NULL for an unknown id).
CREATE FUNCTION app.marches_check_state(p_subject_type text, p_id uuid) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_rev integer;
  BEGIN
    PERFORM app.require_permission('tenders.view');
    IF p_subject_type = 'guarantee' THEN
      SELECT x.rev INTO v_rev FROM public.guarantees x WHERE x.company_id = app.current_company_id() AND x.id = p_id;
    ELSIF p_subject_type = 'company_qualification' THEN
      SELECT x.rev INTO v_rev FROM public.company_qualifications x WHERE x.company_id = app.current_company_id() AND x.id = p_id;
    ELSIF p_subject_type = 'tender_bid' THEN
      SELECT x.bid_rev INTO v_rev FROM public.tenders x WHERE x.company_id = app.current_company_id() AND x.id = p_id;
    ELSE
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_rev IS NULL THEN
      RETURN NULL;
    END IF;
    RETURN app._check_state(p_subject_type, p_id, v_rev);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 15. Company qualifications (construction plan C-11)
-- ---------------------------------------------------------------------------------------------

-- tenders.manage. New row (p_id NULL) or change. Keys: sector_code (required), sector_label,
-- qualification_code, qualification_label, class, certificate_no, issued_on, expires_on,
-- drive_document_id (a document the caller can read). Any change is a new revision for the Checker.
CREATE FUNCTION app.company_qualification_save(p_id uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    q public.company_qualifications%ROWTYPE;
    o public.company_qualifications%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    c := app.current_company_id();
    PERFORM app._json_keys(p_fields, ARRAY['sector_code', 'sector_label', 'qualification_code', 'qualification_label', 'class',
                                           'certificate_no', 'issued_on', 'expires_on', 'drive_document_id']);
    IF p_id IS NULL THEN
      q.id := gen_random_uuid();
    ELSE
      SELECT * INTO q FROM public.company_qualifications x WHERE x.company_id = c AND x.id = p_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    o := q;
    IF p_fields ? 'sector_code' THEN q.sector_code := app._j_text(p_fields, 'sector_code'); END IF;
    IF p_fields ? 'sector_label' THEN q.sector_label := app._j_text(p_fields, 'sector_label'); END IF;
    IF p_fields ? 'qualification_code' THEN q.qualification_code := app._j_text(p_fields, 'qualification_code'); END IF;
    IF p_fields ? 'qualification_label' THEN q.qualification_label := app._j_text(p_fields, 'qualification_label'); END IF;
    IF p_fields ? 'class' THEN q.class := app._j_text(p_fields, 'class'); END IF;
    IF p_fields ? 'certificate_no' THEN q.certificate_no := app._j_text(p_fields, 'certificate_no'); END IF;
    IF p_fields ? 'issued_on' THEN q.issued_on := app._j_date(p_fields, 'issued_on'); END IF;
    IF p_fields ? 'expires_on' THEN q.expires_on := app._j_date(p_fields, 'expires_on'); END IF;
    IF p_fields ? 'drive_document_id' THEN
      q.drive_document_id := app._j_uuid(p_fields, 'drive_document_id');
      PERFORM app._readable_document(q.drive_document_id);
    END IF;
    IF q.sector_code IS NULL OR length(q.sector_code) > 20 OR length(q.sector_label) > 200 OR length(q.qualification_code) > 20
       OR length(q.qualification_label) > 300 OR length(q.class) > 20 OR length(q.certificate_no) > 60 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF q.expires_on < q.issued_on THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF p_id IS NULL THEN
      INSERT INTO public.company_qualifications (id, company_id, sector_code, sector_label, qualification_code, qualification_label, class,
                                                 certificate_no, issued_on, expires_on, drive_document_id)
      VALUES (q.id, c, q.sector_code, q.sector_label, q.qualification_code, q.qualification_label, q.class, q.certificate_no,
              q.issued_on, q.expires_on, q.drive_document_id);
    ELSIF (q.sector_code, q.sector_label, q.qualification_code, q.qualification_label, q.class, q.certificate_no, q.issued_on,
           q.expires_on, q.drive_document_id)
          IS DISTINCT FROM (o.sector_code, o.sector_label, o.qualification_code, o.qualification_label, o.class, o.certificate_no,
                            o.issued_on, o.expires_on, o.drive_document_id) THEN
      UPDATE public.company_qualifications
         SET sector_code = q.sector_code, sector_label = q.sector_label, qualification_code = q.qualification_code,
             qualification_label = q.qualification_label, class = q.class, certificate_no = q.certificate_no, issued_on = q.issued_on,
             expires_on = q.expires_on, drive_document_id = q.drive_document_id
       WHERE id = q.id;
      PERFORM app._check_touch('company_qualification', q.id);
    END IF;
    RETURN q.id;
  END
  $$;

-- tenders.manage.
CREATE FUNCTION app.company_qualification_delete(p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    DELETE FROM public.company_qualifications WHERE company_id = app.current_company_id() AND id = p_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    UPDATE public.text_checks SET status = 'superseded'
     WHERE company_id = app.current_company_id() AND subject_type = 'company_qualification' AND subject_id = p_id AND status = 'waiting';
  END
  $$;

-- tenders.manage. The Checker compares the row with the certificate.
CREATE FUNCTION app.company_qualification_request_check(p_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    q public.company_qualifications%ROWTYPE;
    v uuid;
    v_snap jsonb;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    SELECT * INTO q FROM public.company_qualifications x WHERE x.company_id = app.current_company_id() AND x.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_snap := jsonb_build_object('sector_code', q.sector_code, 'sector_label', q.sector_label, 'qualification_code', q.qualification_code,
                                 'qualification_label', q.qualification_label, 'class', q.class, 'certificate_no', q.certificate_no,
                                 'issued_on', q.issued_on, 'expires_on', q.expires_on);
    v := app._open_check_at('company_qualification', q.id, q.rev, v_snap);
    IF v IS NULL THEN
      PERFORM app._check_touch('company_qualification', q.id);
      v := app._open_text_check('company_qualification', q.id, q.rev + 1, v_snap);
    END IF;
    RETURN v;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 16. Drive: the marches root needs tenders.view (0064 body + one rule)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.drive_level(p_folder uuid) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_role uuid;
    v_owner boolean;
    v_rule_folder uuid;
    v_level text;
    v_root_key text;
  BEGIN
    IF c IS NULL OR p_folder IS NULL THEN
      RETURN 'none';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_folder) THEN
      RETURN 'none';
    END IF;
    SELECT r.id, r.is_owner INTO v_role, v_owner
      FROM public.memberships m
      JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
     WHERE m.company_id = c AND m.user_id = app.current_user_id() AND r.active;
    IF v_role IS NULL THEN
      RETURN 'none';
    END IF;
    IF v_owner THEN
      RETURN 'write';
    END IF;
    IF NOT app.has_permission('drive.view') THEN
      RETURN 'none';
    END IF;
    -- The nearest folder with a rule: the folder itself, then its parents (depth bound: moves refuse cycles).
    WITH RECURSIVE up (id, parent_id, depth) AS (
      SELECT f.id, f.parent_id, 0 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_folder
      UNION ALL
      SELECT f.id, f.parent_id, u.depth + 1
        FROM public.drive_folders f JOIN up u ON f.company_id = c AND f.id = u.parent_id
       WHERE u.depth < 64
    )
    SELECT u.id INTO v_rule_folder
      FROM up u
     WHERE EXISTS (SELECT 1 FROM public.drive_folder_access a WHERE a.company_id = c AND a.folder_id = u.id)
     ORDER BY u.depth
     LIMIT 1;
    IF v_rule_folder IS NULL THEN
      v_level := 'write';
      -- Verdict D1 F2: the RH system root without any rule is closed to whoever lacks employees.view;
      -- 0068: the marches root likewise to whoever lacks tenders.view.
      WITH RECURSIVE up2 (id, parent_id, system_key, depth) AS (
        SELECT f.id, f.parent_id, f.system_key, 0 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_folder
        UNION ALL
        SELECT f.id, f.parent_id, f.system_key, u.depth + 1
          FROM public.drive_folders f JOIN up2 u ON f.company_id = c AND f.id = u.parent_id
         WHERE u.depth < 64
      )
      SELECT up2.system_key INTO v_root_key FROM up2 WHERE up2.parent_id IS NULL;
      IF (v_root_key = 'rh' AND NOT app.has_permission('employees.view'))
         OR (v_root_key = 'marches' AND NOT app.has_permission('tenders.view')) THEN
        RETURN 'none';
      END IF;
    ELSE
      SELECT a.level INTO v_level FROM public.drive_folder_access a
       WHERE a.company_id = c AND a.folder_id = v_rule_folder AND a.role_id = v_role;
      v_level := coalesce(v_level, 'none');
    END IF;
    IF v_level = 'write' AND NOT app.has_permission('drive.upload') THEN
      v_level := 'read';
    END IF;
    RETURN v_level;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 17. Chatter: tender, guarantee (0066 bodies + two branches)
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
      WHEN 'project_task' THEN 'project_tasks' WHEN 'tender' THEN 'tenders' WHEN 'guarantee' THEN 'guarantees' END
  $$;

INSERT INTO public.chatter_tracked_fields (record_type, column_name, label_key, value_kind, needs_permission) VALUES
  ('tender', 'stage', 'status', 'status', NULL),
  ('tender', 'reference', 'reference', 'text', NULL),
  ('guarantee', 'status', 'status', 'status', NULL),
  ('guarantee', 'amount_centimes', 'amount', 'money', 'tenders.view');

-- ---------------------------------------------------------------------------------------------
-- 18. Ownership and EXECUTE grants
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  -- Internal (no grant to app_user).
  FOREACH f IN ARRAY ARRAY[
    'app._seed_tender_templates(uuid)',
    'app.tg_company_tender_templates()',
    'app._casablanca_ts(text)',
    'app._tender_paper_day(timestamptz)',
    'app._tender_locked(uuid)',
    'app._tender_require_open(text)',
    'app._tender_touch(uuid)',
    'app._check_touch(text, uuid)',
    'app._open_check_at(text, uuid, integer, jsonb)',
    'app._check_state(text, uuid, integer)',
    'app._tender_portal_key(text)',
    'app._readable_document(uuid)',
    'app._requirement_state(public.tender_requirements, date)',
    'app._provisoire_rule(uuid, uuid)',
    'app._tender_sync_provisoire(uuid)',
    'app._tender_release_provisoires(uuid)',
    'app._tender_make_folder(uuid)',
    'app._tender_apply_fields(uuid, jsonb)',
    'app._tender_apply_template(uuid)',
    'app._tender_snapshot(uuid)',
    'app._tender_lines_ready(uuid)',
    'app._tender_line_apply(public.tender_price_lines, jsonb, boolean)',
    'app._tender_line_write(public.tender_price_lines, boolean)',
    'app._guarantee_locked(uuid)',
    'app.tender_amounts(uuid)',
    'app._tender_required_provisoires(uuid)'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  -- Called by app_user (each checks its own permission, or reveals nothing sensitive).
  FOREACH f IN ARRAY ARRAY[
    'app.casablanca_local(timestamptz)',
    'app.deadline_chip(timestamptz, boolean)',
    'app.tender_requirement_states(uuid)',
    'app.tender_papers(uuid[])',
    'app.tender_totals(uuid)',
    'app.tender_bid_amounts(uuid[])',
    'app.tender_line_costs(uuid)',
    'app.tender_create_once(uuid, jsonb)',
    'app.tender_update(uuid, jsonb)',
    'app.tender_set_stage(uuid, text)',
    'app.tender_decide_go(uuid, boolean, text)',
    'app.tender_request_check(uuid)',
    'app.tender_check_state(uuid)',
    'app.tender_mark_submitted(uuid, text, text, uuid)',
    'app.tender_mark_won(uuid, uuid[], bigint)',
    'app.tender_mark_lost(uuid, text, bigint, integer, text)',
    'app.tender_cancel(uuid, text)',
    'app.customer_set_public_buyer(uuid, boolean, text)',
    'app.tender_lot_save(uuid, uuid, jsonb)',
    'app.tender_lot_delete(uuid)',
    'app.tender_requirement_save(uuid, uuid, jsonb)',
    'app.tender_requirement_delete(uuid)',
    'app.tender_requirement_attach(uuid, uuid)',
    'app.tender_apply_template(uuid)',
    'app.tender_template_save(uuid, jsonb)',
    'app.tender_line_save(uuid, uuid, jsonb)',
    'app.tender_line_delete(uuid)',
    'app.tender_lines_import(uuid, uuid, jsonb)',
    'app.tender_line_price_from_estimate(uuid, integer)',
    'app.guarantee_save(uuid, jsonb)',
    'app.guarantee_request_release(uuid, date)',
    'app.guarantee_mark_released(uuid, date)',
    'app.guarantee_mark_called(uuid, date, text)',
    'app.guarantee_request_check(uuid)',
    'app.guarantees_blocked()',
    'app.marches_check_state(text, uuid)',
    'app.company_qualification_save(uuid, jsonb)',
    'app.company_qualification_delete(uuid)',
    'app.company_qualification_request_check(uuid)'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;
