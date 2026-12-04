-- P1-15. Private database lineage and evidence used by the off-site numbering register.
-- The transport authenticates the whole register before calling the migrator-only apply function.
CREATE SCHEMA numbering_register;
REVOKE ALL ON SCHEMA numbering_register FROM PUBLIC, app_user, app_auth;
GRANT USAGE ON SCHEMA numbering_register TO app_owner;

-- Chains are ordered oldest to youngest and exclude the active generation.
CREATE FUNCTION numbering_register.valid_ancestry(p_ancestors uuid[], p_generation uuid) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce(array_ndims(p_ancestors), 1) = 1
     AND coalesce(array_lower(p_ancestors, 1), 1) = 1
     AND NOT (p_generation = ANY(p_ancestors))
     AND cardinality(p_ancestors) = (SELECT count(DISTINCT generation) FROM unnest(p_ancestors) a(generation))
$$;
REVOKE ALL ON FUNCTION numbering_register.valid_ancestry(uuid[], uuid) FROM PUBLIC, app_user, app_auth;

CREATE TABLE numbering_register.writer (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  lineage uuid NOT NULL,
  generation uuid NOT NULL,
  ancestors uuid[] NOT NULL DEFAULT '{}',
  lineage_from_backup boolean NOT NULL,
  seal_key bytea NOT NULL DEFAULT decode(replace(gen_random_uuid()::text || gen_random_uuid()::text,'-',''),'hex'),
  restored_context jsonb,
  sealed_register jsonb,
  recovered_target jsonb,
  recovered_digest bytea,
  applying_xid xid8,
  CHECK (numbering_register.valid_ancestry(ancestors, generation))
);
WITH identity AS (SELECT gen_random_uuid() AS lineage, gen_random_uuid() AS generation)
INSERT INTO numbering_register.writer (lineage, generation, lineage_from_backup)
SELECT lineage, generation, to_regnamespace('numbering_recovery_hold') IS NULL FROM identity;

CREATE SEQUENCE numbering_register.export_revision;
CREATE TABLE numbering_register.last_export (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  generation uuid NOT NULL,
  digest bytea NOT NULL,
  revision bigint NOT NULL
);
ALTER TABLE numbering_register.last_export ENABLE ROW LEVEL SECURITY;

CREATE TABLE numbering_register.document_floors (
  company_id uuid NOT NULL,
  doc_type text NOT NULL CHECK (doc_type ~ '^[a-z_]+$'),
  year integer NOT NULL,
  number integer NOT NULL CHECK (number > 0),
  PRIMARY KEY (company_id, doc_type, year)
);
CREATE TABLE numbering_register.contract_floors (
  company_id uuid NOT NULL,
  family text NOT NULL CHECK (family IN ('service_orders','contract_amendments','attachements','decomptes')),
  contract_id uuid NOT NULL,
  number integer NOT NULL CHECK (number BETWEEN 1 AND CASE family
    WHEN 'service_orders' THEN 100000 WHEN 'contract_amendments' THEN 1000 ELSE 10000 END),
  PRIMARY KEY (company_id, family, contract_id)
);
CREATE TABLE numbering_register.ledger_numbers (
  company_id uuid NOT NULL,
  journal text NOT NULL CHECK (journal IN ('VT','AC','BQ','CS','ST','OD','AN')),
  fiscal_start date NOT NULL,
  number integer NOT NULL CHECK (number > 0),
  PRIMARY KEY (company_id, journal, fiscal_start)
);
CREATE TABLE numbering_register.physical_numbers (
  company_id uuid NOT NULL,
  bank_account_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('cheque','lcn')),
  series text NOT NULL CHECK (series = btrim(series) AND length(series) <= 40),
  number numeric NOT NULL CHECK (number >= 0 AND scale(number) = 0),
  first_number numeric NOT NULL CHECK (first_number >= 0 AND scale(first_number) = 0),
  last_number numeric NOT NULL CHECK (last_number >= 0 AND scale(last_number) = 0),
  CHECK (last_number - first_number BETWEEN 0 AND 499 AND number BETWEEN first_number AND last_number),
  PRIMARY KEY (company_id, bank_account_id, kind, series, first_number, last_number)
);
CREATE TABLE numbering_register.retired_test_companies (
  company_id uuid PRIMARY KEY
);
CREATE TABLE numbering_register.recovery_audit (
  target uuid NOT NULL,
  family text NOT NULL,
  scope jsonb NOT NULL,
  company_id uuid,
  dump_floor numeric NOT NULL,
  restart_floor numeric NOT NULL,
  gap numeric NOT NULL,
  register_published_at timestamptz,
  source_last_alive_at timestamptz NOT NULL,
  reason text NOT NULL CHECK (reason = 'reprise après restauration'),
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (target, family, scope),
  CHECK ((family='recovery') = (company_id IS NULL)),
  CHECK (gap = restart_floor - dump_floor AND gap >= 0)
);
ALTER TABLE numbering_register.recovery_audit ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER recovery_audit_immutable BEFORE UPDATE OR DELETE ON numbering_register.recovery_audit
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER recovery_audit_no_truncate BEFORE TRUNCATE ON numbering_register.recovery_audit
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();
REVOKE ALL ON ALL TABLES IN SCHEMA numbering_register FROM PUBLIC, app_user, app_auth;
ALTER TABLE numbering_register.writer ENABLE ROW LEVEL SECURITY;
ALTER TABLE numbering_register.retired_test_companies ENABLE ROW LEVEL SECURITY;
DO $policies$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['document_floors','contract_floors','ledger_numbers','physical_numbers'] LOOP
    EXECUTE format('ALTER TABLE numbering_register.%I ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('GRANT SELECT ON numbering_register.%I TO app_owner', relation);
    EXECUTE format('CREATE POLICY tenant_read ON numbering_register.%I FOR SELECT TO app_owner
      USING (company_id = (SELECT app.current_company_id()))', relation);
  END LOOP;
END
$policies$;

-- FOR SHARE conflicts with the sealing UPDATE (FOR KEY SHARE would allow it). Writers keep
-- this lock to commit. A transaction with an older repeatable-read snapshot cannot lock the
-- superseded tuple after the seal and fails with a serialization error.
CREATE FUNCTION app._require_numbering_register_writer() RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE sealed boolean;
BEGIN
  SELECT sealed_register IS NOT NULL INTO STRICT sealed
    FROM numbering_register.writer WHERE singleton FOR SHARE;
  IF sealed THEN RAISE EXCEPTION 'recovery_numbering_hold'; END IF;
END
$$;

-- Only the transaction holding the private writer row can bypass the restore hold during apply.
CREATE FUNCTION app._numbering_register_is_applying() RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce((SELECT applying_xid = pg_current_xact_id_if_assigned()
                     FROM numbering_register.writer WHERE singleton), false)
$$;
REVOKE ALL ON FUNCTION app._require_numbering_register_writer(), app._numbering_register_is_applying()
  FROM PUBLIC, app_user, app_auth;
GRANT EXECUTE ON FUNCTION app._require_numbering_register_writer(), app._numbering_register_is_applying()
  TO app_owner;

CREATE FUNCTION numbering_register.clear_retired_test_company_numbers() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  DELETE FROM numbering_register.document_floors WHERE company_id = NEW.company_id;
  DELETE FROM numbering_register.contract_floors WHERE company_id = NEW.company_id;
  DELETE FROM numbering_register.ledger_numbers WHERE company_id = NEW.company_id;
  DELETE FROM numbering_register.physical_numbers WHERE company_id = NEW.company_id;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION numbering_register.clear_retired_test_company_numbers() FROM PUBLIC, app_owner, app_user, app_auth;
CREATE TRIGGER clear_retired_numbers AFTER INSERT ON numbering_register.retired_test_companies
  FOR EACH ROW EXECUTE FUNCTION numbering_register.clear_retired_test_company_numbers();

-- A caller cannot retire a live test company by merely calling the recording function.
-- The existing delete command removes the registered company in the same transaction.
CREATE FUNCTION numbering_register.require_retired_test_company_absent() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.companies WHERE id = NEW.company_id) THEN
    RAISE EXCEPTION 'numbering_register_test_company_must_be_deleted';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION numbering_register.require_retired_test_company_absent() FROM PUBLIC, app_owner, app_user, app_auth;
CREATE CONSTRAINT TRIGGER require_retired_company_absent AFTER INSERT ON numbering_register.retired_test_companies
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION numbering_register.require_retired_test_company_absent();

CREATE FUNCTION app.numbering_register_record_test_company_retirement(p_company uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  LOCK TABLE public.companies IN SHARE ROW EXCLUSIVE MODE;
  PERFORM 1 FROM public.companies c JOIN app.test_companies t ON t.company_id = c.id
   WHERE c.id = p_company AND right(c.name, length('(copie test)')) = '(copie test)'
   FOR UPDATE OF c,t;
  IF NOT FOUND THEN RAISE EXCEPTION 'numbering_register_test_company_not_registered'; END IF;
  -- Drain numbered writers before clearing evidence. Updating the tuple also makes an
  -- older repeatable-read company insert fail instead of missing the retirement marker.
  UPDATE numbering_register.writer SET generation = generation
   WHERE singleton AND sealed_register IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'recovery_numbering_hold'; END IF;
  INSERT INTO numbering_register.retired_test_companies (company_id) VALUES (p_company)
  ON CONFLICT DO NOTHING;
END
$$;
REVOKE ALL ON FUNCTION app.numbering_register_record_test_company_retirement(uuid)
  FROM PUBLIC, app_owner, app_user, app_auth;

CREATE FUNCTION app._numbering_register_reject_retired_company() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  -- Serialize ordinary creation against terminal apply even when the target does not yet
  -- contain the retired UUID. The test-company copy command takes the same lock explicitly.
  PERFORM 1 FROM numbering_register.writer WHERE singleton FOR SHARE;
  IF EXISTS (SELECT 1 FROM numbering_register.retired_test_companies WHERE company_id = NEW.id) THEN
    RAISE EXCEPTION 'numbering_register_retired_identity_conflict';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app._numbering_register_reject_retired_company() FROM PUBLIC, app_owner, app_user, app_auth;
CREATE TRIGGER numbering_register_retired_identity BEFORE INSERT ON public.companies
  FOR EACH ROW EXECUTE FUNCTION app._numbering_register_reject_retired_company();

-- The invoice itself preserves historical issuance, including numbered invoices already
-- present during upgrade or copied with a test tenant's ordinary business records.
CREATE VIEW numbering_register.invoice_issues AS
SELECT company_id, CASE kind WHEN 'invoice' THEN 'sales_invoice' ELSE 'sales_credit_note' END AS doc_type,
       year, max(number)::integer AS number
  FROM public.invoices
 WHERE kind IN ('invoice','credit_note') AND number IS NOT NULL AND year IS NOT NULL
 GROUP BY company_id, kind, year;

CREATE VIEW numbering_register.document_series AS
WITH issued AS MATERIALIZED (
  SELECT company_id, doc_type, year, max(number)::integer AS number
    FROM (
      SELECT company_id, doc_type, year, last_number AS number FROM public.document_counters
       WHERE doc_type NOT IN ('sales_invoice','sales_credit_note')
      UNION ALL SELECT company_id, doc_type, year, number FROM numbering_register.document_floors
      UNION ALL SELECT company_id, doc_type, year, number FROM numbering_register.invoice_issues
    ) x GROUP BY company_id, doc_type, year
)
SELECT i.company_id,i.doc_type,i.year,greatest(i.number,d.last_number) AS number,NULL::boolean AS provisional FROM issued i
  LEFT JOIN public.document_counters d ON (i.company_id,i.doc_type,i.year) = (d.company_id,d.doc_type,d.year)
UNION ALL
SELECT d.company_id,d.doc_type,d.year,d.last_number,true
  FROM public.document_counters d
 WHERE d.doc_type IN ('sales_invoice','sales_credit_note') AND NOT EXISTS (
   SELECT 1 FROM issued i WHERE (i.company_id,i.doc_type,i.year) = (d.company_id,d.doc_type,d.year)
 );

CREATE VIEW numbering_register.contract_series AS
SELECT company_id, family, contract_id, max(number)::integer AS number
  FROM (
    SELECT company_id, 'service_orders'::text AS family, contract_id, number FROM public.service_orders
    UNION ALL SELECT company_id, 'contract_amendments', contract_id, number FROM public.contract_amendments
    UNION ALL SELECT company_id, 'attachements', contract_id, number FROM public.attachements
    UNION ALL SELECT company_id, 'decomptes', contract_id, number FROM public.decomptes
    UNION ALL SELECT company_id, family, contract_id, number FROM numbering_register.contract_floors
  ) x GROUP BY company_id, family, contract_id;

CREATE VIEW numbering_register.ledger_series AS
SELECT company_id,journal,fiscal_start,max(number)::integer AS number
  FROM (
    SELECT e.company_id,j.code AS journal,y.start_date AS fiscal_start,e.number
      FROM public.ledger_entries e
      JOIN public.ledger_journals j ON (j.company_id,j.id) = (e.company_id,e.journal_id)
      JOIN public.fiscal_years y ON (y.company_id,y.id) = (e.company_id,e.fiscal_year_id)
     WHERE e.number IS NOT NULL
    UNION ALL SELECT company_id,journal,fiscal_start,number FROM numbering_register.ledger_numbers
  ) x GROUP BY company_id,journal,fiscal_start;

CREATE VIEW numbering_register.physical_series AS
SELECT company_id,bank_account_id,kind,series,first_number,last_number,max(number) AS number
  FROM (
    SELECT l.company_id,l.bank_account_id,l.kind,l.series,b.first_number::numeric AS first_number,
           b.last_number::numeric AS last_number,l.number::numeric AS number
      FROM public.instrument_leaves l
      JOIN public.instrument_books b ON (b.company_id,b.id) = (l.company_id,l.book_id)
     WHERE l.sent_to_printer OR l.state IN ('printing','printed','used','spoiled','lost')
    UNION ALL
    SELECT company_id,bank_account_id,kind,series,first_number,last_number,number
      FROM numbering_register.physical_numbers
  ) x GROUP BY company_id,bank_account_id,kind,series,first_number,last_number;

CREATE FUNCTION numbering_register.export_series() RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_build_object(
    'documents', (SELECT coalesce(jsonb_agg(jsonb_strip_nulls(to_jsonb(d)) ORDER BY company_id,doc_type,year),'[]')
                    FROM numbering_register.document_series d),
    'contracts', (SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY company_id,family,contract_id),'[]')
                    FROM numbering_register.contract_series c),
    'ledger', (SELECT coalesce(jsonb_agg(to_jsonb(l) ORDER BY company_id,journal,fiscal_start),'[]')
                    FROM numbering_register.ledger_series l),
    'physical', (SELECT coalesce(jsonb_agg(to_jsonb(p) || jsonb_build_object('number',number::text,
                      'first_number',first_number::text,'last_number',last_number::text) ORDER BY company_id,bank_account_id,kind,series,first_number,last_number),'[]')
                    FROM numbering_register.physical_series p)
  ) || (SELECT CASE WHEN count(*) = 0 THEN '{}'::jsonb
                    ELSE jsonb_build_object('retiredTestCompanies',jsonb_agg(company_id ORDER BY company_id))
               END FROM numbering_register.retired_test_companies)
