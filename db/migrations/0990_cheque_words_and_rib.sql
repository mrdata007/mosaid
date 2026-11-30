-- Cheques B1 (§§2.4, 2.8, 7.1–7.2). Pure functions only. French wording reuses
-- app.amount_in_words(bigint) from 0103, including its existing tender callers.
-- Arabic is the proposed nominative spelling for accountant review in B0.

CREATE FUNCTION app._ar_words_99(n integer) RETURNS text
  LANGUAGE plpgsql IMMUTABLE STRICT
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  units CONSTANT text[] := ARRAY['واحد','اثنان','ثلاثة','أربعة','خمسة','ستة','سبعة','ثمانية','تسعة','عشرة'];
  tens CONSTANT text[] := ARRAY['عشرة','عشرون','ثلاثون','أربعون','خمسون','ستون','سبعون','ثمانون','تسعون'];
BEGIN
  IF n < 1 OR n > 99 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  IF n <= 10 THEN RETURN units[n]; END IF;
  IF n = 11 THEN RETURN 'أحد عشر'; END IF;
  IF n = 12 THEN RETURN 'اثنا عشر'; END IF;
  IF n < 20 THEN RETURN units[n - 10] || ' عشر'; END IF;
  IF n % 10 = 0 THEN RETURN tens[n / 10]; END IF;
  RETURN units[n % 10] || ' و' || tens[n / 10];
END
$$;

-- One 1..999 group with its masculine counted noun. An exact scale followed
-- by dirhams takes the construct form (ألفا درهم, أحد عشر ألف درهم).
CREATE FUNCTION app._ar_counted_group(n integer, noun text, plural text, is_scale boolean, in_construct boolean)
  RETURNS text LANGUAGE plpgsql IMMUTABLE STRICT
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  hundreds CONSTANT text[] := ARRAY['مائة','مائتان','ثلاثمائة','أربعمائة','خمسمائة','ستمائة','سبعمائة','ثمانمائة','تسعمائة'];
  remainder integer := n % 100;
  head text := hundreds[n / 100];
  tail text;
BEGIN
  IF n < 1 OR n > 999 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  IF remainder = 0 THEN
    RETURN (CASE WHEN n = 200 THEN 'مائتا' ELSE head END) || ' ' || noun;
  END IF;
  IF is_scale AND head IS NOT NULL AND remainder IN (1, 2) THEN
    -- Spell both terms of 101,000 as "one hundred thousand and one thousand".
    head := (CASE WHEN n / 100 = 2 THEN 'مائتا' ELSE head END) || ' ' || noun;
  END IF;
  CASE
    WHEN remainder = 1 THEN tail := noun || CASE WHEN is_scale THEN '' ELSE ' واحد' END;
    WHEN remainder = 2 THEN tail := noun || CASE WHEN in_construct THEN 'ا' ELSE 'ان' END;
    WHEN remainder <= 10 THEN tail := app._ar_words_99(remainder) || ' ' || plural;
    ELSE tail := app._ar_words_99(remainder) || ' ' || noun || CASE WHEN in_construct THEN '' ELSE 'ا' END;
  END CASE;
  RETURN concat_ws(' و', head, tail);
END
$$;

CREATE FUNCTION app.amount_in_words_ar(p_centimes bigint) RETURNS text
  LANGUAGE plpgsql IMMUTABLE STRICT
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  -- Same range as the French whole-number converter in 0103.
  dirhams bigint := p_centimes / 100;
  cents integer := (p_centimes % 100)::integer;
  scales CONSTANT bigint[] := ARRAY[1000000000000,1000000000,1000000,1000]::bigint[];
  singular CONSTANT text[] := ARRAY['تريليون','مليار','مليون','ألف'];
  plural CONSTANT text[] := ARRAY['تريليونات','مليارات','ملايين','آلاف'];
  coefficient integer;
  group_words text;
  parts text[] := ARRAY[]::text[];
BEGIN
  IF p_centimes < 0 OR dirhams > 999999999999999 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  IF p_centimes = 0 THEN RETURN 'صفر درهم'; END IF;
  FOR i IN 1..cardinality(scales) LOOP
    coefficient := (dirhams / scales[i])::integer;
    dirhams := dirhams % scales[i];
    IF coefficient > 0 THEN
      group_words := app._ar_counted_group(coefficient, singular[i], plural[i], true, dirhams = 0);
      IF dirhams = 0 THEN group_words := group_words || ' درهم'; END IF;
      parts := array_append(parts, group_words);
    END IF;
  END LOOP;
  IF dirhams > 0 THEN
    parts := array_append(parts, app._ar_counted_group(dirhams::integer, 'درهم', 'دراهم', false, false));
  END IF;
  IF cents > 0 THEN
    parts := array_append(parts, app._ar_counted_group(cents, 'سنتيم', 'سنتيمات', false, false));
  END IF;
  RETURN array_to_string(parts, ' و');
END
$$;

-- Same server words for preparation, preview and the snapshot. The PDF layer
-- owns the capital, line filler and Arabic print gate pending B0 sign-off.
CREATE FUNCTION app.cheque_amount_in_words(p_centimes bigint, p_lang text) RETURNS text
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF p_centimes IS NULL OR p_centimes <= 0 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  CASE p_lang
    WHEN 'fr' THEN RETURN app.amount_in_words(p_centimes);
    WHEN 'ar' THEN RETURN app.amount_in_words_ar(p_centimes);
    ELSE RAISE EXCEPTION 'invalid_language';
  END CASE;
END
$$;

CREATE FUNCTION app.rib_is_24_digits(p_rib text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT coalesce(p_rib COLLATE "C" ~ '^[0-9]{24}$', false) $$;

-- The 24 digits are required. A false key result is advisory until the
-- accountant confirms the formula on 20 RIBs from five banks (§2.8).
CREATE FUNCTION app.rib_key_ok(p_rib text) RETURNS boolean
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.rib_is_24_digits(p_rib) THEN RAISE EXCEPTION 'invalid_rib'; END IF;
  RETURN right(p_rib, 2)::integer = 97 - mod(left(p_rib, 22)::numeric * 100, 97);
END
$$;

-- Invoker-only functions, including the number helpers called by app_user (0103 pattern).
DO $$
DECLARE
  signature text;
BEGIN
  FOREACH signature IN ARRAY ARRAY[
    'app._ar_words_99(integer)', 'app._ar_counted_group(integer, text, text, boolean, boolean)',
    'app.amount_in_words_ar(bigint)', 'app.cheque_amount_in_words(bigint, text)',
    'app.rib_is_24_digits(text)', 'app.rib_key_ok(text)'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', signature);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', signature);
  END LOOP;
END
$$;
