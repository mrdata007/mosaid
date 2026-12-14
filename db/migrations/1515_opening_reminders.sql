-- F22. The queue, prepared reminder and outgoing jobs must name the same
-- opening item as the account statement. Keep the fallback for lump sums.
-- As in 1485, patch only the exact expression in each installed definition.
-- Fail on drift instead of replacing a newer eligibility rule or mail cut-off.
DO $patch$
DECLARE
  sig text;
  body text;
  old_count integer;
  new_count integer;
  old_number constant text := $expr$coalesce(i.display_number, 'Solde antérieur')$expr$;
  new_number constant text := $expr$coalesce(i.display_number, nullif(i.opening_ref, ''), 'Solde antérieur')$expr$;
BEGIN
  FOREACH sig IN ARRAY ARRAY[
    'app.collection_queue()',
    'app.collection_prepare(uuid,uuid[])',
    'app.collection_due(date)',
    'app.collection_auto_claim(uuid,uuid,date,uuid[],text)',
    'app.mail_c1_due(uuid,text,date)',
    'app.mail_c3_due(uuid,text,date)'
  ] LOOP
    body := pg_get_functiondef(sig::regprocedure);
    old_count := (length(body) - length(replace(body, old_number, ''))) / length(old_number);
    new_count := (length(body) - length(replace(body, new_number, ''))) / length(new_number);
    IF old_count = 0 AND new_count = 1 THEN
      CONTINUE;
    ELSIF old_count <> 1 OR new_count <> 0 THEN
      RAISE EXCEPTION 'unexpected opening reference in %', sig;
    END IF;
    EXECUTE replace(body, old_number, new_number);
  END LOOP;
END
$patch$;

ALTER FUNCTION app.collection_queue() OWNER TO app_owner;
ALTER FUNCTION app.collection_prepare(uuid, uuid[]) OWNER TO app_owner;
ALTER FUNCTION app.collection_due(date) OWNER TO app_owner;
ALTER FUNCTION app.collection_auto_claim(uuid, uuid, date, uuid[], text) OWNER TO app_owner;
ALTER FUNCTION app.mail_c1_due(uuid, text, date) OWNER TO app_owner;
ALTER FUNCTION app.mail_c3_due(uuid, text, date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION
  app.collection_queue(), app.collection_prepare(uuid, uuid[]),
  app.collection_due(date), app.collection_auto_claim(uuid, uuid, date, uuid[], text),
  app.mail_c1_due(uuid, text, date), app.mail_c3_due(uuid, text, date)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.collection_queue(), app.collection_prepare(uuid, uuid[]) TO app_user;
GRANT EXECUTE ON FUNCTION
  app.collection_due(date), app.collection_auto_claim(uuid, uuid, date, uuid[], text),
  app.mail_c1_due(uuid, text, date), app.mail_c3_due(uuid, text, date)
  TO app_mailer;