$$;

CREATE FUNCTION numbering_register.utc_iso(p_at timestamptz) RETURNS text
LANGUAGE sql STABLE STRICT SET search_path = pg_catalog, pg_temp AS $$
  SELECT to_char(p_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
$$;
REVOKE ALL ON FUNCTION numbering_register.utc_iso(timestamptz) FROM PUBLIC, app_owner, app_user, app_auth;

CREATE FUNCTION numbering_register.export(
  p_lineage uuid, p_generation uuid, p_ancestors uuid[], p_target jsonb
) RETURNS jsonb
LANGUAGE sql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_build_object(
    'version', 2, 'lineage', p_lineage, 'generation', p_generation, 'ancestors', p_ancestors,
    'observedAt', numbering_register.utc_iso(statement_timestamp()), 'terminal', p_target IS NOT NULL, 'target', p_target,
    'revision', nextval('numbering_register.export_revision')::text,
    'series', numbering_register.export_series()
  )
$$;
REVOKE ALL ON FUNCTION numbering_register.export_series(), numbering_register.export(uuid, uuid, uuid[], jsonb)
  FROM PUBLIC, app_user, app_auth;

CREATE FUNCTION app.numbering_register_snapshot() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  w numbering_register.writer;
  series jsonb;
  series_digest bytea;
  revision_no bigint;
  observed_at timestamptz;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'numbering_register_requires_read_committed';
  END IF;
  -- One revision order even if an operator and the timer publish at the same time.
  PERFORM pg_advisory_xact_lock(17401206, 1267);
  SELECT * INTO STRICT w FROM numbering_register.writer WHERE singleton FOR SHARE;
  IF to_regnamespace('numbering_recovery_hold') IS NOT NULL OR w.sealed_register IS NOT NULL THEN
    RETURN NULL;
  END IF;
  observed_at := clock_timestamp();
  series := numbering_register.export_series();
  series_digest := sha256(convert_to(series::text, 'UTF8'));
  SELECT r.revision INTO revision_no FROM numbering_register.last_export r
   WHERE r.singleton AND r.generation = w.generation AND r.digest = series_digest;
  IF NOT FOUND THEN
    revision_no := nextval('numbering_register.export_revision');
    INSERT INTO numbering_register.last_export (generation,digest,revision)
    VALUES (w.generation,series_digest,revision_no)
    ON CONFLICT (singleton) DO UPDATE
      SET generation = EXCLUDED.generation, digest = EXCLUDED.digest, revision = EXCLUDED.revision;
  END IF;
  RETURN jsonb_build_object('version',2,'lineage',w.lineage,'generation',w.generation,'ancestors',w.ancestors,
    'observedAt',numbering_register.utc_iso(observed_at),
    'terminal',false,'target',NULL,'revision',revision_no::text,'series',series);
END
$$;

CREATE FUNCTION app.numbering_register_target() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
DECLARE w numbering_register.writer; challenge uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(17401206, 1267);
  SELECT * INTO STRICT w FROM numbering_register.writer WHERE singleton FOR UPDATE;
  IF to_regnamespace('numbering_recovery_hold') IS NULL THEN
    IF w.recovered_target IS NOT NULL AND w.sealed_register IS NULL THEN RETURN w.recovered_target; END IF;
    RAISE EXCEPTION 'numbering_register_target_requires_hold';
  END IF;
  IF w.sealed_register IS NOT NULL THEN RAISE EXCEPTION 'numbering_register_backup_has_no_active_lineage'; END IF;
  PERFORM app.numbering_register_restore_info();
  -- An ordinary backup has no marker schema. A repeated target export during this restore
  -- retains its challenge, while a later restore of the same archive gets a different one.
  CREATE TABLE IF NOT EXISTS numbering_recovery_hold.challenge (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    id uuid NOT NULL
  );
  INSERT INTO numbering_recovery_hold.challenge (id) VALUES (gen_random_uuid()) ON CONFLICT DO NOTHING;
  SELECT id INTO STRICT challenge FROM numbering_recovery_hold.challenge WHERE singleton;
  RETURN jsonb_build_object('version', 1, 'lineage', w.lineage, 'generation', w.generation, 'target', challenge);
END
$$;

-- Use only restore metadata installed by the archive loader before it commits.
CREATE FUNCTION app.numbering_register_restore_info() RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $$
DECLARE w numbering_register.writer; result jsonb;
BEGIN
  SELECT * INTO STRICT w FROM numbering_register.writer WHERE singleton;
  IF to_regnamespace('numbering_recovery_hold') IS NULL THEN RETURN w.restored_context; END IF;
  IF to_regclass('numbering_recovery_hold.context') IS NULL THEN
    RAISE EXCEPTION 'numbering_register_restore_context_required';
  END IF;
  SELECT jsonb_build_object('dumpAt',numbering_register.utc_iso(c.dump_at),'project',c.project,
                            'purpose',c.purpose,'lineageKnown',w.lineage_from_backup) INTO result
    FROM numbering_recovery_hold.context c WHERE singleton
     AND c.project ~ '^[a-z0-9][a-z0-9_-]{0,79}$' AND c.purpose IN ('drill','recovery');
  IF NOT FOUND THEN RAISE EXCEPTION 'numbering_register_restore_context_required'; END IF;
  RETURN result;
END
$$;

-- HMAC-SHA256 over the canonical JSONB authorization using the private lineage key.
-- PostgreSQL supplies the hash primitive. Use the standard 64-byte SHA-256 HMAC pads.
CREATE FUNCTION numbering_register.seal_proof(p_request jsonb, p_key bytea) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, pg_temp AS $$
  SELECT encode(sha256(outer_pad || sha256(inner_pad || convert_to(p_request::text,'UTF8'))),'hex')
    FROM (SELECT decode(string_agg(lpad(to_hex(key_byte # 54),2,'0'),'' ORDER BY position),'hex') AS inner_pad,
                 decode(string_agg(lpad(to_hex(key_byte # 92),2,'0'),'' ORDER BY position),'hex') AS outer_pad
            FROM (SELECT position, CASE WHEN position < length(p_key) THEN get_byte(p_key,position) ELSE 0 END AS key_byte
                    FROM generate_series(0,63) g(position)) bytes) pads
$$;
REVOKE ALL ON FUNCTION numbering_register.seal_proof(jsonb, bytea) FROM PUBLIC, app_owner, app_user, app_auth;

CREATE FUNCTION app.numbering_register_seal_target() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
DECLARE w numbering_register.writer; request jsonb; info jsonb;
BEGIN
  IF to_regnamespace('numbering_recovery_hold') IS NULL THEN RAISE EXCEPTION 'numbering_register_target_requires_hold'; END IF;
  info := app.numbering_register_restore_info();
  request := (info - 'lineageKnown') || jsonb_build_object('target',app.numbering_register_target());
  SELECT * INTO STRICT w FROM numbering_register.writer WHERE singleton;
  IF NOT w.lineage_from_backup THEN RAISE EXCEPTION 'numbering_register_backup_has_no_active_lineage'; END IF;
  RETURN request || jsonb_build_object('proof',numbering_register.seal_proof(request,w.seal_key));
END
$$;

CREATE FUNCTION app.numbering_register_seal(
  p_authorization jsonb, p_expected_target_project text, p_expected_disposable_source_project text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
DECLARE w numbering_register.writer; terminal jsonb; request jsonb := p_authorization - 'proof'; chosen_target jsonb;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'numbering_register_requires_read_committed';
  END IF;
  PERFORM pg_advisory_xact_lock(17401206, 1267);
  IF to_regnamespace('numbering_recovery_hold') IS NOT NULL THEN
    RAISE EXCEPTION 'numbering_register_source_is_held';
  END IF;
  SELECT * INTO STRICT w FROM numbering_register.writer WHERE singleton;
  IF jsonb_typeof(request) IS DISTINCT FROM 'object'
     OR NOT (request ?& ARRAY['target','project','purpose','dumpAt'])
     OR request - ARRAY['target','project','purpose','dumpAt'] <> '{}'
     OR p_expected_target_project IS NULL OR p_expected_target_project IS DISTINCT FROM request->>'project'
     OR p_authorization->>'proof' IS DISTINCT FROM numbering_register.seal_proof(request,w.seal_key)
     OR NOT coalesce(request->>'purpose' IN ('drill','recovery'), false) THEN
    RAISE EXCEPTION 'numbering_register_invalid_seal_authorization';
  END IF;
  IF request->>'purpose' = 'drill' AND (
       w.restored_context->>'purpose' IS DISTINCT FROM 'drill'
       OR p_expected_disposable_source_project IS NULL
       OR p_expected_disposable_source_project IS DISTINCT FROM w.restored_context->>'project'
       OR p_expected_disposable_source_project = p_expected_target_project
     ) THEN RAISE EXCEPTION 'numbering_register_drill_requires_disposable_source'; END IF;

  chosen_target := request->'target';
  IF chosen_target IS DISTINCT FROM jsonb_build_object('version',1,'lineage',w.lineage,
         'generation',(chosen_target->>'generation')::uuid,'target',(chosen_target->>'target')::uuid)
     OR NOT coalesce((chosen_target->>'generation')::uuid = ANY(array_append(w.ancestors,w.generation)), false)
     OR (chosen_target->>'target') IS NULL
     OR (chosen_target->>'target')::uuid = ANY(array_append(w.ancestors,w.generation)) THEN
    RAISE EXCEPTION 'numbering_register_wrong_target';
  END IF;
  IF w.sealed_register IS NOT NULL THEN
    IF w.sealed_register->'target' = chosen_target THEN RETURN w.sealed_register; END IF;
    RAISE EXCEPTION 'numbering_register_source_already_sealed';
  END IF;

  -- Drain writers before taking a fresh statement snapshot. A source that has
  -- successfully sealed can retry publication of the same terminal.
  UPDATE numbering_register.writer SET sealed_register = '{}' WHERE singleton;
  terminal := numbering_register.export(w.lineage,w.generation,w.ancestors,chosen_target);
  UPDATE numbering_register.writer SET sealed_register = terminal WHERE singleton;
  RETURN terminal;
END
$$;

REVOKE ALL ON FUNCTION app.numbering_register_snapshot(), app.numbering_register_target(),
  app.numbering_register_restore_info(), app.numbering_register_seal_target(),
  app.numbering_register_seal(jsonb, text, text) FROM PUBLIC, app_owner, app_user, app_auth;

CREATE FUNCTION numbering_register.check_rows(p_rows jsonb, p_columns text[], p_optional text[] DEFAULT '{}') RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'numbering_register_missing_series';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_rows) r
             WHERE jsonb_typeof(r) <> 'object' OR NOT (r ?& p_columns) OR r - p_columns - p_optional <> '{}') THEN
    RAISE EXCEPTION 'numbering_register_invalid_series';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION numbering_register.check_rows(jsonb, text[], text[]) FROM PUBLIC, app_user, app_auth;

CREATE FUNCTION numbering_register.scopes(p_series jsonb)
RETURNS TABLE (family text, scope jsonb, company_id uuid, number numeric, provisional boolean, empty_floor numeric)
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, pg_temp AS $$
  SELECT bucket, item - ARRAY['number','provisional'], (item->>'company_id')::uuid,
         (item->>'number')::numeric, coalesce((item->>'provisional')::boolean,false),
         CASE WHEN bucket='physical' THEN (item->>'first_number')::numeric - 1 ELSE 0 END
    FROM (VALUES ('documents'),('contracts'),('ledger'),('physical')) families(bucket)
    CROSS JOIN LATERAL jsonb_array_elements(p_series->bucket) r(item)
$$;

CREATE FUNCTION numbering_register.validate_scopes(p_series jsonb, p_checked boolean) RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF jsonb_typeof(p_series) IS DISTINCT FROM 'object' OR
     p_series - ARRAY['documents','contracts','ledger','physical','retiredTestCompanies'] <> '{}' OR
     (p_checked AND p_series ? 'retiredTestCompanies') THEN
    RAISE EXCEPTION 'numbering_register_invalid_series';
  END IF;
  PERFORM numbering_register.check_rows(p_series->'documents', ARRAY['company_id','doc_type','year','number'],
    CASE WHEN p_checked THEN '{}' ELSE ARRAY['provisional'] END);
  PERFORM numbering_register.check_rows(p_series->'contracts', ARRAY['company_id','family','contract_id','number']);
  PERFORM numbering_register.check_rows(p_series->'ledger', ARRAY['company_id','journal','fiscal_start','number']);
  PERFORM numbering_register.check_rows(p_series->'physical', ARRAY['company_id','bank_account_id','kind','series','first_number','last_number','number']);
  IF EXISTS (
    SELECT 1 FROM (VALUES ('documents'),('contracts'),('ledger'),('physical')) families(bucket)
     CROSS JOIN LATERAL jsonb_array_elements(p_series->bucket) r(item)
    WHERE item->>'company_id' IS NULL OR (item->>'company_id')::uuid::text <> item->>'company_id'
       OR (bucket <> 'physical' AND (jsonb_typeof(item->'number') IS DISTINCT FROM 'number'
               OR NOT coalesce(item->>'number' ~ '^[1-9][0-9]{0,9}$',false)
               OR (item->>'number')::numeric > 2147483647))
       OR (bucket = 'documents' AND (
            NOT coalesce(item->>'doc_type' ~ '^[a-z_]+$',false)
            OR jsonb_typeof(item->'year') IS DISTINCT FROM 'number'
            OR NOT coalesce(item->>'year' ~ '^[0-9]{4}$',false)
            OR (item ? 'provisional' AND (item->'provisional' IS DISTINCT FROM 'true'::jsonb
                OR item->>'doc_type' NOT IN ('sales_invoice','sales_credit_note')))))
       OR (bucket = 'contracts' AND (
            NOT coalesce(item->>'family' IN ('service_orders','contract_amendments','attachements','decomptes'),false)
            OR item->>'contract_id' IS NULL OR (item->>'contract_id')::uuid::text <> item->>'contract_id'
            OR (item->>'number')::numeric > CASE item->>'family'
               WHEN 'service_orders' THEN 100000 WHEN 'contract_amendments' THEN 1000 ELSE 10000 END))
       OR (bucket = 'ledger' AND (NOT coalesce(item->>'journal' IN ('VT','AC','BQ','CS','ST','OD','AN'),false)
            OR NOT coalesce(item->>'fiscal_start' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$',false)
            OR (item->>'fiscal_start')::date IS NULL))
       OR (bucket = 'physical' AND (
            NOT coalesce(item->>'kind' IN ('cheque','lcn'),false)
            OR item->>'bank_account_id' IS NULL OR (item->>'bank_account_id')::uuid::text <> item->>'bank_account_id'
            OR item->>'series' IS NULL OR length(item->>'series') > 40 OR btrim(item->>'series') <> item->>'series'
            OR jsonb_typeof(item->'number') IS DISTINCT FROM 'string'
            OR jsonb_typeof(item->'first_number') IS DISTINCT FROM 'string'
            OR jsonb_typeof(item->'last_number') IS DISTINCT FROM 'string'
            OR NOT coalesce(item->>'number' ~ '^(0|[1-9][0-9]*)$',false)
            OR NOT coalesce(item->>'first_number' ~ '^(0|[1-9][0-9]*)$',false)
            OR NOT coalesce(item->>'last_number' ~ '^(0|[1-9][0-9]*)$',false)
            OR (item->>'last_number')::numeric - (item->>'first_number')::numeric NOT BETWEEN 0 AND 499
            OR (item->>'number')::numeric NOT BETWEEN (item->>'first_number')::numeric AND (item->>'last_number')::numeric))
  ) OR EXISTS (
    SELECT 1 FROM numbering_register.scopes(p_series) s GROUP BY family,scope HAVING count(*)>1
  ) THEN RAISE EXCEPTION 'numbering_register_invalid_series'; END IF;
END
$$;
REVOKE ALL ON FUNCTION numbering_register.scopes(jsonb), numbering_register.validate_scopes(jsonb, boolean)
  FROM PUBLIC, app_owner, app_user, app_auth;

CREATE FUNCTION app.numbering_register_resume(
  p_register jsonb, p_counters jsonb, p_lower_bound_only boolean DEFAULT false,
  p_source_last_alive_at timestamptz DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  w numbering_register.writer;
  chosen_target jsonb;
  info jsonb;
  digest bytea;
  dump_series jsonb;
  evidence jsonb := p_register->'series';
  checked_series jsonb := p_counters->'series';
  source_generation uuid;
  source_ancestors uuid[];
  source_chain uuid[];
  archived_position integer;
  dump_at timestamptz;
  register_at timestamptz;
  last_alive_at timestamptz;
  on_time boolean := false;
  retired_ids uuid[] := '{}';
  blocked_retirement uuid;
  lower_scope jsonb;
  touched_book record;
  result_generation uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(17401206, 1267);
  SELECT * INTO STRICT w FROM numbering_register.writer WHERE singleton FOR UPDATE;
  IF p_source_last_alive_at IS NOT NULL AND NOT isfinite(p_source_last_alive_at) THEN
    RAISE EXCEPTION 'numbering_register_invalid_source_last_alive';
  END IF;
  digest := sha256(convert_to(jsonb_build_object(
    'register',p_register - 'observedAt','counters',p_counters,'lower_bound_only',p_lower_bound_only,
    'source_last_alive_at',p_source_last_alive_at AT TIME ZONE 'UTC')::text,'UTF8'));
  IF to_regnamespace('numbering_recovery_hold') IS NULL THEN
    IF w.sealed_register IS NULL AND w.recovered_digest = digest THEN RETURN w.recovered_target; END IF;
    RAISE EXCEPTION 'numbering_register_target_requires_hold';
  END IF;
  IF to_regclass('numbering_recovery_hold.challenge') IS NULL THEN
    RAISE EXCEPTION 'numbering_register_target_challenge_required';
  END IF;
  info := app.numbering_register_restore_info();
  dump_at := (info->>'dumpAt')::timestamptz;
  -- The verified dump itself is a lower bound on the source's last known activity.
  last_alive_at := greatest(dump_at,p_source_last_alive_at);
  chosen_target := app.numbering_register_target();
  result_generation := (chosen_target->>'target')::uuid;
  source_chain := array_append(w.ancestors,w.generation);
  IF p_register IS NOT NULL THEN
    IF NOT w.lineage_from_backup THEN RAISE EXCEPTION 'numbering_register_backup_has_no_active_lineage'; END IF;
    IF jsonb_typeof(p_register->'ancestors') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'numbering_register_wrong_terminal';
    END IF;
    source_generation := (p_register->>'generation')::uuid;
    SELECT coalesce(array_agg(value::uuid ORDER BY position),'{}') INTO source_ancestors
      FROM jsonb_array_elements_text(p_register->'ancestors') WITH ORDINALITY a(value,position);
    source_chain := array_append(source_ancestors,source_generation);
    archived_position := array_position(source_chain,w.generation);
    IF p_register IS DISTINCT FROM jsonb_build_object(
        'version',2,'lineage',w.lineage,'generation',source_generation,'ancestors',source_ancestors,
        'terminal',(p_register->>'terminal')::boolean,
        'target',CASE WHEN (p_register->>'terminal')::boolean THEN chosen_target ELSE NULL END,
        'observedAt',p_register->'observedAt','revision',p_register->'revision','series',evidence)
       OR jsonb_typeof(p_register->'terminal') IS DISTINCT FROM 'boolean'
       OR NOT coalesce(numbering_register.valid_ancestry(source_ancestors,source_generation),false)
       OR archived_position IS NULL OR source_chain[1:archived_position-1] IS DISTINCT FROM w.ancestors
       OR result_generation = ANY(source_chain)
       OR jsonb_typeof(p_register->'revision') IS DISTINCT FROM 'string'
       OR NOT coalesce(p_register->>'revision' ~ '^[1-9][0-9]{0,18}$',false)
       OR NOT coalesce(p_register->>'observedAt' ~
          '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$',false) THEN
      RAISE EXCEPTION 'numbering_register_wrong_terminal';
    END IF;
    -- The legacy transport carries authenticated floors but has no publication timestamp.
    register_at := nullif(p_register->>'observedAt','1970-01-01T00:00:00.000Z')::timestamptz;
    on_time := NOT coalesce(p_lower_bound_only,true)
           AND register_at IS NOT NULL
           AND register_at >= dump_at
           AND register_at >= last_alive_at - interval '15 minutes';
    PERFORM numbering_register.validate_scopes(evidence,false);
    IF evidence ? 'retiredTestCompanies' THEN
      IF jsonb_typeof(evidence->'retiredTestCompanies') IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'numbering_register_invalid_series';
      END IF;
      SELECT coalesce(array_agg(value::uuid ORDER BY position),'{}') INTO retired_ids
        FROM jsonb_array_elements_text(evidence->'retiredTestCompanies') WITH ORDINALITY r(value,position);
      IF cardinality(retired_ids) <> (SELECT count(DISTINCT id) FROM unnest(retired_ids) r(id)) OR
         evidence->'retiredTestCompanies' <> to_jsonb(retired_ids) THEN
        RAISE EXCEPTION 'numbering_register_invalid_series';
      END IF;
    END IF;
  END IF;
  IF NOT on_time AND p_counters IS NULL THEN RAISE EXCEPTION 'numbering_register_checked_counters_required'; END IF;
  IF p_counters IS NOT NULL THEN
    IF p_counters IS DISTINCT FROM jsonb_build_object('version',2,'target',chosen_target,
       'checkedIssuedDocuments',true,'checkedPhysicalBooks',true,'series',checked_series) THEN
      RAISE EXCEPTION 'numbering_register_invalid_checked_counters';
    END IF;
    PERFORM numbering_register.validate_scopes(checked_series,true);
  END IF;

  IF EXISTS (SELECT 1 FROM public.companies c WHERE c.id = ANY(retired_ids) AND NOT EXISTS (
      SELECT 1 FROM app.test_companies t WHERE t.company_id = c.id
           AND right(c.name,length('(copie test)')) = '(copie test)'
  )) THEN RAISE EXCEPTION 'numbering_register_retired_identity_conflict'; END IF;
  SELECT c.id INTO blocked_retirement FROM public.companies c WHERE c.id = ANY(retired_ids) ORDER BY c.id LIMIT 1;
  IF FOUND THEN RAISE EXCEPTION 'numbering_register_delete_retired_test_company' USING
    DETAIL = blocked_retirement::text,
    HINT = 'Run the existing delete-test-company command for this registered test copy, then retry.';
  END IF;
  INSERT INTO numbering_register.retired_test_companies(company_id)
  SELECT id FROM unnest(retired_ids) r(id) ON CONFLICT DO NOTHING;
  IF EXISTS (
    SELECT 1 FROM (
      SELECT company_id FROM numbering_register.scopes(evidence)
      UNION ALL SELECT company_id FROM numbering_register.scopes(checked_series)
    ) supplied JOIN numbering_register.retired_test_companies r USING (company_id)
  ) THEN RAISE EXCEPTION 'numbering_register_invalid_series'; END IF;

  dump_series := numbering_register.export_series();
  CREATE TEMP TABLE numbering_recovery_plan ON COMMIT DROP AS
    WITH all_scopes AS (
      SELECT 'dump' AS source,s.* FROM numbering_register.scopes(dump_series) s
      UNION ALL SELECT 'register',s.* FROM numbering_register.scopes(evidence) s
      UNION ALL SELECT 'file',s.* FROM numbering_register.scopes(checked_series) s
    )
    SELECT family,scope,company_id,
           coalesce(max(number) FILTER (WHERE source='dump'),empty_floor) AS dump_floor,
           greatest(max(number) FILTER (WHERE source<>'file'),empty_floor) AS known_floor,
           max(number) FILTER (WHERE source='file') AS file_floor,
           max(number) AS restart_floor,
           bool_or(NOT provisional) AS issued
      FROM all_scopes GROUP BY family,scope,company_id,empty_floor;
  SELECT scope INTO lower_scope FROM pg_temp.numbering_recovery_plan
   WHERE file_floor < known_floor LIMIT 1;
  IF FOUND THEN RAISE EXCEPTION 'numbering_register_counters_lower_known_floor' USING DETAIL = lower_scope::text; END IF;
  IF NOT on_time THEN
    SELECT scope INTO lower_scope FROM pg_temp.numbering_recovery_plan
     WHERE issued AND file_floor IS NULL LIMIT 1;
    IF FOUND THEN RAISE EXCEPTION 'numbering_register_counters_incomplete' USING DETAIL = lower_scope::text; END IF;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_temp.numbering_recovery_plan p JOIN public.contracts c ON c.id=(p.scope->>'contract_id')::uuid
     WHERE p.family='contracts' AND c.company_id<>p.company_id
  ) OR EXISTS (
    SELECT 1 FROM pg_temp.numbering_recovery_plan p JOIN public.bank_accounts b ON b.id=(p.scope->>'bank_account_id')::uuid
     WHERE p.family='physical' AND b.company_id<>p.company_id
  ) THEN RAISE EXCEPTION 'numbering_register_scope_company_conflict'; END IF;

  UPDATE numbering_register.writer SET applying_xid = pg_current_xact_id() WHERE singleton;
  INSERT INTO numbering_register.document_floors AS f (company_id, doc_type, year, number)
  SELECT company_id,scope->>'doc_type',(scope->>'year')::int,restart_floor::int
    FROM pg_temp.numbering_recovery_plan WHERE family='documents' AND issued
  ON CONFLICT (company_id,doc_type,year) DO UPDATE SET number=greatest(f.number,EXCLUDED.number);

  INSERT INTO public.document_counters AS d (company_id,doc_type,year,last_number)
  SELECT p.company_id,p.scope->>'doc_type',(p.scope->>'year')::int,p.restart_floor::int
    FROM pg_temp.numbering_recovery_plan p JOIN public.companies c ON c.id=p.company_id
   WHERE p.family='documents'
  ON CONFLICT (company_id,doc_type,year) DO UPDATE SET last_number=EXCLUDED.last_number
   WHERE d.last_number<EXCLUDED.last_number;

  INSERT INTO numbering_register.contract_floors AS f (company_id,family,contract_id,number)
  SELECT company_id,scope->>'family',(scope->>'contract_id')::uuid,restart_floor::int
    FROM pg_temp.numbering_recovery_plan WHERE family='contracts'
  ON CONFLICT (company_id,family,contract_id) DO UPDATE SET number=greatest(f.number,EXCLUDED.number);

  INSERT INTO numbering_register.ledger_numbers AS f (company_id,journal,fiscal_start,number)
  SELECT company_id,scope->>'journal',(scope->>'fiscal_start')::date,restart_floor::int
    FROM pg_temp.numbering_recovery_plan WHERE family='ledger'
  ON CONFLICT (company_id,journal,fiscal_start) DO UPDATE SET number=greatest(f.number,EXCLUDED.number);

  INSERT INTO numbering_register.physical_numbers AS f (company_id,bank_account_id,kind,series,first_number,last_number,number)
  SELECT company_id,(scope->>'bank_account_id')::uuid,scope->>'kind',scope->>'series',
         (scope->>'first_number')::numeric,(scope->>'last_number')::numeric,restart_floor
    FROM pg_temp.numbering_recovery_plan WHERE family='physical'
  ON CONFLICT (company_id,bank_account_id,kind,series,first_number,last_number)
  DO UPDATE SET number=greatest(f.number,EXCLUDED.number);

  FOR touched_book IN
    WITH blocked AS (
      UPDATE public.instrument_leaves l SET state='recovery_blocked'
       WHERE l.state IN ('free','reserved','printing','printed') AND EXISTS (
         SELECT 1 FROM numbering_register.physical_numbers f
          WHERE (f.company_id,f.bank_account_id,f.kind,f.series) = (l.company_id,l.bank_account_id,l.kind,l.series)
            AND l.number::numeric BETWEEN f.first_number AND f.number
       ) RETURNING l.company_id,l.book_id
    ) SELECT DISTINCT company_id,book_id FROM blocked
  LOOP
    PERFORM app._cheque_refresh_book(touched_book.company_id,touched_book.book_id);
  END LOOP;

  INSERT INTO numbering_register.recovery_audit
    (target,family,scope,company_id,dump_floor,restart_floor,gap,register_published_at,source_last_alive_at,reason)
  SELECT result_generation,family,scope,company_id,dump_floor,restart_floor,restart_floor-dump_floor,
         register_at,last_alive_at,'reprise après restauration'
    FROM pg_temp.numbering_recovery_plan
  UNION ALL
  SELECT result_generation,'recovery','{}',NULL,0,0,0,register_at,last_alive_at,'reprise après restauration';

  INSERT INTO public.audit_log(company_id,table_name,row_id,action,old_row,new_row)
  SELECT a.company_id,'numbering_recovery',a.target::text || ':' || a.family || ':' || a.scope::text,'insert',
         jsonb_build_object('dump_floor',a.dump_floor),
         jsonb_build_object('reason',a.reason,'family',a.family,'scope',a.scope,'dump_floor',a.dump_floor,
                            'restart_floor',a.restart_floor,'gap',a.gap,
                            'register_published_at',numbering_register.utc_iso(a.register_published_at),
                            'source_last_alive_at',numbering_register.utc_iso(a.source_last_alive_at))
    FROM numbering_register.recovery_audit a JOIN public.companies c ON c.id=a.company_id
   WHERE a.target=result_generation;

  UPDATE numbering_register.writer
     SET generation=result_generation, ancestors=source_chain, lineage_from_backup=true, restored_context=info,
         recovered_target=chosen_target, recovered_digest=digest, applying_xid=NULL WHERE singleton;
  DROP TABLE numbering_recovery_hold.challenge;
  DROP TABLE numbering_recovery_hold.context;
  DROP SCHEMA numbering_recovery_hold;
  RETURN chosen_target;
END
$$;
REVOKE ALL ON FUNCTION app.numbering_register_resume(jsonb, jsonb, boolean, timestamptz) FROM PUBLIC, app_owner, app_user, app_auth;

-- Older callers can still apply a properly authenticated, explicitly sealed compact terminal.
CREATE FUNCTION app.numbering_register_apply(p_register jsonb, p_source_last_alive_at timestamptz DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF p_register->'terminal' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'numbering_register_wrong_terminal'; END IF;
  RETURN app.numbering_register_resume(p_register,NULL,false,p_source_last_alive_at);
END
$$;
REVOKE ALL ON FUNCTION app.numbering_register_apply(jsonb, timestamptz) FROM PUBLIC, app_owner, app_user, app_auth;

-- The previous unauthenticated handshake is never allowed to fence a writer.
CREATE FUNCTION app.numbering_register_seal(p_legacy_target jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'numbering_register_invalid_seal_authorization';
END
$$;
REVOKE ALL ON FUNCTION app.numbering_register_seal(jsonb) FROM PUBLIC, app_owner, app_user, app_auth;

CREATE FUNCTION app._recovery_contract_raise_number() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE floor integer;
BEGIN
  SELECT f.number INTO floor FROM numbering_register.contract_floors f
   WHERE f.company_id = NEW.company_id AND f.family = TG_TABLE_NAME AND f.contract_id = NEW.contract_id;
  NEW.number := greatest(NEW.number, floor + 1);
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app._recovery_contract_raise_number() FROM PUBLIC, app_user, app_auth;
DO $contract_triggers$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['service_orders','contract_amendments','attachements','decomptes'] LOOP
    EXECUTE format('CREATE TRIGGER zz_recovery_contract_floor BEFORE INSERT ON public.%I
      FOR EACH ROW EXECUTE FUNCTION app._recovery_contract_raise_number()', relation);
  END LOOP;
END
$contract_triggers$;

-- Trusted internal allocators pass the same explicit tenant, journal and year as their write.
-- A maintenance transaction can allocate with no app.company_id session setting.
CREATE FUNCTION app._recovery_ledger_floor(p_company uuid, p_journal uuid, p_year uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce((SELECT max(r.number)
                    FROM numbering_register.ledger_numbers r
                    JOIN public.ledger_journals j ON (j.company_id,j.code) = (r.company_id,r.journal)
                    JOIN public.fiscal_years y ON (y.company_id,y.start_date) = (r.company_id,r.fiscal_start)
                   WHERE r.company_id = p_company AND j.id = p_journal AND y.id = p_year), 0)
$$;
REVOKE ALL ON FUNCTION app._recovery_ledger_floor(uuid, uuid, uuid) FROM PUBLIC, app_user, app_auth;
GRANT EXECUTE ON FUNCTION app._recovery_ledger_floor(uuid, uuid, uuid) TO app_owner;

-- Reject numbers in the reserved interval even when a write bypasses the normal allocator.
-- The compact register cannot certify which underlying postings held the numbers.
CREATE FUNCTION app._recovery_check_ledger_numbers() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM numbering_register.ledger_numbers r
      JOIN public.ledger_journals j ON (j.company_id,j.code) = (r.company_id,r.journal)
      JOIN public.fiscal_years y ON (y.company_id,y.start_date) = (r.company_id,r.fiscal_start)
      JOIN recovery_ledger_rows n
        ON (n.company_id,n.journal_id,n.fiscal_year_id) = (r.company_id,j.id,y.id)
     WHERE n.number <= r.number
  ) THEN RAISE EXCEPTION 'number_taken'; END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app._recovery_check_ledger_numbers() FROM PUBLIC, app_owner, app_user, app_auth;
CREATE TRIGGER zz_recovery_ledger_number_insert
  AFTER INSERT ON public.ledger_entries REFERENCING NEW TABLE AS recovery_ledger_rows
  FOR EACH STATEMENT EXECUTE FUNCTION app._recovery_check_ledger_numbers();
CREATE TRIGGER zz_recovery_ledger_number_update
  AFTER UPDATE ON public.ledger_entries REFERENCING NEW TABLE AS recovery_ledger_rows
  FOR EACH STATEMENT EXECUTE FUNCTION app._recovery_check_ledger_numbers();

ALTER TABLE public.instrument_leaves DROP CONSTRAINT instrument_leaves_state_check;
ALTER TABLE public.instrument_leaves ADD CONSTRAINT instrument_leaves_state_check
  CHECK (state IN ('free','reserved','printing','printed','used','spoiled','lost','recovery_blocked'));

CREATE FUNCTION app._recovery_block_leaf_on_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM numbering_register.physical_numbers n
             WHERE (n.company_id,n.bank_account_id,n.kind,n.series) =
                   (NEW.company_id,NEW.bank_account_id,NEW.kind,NEW.series)
               AND NEW.number::numeric BETWEEN n.first_number AND n.number) THEN
    NEW.state := 'recovery_blocked';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app._recovery_block_leaf_on_insert() FROM PUBLIC, app_user, app_auth;
CREATE TRIGGER zz_recovery_block_leaf BEFORE INSERT ON public.instrument_leaves
  FOR EACH ROW EXECUTE FUNCTION app._recovery_block_leaf_on_insert();

-- Restated from 0308_ledger_periods.sql:468; only the restored journal floor, computed once per journal, is new.
CREATE OR REPLACE FUNCTION app._ledger_number_period(p_company uuid, p_period_id uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_per public.fiscal_periods;
    v_n   integer;
  BEGIN
    SELECT * INTO v_per FROM public.fiscal_periods p WHERE p.company_id = p_company AND p.id = p_period_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    WITH todo AS (
      SELECT e.id, e.journal_id,
             row_number() OVER (PARTITION BY e.journal_id ORDER BY e.entry_date, e.seq) AS rn
        FROM public.ledger_entries e
       WHERE e.company_id = p_company AND e.entry_date BETWEEN v_per.start_date AND v_per.end_date AND e.number IS NULL
    ), base AS MATERIALIZED (
      SELECT t.journal_id, greatest(coalesce(max(x.number), 0),
             app._recovery_ledger_floor(p_company, t.journal_id, v_per.fiscal_year_id)) AS m
        FROM (SELECT DISTINCT journal_id FROM todo) t
        LEFT JOIN public.ledger_entries x
          ON x.company_id = p_company AND x.journal_id = t.journal_id
         AND x.fiscal_year_id = v_per.fiscal_year_id AND x.number IS NOT NULL
       GROUP BY t.journal_id
    ), upd AS (
      UPDATE public.ledger_entries e
         SET number = b.m + t.rn, fiscal_year_id = v_per.fiscal_year_id
        FROM todo t JOIN base b ON b.journal_id = t.journal_id
       WHERE e.company_id = p_company AND e.id = t.id
      RETURNING 1
    )
    SELECT count(*)::integer INTO v_n FROM upd;
    RETURN v_n;
  END
  $$;
ALTER FUNCTION app._ledger_number_period(uuid, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ledger_number_period(uuid, uuid) FROM PUBLIC;

-- Restated from 0300_ledger_core.sql:485; only the restored journal floor for immediate closing numbers is new.
CREATE OR REPLACE FUNCTION app._ledger_post(
  p_company uuid, p_journal text, p_date date, p_doc_date date, p_origin text,
  p_source_type text, p_source_id uuid, p_source_event text, p_label text, p_lines jsonb, p_late text
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_set      public.ledger_settings;
    v_existing public.ledger_source_events;
    v_net      jsonb;
    v_dr       bigint;
    v_cr       bigint;
    v_bad      integer;
    v_journal  uuid;
    v_d        date := p_date;
    v_period   uuid;
    v_pstatus  text;
    v_pend     date;
    v_year     uuid;
    v_ystatus  text;
    v_ystart   date;
    v_orig_ys  date;
    v_crossed  boolean := false;
    v_entry    uuid;
    v_n        integer := 0;
  BEGIN
    IF p_company IS NULL OR p_date IS NULL OR p_source_type IS NULL OR p_source_id IS NULL OR p_source_event IS NULL
       OR p_journal IS NULL OR p_origin IS NULL OR jsonb_typeof(p_lines) IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_late IS NULL OR p_late NOT IN ('refuse', 'slide', 'closing') OR (p_late = 'closing' AND p_origin NOT IN ('closing', 'carry_forward', 'accrual', 'opening', 'month_end')) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    -- Locks (plan lock rule): the company's switch row, FOR SHARE.
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = p_company FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    -- The same source event again: the first answer stands.
    SELECT * INTO v_existing FROM public.ledger_source_events e
     WHERE e.company_id = p_company AND e.source_type = p_source_type AND e.source_id = p_source_id AND e.source_event = p_source_event;
    IF FOUND THEN
      RETURN v_existing.entry_id;
    END IF;

    -- Merge identical lines (same account and tags), net debit against credit, drop zeros.
    IF EXISTS (
      SELECT 1 FROM jsonb_to_recordset(p_lines) AS x (account_id uuid, debit bigint, credit bigint)
       WHERE x.account_id IS NULL OR coalesce(x.debit, 0) < 0 OR coalesce(x.credit, 0) < 0
    ) THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    SELECT jsonb_agg(to_jsonb(r) ORDER BY r.first_ord) INTO v_net
      FROM (
        SELECT x.account_id, x.customer_id, x.supplier_id, x.project_id, x.cash_register_id, x.vat_rate_bp,
               (array_agg(x.label ORDER BY el.ord))[1] AS label,
               sum(coalesce(x.debit, 0)) - sum(coalesce(x.credit, 0)) AS net,
               sum(x.vat_base) AS vat_base,
               min(el.ord) AS first_ord
          FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS el (elem, ord),
               LATERAL jsonb_to_record(el.elem) AS x
                 (account_id uuid, debit bigint, credit bigint, label text, customer_id uuid, supplier_id uuid,
                  project_id uuid, cash_register_id uuid, vat_rate_bp integer, vat_base bigint)
         GROUP BY x.account_id, x.customer_id, x.supplier_id, x.project_id, x.cash_register_id, x.vat_rate_bp
        HAVING sum(coalesce(x.debit, 0)) - sum(coalesce(x.credit, 0)) <> 0
      ) r;

    IF v_net IS NULL THEN
      INSERT INTO public.ledger_source_events (company_id, source_type, source_id, source_event, entry_id, reason)
      VALUES (p_company, p_source_type, p_source_id, p_source_event, NULL, 'zero')
      ON CONFLICT (company_id, source_type, source_id, source_event) DO NOTHING;
      RETURN NULL;
    END IF;

    SELECT coalesce(sum(greatest(n.net, 0)), 0), coalesce(sum(greatest(-n.net, 0)), 0) INTO v_dr, v_cr
      FROM jsonb_to_recordset(v_net) AS n (net bigint);
    IF v_dr <> v_cr OR jsonb_array_length(v_net) < 2 THEN
      RAISE EXCEPTION 'unbalanced_entry';
    END IF;

    -- Accounts: same company, postable, partner on partner accounts.
    SELECT count(*) INTO v_bad
      FROM jsonb_to_recordset(v_net) AS n (account_id uuid, customer_id uuid, supplier_id uuid)
      LEFT JOIN public.ledger_accounts a ON a.company_id = p_company AND a.id = n.account_id
     WHERE a.id IS NULL;
    IF v_bad > 0 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT count(*) INTO v_bad
      FROM jsonb_to_recordset(v_net) AS n (account_id uuid)
      JOIN public.ledger_accounts a ON a.company_id = p_company AND a.id = n.account_id
     WHERE a.is_group OR NOT a.active;
    IF v_bad > 0 THEN
      RAISE EXCEPTION 'account_not_postable';
    END IF;
    SELECT count(*) INTO v_bad
      FROM jsonb_to_recordset(v_net) AS n (account_id uuid, customer_id uuid, supplier_id uuid)
      JOIN public.ledger_accounts a ON a.company_id = p_company AND a.id = n.account_id
     WHERE (a.partner_kind = 'customer' AND n.customer_id IS NULL)
        OR (a.partner_kind = 'supplier' AND n.supplier_id IS NULL);
    IF v_bad > 0 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    SELECT j.id INTO v_journal FROM public.ledger_journals j WHERE j.company_id = p_company AND j.code = p_journal;
    IF v_journal IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    -- Date: never before books_start; a locked month refuses or slides to the first open day.
    IF v_set.books_start IS NOT NULL AND v_d < v_set.books_start THEN
      IF p_late = 'slide' THEN
        v_d := v_set.books_start;
      ELSE
        RAISE EXCEPTION 'period_locked';
      END IF;
    END IF;
    LOOP
      v_n := v_n + 1;
      IF v_n > 60 THEN
        RAISE EXCEPTION 'period_locked';
      END IF;
      v_period := app._ledger_ensure_period(p_company, v_d);
      IF v_period IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      SELECT p.status, p.end_date, p.fiscal_year_id, y.status, y.start_date
        INTO v_pstatus, v_pend, v_year, v_ystatus, v_ystart
        FROM public.fiscal_periods p
        JOIN public.fiscal_years y ON y.company_id = p.company_id AND y.id = p.fiscal_year_id
       WHERE p.company_id = p_company AND p.id = v_period;
      EXIT WHEN v_pstatus = 'open' OR p_late = 'closing';
      IF p_late = 'slide' THEN
        v_d := v_pend + 1;
      ELSIF v_ystatus = 'closed' THEN
        RAISE EXCEPTION 'year_closed';
      ELSE
        RAISE EXCEPTION 'period_locked';
      END IF;
    END LOOP;
    -- One fiscal-period row, FOR SHARE (a lock / close in flight finishes first or waits).
    PERFORM 1 FROM public.fiscal_periods p WHERE p.company_id = p_company AND p.id = v_period FOR SHARE;
    IF v_d <> p_date THEN
      v_orig_ys := app._ledger_year_start(v_set.fiscal_start_month, p_date);
      v_crossed := v_orig_ys <> v_ystart;
    END IF;

    INSERT INTO public.ledger_entries AS e (company_id, journal_id, entry_date, doc_date, origin, source_type, source_id,
                                            source_event, label, crossed_year, total_centimes, created_by)
    VALUES (p_company, v_journal, v_d, coalesce(p_doc_date, p_date), p_origin, p_source_type, p_source_id,
            p_source_event, left(coalesce(p_label, ''), 500), v_crossed, v_dr,
            (SELECT m.user_id FROM public.memberships m WHERE m.company_id = p_company AND m.user_id = app.current_user_id()))
    ON CONFLICT (company_id, source_type, source_id, source_event) DO NOTHING
    RETURNING e.id INTO v_entry;
    IF v_entry IS NULL THEN
      -- A concurrent writer got there first and has committed: its answer stands.
      SELECT e.entry_id INTO v_entry FROM public.ledger_source_events e
       WHERE e.company_id = p_company AND e.source_type = p_source_type AND e.source_id = p_source_id AND e.source_event = p_source_event;
      RETURN v_entry;
    END IF;

    -- All lines in ONE statement (the statement trigger checks the balance).
    INSERT INTO public.ledger_lines (company_id, entry_id, line_no, account_id, debit_centimes, credit_centimes, label,
                                     customer_id, supplier_id, project_id, cash_register_id, vat_rate_bp, vat_base_centimes, entry_date)
    SELECT p_company, v_entry, (row_number() OVER (ORDER BY n.first_ord))::integer, n.account_id,
           greatest(n.net, 0), greatest(-n.net, 0), left(coalesce(n.label, ''), 500),
           n.customer_id, n.supplier_id, n.project_id, n.cash_register_id, n.vat_rate_bp, n.vat_base, v_d
      FROM jsonb_to_recordset(v_net) AS n (account_id uuid, customer_id uuid, supplier_id uuid, project_id uuid,
                                           cash_register_id uuid, vat_rate_bp integer, label text, net bigint,
                                           vat_base bigint, first_ord bigint);

    INSERT INTO public.ledger_source_events (company_id, source_type, source_id, source_event, entry_id, reason)
    VALUES (p_company, p_source_type, p_source_id, p_source_event, v_entry, 'posted');

    IF p_late = 'closing' THEN
      -- Year-close entries are numbered at once, in the journal and year of their date (the closing
      -- function holds the year row FOR UPDATE, so two of them never race for a number).
      UPDATE public.ledger_entries e
         SET number = (SELECT greatest(coalesce(max(x.number), 0), app._recovery_ledger_floor(p_company, v_journal, v_year)) + 1
                         FROM public.ledger_entries x
                        WHERE x.company_id = p_company AND x.journal_id = v_journal AND x.fiscal_year_id = v_year),
             fiscal_year_id = v_year
       WHERE e.company_id = p_company AND e.id = v_entry;
    END IF;
    RETURN v_entry;
  END
  $$;
ALTER FUNCTION app._ledger_post(uuid, text, date, date, text, text, uuid, text, text, jsonb, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ledger_post(uuid, text, date, date, text, text, uuid, text, text, jsonb, text) FROM PUBLIC;

-- Restated from 0308_ledger_periods.sql:510; only the restored journal floor for immediate reversal numbers is new.
CREATE OR REPLACE FUNCTION app._ledger_reverse_entry(p_company uuid, p_entry uuid, p_source_type text, p_source_id uuid, p_source_event text,
                                          p_label text, p_number_if_numbered boolean) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    o      public.ledger_entries;
    v_new  uuid;
    v_year uuid;
  BEGIN
    SELECT * INTO o FROM public.ledger_entries e WHERE e.company_id = p_company AND e.id = p_entry;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT x.id INTO v_new FROM public.ledger_entries x WHERE x.company_id = p_company AND x.reverses_id = p_entry;
    IF FOUND THEN
      RETURN v_new;
    END IF;
    INSERT INTO public.ledger_entries (company_id, journal_id, entry_date, doc_date, origin, source_type, source_id, source_event,
                                       label, reverses_id, crossed_year, total_centimes, created_by)
    VALUES (p_company, o.journal_id, o.entry_date, o.doc_date, o.origin, p_source_type, p_source_id, p_source_event,
            left(coalesce(p_label, ''), 500), o.id, false, o.total_centimes,
            (SELECT m.user_id FROM public.memberships m WHERE m.company_id = p_company AND m.user_id = app.current_user_id()))
    RETURNING id INTO v_new;
    INSERT INTO public.ledger_lines (company_id, entry_id, line_no, account_id, debit_centimes, credit_centimes, label, customer_id,
                                     supplier_id, project_id, cash_register_id, vat_rate_bp, vat_base_centimes, entry_date)
    SELECT l.company_id, v_new, l.line_no, l.account_id, l.credit_centimes, l.debit_centimes, l.label, l.customer_id,
           l.supplier_id, l.project_id, l.cash_register_id, l.vat_rate_bp, l.vat_base_centimes, l.entry_date
      FROM public.ledger_lines l WHERE l.company_id = p_company AND l.entry_id = o.id;
    INSERT INTO public.ledger_source_events (company_id, source_type, source_id, source_event, entry_id, reason)
    VALUES (p_company, p_source_type, p_source_id, p_source_event, v_new, 'posted');
    IF p_number_if_numbered AND o.number IS NOT NULL THEN
      v_year := o.fiscal_year_id;
      UPDATE public.ledger_entries e
         SET number = (SELECT greatest(coalesce(max(x.number), 0), app._recovery_ledger_floor(p_company, o.journal_id, v_year)) + 1
                         FROM public.ledger_entries x
                        WHERE x.company_id = p_company AND x.journal_id = o.journal_id AND x.fiscal_year_id = v_year),
             fiscal_year_id = v_year
       WHERE e.company_id = p_company AND e.id = v_new;
    END IF;
    RETURN v_new;
  END
  $$;
ALTER FUNCTION app._ledger_reverse_entry(uuid, uuid, text, uuid, text, text, boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ledger_reverse_entry(uuid, uuid, text, uuid, text, text, boolean) FROM PUBLIC;

-- Record successful allocations in the same transaction as the counter and its business row.
-- app.next_document_number is private to trusted business writers and remains SECURITY INVOKER.
CREATE FUNCTION numbering_register.record_invoice_issue(p_company uuid, p_doc_type text, p_year integer, p_number integer)
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  INSERT INTO numbering_register.document_floors AS dst (company_id,doc_type,year,number)
  VALUES (p_company,p_doc_type,p_year,p_number)
  ON CONFLICT (company_id,doc_type,year) DO UPDATE SET number = EXCLUDED.number
   WHERE dst.number < EXCLUDED.number;
  IF NOT FOUND THEN RAISE EXCEPTION 'number_taken'; END IF;
  RETURN p_number;
END
$$;
REVOKE ALL ON FUNCTION numbering_register.record_invoice_issue(uuid, text, integer, integer) FROM PUBLIC, app_user, app_auth;
GRANT EXECUTE ON FUNCTION numbering_register.record_invoice_issue(uuid, text, integer, integer) TO app_owner;

CREATE FUNCTION numbering_register.document_floor(p_company uuid,p_doc_type text,p_year integer) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce((SELECT number FROM numbering_register.document_floors
                    WHERE (company_id,doc_type,year)=(p_company,p_doc_type,p_year)),0)
$$;
REVOKE ALL ON FUNCTION numbering_register.document_floor(uuid,text,integer) FROM PUBLIC, app_user, app_auth;
GRANT EXECUTE ON FUNCTION numbering_register.document_floor(uuid,text,integer) TO app_owner;

-- Restated from 0003_numbering.sql:22; only reserving recovered floors and recording FA/AV allocations are new.
CREATE OR REPLACE FUNCTION app.next_document_number(p_company_id uuid, p_doc_type text, p_year integer) RETURNS integer
  LANGUAGE sql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
    WITH allocated AS (
      INSERT INTO public.document_counters AS dc (company_id, doc_type, year, last_number)
      VALUES (p_company_id, p_doc_type, p_year, numbering_register.document_floor(p_company_id,p_doc_type,p_year) + 1)
      ON CONFLICT (company_id, doc_type, year)
      DO UPDATE SET last_number = greatest(dc.last_number + 1, EXCLUDED.last_number)
      RETURNING dc.last_number
    )
    SELECT CASE WHEN p_doc_type IN ('sales_invoice','sales_credit_note')
           THEN numbering_register.record_invoice_issue(p_company_id, p_doc_type, p_year, last_number)
           ELSE last_number END FROM allocated
  $$;
ALTER FUNCTION app.next_document_number(uuid, text, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.next_document_number(uuid, text, integer) FROM PUBLIC;

-- Restated from 1162_invoice_start_number.sql:31; only checking the actual FA/AV floors is new.
CREATE OR REPLACE FUNCTION app.set_invoice_start_number(
  p_year integer,
  p_next_number integer,
  p_kind app.receivable_kind DEFAULT 'invoice'
) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_doc text;
    v_display text;
    v_max_opening_num integer;
    v_max_opening_ref text;
    v_warning jsonb := NULL;
  BEGIN
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    v_company := app.current_company_id();
    IF p_kind IS NULL OR p_kind NOT IN ('invoice', 'credit_note')
       OR p_year IS NULL OR p_year < 2000 OR p_year > 2100
       OR p_next_number IS NULL OR p_next_number < 1 OR p_next_number > 999999999 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    v_doc := CASE WHEN p_kind = 'invoice' THEN 'sales_invoice' ELSE 'sales_credit_note' END;

    -- Lock order matches app.post_invoice / app.post_credit_note (date guard -> counter).
    PERFORM 1 FROM public.document_date_guards g
     WHERE g.company_id = v_company AND g.doc_type = v_doc
     FOR SHARE;
    PERFORM 1 FROM public.document_counters dc
     WHERE dc.company_id = v_company AND dc.doc_type = v_doc
     ORDER BY dc.year
     FOR UPDATE;

    -- Cross-year lock: once ANY numbered document of this kind exists in ANY year, start number is locked forever.
    IF EXISTS (
      SELECT 1
        FROM public.invoices i
       WHERE i.company_id = v_company
         AND i.kind = p_kind
         AND i.number IS NOT NULL
    ) OR EXISTS (
      SELECT 1 FROM numbering_register.document_floors f
       WHERE f.company_id = v_company AND f.doc_type = v_doc
    ) THEN
      RAISE EXCEPTION 'already_decided';
    END IF;

    IF p_next_number = 1 THEN
      DELETE FROM public.document_counters dc
       WHERE dc.company_id = v_company AND dc.doc_type = v_doc AND dc.year = p_year;
    ELSE
      INSERT INTO public.document_counters (company_id, doc_type, year, last_number)
      VALUES (v_company, v_doc, p_year, p_next_number - 1)
      ON CONFLICT (company_id, doc_type, year)
      DO UPDATE SET last_number = excluded.last_number;
    END IF;

    -- Repeat the check AFTER acquiring the document_counters row lock via upsert/delete:
    -- if a concurrent first posting committed number 1 while we waited on the PK lock, this fresh
    -- READ COMMITTED snapshot sees it and rolls back our counter write (preventing a 1 -> N gap).
    IF EXISTS (
      SELECT 1
        FROM public.invoices i
       WHERE i.company_id = v_company
         AND i.kind = p_kind
         AND i.number IS NOT NULL
    ) OR EXISTS (
      SELECT 1 FROM numbering_register.document_floors f
       WHERE f.company_id = v_company AND f.doc_type = v_doc
    ) THEN
      RAISE EXCEPTION 'already_decided';
    END IF;

    v_display := app._company_display_number(p_kind, p_year, p_next_number);

    IF p_kind = 'invoice' THEN
      SELECT x.seq_num, x.opening_ref
        INTO v_max_opening_num, v_max_opening_ref
        FROM (
          SELECT substring(i.opening_ref FROM '([0-9]+)$')::integer AS seq_num,
                 i.opening_ref
            FROM public.invoices i
           WHERE i.company_id = v_company
             AND i.kind = 'opening'
             AND i.status = 'posted'
             AND i.opening_ref IS NOT NULL
             AND extract(year FROM i.invoice_date)::integer = p_year
             AND i.opening_ref ~ '[0-9]+$'
             AND length(substring(i.opening_ref FROM '([0-9]+)$')) <= 9
             AND substring(i.opening_ref FROM '([0-9]+)$')::integer >= 1
        ) x
       ORDER BY x.seq_num DESC, x.opening_ref DESC
       LIMIT 1;

      IF v_max_opening_num IS NOT NULL AND p_next_number <= v_max_opening_num THEN
        v_warning := jsonb_build_object(
          'code', 'below_opening_reference',
          'maxOpeningRef', v_max_opening_ref,
          'maxOpeningNumber', v_max_opening_num,
          'requestedNextNumber', p_next_number,
          'suggestedNextNumber', v_max_opening_num + 1
        );
      END IF;
    END IF;

    RETURN jsonb_build_object('displayNumber', v_display, 'warning', v_warning);
  END
  $$;
ALTER FUNCTION app.set_invoice_start_number(integer, integer, app.receivable_kind) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.set_invoice_start_number(integer, integer, app.receivable_kind) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_invoice_start_number(integer, integer, app.receivable_kind) TO app_user;

-- Restated from 0993_live_instrument_print.sql:210; only the permanent recovery block and its transaction-scoped transition are new.
CREATE OR REPLACE FUNCTION app._instrument_leaf_transition() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF (NEW.id,NEW.company_id,NEW.book_id,NEW.number,NEW.bank_account_id,NEW.kind,NEW.series)
       IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.book_id,OLD.number,OLD.bank_account_id,OLD.kind,OLD.series) THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  IF OLD.state IN ('used','spoiled','lost','recovery_blocked') AND NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'immutable_row'; END IF;
  IF OLD.print_answer IS NOT NULL AND (OLD.print_answer,OLD.print_answered_at,OLD.print_answered_by)
      IS DISTINCT FROM (NEW.print_answer,NEW.print_answered_at,NEW.print_answered_by) THEN RAISE EXCEPTION 'immutable_row'; END IF;
  IF OLD.state<>'free' AND NEW.reprint_reason IS DISTINCT FROM OLD.reprint_reason THEN RAISE EXCEPTION 'immutable_row'; END IF;
  NEW.sent_to_printer := OLD.sent_to_printer OR NEW.state IN ('printing','printed','used');
  IF NEW.state <> OLD.state AND NOT (
       (NEW.state = 'recovery_blocked' AND OLD.state IN ('free','reserved','printing','printed')
        AND app._numbering_register_is_applying())
    OR (OLD.state = 'free' AND NEW.state IN ('reserved','used','spoiled','lost'))
    OR (OLD.state = 'reserved' AND NEW.state IN ('printing','used','spoiled','lost'))
    OR (OLD.state = 'reserved' AND NEW.state = 'free' AND NOT OLD.sent_to_printer)
    OR (OLD.state = 'printing' AND NEW.state IN ('printed','spoiled','lost'))
    OR (OLD.state = 'printed' AND NEW.state IN ('used','spoiled','lost'))
  ) THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  IF OLD.issued_instrument_id IS NOT NULL AND NEW.issued_instrument_id IS DISTINCT FROM OLD.issued_instrument_id
     AND NOT (OLD.state='reserved' AND NEW.state='free' AND NOT OLD.sent_to_printer) THEN
    RAISE EXCEPTION 'instrument_unavailable';
  END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION app._instrument_leaf_transition() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._instrument_leaf_transition() FROM PUBLIC, app_user;

-- Restated from 0308_ledger_periods.sql:1142; only the check for numbered postings missing from the restored ledger is new.
CREATE OR REPLACE FUNCTION app._ledger_checks_periods(p_as_of date DEFAULT NULL)
  RETURNS TABLE (code text, label text, expected_centimes bigint, actual_centimes bigint, diff_centimes bigint, blocking boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_set     public.ledger_settings;
    v_gaps    bigint;
    v_un      bigint;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company;
    IF NOT FOUND OR NOT v_set.live THEN
      RETURN;
    END IF;
    SELECT count(*) INTO v_gaps
      FROM (SELECT j.code, y.start_date
              FROM public.ledger_entries e
              JOIN public.ledger_journals j ON (j.company_id,j.id) = (e.company_id,e.journal_id)
              JOIN public.fiscal_years y ON (y.company_id,y.id) = (e.company_id,e.fiscal_year_id)
             WHERE e.company_id = v_company AND e.number IS NOT NULL
             GROUP BY j.code, y.start_date
            HAVING min(e.number) <> 1 OR max(e.number) <> count(*)
            UNION
            SELECT n.journal, n.fiscal_start
              FROM numbering_register.ledger_numbers n
             WHERE n.company_id = v_company AND NOT app._payroll_ai_channel() AND n.number > (
               SELECT count(*)
                 FROM public.ledger_entries e
                 JOIN public.ledger_journals j ON (j.company_id,j.id) = (e.company_id,e.journal_id)
                 JOIN public.fiscal_years y ON (y.company_id,y.id) = (e.company_id,e.fiscal_year_id)
                WHERE (e.company_id,j.code,y.start_date) = (n.company_id,n.journal,n.fiscal_start)
                  AND e.number BETWEEN 1 AND n.number
             )) g;
    RETURN QUERY SELECT 'number_gaps'::text, 'Numérotation légale sans trou (journaux et exercices en défaut)'::text, 0::bigint, v_gaps, v_gaps, true;
    SELECT count(*) INTO v_un
      FROM public.ledger_entries e
      JOIN public.fiscal_periods p ON p.company_id = e.company_id AND e.entry_date BETWEEN p.start_date AND p.end_date AND p.status = 'locked'
     WHERE e.company_id = v_company AND e.number IS NULL AND (p_as_of IS NULL OR e.entry_date <= p_as_of);
    RETURN QUERY SELECT 'unnumbered_locked'::text, 'Écritures sans numéro dans un mois verrouillé'::text, 0::bigint, v_un, v_un, false;
  END
  $$;
ALTER FUNCTION app._ledger_checks_periods(date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ledger_checks_periods(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._ledger_checks_periods(date) TO app_user;

-- Restated from 0991_issued_instruments.sql:208; only refreshing the book after recovered leaf exclusions is new.
CREATE OR REPLACE FUNCTION app.instrument_book_create(p jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  ev uuid; account_id uuid; book uuid; h text; k text; s text; first_no text; last_no text;
  received date; note_text text;
BEGIN
  PERFORM app._cheque_require('cheques.issue');
  PERFORM app._json_keys(p,ARRAY['client_event_id','bank_account_id','kind','series','first_number','last_number','received_on','note']);
  ev := app._j_uuid(p,'client_event_id');
  h := md5((p - 'client_event_id')::text);
  book := app._event_begin(ev,'instrument_book_create',h);
  IF book IS NOT NULL THEN RETURN book; END IF;
  account_id := app._j_uuid(p,'bank_account_id');
  k := app._j_text(p,'kind');
  s := coalesce(app._j_text(p,'series'),'');
  first_no := p->>'first_number'; last_no := p->>'last_number';
  received := coalesce(app._j_date(p,'received_on'),app.today());
  note_text := app._j_text(p,'note');
  IF k IS NULL OR k NOT IN ('cheque','lcn') OR char_length(s)>40 OR char_length(note_text)>500
     OR jsonb_typeof(p->'first_number') IS DISTINCT FROM 'string' OR jsonb_typeof(p->'last_number') IS DISTINCT FROM 'string'
     OR first_no COLLATE "C" !~ '^[0-9]+$' OR last_no COLLATE "C" !~ '^[0-9]+$'
     OR char_length(first_no)<>char_length(last_no) OR (k='cheque' AND char_length(first_no)<>7) THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  IF last_no::numeric - first_no::numeric NOT BETWEEN 0 AND 499 THEN RAISE EXCEPTION 'invalid_event'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.bank_accounts a WHERE a.company_id=c AND a.id=account_id AND a.active) THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  INSERT INTO public.instrument_books(company_id,kind,bank_account_id,series,first_number,last_number,received_on,note,created_by)
    VALUES(c,k,account_id,s,first_no,last_no,received,note_text,app.current_user_id()) RETURNING id INTO book;
  BEGIN
    INSERT INTO public.instrument_leaves(company_id,book_id,bank_account_id,kind,series,number)
      SELECT c,book,account_id,k,s,lpad(n::text,char_length(first_no),'0')
        FROM generate_series(first_no::numeric,last_no::numeric) n ORDER BY n;
  EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'number_taken';
  END;
  PERFORM app._cheque_refresh_book(c,book);
  RETURN app._event_end(ev,'instrument_book_create',h,book);
END $$;
ALTER FUNCTION app.instrument_book_create(jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.instrument_book_create(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.instrument_book_create(jsonb) TO app_user;
