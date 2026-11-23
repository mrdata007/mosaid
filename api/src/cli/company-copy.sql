-- Only this connection can see these tables/functions. Business amounts never pass through JS numbers.
CREATE TEMP TABLE copy_contacts (email boolean, digest bytea, n bigint GENERATED ALWAYS AS IDENTITY, PRIMARY KEY(email,digest)) ON COMMIT DROP;
CREATE TEMP TABLE copy_key(id uuid PRIMARY KEY, wrapped text NOT NULL) ON COMMIT DROP;
CREATE TEMP TABLE copy_ribs(id uuid PRIMARY KEY, sealed bytea NOT NULL) ON COMMIT DROP;
CREATE TEMP TABLE copy_silhouette(id uuid PRIMARY KEY, actor uuid NOT NULL) ON COMMIT DROP;
CREATE TEMP TABLE copy_sequences(rel text, old_seq bigint, new_seq bigint, PRIMARY KEY(rel,old_seq)) ON COMMIT DROP;
CREATE TEMP TABLE copy_faces(id uuid PRIMARY KEY) ON COMMIT DROP;
CREATE TEMP TABLE copy_notices(id uuid PRIMARY KEY) ON COMMIT DROP;

-- A fresh namespace for each clone gives a consistent RFC 9562 UUIDv8 even for untyped references
-- (chatter, movement origins, JSON dictionary keys, attachment paths and client event identifiers).
CREATE OR REPLACE FUNCTION pg_temp.copy_id(original uuid) RETURNS uuid LANGUAGE sql STABLE STRICT AS $$
  SELECT CASE WHEN original=current_setting('app.copy_source')::uuid THEN current_setting('app.copy_target')::uuid
    ELSE overlay(overlay(left(encode(sha256(uuid_send(current_setting('app.copy_target')::uuid) || uuid_send(original)),'hex'),32)
         placing '8' from 13 for 1) placing '8' from 17 for 1)::uuid END
$$;

CREATE OR REPLACE FUNCTION pg_temp.copy_contact(value text, email boolean) RETURNS text LANGUAGE plpgsql VOLATILE STRICT AS $$
DECLARE
  fingerprint bytea := sha256(convert_to(lower(btrim(value)), 'UTF8'));
  contact_number bigint;
BEGIN
  IF btrim(value)='' THEN RETURN ''; END IF;
  SELECT c.n INTO contact_number FROM copy_contacts c WHERE c.email=$2 AND c.digest=fingerprint;
  IF NOT FOUND THEN
    INSERT INTO copy_contacts(email,digest) VALUES ($2,fingerprint) RETURNING n INTO contact_number;
  END IF;
  IF email THEN RETURN 'c-'||contact_number||'@example.invalid'; END IF;
  RETURN '+000'||lpad(contact_number::text,9,'0');
END $$;

CREATE OR REPLACE FUNCTION pg_temp.copy_text(value text, contacts boolean) RETURNS text LANGUAGE plpgsql VOLATILE STRICT AS $$
DECLARE m text; replacement uuid;
BEGIN
  IF strpos(value,'-')>0 THEN
    FOR m IN SELECT DISTINCT matches[1] FROM regexp_matches(value,
      '([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})','gi') matches LOOP
      IF EXISTS (SELECT FROM copy_notices WHERE id=m::uuid) THEN CONTINUE; END IF;
      IF EXISTS (SELECT FROM copy_faces WHERE id=m::uuid) THEN SELECT id INTO replacement FROM copy_silhouette;
      ELSE replacement:=pg_temp.copy_id(m::uuid); END IF;
      value:=replace(value,m,coalesce(replacement::text,''));
    END LOOP;
  END IF;
  IF strpos(value,'@')>0 THEN
    FOR m IN SELECT DISTINCT matches[1] FROM regexp_matches(value,
      '([[:alnum:]_.%+-]+@[[:alnum:].-]+\.[[:alpha:]]{2,})','gi') matches LOOP
      value:=replace(value,m,pg_temp.copy_contact(m,true));
    END LOOP;
  END IF;
  IF contacts THEN
    FOR m IN SELECT DISTINCT matches[1] FROM regexp_matches(value,
      '(?<![[:alnum:]-])(\+[1-9]([- .()]{0,3}[0-9]){7,14}|(00212|212|0)[ .()-]{0,3}[567]([- .()]{0,3}[0-9]){8})(?![[:alnum:]-])','g') matches LOOP
      value:=replace(value,m,pg_temp.copy_contact(m,false));
    END LOOP;
  END IF;
  RETURN value;
END $$;

CREATE OR REPLACE FUNCTION pg_temp.copy_json(value jsonb, field text DEFAULT '') RETURNS jsonb LANGUAGE plpgsql VOLATILE STRICT AS $$
DECLARE result jsonb;
BEGIN
  IF lower(field) ~ '(password|secret|api_?key|access_?token|refresh_?token|credential|pin_?hash|face_?(embedding|template))|^(pin|token|authorization)$' THEN RETURN 'null'::jsonb;
  ELSIF jsonb_typeof(value)='object' THEN
    SELECT coalesce(jsonb_object_agg(pg_temp.copy_text(k,true),pg_temp.copy_json(v,k)),'{}'::jsonb)
      INTO result FROM jsonb_each(value) AS e(k,v);
    RETURN result;
  ELSIF jsonb_typeof(value)='array' THEN
    SELECT coalesce(jsonb_agg(pg_temp.copy_json(v,field) ORDER BY n),'[]'::jsonb) INTO result
      FROM jsonb_array_elements(value) WITH ORDINALITY AS e(v,n);
    RETURN result;
  ELSIF jsonb_typeof(value) IN ('string','number') AND lower(field) ~ '^(.*_)?(e_?mail|courriel|phone|mobile|telephone|tel|gsm|portable|whatsapp)(s|address|number|_address|_number|_e164)?$|^(customer|supplier|employee|contact|owner)(email|phone|mobile)$' THEN
    RETURN to_jsonb(pg_temp.copy_contact(value #>> '{}',lower(field) ~ 'e_?mail|courriel'));
  ELSIF jsonb_typeof(value)='string' THEN
    IF lower(field) IN ('face_photo_path','facephotopath') THEN
      RETURN coalesce((SELECT to_jsonb('file:'||id) FROM copy_silhouette),'null'::jsonb);
    END IF;
    RETURN to_jsonb(pg_temp.copy_text(value #>> '{}',true));
  END IF;
  RETURN value;
END $$;
